import * as fs from 'fs';
import * as fsExtra from 'fs-extra';
import type { ParseError } from 'jsonc-parser';
import { parse as parseJsonc, printParseErrorCode } from 'jsonc-parser';
import * as path from 'path';
import { rokuDeploy, DefaultFiles } from 'roku-deploy';
import type { Diagnostic, Position, Range, Location, DiagnosticRelatedInformation } from 'vscode-languageserver';
import { URI } from 'vscode-uri';
import * as xml2js from 'xml2js';
import type { BsConfig, FinalizedBsConfig } from './BsConfig';
import { DiagnosticCodeMap, DiagnosticMessages } from './DiagnosticMessages';
import type { CallableContainer, BsDiagnostic, FileReference, CallableContainerMap, Plugin, ExpressionInfo, TranspileResult, MaybePromise, DisposableLike, PluginFactory } from './interfaces';
import { BooleanType } from './types/BooleanType';
import { DoubleType } from './types/DoubleType';
import { DynamicType } from './types/DynamicType';
import { FloatType } from './types/FloatType';
import { FunctionType } from './types/FunctionType';
import { IntegerType } from './types/IntegerType';
import { InvalidType } from './types/InvalidType';
import { LongIntegerType } from './types/LongIntegerType';
import { ObjectType } from './types/ObjectType';
import { StringType } from './types/StringType';
import { VoidType } from './types/VoidType';
import { ParseMode } from './parser/Parser';
import type { DottedGetExpression, VariableExpression } from './parser/Expression';
import { LogLevel, createLogger } from './logging';
import type { Identifier, Locatable, Token } from './lexer/Token';
import { TokenKind } from './lexer/TokenKind';
import { isAssignmentStatement, isBrsFile, isCallExpression, isCallfuncExpression, isDottedGetExpression, isExpression, isFunctionParameterExpression, isIndexedGetExpression, isNamespacedVariableNameExpression, isNewExpression, isVariableExpression, isXmlAttributeGetExpression, isXmlFile } from './astUtils/reflection';
import { WalkMode } from './astUtils/visitors';
import { CustomType } from './types/CustomType';
import { SourceNode, SourceMapConsumer } from 'source-map';
import type { RawSourceMap, SourceMapGenerator } from 'source-map';
import type { SGAttribute } from './parser/SGTypes';
import * as requireRelative from 'require-relative';
import type { BrsFile } from './files/BrsFile';
import type { XmlFile } from './files/XmlFile';
import type { AstNode, Expression, Statement } from './parser/AstNode';
import { components, events, interfaces } from './roku-types';
import { DEFAULT_MIN_FIRMWARE_VERSION } from './RokuConstants';

export class Util {
    public clearConsole() {
        // process.stdout.write('\x1Bc');
    }

    /**
     * Get the version of brighterscript
     */
    public getBrighterScriptVersion() {
        try {
            return fsExtra.readJsonSync(`${__dirname}/../package.json`).version;
        } catch {
            return undefined;
        }
    }

    /**
     * Returns the number of parent directories in the filPath
     */
    public getParentDirectoryCount(filePath: string | undefined) {
        if (!filePath) {
            return -1;
        } else {
            return filePath.replace(/^pkg:/, '').split(/[\\\/]/).length - 1;
        }
    }

    /**
     * Determine if the file exists
     */
    public async pathExists(filePath: string | undefined) {
        if (!filePath) {
            return false;
        } else {
            return fsExtra.pathExists(filePath);
        }
    }

    /**
     * Determine if the file exists
     */
    public pathExistsSync(filePath: string | undefined) {
        if (!filePath) {
            return false;
        } else {
            return fsExtra.pathExistsSync(filePath);
        }
    }

    /**
     * Determine if this path is a directory
     */
    public isDirectorySync(dirPath: string | undefined) {
        try {
            return dirPath !== undefined && fs.existsSync(dirPath) && fs.lstatSync(dirPath).isDirectory();
        } catch (e) {
            return false;
        }
    }

    /**
     * Read a file from disk. If a failure occurrs, simply return undefined
     * @param filePath path to the file
     * @returns the string contents, or undefined if the file doesn't exist
     */
    public readFileSync(filePath: string): Buffer | undefined {
        try {
            return fsExtra.readFileSync(filePath);
        } catch (e) {
            return undefined;
        }
    }

    /**
     * Given a pkg path of any kind, transform it to a roku-specific pkg path (i.e. "pkg:/some/path.brs")
     */
    public sanitizePkgPath(pkgPath: string) {
        pkgPath = pkgPath.replace(/\\/g, '/');
        //if there's no protocol, assume it's supposed to start with `pkg:/`
        if (!this.startsWithProtocol(pkgPath)) {
            pkgPath = 'pkg:/' + pkgPath;
        }
        return pkgPath;
    }

    /**
     * Determine if the given path starts with a protocol
     */
    public startsWithProtocol(path: string) {
        return !!/^[-a-z]+:\//i.exec(path);
    }

    /**
     * Given a pkg path of any kind, transform it to a roku-specific pkg path (i.e. "pkg:/some/path.brs")
     */
    public getRokuPkgPath(pkgPath: string) {
        pkgPath = pkgPath.replace(/\\/g, '/');
        return 'pkg:/' + pkgPath;
    }

    /**
     * Given a path to a file/directory, replace all path separators with the current system's version.
     */
    public pathSepNormalize(filePath: string, separator?: string) {
        if (!filePath) {
            return filePath;
        }
        separator = separator ? separator : path.sep;
        return filePath.replace(/[\\/]+/g, separator);
    }

    /**
     * Find the path to the config file.
     * If the config file path doesn't exist
     * @param cwd the current working directory where the search for configs should begin
     * @param boundaryDir the highest directory to search. If omitted, the search continues up to the root of the file system.
     *                    If `cwd` is not inside this directory, only `cwd` is searched
     */
    public getConfigFilePath(cwd?: string, boundaryDir?: string) {
        cwd = cwd ?? process.cwd();
        let configPath = path.join(cwd, 'bsconfig.json');
        //find the nearest config file path
        for (let i = 0; i < 100; i++) {
            if (this.pathExistsSync(configPath)) {
                return configPath;
            } else {
                let parentDirPath = path.dirname(path.dirname(configPath));
                if (boundaryDir && !this.isSameOrChildDir(boundaryDir, parentDirPath)) {
                    return undefined;
                }
                configPath = path.join(parentDirPath, 'bsconfig.json');
            }
        }
    }

    /**
     * Is `dir` the same directory as `parentDir`, or somewhere inside of it?
     */
    private isSameOrChildDir(parentDir: string, dir: string) {
        const relativePath = path.relative(parentDir, dir);
        return relativePath.split(path.sep)[0] !== '..' && !path.isAbsolute(relativePath);
    }

    /**
     * Create a new `bsconfig.json` file in the given directory or at the given `project` path (this powers `bsc --init`).
     * The file contains recommended defaults, followed by the rest of the supported options commented out.
     * An existing `bsconfig.json` file is never overwritten.
     * @param cwd the directory where the `bsconfig.json` file should be created (or against which `project` is resolved)
     * @param project optional path to the config file, resolved relative to `cwd`
     * @returns the path to the new file, or `undefined` if the target file already exists
     */
    public createConfigFile(cwd = process.cwd(), project = 'bsconfig.json'): string | undefined {
        const configPath = path.resolve(cwd, project);
        if (fsExtra.pathExistsSync(configPath)) {
            return undefined;
        }
        //each setting is followed by a short description, aligned like `tsc --init`
        const option = (setting: string, description: string) => `    ${setting.padEnd(46)} /* ${description} */`;
        const contents = [
            '{',
            option(`"minFirmwareVersion": "${DEFAULT_MIN_FIRMWARE_VERSION}",`, 'The minimum Roku firmware version required to run this project.'),
            option('"deploy": false,', 'Deploy to a Roku device after a successful build (requires `host` and `password`).'),
            option('"copyToStaging": true,', 'Copy the project files into the staging directory.'),
            option('"createPackage": false,', 'Create a zip package. Ignored when `deploy` is enabled.'),
            option('"stagingDir": "dist",', 'The directory where the transpiled files are placed.'),
            option('"retainStagingDir": true,', 'Keep the staging directory instead of deleting it after the build.'),
            option('"autoImportComponentScript": true,', 'For every xml component, automatically import a .bs or .brs file with the same name (if it exists).'),
            option('"sourceMap": true,', 'Generate sourcemap files so debuggers can show the original source code.'),
            option('"relativeSourceMaps": true,', 'Write sourcemap `sources` as relative paths instead of absolute paths.'),
            '',
            option('// "allowBrighterScriptInBrightScript": false,', 'Allow BrighterScript features (classes, interfaces, etc...) in BrightScript (`.brs`) files, and force those files to be transpiled.'),
            option('// "bslibDestinationDir": "source",', 'Override the staging directory location of the bslib.brs file. Using a location outside of `source` will break scripts that depend on it.'),
            option('// "cwd": "./",', 'Override the current working directory.'),
            option('// "diagnosticFilters": [],', 'A list of filters used to hide diagnostics.'),
            option('// "diagnosticLevel": "warn",', 'Which diagnostic levels are printed to the console: "hint", "info", "warn", or "error".'),
            option('// "diagnosticReporters": "detailed",', 'How diagnostics are reported to the console: "detailed", "github-actions", or a custom template string.'),
            option('// "diagnosticSeverityOverrides": {},', 'A map of diagnostic codes to severity overrides ("hint", "info", "warn", or "error").'),
            option('// "emitDefinitions": false,', 'Emit type definition files (`d.bs`) during transpile.'),
            option('// "emitFullPaths": false,', 'Emit full paths to files when printing diagnostics to the console.'),
            option('// "extends": "",', 'Path to another bsconfig.json file that this file should import and then override.'),
            option(`// "files": ${JSON.stringify(DefaultFiles).replace(/,/g, ', ')},`, 'The list of files (or globs) to include in your project.'),
            option('// "host": "",', 'The host of the Roku device to deploy to.'),
            option('// "logLevel": "log",', 'The log level: "error", "warn", "log", "info", "debug", "trace", or "off".'),
            option('// "manifest": { "bs_const": {} },', 'Override values in the manifest file (currently only `bs_const` is supported).'),
            option('// "outFile": "./out/package.zip",', 'The path (including filename) where the output zip package should be placed.'),
            option('// "password": "",', 'The password used to deploy to the Roku device.'),
            option('// "plugins": [],', 'A list of node scripts or npm modules to load as compiler plugins.'),
            option('// "pruneEmptyCodeFiles": false,', 'Remove files that are empty (or only contain comments) after transpilation.'),
            option('// "removeParameterTypes": false,', 'Remove explicit parameter and return types (the `as type` syntax) from functions.'),
            option('// "require": [],', 'A list of node scripts or npm modules to `require()` on startup.'),
            option('// "resolveSourceRoot": false,', 'Resolve `sourceRoot` to an absolute path (relative to this bsconfig.json file).'),
            option('// "rootDir": "./",', 'The root directory of your Roku project (where the manifest lives).'),
            option('// "showDiagnosticsInConsole": true,', 'Print diagnostics to the console.'),
            option('// "sourceRoot": "",', 'Override where source files appear to live in sourcemaps and source literals.'),
            option('// "username": "rokudev",', 'The username used to deploy to the Roku device.'),
            option('// "validate": true,', 'Set to false to skip validation (diagnostics) entirely, which can speed up builds.'),
            option('// "watch": false', 'Keep running, and recompile on every file change.'),
            '}',
            ''
        ].join('\n');
        fsExtra.ensureDirSync(path.dirname(configPath));
        //the `wx` flag guarantees we never overwrite an existing file
        fsExtra.writeFileSync(configPath, contents, { flag: 'wx' });
        return configPath;
    }

