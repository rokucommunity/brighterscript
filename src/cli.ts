#!/usr/bin/env node
import * as yargs from 'yargs';
import * as path from 'path';
import { ProgramBuilder } from './ProgramBuilder';
import type { BsConfig } from './BsConfig';
import { DiagnosticSeverity } from 'vscode-languageserver';
import { normalizeDiagnosticReporters } from './diagnosticUtils';
import util from './util';
import { LanguageServer } from './LanguageServer';
import chalk from 'chalk';

import * as fsExtra from 'fs-extra';
import * as readline from 'readline';
import { execSync } from 'child_process';
const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
});

//pre-tokenize argv to pull out `--plugin <src> [<name>]` pair entries before yargs sees them
//(yargs can't natively distinguish "name" positional from another src in a flat array form)
const { remainingArgv: cliArgv, pluginEntries: cliPluginPairs } = util.extractPluginEntriesFromArgv(process.argv.slice(2));

let options = yargs
    .usage('$0', 'BrighterScript, a superset of Roku\'s BrightScript language')
    .help('help', 'View help information about this tool.')
    .option('sourceMap', { type: 'boolean', defaultDescription: 'false', description: 'Enables generating sourcemap files, which allow debugging tools to show the original source code while running the emitted files.' })
    .option('allowBrighterscriptInBrightscript', { type: 'boolean', defaultDescription: 'false', description: 'Allow brighterscript features (classes, interfaces, etc...) to be included in BrightScript (`.brs`) files, and force those files to be transpiled.' })
    .option('cwd', { type: 'string', description: 'Override the current working directory.' })
    .option('noEmit', { type: 'boolean', defaultDescription: 'false', description: 'Do not generate any output files.' })
    .option('diagnosticLevel', { type: 'string', defaultDescription: '"warn"', description: 'Specify what diagnostic types should be printed to the console. Value can be "error", "warn", "hint", "info".' })
    .option('diagnosticReporters', {
        type: 'array',
        defaultDescription: '"detailed"',
        description: 'Specify the diagnostic reporter(s). Each value can be "detailed", "github-actions", or a template string containing placeholders like {file}, {line}, {col}, {endLine}, {endCol}, {severity}, {code}, {message}, {source}. Pass the flag multiple times (or list values after a single flag) to enable multiple reporters simultaneously.'
    })
    .option('plugins', { type: 'array', description: 'A list of scripts or modules to add extra diagnostics or transform the AST.' })
    .option('emitFullPaths', { type: 'boolean', defaultDescription: 'false', description: 'Emit full paths to files when encountering diagnostics.' })
    .option('files', { type: 'array', description: 'The list of files (or globs) to include in your project. Be sure to wrap these in double quotes when using globs.' })
    .option('ignoreErrorCodes', { type: 'array', description: 'A list of error codes that the compiler should NOT emit, even if encountered.' })
    .option('noProject', { type: 'boolean', defaultDescription: 'false', description: 'When set, bsconfig.json loading is disabled', alias: ['noproject', 'noProject'] })
    .option('logLevel', { type: 'string', defaultDescription: '"log"', description: 'The log level. Value can be "error", "warn", "log", "info", "debug".' })
    .option('project', { type: 'string', description: 'Path to a bsconfig.json project file.' })
    .option('rootDir', { type: 'string', description: 'Path to the root of your project files (where the manifest lives). Defaults to current directory.' })
    .option('outDir', { type: 'string', description: 'TODO Better description The path where the transpiled files should are placed.' })
    .option('sourceRoot', { type: 'string', description: 'Override the root directory path where debugger should locate the source files. The location will be embedded in the source map to help debuggers locate the original source files. This only applies to files found within rootDir. This is useful when you want to preprocess files before passing them to BrighterScript, and want a debugger to open the original files.' })
    .option('watch', { type: 'boolean', defaultDescription: 'false', description: 'Watch input files.' })
    .option('require', { type: 'array', description: 'A list of modules to require() on startup. Useful for doing things like ts-node registration.' })
    .option('validate', { type: 'boolean', defaultDescription: 'true', description: 'Whether to run validation during the build. Setting to false skips all validation (diagnostics), which can speed up builds when diagnostics are already surfaced elsewhere (e.g. a running language server).' })
    .option('profile', { type: 'boolean', defaultDescription: 'false', description: 'Generate a cpuprofile report during this run' })
    .option('lsp', { type: 'boolean', defaultDescription: 'false', description: 'Run brighterscript as a language server.' })
    .option('init', { type: 'boolean', defaultDescription: 'false', description: 'Create a new bsconfig.json file with recommended defaults in the current directory. An existing bsconfig.json file will not be overwritten.' })
    .parserConfiguration({ 'dot-notation': false })
    .check(argv => {
        const diagnosticLevel = argv.diagnosticLevel as string;
        //if we have the diagnostic level and it's not a known value, then fail
        if (diagnosticLevel && ['error', 'warn', 'hint', 'info'].includes(diagnosticLevel) === false) {
            throw new Error(`Invalid diagnostic level "${diagnosticLevel}". Value can be "error", "warn", "hint", "info".`);
        }
        //merge pre-tokenized `--plugin <src> [<name>]` pair entries into the plugins list before path resolution
        if (cliPluginPairs.length > 0) {
            const existingPlugins = ((argv as any).plugins ?? []) as Array<string | { src: string; name?: string; config?: any }>;
            (argv as any).plugins = [...existingPlugins, ...cliPluginPairs];
        }
        const diagnosticReporters = argv.diagnosticReporters as string[] | undefined;
        if (diagnosticReporters !== undefined) {
            //surface preset typos at startup. this never throws: bad reporters are warned about
            //via console.warn and ignored so the build still runs with whatever's left (or the default).
            normalizeDiagnosticReporters(diagnosticReporters);
        }
        const cwd = path.resolve(process.cwd(), argv.cwd ?? process.cwd());
        //cli-provided plugin paths should be relative to cwd
        util.resolvePathsRelativeTo(argv, 'plugins', cwd);
        //cli-provided require paths should be relative to cwd
        util.resolvePathsRelativeTo(argv, 'require', cwd);
        //extract `--plugin.<id>...` overrides into a structured `pluginOverrides` map
        argv.pluginOverrides = util.extractPluginOverridesFromArgv(argv as Record<string, any>);
        return true;
    })
    .parse(cliArgv);