    public getRangeFromOffsetLength(text: string, offset: number, length: number) {
        let lineIndex = 0;
        let colIndex = 0;
        for (let i = 0; i < text.length; i++) {
            if (offset === i) {
                break;
            }
            let char = text[i];
            if (char === '\n' || (char === '\r' && text[i + 1] === '\n')) {
                lineIndex++;
                colIndex = 0;
                i++;
                continue;
            } else {
                colIndex++;
            }
        }
        return util.createRange(lineIndex, colIndex, lineIndex, colIndex + length);
    }

    /**
     * Load the contents of a config file.
     * If the file extends another config, this will load the base config as well.
     * @param configFilePath the relative or absolute path to a brighterscript config json file
     * @param parentProjectPaths a list of parent config files. This is used by this method to recursively build the config list
     */
    public loadConfigFile(configFilePath: string | undefined, parentProjectPaths?: string[], cwd = process.cwd()): BsConfig | undefined {
        if (configFilePath) {
            //if the config file path starts with question mark, then it's optional. return undefined if it doesn't exist
            if (configFilePath.startsWith('?')) {
                //remove leading question mark
                configFilePath = configFilePath.substring(1);
                if (fsExtra.pathExistsSync(path.resolve(cwd, configFilePath)) === false) {
                    return undefined;
                }
            }
            //keep track of the inheritance chain
            parentProjectPaths = parentProjectPaths ? parentProjectPaths : [];
            configFilePath = path.resolve(cwd, configFilePath);
            if (parentProjectPaths?.includes(configFilePath)) {
                parentProjectPaths.push(configFilePath);
                parentProjectPaths.reverse();
                throw new Error('Circular dependency detected: "' + parentProjectPaths.join('" => ') + '"');
            }
            //load the project file
            let projectFileContents = fsExtra.readFileSync(configFilePath).toString();
            let parseErrors = [] as ParseError[];
            let projectConfig = parseJsonc(projectFileContents, parseErrors, {
                allowEmptyContent: true,
                allowTrailingComma: true,
                disallowComments: false
            }) as BsConfig ?? {};
            if (parseErrors.length > 0) {
                let err = parseErrors[0];
                let diagnostic = {
                    ...DiagnosticMessages.bsConfigJsonHasSyntaxErrors(printParseErrorCode(parseErrors[0].error)),
                    file: {
                        srcPath: configFilePath
                    },
                    range: this.getRangeFromOffsetLength(projectFileContents, err.offset, err.length)
                } as BsDiagnostic;
                throw diagnostic; //eslint-disable-line @typescript-eslint/no-throw-literal
            }

            let projectFileCwd = path.dirname(configFilePath);

            //`plugins` paths should be relative to the current bsconfig
            this.resolvePathsRelativeTo(projectConfig, 'plugins', projectFileCwd);

            //`require` paths should be relative to cwd
            util.resolvePathsRelativeTo(projectConfig, 'require', projectFileCwd);

            let result: BsConfig;
            //if the project has a base file, load it
            if (projectConfig && typeof projectConfig.extends === 'string') {
                let baseProjectConfig = this.loadConfigFile(projectConfig.extends, [...parentProjectPaths, configFilePath], projectFileCwd);
                //extend the base config with the current project settings
                result = { ...baseProjectConfig, ...projectConfig };
            } else {
                result = projectConfig;
                let ancestors = parentProjectPaths ? parentProjectPaths : [];
                ancestors.push(configFilePath);
                (result as any)._ancestors = parentProjectPaths;
            }

            //make any paths in the config absolute (relative to the CURRENT config file)
            if (result.outFile) {
                result.outFile = path.resolve(projectFileCwd, result.outFile);
            }
            if (result.rootDir) {
                result.rootDir = path.resolve(projectFileCwd, result.rootDir);
            }
            if (result.cwd) {
                result.cwd = path.resolve(projectFileCwd, result.cwd);
            }
            if (result.stagingDir) {
                result.stagingDir = path.resolve(projectFileCwd, result.stagingDir);
            }
            if (result.sourceRoot && result.resolveSourceRoot) {
                result.sourceRoot = path.resolve(projectFileCwd, result.sourceRoot);
            }
            return result;
        }
    }

    /**
     * Convert relative paths to absolute paths, relative to the given directory. Also de-dupes the paths. Modifies the array in-place
     * @param collection usually a bsconfig.
     * @param key a key of the config to read paths from (usually this is `'plugins'` or `'require'`)
     * @param relativeDir the path to the folder where the paths should be resolved relative to. This should be an absolute path
     */
    public resolvePathsRelativeTo(collection: any, key: string, relativeDir: string) {
        if (!collection[key]) {
            return;
        }
        const result = new Set<string>();
        for (const p of collection[key] as string[] ?? []) {
            if (p) {
                result.add(
                    p?.startsWith('.') ? path.resolve(relativeDir, p) : p
                );
            }
        }
        collection[key] = [...result];
    }

    /**
     * Do work within the scope of a changed current working directory
     * @param targetCwd the cwd where the work should be performed
     * @param callback a function to call when the cwd has been changed to `targetCwd`
     */
    public cwdWork<T>(targetCwd: string | null | undefined, callback: () => T): T {
        let originalCwd = process.cwd();
        if (targetCwd) {
            process.chdir(targetCwd);
        }

        let result: T;
        let err;

        try {
            result = callback();
        } catch (e) {
            err = e;
        }

        if (targetCwd) {
            process.chdir(originalCwd);
        }

        if (err) {
            throw err;
        } else {
            //justification: `result` is set as long as `err` is not set and vice versa
            return result!;
        }
    }

    /**
     * Given a BsConfig object, start with defaults,
     * merge with bsconfig.json and the provided options.
     * @param config a bsconfig object to use as the baseline for the resulting config
     */
    public normalizeAndResolveConfig(config: BsConfig | undefined): FinalizedBsConfig {
        let result = this.normalizeConfig({});

        if (config?.noProject) {
            return result;
        }

        //if no options were provided, try to find a bsconfig.json file
        if (!config || !config.project) {
            result.project = this.getConfigFilePath(config?.cwd);
        } else {
            //use the config's project link
            result.project = config.project;
        }
        let configFile: BsConfig | undefined;
        if (result.project) {
            configFile = this.loadConfigFile(result.project, undefined, config?.cwd);
            result = Object.assign(result, configFile);
        }
        //override the defaults with the specified options
        result = Object.assign(result, config);
        //an optional config file that doesn't exist was not used, so don't report it as the project
        if (!configFile && result.project?.startsWith('?')) {
            result.project = undefined;
        }
        return result;
    }

    /**
     * Set defaults for any missing items
     * @param config a bsconfig object to use as the baseline for the resulting config
     */
    public normalizeConfig(config: BsConfig | undefined): FinalizedBsConfig {
        config = config ?? {} as BsConfig;

        const cwd = config.cwd ?? process.cwd();
        const rootFolderName = path.basename(cwd);
        const retainStagingDir = (config.retainStagingDir ?? config.retainStagingFolder) === true ? true : false;

        let logLevel: LogLevel = LogLevel.log;

        if (typeof config.logLevel === 'string') {
            logLevel = LogLevel[(config.logLevel as string).toLowerCase()] ?? LogLevel.log;
        }

        let bslibDestinationDir = config.bslibDestinationDir ?? 'source';
        if (bslibDestinationDir !== 'source') {
            // strip leading and trailing slashes
            bslibDestinationDir = bslibDestinationDir.replace(/^(\/*)(.*?)(\/*)$/, '$2');
        }

        const configWithDefaults: Omit<FinalizedBsConfig, 'rootDir'> = {
            cwd: cwd,
            deploy: config.deploy === true ? true : false,
            //use default files array from rokuDeploy
            files: config.files ?? [...DefaultFiles],
            createPackage: config.createPackage === false ? false : true,
            outFile: config.outFile ?? `./out/${rootFolderName}.zip`,
            sourceMap: config.sourceMap === true,
            relativeSourceMaps: config.relativeSourceMaps === true,
            username: config.username ?? 'rokudev',
            watch: config.watch === true ? true : false,
            emitFullPaths: config.emitFullPaths === true ? true : false,
            retainStagingDir: retainStagingDir,
            retainStagingFolder: retainStagingDir,
            copyToStaging: config.copyToStaging === false ? false : true,
            ignoreErrorCodes: config.ignoreErrorCodes ?? [],
            diagnosticSeverityOverrides: config.diagnosticSeverityOverrides ?? {},
            diagnosticFilters: config.diagnosticFilters ?? [],
            plugins: config.plugins ?? [],
            pruneEmptyCodeFiles: config.pruneEmptyCodeFiles === true ? true : false,
            autoImportComponentScript: config.autoImportComponentScript === true ? true : false,
            showDiagnosticsInConsole: config.showDiagnosticsInConsole === false ? false : true,
            sourceRoot: config.sourceRoot ? standardizePath(config.sourceRoot) : undefined,
            resolveSourceRoot: config.resolveSourceRoot === true ? true : false,
            allowBrighterScriptInBrightScript: config.allowBrighterScriptInBrightScript === true ? true : false,
            emitDefinitions: config.emitDefinitions === true ? true : false,
            removeParameterTypes: config.removeParameterTypes === true ? true : false,
            logLevel: logLevel,
            bslibDestinationDir: bslibDestinationDir,
            validate: config.validate === false ? false : true
        };

        //mutate `config` in case anyone is holding a reference to the incomplete one
        const merged: FinalizedBsConfig = Object.assign(config, configWithDefaults);

        return merged;
    }

    /**
     * Get the root directory from options.
     * Falls back to options.cwd.
     * Falls back to process.cwd
     * @param options a bsconfig object
     */
    public getRootDir(options: BsConfig) {
        if (!options) {
            throw new Error('Options is required');
        }
        let cwd = options.cwd;
        cwd = cwd ? cwd : process.cwd();
        let rootDir = options.rootDir ? options.rootDir : cwd;

        rootDir = path.resolve(cwd, rootDir);

        return rootDir;
    }

    /**
     * Given a list of callables as a dictionary indexed by their full name (namespace included, transpiled to underscore-separated.
     */
    public getCallableContainersByLowerName(callables: CallableContainer[]): CallableContainerMap {
        //find duplicate functions
        const result = new Map<string, CallableContainer[]>();

        for (let callableContainer of callables) {
            let lowerName = callableContainer.callable.getName(ParseMode.BrightScript).toLowerCase();

            //create a new array for this name
            const list = result.get(lowerName);
            if (list) {
                list.push(callableContainer);
            } else {
                result.set(lowerName, [callableContainer]);
            }
        }
        return result;
    }

    /**
     * Split a file by newline characters (LF or CRLF)
     */
    public getLines(text: string) {
        return text.split(/\r?\n/);
    }

    /**
     * Given an absolute path to a source file, and a target path,
     * compute the pkg path for the target relative to the source file's location
     */
    public getPkgPathFromTarget(containingFilePathAbsolute: string, targetPath: string) {
        // https://regex101.com/r/w7CG2N/1
        const regexp = /^(?:pkg|libpkg):(\/)?/i;
        const [fullScheme, slash] = regexp.exec(targetPath) ?? [];
        //if the target starts with 'pkg:' or 'libpkg:' then it's an absolute path. Return as is
        if (slash) {
            targetPath = targetPath.substring(fullScheme.length);
            if (targetPath === '') {
                return null;
            } else {
                return path.normalize(targetPath);
            }
        }
        //if the path is exactly `pkg:` or `libpkg:`
        if (targetPath === fullScheme && !slash) {
            return null;
        }

        //remove the filename
        let containingFolder = path.normalize(path.dirname(containingFilePathAbsolute));
        //start with the containing folder, split by slash
        let result = containingFolder.split(path.sep);

        //split on slash
        let targetParts = path.normalize(targetPath).split(path.sep);

        for (let part of targetParts) {
            if (part === '' || part === '.') {
                //do nothing, it means current directory
                continue;
            }
            if (part === '..') {
                //go up one directory
                result.pop();
            } else {
                result.push(part);
            }
        }
        return result.join(path.sep);
    }

    /**
     * Compute the replacement text for a file-path string (used in `import` statements and XML `<script uri>` attributes)
     * when the target file is being renamed. Preserves the original path style: `pkg:/...` stays `pkg:/...`,
     * relative paths stay relative (recomputed from the containing file's pkg path).
     *
     * @param originalText the path string as it appears in source (no surrounding quotes)
     * @param containingFilePkgPath pkg path of the file containing the reference
     * @param newTargetPkgPath pkg path of the renamed file (path-separator agnostic)
     * @returns the new path string, or `null` if the original style is unsupported
     */
    public computeRenamedReferencePath(originalText: string, containingFilePkgPath: string, newTargetPkgPath: string): string | null {
        if (!originalText) {
            return null;
        }
        const newPkgPathForwardSlash = path.normalize(newTargetPkgPath).split(path.sep).join('/');
        const schemeMatch = /^(pkg|libpkg):\//i.exec(originalText);
        if (schemeMatch) {
            return `${schemeMatch[1]}:/${newPkgPathForwardSlash}`;
        }
        const relative = this.getRelativePath(containingFilePkgPath, newTargetPkgPath);
        return relative.split(path.sep).join('/');
    }

    /**
     * Compute the relative path from the source file to the target file
     * @param pkgSrcPath  - the absolute path to the source, where cwd is the package location
     * @param pkgTargetPath  - the absolute path to the target, where cwd is the package location
     */
    public getRelativePath(pkgSrcPath: string, pkgTargetPath: string) {
        pkgSrcPath = path.normalize(pkgSrcPath);
        pkgTargetPath = path.normalize(pkgTargetPath);

        //break by path separator
        let sourceParts = pkgSrcPath.split(path.sep);
        let targetParts = pkgTargetPath.split(path.sep);

        let commonParts = [] as string[];
        //find their common root
        for (let i = 0; i < targetParts.length; i++) {
            if (targetParts[i].toLowerCase() === sourceParts[i].toLowerCase()) {
                commonParts.push(targetParts[i]);
            } else {
                //we found a non-matching part...so no more commonalities past this point
                break;
            }
        }

        //throw out the common parts from both sets
        sourceParts.splice(0, commonParts.length);
        targetParts.splice(0, commonParts.length);

        //throw out the filename part of source
        sourceParts.splice(sourceParts.length - 1, 1);
        //start out by adding updir paths for each remaining source part
        let resultParts = sourceParts.map(() => '..');

        //now add every target part
        resultParts = [...resultParts, ...targetParts];
        return path.join(...resultParts);
    }

    /**
     * Walks left in a DottedGetExpression and returns a VariableExpression if found, or undefined if not found
     */
    public findBeginningVariableExpression(expression: Expression): VariableExpression | undefined {
        let left: Expression = expression;
        while (left) {
            if (isVariableExpression(left)) {
                return left;
            } else if (isDottedGetExpression(left)) {
                left = left.obj;
            } else {
                break;
            }
        }
    }

    /**
     * Do `a` and `b` overlap by at least one character. This returns false if they are at the edges. Here's some examples:
     * ```
     * | true | true | true | true | true | false | false | false | false |
     * |------|------|------|------|------|-------|-------|-------|-------|
     * | aa   |  aaa |  aaa | aaa  |  a   |  aa   |    aa | a     |     a |
     * |  bbb | bb   |  bbb |  b   | bbb  |    bb |  bb   |     b | a     |
     * ```
     */
    public rangesIntersect(a: Range | undefined, b: Range | undefined) {
        //stop if the either range is misisng
        if (!a || !b) {
            return false;
        }

        // Check if `a` is before `b`
        if (a.end.line < b.start.line || (a.end.line === b.start.line && a.end.character <= b.start.character)) {
            return false;
        }

        // Check if `b` is before `a`
        if (b.end.line < a.start.line || (b.end.line === a.start.line && b.end.character <= a.start.character)) {
            return false;
        }

        // These ranges must intersect
        return true;
    }

    /**
     * Do `a` and `b` overlap by at least one character or touch at the edges
     * ```
     * | true | true | true | true | true | true  | true  | false | false |
     * |------|------|------|------|------|-------|-------|-------|-------|
     * | aa   |  aaa |  aaa | aaa  |  a   |  aa   |    aa | a     |     a |
     * |  bbb | bb   |  bbb |  b   | bbb  |    bb |  bb   |     b | a     |
     * ```
     */
    public rangesIntersectOrTouch(a: Range | undefined, b: Range | undefined) {
        //stop if the either range is misisng
        if (!a || !b) {
            return false;
        }
        // Check if `a` is before `b`
        if (a.end.line < b.start.line || (a.end.line === b.start.line && a.end.character < b.start.character)) {
            return false;
        }

        // Check if `b` is before `a`
        if (b.end.line < a.start.line || (b.end.line === a.start.line && b.end.character < a.start.character)) {
            return false;
        }

        // These ranges must intersect
        return true;
    }

    /**
     * Test if `position` is in `range`. If the position is at the edges, will return true.
     * Adapted from core vscode
     */
    public rangeContains(range: Range | undefined, position: Position | undefined) {
        return this.comparePositionToRange(position, range) === 0;
    }

    public comparePositionToRange(position: Position | undefined, range: Range | undefined) {
        //stop if the either range is misisng
        if (!position || !range) {
            return 0;
        }

        if (position.line < range.start.line || (position.line === range.start.line && position.character < range.start.character)) {
            return -1;
        }
        if (position.line > range.end.line || (position.line === range.end.line && position.character > range.end.character)) {
            return 1;
        }
        return 0;
    }

    /**
     * Convert a file path into a `file://` URL string (e.g. `file:///C:/projects/file.brs`).
     * Mirrors the `file-url` package: resolves the path, normalizes slashes, prefixes a leading slash
     * (required for Windows drive letters), and escapes per RFC 3986.
     */
    public fileUrl(filePath: string) {
        let pathName = path.resolve(filePath).replace(/\\/g, '/');
        //Windows drive letter must be prefixed with a slash
        if (!pathName.startsWith('/')) {
            pathName = `/${pathName}`;
        }
        //escape required characters for path components
        return encodeURI(`file://${pathName}`).replace(/[?#]/g, encodeURIComponent);
    }

    /**
     * `JSON.stringify` that is safe against circular references and throwing getters. Replaces the
     * `safe-json-stringify` package.
     */
    public safeJsonStringify(data: any, replacer?: (key: string, value: any) => any, space?: string | number) {
        const seen: any[] = [];
        const throwsMessage = (err: any) => '[Throws: ' + (err ? err.message : '?') + ']';
        const safeGetValue = (obj: any, property: string) => {
            try {
                return obj[property];
            } catch (err) {
                return throwsMessage(err);
            }
        };
        const visit = (obj: any) => {
            if (obj === null || typeof obj !== 'object') {
                return obj;
            }
            if (seen.includes(obj)) {
                return '[Circular]';
            }
            seen.push(obj);
            try {
                if (typeof obj.toJSON === 'function') {
                    try {
                        return visit(obj.toJSON());
                    } catch (err) {
                        return throwsMessage(err);
                    }
                }
                if (Array.isArray(obj)) {
                    return obj.map(visit);
                }
                return Object.keys(obj as Record<string, unknown>).reduce<Record<string, any>>((result, prop) => {
                    result[prop] = visit(safeGetValue(obj, prop));
                    return result;
                }, {});
            } finally {
                seen.pop();
            }
        };
        return JSON.stringify(visit(data), replacer, space);
    }

    /**
     * Serialize an error (or any thrown value) into a plain object suitable for `JSON.stringify`,
     * handling circular references. Replaces the `serialize-error` package.
     */
    public serializeError(value: any) {
        const commonProperties = ['name', 'message', 'stack', 'code'];
        const destroyCircular = (from: any, seen: any[]) => {
            const to: any = Array.isArray(from) ? [] : {};
            seen.push(from);
            for (const [key, val] of Object.entries(from as Record<string, unknown>)) {
                if (typeof val === 'function') {
                    continue;
                }
                if (!val || typeof val !== 'object') {
                    to[key] = val;
                    continue;
                }
                if (!seen.includes(from[key])) {
                    to[key] = destroyCircular(from[key], seen.slice());
                    continue;
                }
                to[key] = '[Circular]';
            }
            for (const property of commonProperties) {
                if (typeof from[property] === 'string') {
                    to[property] = from[property];
                }
            }
            return to;
        };

        if (typeof value === 'object' && value !== null) {
            return destroyCircular(value, []);
        }
        //people sometimes throw things besides Error objects…
        if (typeof value === 'function') {
            //`JSON.stringify()` discards functions. We do too, unless a function is thrown directly.
            return `[Function: ${(value.name || 'anonymous')}]`;
        }
        return value;
    }

    /**
     * Parse an xml file and get back a javascript object containing its results
     */
    public parseXml(text: string) {
        return new Promise<any>((resolve, reject) => {
            xml2js.parseString(text, (err, data) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(data);
                }
            });
        });
    }

    public propertyCount(object: Record<string, unknown>) {
        let count = 0;
        for (let key in object) {
            if (object.hasOwnProperty(key)) {
                count++;
            }
        }
        return count;
    }

    public padLeft(subject: string, totalLength: number, char: string) {
        totalLength = totalLength > 1000 ? 1000 : totalLength;
        while (subject.length < totalLength) {
            subject = char + subject;
        }
        return subject;
    }

    /**
     * Force the drive letter to lower case
     */
    public driveLetterToLower(fullPath: string) {
        if (fullPath) {
            let firstCharCode = fullPath.charCodeAt(0);
            if (
                //is upper case A-Z
                firstCharCode >= 65 && firstCharCode <= 90 &&
                //next char is colon
                fullPath[1] === ':'
            ) {
                fullPath = fullPath[0].toLowerCase() + fullPath.substring(1);
            }
        }
        return fullPath;
    }

    /**
     * Replace the first instance of `search` in `subject` with `replacement`
     */
    public replaceCaseInsensitive(subject: string, search: string, replacement: string) {
        let idx = subject.toLowerCase().indexOf(search.toLowerCase());
        if (idx > -1) {
            let result = subject.substring(0, idx) + replacement + subject.substring(idx + search.length);
            return result;
        } else {
            return subject;
        }
    }

    /**
     * Determine if two arrays containing primitive values are equal.
     * This considers order and compares by equality.
     */
    public areArraysEqual(arr1: any[], arr2: any[]) {
        if (arr1.length !== arr2.length) {
            return false;
        }
        for (let i = 0; i < arr1.length; i++) {
            if (arr1[i] !== arr2[i]) {
                return false;
            }
        }
        return true;
    }
    /**
     * Does the string appear to be a uri (i.e. does it start with `file:`)
     */
    public isUriLike(filePath: string) {
        return filePath?.indexOf('file:') === 0;// eslint-disable-line @typescript-eslint/prefer-string-starts-ends-with
    }

    /**
     * Given a file path, convert it to a URI string
     */
    public pathToUri(filePath: string) {
        if (!filePath) {
            return filePath;
        } else if (this.isUriLike(filePath)) {
            return filePath;
        } else {
            return URI.file(filePath).toString();
        }
    }

    /**
     * Given a URI, convert that to a regular fs path
     */
    public uriToPath(uri: string) {
        //if this doesn't look like a URI, then assume it's already a path
        if (this.isUriLike(uri) === false) {
            return uri;
        }
        let parsedPath = URI.parse(uri).fsPath;

        //Uri annoyingly converts all drive letters to lower case...so this will bring back whatever case it came in as
        let match = /\/\/\/([a-z]:)/i.exec(uri);
        if (match) {
            let originalDriveCasing = match[1];
            parsedPath = originalDriveCasing + parsedPath.substring(2);
        }
        const normalizedPath = path.normalize(parsedPath);
        return normalizedPath;
    }


    /**
     * Get the outDir from options, taking into account cwd and absolute outFile paths
     */
    public getOutDir(options: FinalizedBsConfig) {
        options = this.normalizeConfig(options);
        let cwd = path.normalize(options.cwd ? options.cwd : process.cwd());
        if (path.isAbsolute(options.outFile)) {
            return path.dirname(options.outFile);
        } else {
            return path.normalize(path.join(cwd, path.dirname(options.outFile)));
        }
    }

    /**
     * Get paths to all files on disc that match this project's source list
     */
    public async getFilePaths(options: FinalizedBsConfig) {
        let rootDir = this.getRootDir(options);

        let files = await rokuDeploy.getFilePaths(options.files, rootDir);
        return files;
    }

    /**
     * Given a path to a brs file, compute the path to a theoretical d.bs file.
     * Only `.brs` files can have typedef path, so return undefined for everything else
     */
    public getTypedefPath(brsSrcPath: string) {
        const typedefPath = brsSrcPath
            .replace(/\.brs$/i, '.d.bs')
            .toLowerCase();

        if (typedefPath.endsWith('.d.bs')) {
            return typedefPath;
        } else {
            return undefined;
        }
    }

    /**
     * Determine whether this diagnostic should be supressed or not, based on brs comment-flags
     */
    public diagnosticIsSuppressed(diagnostic: BsDiagnostic) {
        const diagnosticCode = typeof diagnostic.code === 'string' ? diagnostic.code.toLowerCase() : diagnostic.code;
        //the "unknown diagnostic code" warning is always surfaced. Otherwise typo'd codes in directive comments could silence themselves.
        if (diagnosticCode === DiagnosticCodeMap.unknownDiagnosticCode) {
            return false;
        }
        for (let flag of diagnostic.file?.commentFlags ?? []) {
            if (!diagnostic.range || !this.rangeContains(flag.affectedRange, diagnostic.range.start)) {
                continue;
            }
            //if this flag explicitly re-enables the code, it's not suppressed here, keep looking
            const isEnabled = flag.enableCodes === null || (diagnosticCode !== undefined && flag.enableCodes?.includes(diagnosticCode));
            if (isEnabled) {
                continue;
            }
            //if this flag disables the code, it's suppressed
            const isDisabled = flag.codes === null || (diagnosticCode !== undefined && flag.codes?.includes(diagnosticCode));
            if (isDisabled) {
                return true;
            }
        }
    }

    /**
     * Walks up the chain to find the closest bsconfig.json file
     */
    public async findClosestConfigFile(currentPath: string): Promise<string | undefined> {
        //make the path absolute
        currentPath = path.resolve(
            path.normalize(
                currentPath
            )
        );

        let previousPath: string | undefined;
        //using ../ on the root of the drive results in the same file path, so that's how we know we reached the top
        while (previousPath !== currentPath) {
            previousPath = currentPath;

            let bsPath = path.join(currentPath, 'bsconfig.json');
            let brsPath = path.join(currentPath, 'brsconfig.json');
            if (await this.pathExists(bsPath)) {
                return bsPath;
            } else if (await this.pathExists(brsPath)) {
                return brsPath;
            } else {
                //walk upwards one directory
                currentPath = path.resolve(path.join(currentPath, '../'));
            }
        }
        //got to the root path, no config file exists
    }

    /**
     * Set a timeout for the specified milliseconds, and resolve the promise once the timeout is finished.
     * @param milliseconds the minimum number of milliseconds to sleep for
     */
    public sleep(milliseconds: number) {
        return new Promise((resolve) => {
            //if milliseconds is 0, don't actually timeout (improves unit test throughput)
            if (milliseconds === 0) {
                process.nextTick(resolve);
            } else {
                setTimeout(resolve, milliseconds);
            }
        });
    }

    /**
     * Given an array, map and then flatten
     * @param array the array to flatMap over
     * @param callback a function that is called for every array item
     */
    public flatMap<T, R>(array: T[], callback: (arg: T) => R[]): R[] {
        return Array.prototype.concat.apply([], array.map(callback));
    }

    /**
     * Determines if the position is greater than the range. This means
     * the position does not touch the range, and has a position greater than the end
     * of the range. A position that touches the last line/char of a range is considered greater
     * than the range, because the `range.end` is EXclusive
     */
    public positionIsGreaterThanRange(position: Position, range: Range) {

        //if the position is a higher line than the range
        if (position.line > range.end.line) {
            return true;
        } else if (position.line < range.end.line) {
            return false;
        }
        //they are on the same line

        //if the position's char is greater than or equal to the range's
        if (position.character >= range.end.character) {
            return true;
        } else {
            return false;
        }
    }

    /**
     * Get a location object back by extracting location information from other objects that contain location
     */
    public getRange(startObj: { range: Range }, endObj: { range: Range }): Range {
        if (!startObj?.range || !endObj?.range) {
            return undefined;
        }
        return util.createRangeFromPositions(startObj.range?.start, endObj.range?.end);
    }

    /**
     * If the two items both start on the same line
     */
    public sameStartLine(first: { range: Range }, second: { range: Range }) {
        if (first && second && (first.range !== undefined) && (second.range !== undefined) &&
            first.range.start.line === second.range.start.line
        ) {
            return true;
        } else {
            return false;
        }
    }

    /**
     * If the two items have lines that touch
     */
    public linesTouch(first: { range?: Range | undefined }, second: { range?: Range | undefined }) {
        if (first && second && (first.range !== undefined) && (second.range !== undefined) && (
            first.range.start.line === second.range.start.line ||
            first.range.start.line === second.range.end.line ||
            first.range.end.line === second.range.start.line ||
            first.range.end.line === second.range.end.line
        )) {
            return true;
        } else {
            return false;
        }
    }

    /**
     * Given text with (or without) dots separating text, get the rightmost word.
     * (i.e. given "A.B.C", returns "C". or "B" returns "B because there's no dot)
     */
    public getTextAfterFinalDot(name: string) {
        if (name) {
            let parts = name.split('.');
            if (parts.length > 0) {
                return parts[parts.length - 1];
            }
        }
    }

    /**
     * Find a script import that the current position touches, or undefined if not found
     */
    public getScriptImportAtPosition(scriptImports: FileReference[], position: Position): FileReference | undefined {
        let scriptImport = scriptImports.find((x) => {
            return x.filePathRange &&
                x.filePathRange.start.line === position.line &&
                //column between start and end
                position.character >= x.filePathRange.start.character &&
                position.character <= x.filePathRange.end.character;
        });
        return scriptImport;
    }

    /**
     * Given the class name text, return a namespace-prefixed name.
     * If the name already has a period in it, or the namespaceName was not provided, return the class name as is.
     * If the name does not have a period, and a namespaceName was provided, return the class name prepended by the namespace name.
     * If no namespace is provided, return the `className` unchanged.
     */
    public getFullyQualifiedClassName(className: string, namespaceName?: string) {
        if (className?.includes('.') === false && namespaceName) {
            return `${namespaceName}.${className}`;
        } else {
            return className;
        }
    }

    public splitIntoLines(string: string) {
        return string.split(/\r?\n/g);
    }

    public getTextForRange(string: string | string[], range: Range): string {
        let lines: string[];
        if (Array.isArray(string)) {
            lines = string;
        } else {
            lines = this.splitIntoLines(string);
        }

        const start = range.start;
        const end = range.end;

        let endCharacter = end.character;
        // If lines are the same we need to subtract out our new starting position to make it work correctly
        if (start.line === end.line) {
            endCharacter -= start.character;
        }

        let rangeLines = [lines[start.line].substring(start.character)];
        for (let i = start.line + 1; i <= end.line; i++) {
            rangeLines.push(lines[i]);
        }
        const lastLine = rangeLines.pop();
        if (lastLine !== undefined) {
            rangeLines.push(lastLine.substring(0, endCharacter));
        }
        return rangeLines.join('\n');
    }

    /**
     * Helper for creating `Location` objects. Prefer using this function because vscode-languageserver's `Location.create()` is significantly slower at scale
     */
    public createLocation(uri: string, range: Range): Location {
        return {
            uri: uri,
            range: range
        };
    }

    /**
     * Helper for creating `Range` objects. Prefer using this function because vscode-languageserver's `Range.create()` is significantly slower
     */
    public createRange(startLine: number, startCharacter: number, endLine: number, endCharacter: number): Range {
        return {
            start: {
                line: startLine,
                character: startCharacter
            },
            end: {
                line: endLine,
                character: endCharacter
            }
        };
    }

    /**
     * Create a `Range` from two `Position`s
     */
    public createRangeFromPositions(startPosition: Position, endPosition: Position): Range {
        return {
            start: {
                line: startPosition.line,
                character: startPosition.character
            },
            end: {
                line: endPosition.line,
                character: endPosition.character
            }
        };
    }

    /**
     * Clone a range
     */
    public cloneRange(range: Range) {
        if (range) {
            return this.createRange(range.start.line, range.start.character, range.end.line, range.end.character);
        } else {
            return range;
        }
    }

    /**
     * Clone every token
     */
    public cloneToken<T extends Token>(token: T) {
        if (token) {
            //keep this field order identical to `Lexer.addToken` so cloned tokens
            //share the same V8 hidden class as lexer-produced tokens
            const result = {
                kind: token.kind,
                text: token.text,
                isReserved: token.isReserved,
                range: this.cloneRange(token.range),
                leadingWhitespace: token.leadingWhitespace
            } as T;
            //handle those tokens that have charCode
            if ('charCode' in token) {
                (result as any).charCode = (token as any).charCode;
            }
            return result;
        } else {
            return token;
        }
    }

    /**
     * Given a list of ranges, create a range that starts with the first non-null lefthand range, and ends with the first non-null
     * righthand range. Returns undefined if none of the items have a range.
     */
    public createBoundingRange(...locatables: Array<{ range?: Range } | null | undefined>): Range | undefined {
        let leftmostRange: Range | undefined;
        let rightmostRange: Range | undefined;

        for (let i = 0; i < locatables.length; i++) {
            //set the leftmost non-null-range item
            const left = locatables[i];
            //the range might be a getter, so access it exactly once
            const leftRange = left?.range;
            if (!leftmostRange && leftRange) {
                leftmostRange = leftRange;
            }

            //set the rightmost non-null-range item
            const right = locatables[locatables.length - 1 - i];
            //the range might be a getter, so access it exactly once
            const rightRange = right?.range;
            if (!rightmostRange && rightRange) {
                rightmostRange = rightRange;
            }

            //if we have both sides, quit
            if (leftmostRange && rightmostRange) {
                break;
            }
        }
        if (leftmostRange) {
            //if we don't have a rightmost range, use the leftmost range for both the start and end
            return this.createRangeFromPositions(
                leftmostRange.start,
                rightmostRange ? rightmostRange.end : leftmostRange.end);
        } else {
            return undefined;
        }
    }

    /**
     * Create a `Position` object. Prefer this over `Position.create` for performance reasons
     */
    public createPosition(line: number, character: number) {
        return {
            line: line,
            character: character
        };
    }

    /**
     * Convert a list of tokens into a string, including their leading whitespace
     */
    public tokensToString(tokens: Token[]) {
        let result = '';
        //skip iterating the final token
        for (let token of tokens) {
            result += token.leadingWhitespace + token.text;
        }
        return result;
    }

    /**
     * Convert a token into a BscType
     */
    public tokenToBscType(token: Token, allowCustomType = true) {
        // eslint-disable-next-line @typescript-eslint/switch-exhaustiveness-check
        switch (token.kind) {
            case TokenKind.Boolean:
                return new BooleanType(token.text);
            case TokenKind.True:
            case TokenKind.False:
                return new BooleanType();
            case TokenKind.Double:
                return new DoubleType(token.text);
            case TokenKind.DoubleLiteral:
                return new DoubleType();
            case TokenKind.Dynamic:
                return new DynamicType(token.text);
            case TokenKind.Float:
                return new FloatType(token.text);
            case TokenKind.FloatLiteral:
                return new FloatType();
            case TokenKind.Function:
                //TODO should there be a more generic function type without a signature that's assignable to all other function types?
                return new FunctionType(new DynamicType(token.text));
            case TokenKind.Integer:
                return new IntegerType(token.text);
            case TokenKind.IntegerLiteral:
                return new IntegerType();
            case TokenKind.Invalid:
                return new InvalidType(token.text);
            case TokenKind.LongInteger:
                return new LongIntegerType(token.text);
            case TokenKind.LongIntegerLiteral:
                return new LongIntegerType();
            case TokenKind.Object:
                return new ObjectType(token.text);
            case TokenKind.String:
                return new StringType(token.text);
            case TokenKind.StringLiteral:
            case TokenKind.TemplateStringExpressionBegin:
            case TokenKind.TemplateStringExpressionEnd:
            case TokenKind.TemplateStringQuasi:
                return new StringType();
            case TokenKind.Void:
                return new VoidType(token.text);
            case TokenKind.Identifier:
                switch (token.text.toLowerCase()) {
                    case 'boolean':
                        return new BooleanType(token.text);
                    case 'double':
                        return new DoubleType(token.text);
                    case 'float':
                        return new FloatType(token.text);
                    case 'function':
                        return new FunctionType(new DynamicType(token.text));
                    case 'integer':
                        return new IntegerType(token.text);
                    case 'invalid':
                        return new InvalidType(token.text);
                    case 'longinteger':
                        return new LongIntegerType(token.text);
                    case 'object':
                        return new ObjectType(token.text);
                    case 'string':
                        return new StringType(token.text);
                    case 'void':
                        return new VoidType(token.text);
                }
                if (allowCustomType) {
                    return new CustomType(token.text);
                }
        }
    }

    /**
     * Get the extension for the given file path. Basically the part after the final dot, except for
     * `d.bs` which is treated as single extension
     */
    public getExtension(filePath: string) {
        filePath = filePath.toLowerCase();
        if (filePath.endsWith('.d.bs')) {
            return '.d.bs';
        } else {
            const idx = filePath.lastIndexOf('.');
            if (idx > -1) {
                return filePath.substring(idx);
            }
        }
    }

    /**
     * Load and return the list of plugins
     */
    public loadPlugins(cwd: string, pathOrModules: string[], onError?: (pathOrModule: string, err: Error) => void): Plugin[] {
        const logger = createLogger();
        return pathOrModules.reduce<Plugin[]>((acc, pathOrModule) => {
            if (typeof pathOrModule === 'string') {
                try {
                    const loaded = requireRelative(pathOrModule, cwd);
                    const theExport: Plugin | PluginFactory = loaded.default ? loaded.default : loaded;

                    let plugin: Plugin | undefined;

                    // legacy plugins returned a plugin object. If we find that, then add a warning
                    if (typeof theExport === 'object') {
                        logger.warn(`Plugin "${pathOrModule}" was loaded as a singleton. Please contact the plugin author to update to the factory pattern.\n`);
                        plugin = theExport;

                        // the official plugin format is a factory function that returns a new instance of a plugin.
                    } else if (typeof theExport === 'function') {
                        plugin = theExport({
                            version: this.getBrighterScriptVersion()
                        });
                    } else {
                        //this should never happen; somehow an invalid plugin has made it into here
                        throw new Error(`TILT: Encountered an invalid plugin: ${String(plugin)}`);
                    }

                    if (!plugin.name) {
                        plugin.name = pathOrModule;
                    }
                    acc.push(plugin);
                } catch (err: any) {
                    if (onError) {
                        onError(pathOrModule, err as Error);
                    } else {
                        throw err;
                    }
                }
            }
            return acc;
        }, []);
    }

    /**
     * Gathers expressions, variables, and unique names from an expression.
     * This is mostly used for the ternary expression
     */
    public getExpressionInfo(expression: Expression, file: BrsFile): ExpressionInfo {
        const expressions = [expression];
        const variableExpressions = [] as VariableExpression[];
        const uniqueVarNames = new Set<string>();

        function expressionWalker(expression: AstNode) {
            if (isExpression(expression)) {
                expressions.push(expression);
            }
            if (isVariableExpression(expression)) {
                variableExpressions.push(expression);
                uniqueVarNames.add(expression.name.text);
            }
        }

        // Collect all expressions. Most of these expressions are fairly small so this should be quick!
        // This should only be called during transpile time and only when we actually need it.
        expression?.walk(expressionWalker, {
            walkMode: WalkMode.visitExpressions
        });

        //handle the expression itself (for situations when expression is a VariableExpression)
        expressionWalker(expression);

        const scope = file.program.getFirstScopeForFile(file);
        let filteredVarNames = [...uniqueVarNames];
        if (scope) {
            filteredVarNames = filteredVarNames.filter((varName: string) => {
                const varNameLower = varName.toLowerCase();
                // TODO: include namespaces in this filter
                return !scope.getEnumMap().has(varNameLower) &&
                    !scope.getConstMap().has(varNameLower);
            });
        }

        return { expressions: expressions, varExpressions: variableExpressions, uniqueVarNames: filteredVarNames };
    }


    /**
     * Create a SourceNode that maps every line to itself. Useful for creating maps for files
     * that haven't changed at all, but we still need the map
     */
    public simpleMap(source: string, src: string) {
        //create a source map from the original source code
        let chunks = [] as (SourceNode | string)[];
        let lines = src.split(/\r?\n/g);
        for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
            let line = lines[lineIndex];
            if (lineIndex > 0) {
                chunks.push('\n');
            }
            //skip wrapping empty lines in a SourceNode, since they'd have empty children
            if (line.length > 0) {
                chunks.push(new SourceNode(lineIndex + 1, 0, source, line));
            }
        }
        return new SourceNode(null, null, source, chunks);
    }

    /**
     * Creates a new SGAttribute object, but keeps the existing Range references (since those shouldn't ever get changed directly)
     */
    public cloneSGAttribute(attr: SGAttribute, value: string) {
        return {
            key: {
                text: attr.key.text,
                range: attr.range
            },
            value: {
                text: value,
                range: attr.value.range
            },
            range: attr.range
        } as SGAttribute;
    }

    private isWindows = process.platform === 'win32';
    private standardizePathCache = new Map<string, string>();

    /**
     * Converts a path into a standardized format (drive letter to lower, remove extra slashes, use single slash type, resolve relative parts, etc...)
     */
    public standardizePath(thePath: string): string {
        //if we have the value in cache already, return it
        if (this.standardizePathCache.has(thePath)) {
            return this.standardizePathCache.get(thePath);
        }
        const originalPath = thePath;

        if (typeof thePath !== 'string') {
            return thePath;
        }

        //windows path.normalize will convert all slashes to backslashes and remove duplicates
        if (this.isWindows) {
            thePath = path.win32.normalize(thePath);
        } else {
            //replace all windows or consecutive slashes with path.sep
            thePath = thePath.replace(/[\/\\]+/g, '/');

            // only use path.normalize if dots are present since it's expensive
            if (thePath.includes('./')) {
                thePath = path.posix.normalize(thePath);
            }
        }

        // Lowercase drive letter on Windows-like paths (e.g., "C:/...")
        if (thePath.charCodeAt(1) === 58 /* : */) {
            // eslint-disable-next-line no-var
            var firstChar = thePath.charCodeAt(0);
            if (firstChar >= 65 && firstChar <= 90) {
                thePath = String.fromCharCode(firstChar + 32) + thePath.slice(1);
            }
        }
        this.standardizePathCache.set(originalPath, thePath);
        return thePath;
    }

    /**
     * Copy the version of bslib from local node_modules to the staging folder
     */
    public async copyBslibToStaging(stagingDir: string, bslibDestinationDir = 'source') {
        //copy bslib to the output directory
        await fsExtra.ensureDir(standardizePath(`${stagingDir}/${bslibDestinationDir}`));
        // eslint-disable-next-line
        const bslib = require('@rokucommunity/bslib');
        let source = bslib.source as string;

        //apply the `bslib_` prefix to the functions
        let match: RegExpExecArray | null;
        const positions = [] as number[];
        const regexp = /^(\s*(?:function|sub)\s+)([a-z0-9_]+)/mg;
        // eslint-disable-next-line no-cond-assign
        while (match = regexp.exec(source)) {
            positions.push(match.index + match[1].length);
        }

        for (let i = positions.length - 1; i >= 0; i--) {
            const position = positions[i];
            source = source.slice(0, position) + 'bslib_' + source.slice(position);
        }
        await fsExtra.writeFile(`${stagingDir}/${bslibDestinationDir}/bslib.brs`, source);
    }

    /**
     * Given a Diagnostic or BsDiagnostic, return a deep clone of the diagnostic.
     * @param diagnostic the diagnostic to clone
     * @param relatedInformationFallbackLocation a default location to use for all `relatedInformation` entries that are missing a location
     */
    public toDiagnostic(diagnostic: Diagnostic | BsDiagnostic, relatedInformationFallbackLocation: string): Diagnostic {
        return {
            severity: diagnostic.severity,
            range: diagnostic.range,
            message: diagnostic.message,
            relatedInformation: diagnostic.relatedInformation?.map(x => {

                //clone related information just in case a plugin added circular ref info here
                const clone = { ...x };
                if (!clone.location) {
                    // use the fallback location if available
                    if (relatedInformationFallbackLocation) {
                        clone.location = util.createLocation(relatedInformationFallbackLocation, diagnostic.range);
                    } else {
                        //remove this related information so it doesn't bring crash the language server
                        return undefined;
                    }
                }
                return clone;
                //filter out null relatedInformation items
            }).filter((x): x is DiagnosticRelatedInformation => Boolean(x)),
            code: diagnostic.code,
            source: diagnostic.source ?? 'brs'
        };
    }

    /**
     * Get the first locatable item found at the specified position
     * @param locatables an array of items that have a `range` property
     * @param position the position that the locatable must contain
     */
    public getFirstLocatableAt(locatables: Locatable[], position: Position) {
        for (let token of locatables) {
            if (util.rangeContains(token.range, position)) {
                return token;
            }
        }
    }

    /**
     * Sort an array of objects that have a Range
     */
    public sortByRange<T extends Locatable>(locatables: T[]) {
        //sort the tokens by range
        return locatables?.sort((a, b) => {
            //start line
            if (a.range.start.line < b.range.start.line) {
                return -1;
            }
            if (a.range.start.line > b.range.start.line) {
                return 1;
            }
            //start char
            if (a.range.start.character < b.range.start.character) {
                return -1;
            }
            if (a.range.start.character > b.range.start.character) {
                return 1;
            }
            //end line
            if (a.range.end.line < b.range.end.line) {
                return -1;
            }
            if (a.range.end.line > b.range.end.line) {
                return 1;
            }
            //end char
            if (a.range.end.character < b.range.end.character) {
                return -1;
            } else if (a.range.end.character > b.range.end.character) {
                return 1;
            }
            return 0;
        });
    }

    /**
     * Split the given text and return ranges for each chunk.
     * Only works for single-line strings
     */
    public splitGetRange(separator: string, text: string, range: Range) {
        const chunks = text.split(separator);
        const result = [] as Array<{ text: string; range: Range }>;
        let offset = 0;
        for (let chunk of chunks) {
            //only keep nonzero chunks
            if (chunk.length > 0) {
                result.push({
                    text: chunk,
                    range: this.createRange(
                        range.start.line,
                        range.start.character + offset,
                        range.end.line,
                        range.start.character + offset + chunk.length
                    )
                });
            }
            offset += chunk.length + separator.length;
        }
        return result;
    }

    /**
     * Wrap the given code in a markdown code fence (with the language)
     */
    public mdFence(code: string, language = '') {
        return '```' + language + '\n' + code + '\n```';
    }

    /**
     * Gets each part of the dotted get.
     * @param node any ast expression
     * @returns an array of the parts of the dotted get. If not fully a dotted get, then returns undefined
     */
    public getAllDottedGetParts(node: Expression | Statement): Identifier[] | undefined {
        const parts: Identifier[] = [];
        let nextPart: AstNode | undefined = node;
        while (nextPart) {
            if (isAssignmentStatement(node)) {
                return [node.name];
            } else if (isDottedGetExpression(nextPart)) {
                parts.push(nextPart?.name);
                nextPart = nextPart.obj;
            } else if (isNamespacedVariableNameExpression(nextPart)) {
                nextPart = nextPart.expression;
            } else if (isVariableExpression(nextPart)) {
                parts.push(nextPart?.name);
                break;
            } else if (isFunctionParameterExpression(nextPart)) {
                return [nextPart.name];
            } else {
                //we found a non-DottedGet expression, so return because this whole operation is invalid.
                return undefined;
            }
        }
        return parts.reverse();
    }

    /**
     * Break an expression into each part.
     */
    public splitExpression(expression: Expression) {
        const parts: Expression[] = [expression];
        let nextPart = expression;
        while (nextPart) {
            if (isDottedGetExpression(nextPart) || isIndexedGetExpression(nextPart) || isXmlAttributeGetExpression(nextPart)) {
                nextPart = nextPart.obj;

            } else if (isCallExpression(nextPart) || isCallfuncExpression(nextPart)) {
                nextPart = nextPart.callee;

            } else if (isNamespacedVariableNameExpression(nextPart)) {
                nextPart = nextPart.expression;
            } else {
                break;
            }
            parts.unshift(nextPart);
        }
        return parts;
    }

    /**
     * Break an expression into each part, and return any VariableExpression or DottedGet expresisons from left-to-right.
     */
    public getDottedGetPath(expression: Expression): [VariableExpression, ...DottedGetExpression[]] {
        let parts: Expression[] = [];
        let nextPart = expression;
        while (nextPart) {
            if (isDottedGetExpression(nextPart)) {
                parts.unshift(nextPart);
                nextPart = nextPart.obj;

            } else if (isIndexedGetExpression(nextPart) || isXmlAttributeGetExpression(nextPart)) {
                nextPart = nextPart.obj;
                parts = [];

            } else if (isCallExpression(nextPart) || isCallfuncExpression(nextPart)) {
                nextPart = nextPart.callee;
                parts = [];

            } else if (isNewExpression(nextPart)) {
                nextPart = nextPart.call.callee;
                parts = [];

            } else if (isNamespacedVariableNameExpression(nextPart)) {
                nextPart = nextPart.expression;

            } else if (isVariableExpression(nextPart)) {
                parts.unshift(nextPart);
                break;
            } else {
                parts = [];
                break;
            }
        }
        return parts as any;
    }

    /**
     * Returns an integer if valid, or undefined. Eliminates checking for NaN
     */
    public parseInt(value: any) {
        const result = parseInt(value as string);
        if (!isNaN(result)) {
            return result;
        } else {
            return undefined;
        }
    }

    /**
     * Converts a range to a string in the format 1:2-3:4
     */
    public rangeToString(range: Range) {
        return `${range?.start?.line}:${range?.start?.character}-${range?.end?.line}:${range?.end?.character}`;
    }

    public validateTooDeepFile(file: (BrsFile | XmlFile)) {
        //find any files nested too deep
        let pkgPath: string = file.pkgPath ?? (file.pkgPath as any).toString();
        let rootFolder = pkgPath.replace(/^pkg:/, '').split(/[\\\/]/)[0].toLowerCase();

        if (isBrsFile(file) && rootFolder !== 'source') {
            return;
        }

        if (isXmlFile(file) && rootFolder !== 'components') {
            return;
        }

        let fileDepth = this.getParentDirectoryCount(pkgPath);
        if (fileDepth >= 8) {
            file.addDiagnostics([{
                ...DiagnosticMessages.detectedTooDeepFileSource(fileDepth),
                file: file,
                range: this.createRange(0, 0, 0, Number.MAX_VALUE)
            }]);
        }
    }

    /**
     * Execute dispose for a series of disposable items
     * @param disposables a list of functions or disposables
     */
    public applyDispose(disposables: DisposableLike[]) {
        for (const disposable of disposables ?? []) {
            if (typeof disposable === 'function') {
                disposable();
            } else {
                disposable?.dispose?.();
            }
        }
    }

    /**
     * Race a series of promises, and return the first one that resolves AND matches the matcher function.
     * If all of the promises reject, then this will emit an AggregatreError with all of the errors.
     * If at least one promise resolves, then this will log all of the errors to the console
     * If at least one promise resolves but none of them match the matcher, then this will return undefined.
     * @param promises all of the promises to race
     * @param matcher a function that should return true if this value should be kept. Returning any value other than true means `false`
     * @returns the first resolved value that matches the matcher, or undefined if none of them match
     */
    public async promiseRaceMatch<T>(promises: MaybePromise<T>[], matcher: (value: T) => boolean) {
        const workingPromises = [
            ...promises
        ];

        const results: Array<{ value: T; index: number } | { error: Error; index: number }> = [];
        let returnValue: T;

        while (workingPromises.length > 0) {
            //race the promises. If any of them resolve, evaluate it against the matcher. If that passes, return the value. otherwise, eliminate this promise and try again
            const result = await Promise.race(
                workingPromises.map((promise, i) => {
                    return Promise.resolve(promise)
                        .then(value => ({ value: value, index: i }))
                        .catch(error => ({ error: error, index: i }));
                })
            );
            results.push(result);
            //if we got a value and it matches the matcher, return it
            if ('value' in result && matcher?.(result.value) === true) {
                returnValue = result.value;
                break;
            }

            //remove this non-matched (or errored) promise from the list and try again
            workingPromises.splice(result.index, 1);
        }

        const errors = (results as Array<{ error: Error }>)
            .filter(x => 'error' in x)
            .map(x => x.error);

        //if all of them crashed, then reject
        if (promises.length > 0 && errors.length === promises.length) {
            throw new AggregateError(errors, 'All requests failed. First error message: ' + errors[0].message);
        } else {
            //log all of the errors
            for (const error of errors) {
                console.error(error);
            }
        }

        //return the matched value, or undefined if there wasn't one
        return returnValue;
    }

    /**
     * Append every item to the end of `target`, and return `target`.
     * Use this instead of `target.push(...items)` when `items` could be very large: spreading passes each item
     * as its own function argument, which throws "Maximum call stack size exceeded" somewhere past ~100k items.
     */
    public pushAll<T>(target: T[], items: Iterable<T>): T[] {
        for (const item of items) {
            target.push(item);
        }
        return target;
    }

    /**
     * Wraps SourceNode's constructor to be compatible with the TranspileResult type
     */
    public sourceNodeFromTranspileResult(
        line: number | null,
        column: number | null,
        source: string | null,
        chunks?: string | SourceNode | TranspileResult,
        name?: string
    ): SourceNode {
        // we can use a typecast rather than actually transforming the data because SourceNode
        // accepts a more permissive type than its typedef states
        return new SourceNode(line, column, source, chunks as string | SourceNode | (string | SourceNode)[], name);
    }

    /**
     * Strip a trailing `sourceMappingURL` comment (and the newline preceding it) from the end of a
     * transpile result, so that appending a freshly-generated one doesn't produce a duplicate. A file
     * can already carry a comment from a previous build, which is either preserved verbatim (for
     * files that don't need transpiling) or re-emitted as a comment by the AST transpile.
     *
     * Handles both BrightScript-style (`'//# sourceMappingURL=...`) and XML-style
     * (`<!--//# sourceMappingURL=... -->`) comments. Leaves the node untouched when no trailing
     * sourceMappingURL comment is present.
     */
    public stripTrailingSourceMappingURLComment(node: SourceNode): SourceNode {
        //`\S+` cannot backtrack across whitespace, so this stays linear-time on adversarial input
        const pattern = /(?:\r?\n)?[ \t]*(?:'\/\/# sourceMappingURL=\S+|<!--[ \t]*\/\/# sourceMappingURL=\S+[ \t]*-->)\s*$/;
        const match = pattern.exec(node.toString());
        if (match) {
            //trim the exact matched length off the right edge, since the match may span multiple sibling leaves
            this.trimSourceNodeRight(node, match[0].length);
        }
        return node;
    }

    /**
     * Trim `charCount` characters off the right edge of a SourceNode tree, walking children right to left.
     * Collects the edits in a first pass and only applies them if the full `charCount` was accounted for,
     * so a tree containing an unrecognized child (e.g. a SourceNode from a different installed copy of
     * `source-map`) is left completely untouched instead of partially trimmed.
     * Returns true if the full `charCount` was trimmed, false if the walk bailed out or ran out of content.
     */
    private trimSourceNodeRight(node: SourceNode, charCount: number): boolean {
        const trimEdits: TrimEdit[] = [];
        const trimState: TrimState = { remainingCharCount: charCount, bailedOut: false };
        this.collectSourceNodeTrimEdits(node, trimState, trimEdits);
        if (trimState.bailedOut || trimState.remainingCharCount > 0) {
            return false;
        }
        for (const trimEdit of trimEdits) {
            trimEdit.children[trimEdit.childIndex] = trimEdit.replacement;
        }
        return true;
    }

    /**
     * Walk a SourceNode tree right to left, recording planned leaf edits into `trimEdits` without mutating
     * anything, until `trimState.remainingCharCount` reaches zero or an unrecognized child is encountered
     */
    private collectSourceNodeTrimEdits(node: SourceNode, trimState: TrimState, trimEdits: TrimEdit[]): void {
        const children = node.children as unknown as Array<SourceNode | string>;
        for (let childIndex = children.length - 1; childIndex >= 0 && trimState.remainingCharCount > 0 && !trimState.bailedOut; childIndex--) {
            const child = children[childIndex];
            if (typeof child === 'string') {
                if (child.length <= trimState.remainingCharCount) {
                    trimState.remainingCharCount -= child.length;
                    trimEdits.push({ children: children, childIndex: childIndex, replacement: '' });
                } else {
                    trimEdits.push({ children: children, childIndex: childIndex, replacement: child.slice(0, child.length - trimState.remainingCharCount) });
                    trimState.remainingCharCount = 0;
                }
            } else if (this.isSourceNodeLike(child)) {
                this.collectSourceNodeTrimEdits(child, trimState, trimEdits);
            } else {
                //unrecognized child shape (not a string, not a SourceNode from any installed copy of `source-map`); stop rather than skip past it
                trimState.bailedOut = true;
            }
        }
    }

    /**
     * Duck-check for a SourceNode, matching the same marker property `source-map` itself uses in `SourceNode.prototype.add()`,
     * so this also recognizes SourceNodes produced by a different installed copy of the `source-map` package
     */
    private isSourceNodeLike(value: string | SourceNode): value is SourceNode {
        return !!value && typeof value === 'object' && (value as any).$$$isSourceNode$$$ === true && Array.isArray((value as any).children);
    }

    /**
     * Parse the `sourceMappingURL` comment from file contents and resolve it to a RawSourceMap.
     * Handles inline base64 data URIs, absolute paths, relative paths (resolved against srcPath's
     * directory), and falls back to a co-located `<srcPath>.map` file.
     * Supports both BrightScript-style comments (`'//# sourceMappingURL=...`) and XML-style
     * comments (`<!--//# sourceMappingURL=... -->`).
     * Returns undefined if no map can be found.
     */
    public async resolveInputSourceMap(fileContents: string, srcPath: string): Promise<RawSourceMap | undefined> {
        // Match sourceMappingURL - [^\s]+ stops at whitespace (safe, no backtracking risk).
        // Strip any trailing XML comment close (either --> or --!>) that may have been captured
        // when the URL is not followed by a space in an XML comment like <!--//# ...=url-->.
        const match = /['"]?\/\/# sourceMappingURL=([^\s]+)/m.exec(fileContents);
        if (match) {
            const url = match[1].replace(/--!?>$/, '').trim();
            if (url.startsWith('data:')) {
                // inline base64: data:application/json;base64,<b64>
                const b64Match = /base64,([A-Za-z0-9+/=]+)$/.exec(url);
                if (b64Match) {
                    return JSON.parse(Buffer.from(b64Match[1], 'base64').toString('utf8')) as RawSourceMap;
                }
            } else {
                const mapPath = path.isAbsolute(url) ? url : path.resolve(path.dirname(srcPath), url);
                if (await fsExtra.pathExists(mapPath)) {
                    return JSON.parse(await fsExtra.readFile(mapPath, 'utf8')) as RawSourceMap;
                }
            }
        }

        // no usable sourceMappingURL; try co-located <srcPath>.map
        const colocated = `${srcPath}.map`;
        if (await fsExtra.pathExists(colocated)) {
            return JSON.parse(await fsExtra.readFile(colocated, 'utf8')) as RawSourceMap;
        }
        return undefined;
    }

    /**
     * Apply an input sourcemap to a generated SourceMapGenerator, chaining mappings so the
     * output traces back through the input map to the original source.
     */
    public async applySourceMap(generator: SourceMapGenerator, inputMap: RawSourceMap, sourceFile: string) {
        await SourceMapConsumer.with(inputMap, null, (consumer) => {
            generator.applySourceMap(consumer, sourceFile);
        });
    }

    public isBuiltInType(typeName: string) {
        const typeNameLower = typeName.toLowerCase();
        if (typeNameLower.startsWith('rosgnode')) {
            // NOTE: this is unsafe and only used to avoid validation errors in backported v1 type syntax
            return true;
        }
        return components[typeNameLower] || interfaces[typeNameLower] || events[typeNameLower];
    }

    /**
     * Get a short name that can be used to reference the project in logs. (typically something like `prj1`, `prj8`, etc...)
     */
    public getProjectLogName(config: { projectNumber: number }) {
        //if we have a project number, use it
        if (config?.projectNumber !== undefined) {
            return `prj${config.projectNumber}`;
        }
        //just return empty string so log functions don't crash with undefined project numbers
        return '';
    }
}

/**
 * A tagged template literal function for standardizing the path. This has to be defined as standalone function since it's a tagged template literal function,
 * we can't use `object.tag` syntax.
 */
export function standardizePath(stringParts: TemplateStringsArray | string, ...expressions: any[]) {
    let result: string[] = [];
    for (let i = 0; i < stringParts?.length; i++) {
        result.push(stringParts[i], expressions[i] as string);
    }
    return util.standardizePath(
        result.join('')
    );
}

export let util = new Util();
export default util;

/**
 * A single planned string replacement for one entry in a SourceNode's `children` array, produced by
 * `collectSourceNodeTrimEdits` and only applied once the full trim amount has been accounted for
 */
interface TrimEdit {
    children: Array<SourceNode | string>;
    childIndex: number;
    replacement: string;
}

/**
 * Mutable state threaded through `collectSourceNodeTrimEdits` while walking a SourceNode tree right to left
 */
interface TrimState {
    remainingCharCount: number;
    bailedOut: boolean;
}