async function main() {
    try {
        initProfiling();

        if (options.lsp) {
            const server = new LanguageServer();
            server.run();
        } else if (options.init) {
            const cwd = path.resolve(process.cwd(), options.cwd ?? process.cwd());
            const targetPath = path.resolve(cwd, options.project ?? 'bsconfig.json');
            const configPath = util.createConfigFile(cwd, options.project);
            if (configPath) {
                console.log(`Created a new bsconfig.json file at`, chalk.green(configPath));
                await finalize(0);
            } else {
                console.error(chalk.red(`A bsconfig.json file already exists at "${targetPath}". No changes were made.`));
                await finalize(1);
            }
        } else {
            let builder = new ProgramBuilder();
            await builder.run(options as unknown as BsConfig);
            //if this is a single run (i.e. not watch mode) and there are error diagnostics, return an error code
            const hasError = !!builder.getDiagnostics().find(x => x.severity === DiagnosticSeverity.Error);
            if (builder.options.watch) {
                //watch mode is enabled. wait for user input asking to cancel
                await askQuestion('Press <enter> to terminate the watcher\n');
                await finalize(1, builder);
            } else {
                if (hasError) {
                    await finalize(1, builder);
                } else {
                    await finalize(0, builder);
                }
            }
        }
    } catch (e) {
        console.error(e);
        await finalize(1);
    }
}

function askQuestion(question: string) {
    return new Promise((resolve, reject) => {
        rl.question(question, (answer) => {
            resolve(answer);
        });
    });
}

const profileTitle = `bsc-profile-${Date.now()}`;

let isFinalized = false;
async function finalize(exitCode: number, builder?: ProgramBuilder) {
    if (isFinalized) {
        return;
    }
    isFinalized = true;
    await finalizeProfiling();
    try {
        builder?.dispose?.();
    } catch (e) {
        console.error(e);
    }
    rl.close();
    process.exit(exitCode);
}

let v8Profiler;

function initProfiling() {
    if (options.profile) {
        console.log('Installing v8-profiler-next');
        execSync('npm install v8-profiler-next@^1.9.0', {
            stdio: 'inherit',
            cwd: `${__dirname}/../`
        });
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        v8Profiler = require('v8-profiler-next');
        // set generateType 1 to generate new format for cpuprofile parsing in vscode.
        v8Profiler.setGenerateType(1);
        v8Profiler.startProfiling(profileTitle, true);
    }
}
function finalizeProfiling() {
    return new Promise<void>((resolve, reject) => {
        try {
            if (options.profile) {
                const profileResultPath = path.join(process.cwd(), `${Date.now()}-${profileTitle}.cpuprofile`);
                console.log(`Writing profile result to:`, chalk.green(profileResultPath));
                const profile = v8Profiler.stopProfiling(profileTitle);
                profile.export((error: Error, result: string) => {
                    fsExtra.writeFileSync(profileResultPath, result);
                    profile.delete();
                    resolve();
                });
            } else {
                resolve();
            }
        } catch (e) {
            reject(e);
        }
    });
}

main().catch(e => {
    console.error(e);
    process.exit(1);
});
