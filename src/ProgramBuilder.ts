import * as debounce from 'debounce-promise';
import * as path from 'path';
import { rokuDeploy } from 'roku-deploy';
import type { BsConfig, FinalizedBsConfig, ResolvedFilesArrayEntry } from './BsConfig';
import type { BsDiagnostic, FileResolver } from './interfaces';
import { Program } from './Program';
import { standardizePath as s, util } from './util';
import { Watcher } from './Watcher';
import { DiagnosticSeverity } from 'vscode-languageserver';
import type { Logger } from './logging';
import { LogLevel, createLogger } from './logging';
import PluginInterface from './PluginInterface';
import * as diagnosticUtils from './diagnosticUtils';
import * as fsExtra from 'fs-extra';
import * as requireRelative from 'require-relative';
import { Throttler } from './Throttler';
import type { BrsFile } from './files/BrsFile';
import { DiagnosticManager } from './DiagnosticManager';

/**
 * A runner class that handles
 */
export class ProgramBuilder {

    public constructor(
        options?: {
            logger?: Logger;
        }
    ) {
        this.logger = options?.logger ?? createLogger();
        this.plugins = new PluginInterface([], { logger: this.logger });

        //add the default file resolver (used to load source file contents).
        this.addFileResolver((filePath) => {
            return fsExtra.readFile(filePath);
        });
    }
    /**
     * Determines whether the console should be cleared after a run (true for cli, false for languageserver)
     */
    public allowConsoleClearing = true;

    public options: FinalizedBsConfig = util.normalizeConfig({});
    private isRunning = false;
    private watcher: Watcher | undefined;
    public program: Program | undefined;
    public logger: Logger;
    public plugins: PluginInterface;
    private fileResolvers = [] as FileResolver[];

    /**
     * Add file resolvers that will be able to provide file contents before loading from the file system
     * @param fileResolvers a list of file resolvers
     */
    public addFileResolver(...fileResolvers: FileResolver[]) {
        this.fileResolvers.push(...fileResolvers);
    }

    /**
     * Get the contents of the specified file as a string.
     * This walks backwards through the file resolvers until we get a value.
     * This allow the language server to provide file contents directly from memory.
     */
    public async getFileContents(srcPath: string) {
        srcPath = s`${srcPath}`;
        let reversedResolvers = [...this.fileResolvers].reverse();
        for (let fileResolver of reversedResolvers) {
            let result = await fileResolver(srcPath);
            if (typeof result === 'string' || Buffer.isBuffer(result)) {
                return result;
            }
        }
        throw new Error(`Could not load file "${srcPath}"`);
    }

    public diagnostics = new DiagnosticManager();

    public addDiagnostic(srcPath: string, diagnostic: Partial<BsDiagnostic>) {
        if (!this.program) {
            throw new Error('Cannot call `ProgramBuilder.addDiagnostic` before `ProgramBuilder.run()`');
        }
        if (!diagnostic.location) {
            diagnostic.location = {
                uri: util.pathToUri(srcPath),
                range: util.createRange(0, 0, 0, 0)
            };
        } else {
            diagnostic.location.uri = util.pathToUri(srcPath);
        }
        //this legacy api accepts a loosely-shaped diagnostic; the cast is deliberate
        //eslint-disable-next-line @typescript-eslint/no-unsafe-argument
        this.diagnostics.register(<any>diagnostic, { tags: ['ProgramBuilder'] });
    }

    public getDiagnostics(): BsDiagnostic[] {
        return this.diagnostics.getDiagnostics();
    }

    /**
     * Load the project and all the files, but don't run the validation, transpile, or watch cycles
     */
    public async load(options: BsConfig) {
        try {
            this.options = util.normalizeAndResolveConfig(options);
            if (this.options?.logLevel !== undefined) {
                this.logger.logLevel = this.options?.logLevel;
            }

            //surface warnings for any deprecated bsconfig options that were used to build `this.options`
            const deprecationDiagnostics = (this.options as any)._deprecationDiagnostics as BsDiagnostic[];
            if (deprecationDiagnostics?.length > 0) {
                this.diagnostics.register(deprecationDiagnostics);
            }
            delete (this.options as any)._deprecationDiagnostics;

            if (this.options.noProject) {
                this.logger.log(`'noProject' flag is set so bsconfig.json loading is disabled'`);
            } else if (this.options.project) {
                this.logger.log(`Using config file: "${this.options.project}"`);
            } else {
                this.logger.log(`No bsconfig.json file found, using default options`);
            }
            this.loadRequires();
            this.loadPlugins();
        } catch (e: any) {
            //For now, just use a default options object so we have a functioning program
            this.options = util.normalizeConfig({
                showDiagnosticsInConsole: options?.showDiagnosticsInConsole
            });

            if (e?.location && e.message && e.code) {
                let err = e as BsDiagnostic;
                this.diagnostics.register(err);
            } else {
                //if this is not a diagnostic, something else is wrong...
                throw e;
            }

            this.printDiagnostics();
        }
        this.logger.logLevel = this.options.logLevel;

        this.createProgram();

        //parse every file in the entire project
        await this.loadFiles();
    }

    public async run(options: BsConfig) {
        if (options?.logLevel) {
            this.logger.logLevel = options.logLevel;
        }

        if (this.isRunning) {
            throw new Error('Server is already running');
        }
        this.isRunning = true;

        await this.load(options);

        if (this.options.watch) {
            this.logger.log('Starting compilation in watch mode...');
            await this.runOnce({
                validate: options?.validate,
                noEmit: options?.noEmit
            });
            this.enableWatchMode();
        } else {
            await this.runOnce({
                validate: options?.validate,
                noEmit: options?.noEmit
            });
        }
    }

    protected createProgram() {
        this.program = new Program(this.options, this.logger, this.plugins, this.diagnostics);
        this.plugins.emit('provideProgram', {
            builder: this,
            program: this.program
        });

        this.plugins.emit('afterProvideProgram', {
            builder: this,
            program: this.program
        });

        return this.program;
    }

    protected loadPlugins() {
        const cwd = this.options.cwd ?? process.cwd();
        const pluginEntries = util.loadPlugins(
            cwd,
            this.options.plugins ?? [],
            (pathOrModule, err) => this.logger.error(`Error when loading plugin '${pathOrModule}':`, err)
        );
        this.logger.log(`Loading ${this.options.plugins?.length ?? 0} plugins for cwd "${cwd}"`, this.options.plugins);

        //resolve per-plugin CLI overrides to specific plugin entries (throws on ambiguity / no-match)
        const overrideAssignments = this.resolvePluginOverrideAssignments(pluginEntries, this.options.pluginOverrides ?? {});

        for (let i = 0; i < pluginEntries.length; i++) {
            const pluginEntry = pluginEntries[i];
            this.plugins.add(pluginEntry.plugin);
            if (pluginEntry.plugin.setConfiguration) {
                let config: Record<string, any> = pluginEntry.config ?? {};
                const override = overrideAssignments[i];
                if (override) {
                    if (override.replace !== undefined) {
                        //fully replace the bsconfig config; resolvePluginConfig loads JSONC if it's a string path
                        config = util.resolvePluginConfig(override.replace, cwd);
                    }
                    if (override.merge) {
                        config = util.deepMerge(config, override.merge);
                    }
                }
                pluginEntry.plugin.setConfiguration({
                    builder: this,
                    config: config
                });
            }
        }

        this.plugins.emit('beforeProvideProgram', {
            builder: this
        });
    }

    /**
     * Match each CLI override identifier to exactly one loaded plugin, using the precedence:
     * 1. bsconfig user-supplied `name` (from a {@link PluginDefinition})
     * 2. plugin factory-supplied `name`
     * 3. bsconfig `src` (the path or module name as the user typed it in bsconfig)
     *
     * Throws if any identifier matches no plugin, or if multiple plugins match at the chosen precedence level.
     */
    private resolvePluginOverrideAssignments(
        pluginEntries: Array<{ plugin: { name: string }; entry: string | { src: string; name?: string } }>,
        overrides: Record<string, { replace?: string | Record<string, any>; merge?: Record<string, any> }>
    ): Array<{ replace?: string | Record<string, any>; merge?: Record<string, any> } | undefined> {
        const result: Array<{ replace?: string | Record<string, any>; merge?: Record<string, any> } | undefined> = new Array(pluginEntries.length);
        for (const id of Object.keys(overrides)) {
            const matches = this.findPluginIndexesForOverrideId(pluginEntries, id);
            if (matches.length === 0) {
                throw new Error(`CLI override --plugin.${id} did not match any loaded plugin. Loaded plugins: ${this.describeLoadedPlugins(pluginEntries)}`);
            }
            if (matches.length > 1) {
                const details = matches.map(i => this.describePluginIdentity(pluginEntries[i])).join(', ');
                throw new Error(`CLI override --plugin.${id} is ambiguous: it matches multiple loaded plugins (${details}). Set a unique \`name\` on each entry in bsconfig.json to disambiguate.`);
            }
            result[matches[0]] = overrides[id];
        }
        return result;
    }

    private findPluginIndexesForOverrideId(
        pluginEntries: Array<{ plugin: { name: string }; entry: string | { src: string; name?: string } }>,
        id: string
    ): number[] {
        //pass 1: bsconfig user-supplied name wins outright over factory/src matches
        const userNameMatches: number[] = [];
        for (let i = 0; i < pluginEntries.length; i++) {
            const entry = pluginEntries[i].entry;
            if (typeof entry === 'object' && entry?.name === id) {
                userNameMatches.push(i);
            }
        }
        if (userNameMatches.length > 0) {
            return userNameMatches;
        }
        //pass 2: factory-supplied plugin name (only for plugins WITHOUT a user-supplied bsconfig name)
        const factoryNameMatches: number[] = [];
        for (let i = 0; i < pluginEntries.length; i++) {
            const entry = pluginEntries[i].entry;
            if (typeof entry === 'object' && entry?.name) {
                //user gave this plugin an explicit name, so factory-name targeting doesn't reach it
                continue;
            }
            if (pluginEntries[i].plugin.name === id) {
                factoryNameMatches.push(i);
            }
        }
        if (factoryNameMatches.length > 0) {
            return factoryNameMatches;
        }
        //pass 3: bsconfig src
        const srcMatches: number[] = [];
        for (let i = 0; i < pluginEntries.length; i++) {
            const entry = pluginEntries[i].entry;
            const src = typeof entry === 'string' ? entry : entry?.src;
            if (src === id) {
                srcMatches.push(i);
            }
        }
        return srcMatches;
    }

    private describePluginIdentity(pluginEntry: { plugin: { name: string }; entry: string | { src: string; name?: string } }): string {
        const entry = pluginEntry.entry;
        const src = typeof entry === 'string' ? entry : entry?.src;
        const userName = typeof entry === 'object' ? entry?.name : undefined;
        const parts: string[] = [`src=${src}`];
        if (userName) {
            parts.push(`name=${userName}`);
        }
        parts.push(`factoryName=${pluginEntry.plugin.name}`);
        return `{${parts.join(', ')}}`;
    }

    private describeLoadedPlugins(pluginEntries: Array<{ plugin: { name: string }; entry: string | { src: string; name?: string } }>): string {
        if (pluginEntries.length === 0) {
            return '(none)';
        }
        return pluginEntries.map(e => this.describePluginIdentity(e)).join(', ');
    }

    /**
     * `require()` every options.require path
     */
    protected loadRequires() {
        for (const dep of this.options.require ?? []) {
            requireRelative(dep, this.options.cwd);
        }
    }

    private clearConsole() {
        if (this.allowConsoleClearing) {
            util.clearConsole();
        }
    }

    /**
     * A handle for the watch mode interval that keeps the process alive.
     * We need this so we can clear it if the builder is disposed
     */
    private watchInterval: NodeJS.Timer | undefined;

    public enableWatchMode() {
        this.watcher = new Watcher(this.options);
        if (this.watchInterval) {
            clearInterval(this.watchInterval);
        }
        //keep the process alive indefinitely by setting an interval that runs once every 12 days
        this.watchInterval = setInterval(() => { }, 1073741824);

        //clear the console
        this.clearConsole();

        let fileObjects = rokuDeploy.normalizeFilesArray(this.options.files ? this.options.files : []);

        //add each set of files to the file watcher
        for (let fileObject of fileObjects) {
            let src = typeof fileObject === 'string' ? fileObject : fileObject.src;
            this.watcher.watch(src);
        }

        this.logger.log('Watching for file changes...');

        let debouncedRunOnce = debounce(async () => {
            this.logger.log('File change detected. Starting incremental compilation...');
            await this.runOnce();
            this.logger.log(`Watching for file changes.`);
        }, 50);

        //on any file watcher event
        this.watcher.on('all', async (event: string, thePath: string) => { //eslint-disable-line @typescript-eslint/no-misused-promises
            if (!this.program) {
                throw new Error('Internal invariant exception: somehow file watcher ran before `ProgramBuilder.run()`');
            }
            thePath = s`${path.resolve(this.rootDir, thePath)}`;
            if (event === 'add' || event === 'change') {
                const fileObj = {
                    src: thePath,
                    dest: rokuDeploy.getDestPath(
                        thePath,
                        this.program.options.files,
                        //some shells will toTowerCase the drive letter, so do it to rootDir for consistency
                        util.driveLetterToLower(this.rootDir)
                    )
                };
                this.program.setFile(
                    fileObj,
                    await this.getFileContents(fileObj.src)
                );
            } else if (event === 'unlink') {
                this.program.removeFile(thePath);
            }
            //wait for change events to settle, and then execute `run`
            await debouncedRunOnce();
        });
    }

    /**
     * The rootDir for this program.
     */
    public get rootDir() {
        if (!this.program) {
            throw new Error('Cannot access `ProgramBuilder.rootDir` until after `ProgramBuilder.run()`');
        }
        return this.program.options.rootDir;
    }

    /**
     * A method that is used to cancel a previous run task.
     * Does nothing if previous run has completed or was already canceled
     */
    private cancelLastRun = () => {
        return Promise.resolve();
    };

    /**
     * Run the entire process exactly one time.
     */
    private runOnce(options?: { validate?: boolean; noEmit?: boolean }) {

        //clear the console
        this.clearConsole();
        let cancellationToken = { isCanceled: false };
        //wait for the previous run to complete
        let runPromise = this.cancelLastRun().then(() => {
            //start the new run
            return this._runOnce({
                cancellationToken: cancellationToken,
                validate: options?.validate,
                noEmit: options?.noEmit
            });
        }) as any;

        //a function used to cancel this run
        this.cancelLastRun = () => {
            cancellationToken.isCanceled = true;
            return runPromise;
        };
        return runPromise;
    }

    private printDiagnostics(diagnostics?: BsDiagnostic[]) {
        if (this.options?.showDiagnosticsInConsole === false) {
            return;
        }
        if (!diagnostics) {
            diagnostics = this.getDiagnostics();
        }

        //group the diagnostics by file
        let diagnosticsByFile = {} as Record<string, BsDiagnostic[]>;
        for (let diagnostic of diagnostics) {
            const diagnosticFileKey = diagnostic.location?.uri ?? 'no-uri';
            if (!diagnosticsByFile[diagnosticFileKey]) {
                diagnosticsByFile[diagnosticFileKey] = [];
            }
            diagnosticsByFile[diagnosticFileKey].push(diagnostic);
        }

        //get printing options
        const options = diagnosticUtils.getPrintDiagnosticOptions(this.options);
        const { cwd, emitFullPaths } = options;
        //custom-template reporters are pre-resolved once so we don't recompile them per diagnostic;
        //the resolved function is stashed on the entry as `run` so we don't have to keep a parallel array.
        //invalid entries are warned about and skipped (we never want to abort a build over a config typo).
        const reporters = diagnosticUtils.normalizeDiagnosticReporters(
            this.options?.diagnosticReporters,
            this.logger
        )
            .map(reporter => (reporter.type === 'custom'
                ? { ...reporter, run: diagnosticUtils.createCustomDiagnosticReporter(reporter.format) }
                : reporter));
        if (reporters.length === 0) {
            return;
        }

        let fileUris = Object.keys(diagnosticsByFile).sort();
        for (let fileUri of fileUris) {
            let diagnosticsForFile = diagnosticsByFile[fileUri];
            //sort the diagnostics in line and column order
            let sortedDiagnostics = diagnosticsForFile.sort((a, b) => {
                return (
                    (a.location?.range?.start.line ?? -1) - (b.location?.range?.start.line ?? -1) ||
                    (a.location?.range?.start.character ?? -1) - (b.location?.range?.start.character ?? -1)
                );
            });

            let filePath = util.uriToPath(fileUri);
            if (!emitFullPaths) {
                filePath = path.relative(cwd, filePath);
            }
            //load the file text
            const file = this.program?.getFile(fileUri);
            //get the file's in-memory contents if available
            const lines = (file as BrsFile)?.fileContents?.split(/\r?\n/g) ?? [];

            for (let diagnostic of sortedDiagnostics) {
                //default the severity to error if undefined
                let severity = typeof diagnostic.severity === 'number' ? diagnostic.severity : DiagnosticSeverity.Error;
                let relatedInformation = (util.toDiagnostic(diagnostic, diagnostic.source)?.relatedInformation ?? []).map(x => {
                    let relatedInfoFilePath = util.uriToPath(x.location?.uri);
                    if (!emitFullPaths) {
                        relatedInfoFilePath = path.relative(cwd, relatedInfoFilePath);
                    }
                    return {
                        filePath: relatedInfoFilePath,
                        range: x.location.range,
                        message: x.message
                    };
                });
                //format output once per configured reporter
                for (const reporter of reporters) {
                    if (reporter.type === 'github-actions') {
                        diagnosticUtils.printDiagnosticGithubActions({ options: options, severity: severity, filePath: filePath, diagnostic: diagnostic });
                    } else if (reporter.type === 'custom') {
                        reporter.run({ options: options, severity: severity, filePath: filePath, diagnostic: diagnostic });
                    } else {
                        diagnosticUtils.printDiagnostic(options, severity, filePath, lines, diagnostic, relatedInformation);
                    }
                }
            }
        }
    }

    /**
     * Run the process once, allowing it to be cancelled.
     * NOTE: This should only be called by `runOnce`.
     */
    private async _runOnce(options: { cancellationToken: { isCanceled: any }; validate: boolean; noEmit: boolean }) {
        let wereDiagnosticsPrinted = false;
        try {
            //maybe cancel?
            if (options?.cancellationToken?.isCanceled === true) {
                return -1;
            }
            //the prop-drilled validate value takes precedence over this.options.validate.
            //false means no, everything else (including missing) means true
            if ((options?.validate ?? this.options.validate) !== false) {
                this.validateProject();
            }

            //maybe cancel?
            if (options?.cancellationToken?.isCanceled === true) {
                return -1;
            }

            const diagnostics = this.getDiagnostics();
            this.printDiagnostics(diagnostics);
            wereDiagnosticsPrinted = true;
            let errorCount = diagnostics.filter(x => x.severity === DiagnosticSeverity.Error).length;

            if (errorCount > 0) {
                this.logger.log(`Found ${errorCount} ${errorCount === 1 ? 'error' : 'errors'}`);
                return errorCount;
            }

            if (options.noEmit !== true) {
                await this.transpile();
            }

            //maybe cancel?
            if (options?.cancellationToken?.isCanceled === true) {
                return -1;
            }

            return 0;
        } catch (e) {
            if (wereDiagnosticsPrinted === false) {
                this.printDiagnostics();
            }
            throw e;
        }
    }

    private buildThrottler = new Throttler(0);
    /**
     * Build the entire project and place the contents into the staging directory
     */
    public async build() {
        await this.buildThrottler.run(async () => {
            //get every file referenced by the files array
            let fileMap = Object.values(this.program.files).map(x => {
                return {
                    src: x.srcPath,
                    dest: x.destPath
                };
            });

            //remove files currently loaded in the program, we will transpile those instead (even if just for source maps)
            let filteredFileMap = [] as ResolvedFilesArrayEntry[];

            for (let fileEntry of fileMap) {
                if (this.program!.hasFile(fileEntry.src) === false) {
                    filteredFileMap.push(fileEntry);
                }
            }

            await this.logger.time(LogLevel.log, ['Building'], async () => {
                //transpile any brighterscript files
                await this.program!.build();
            });
        });
    }

    /**
     * Transpiles the entire program into the staging folder
     * @deprecated use `.build()` instead
     */
    public async transpile() {
        return this.build();
    }

    /**
     * Load every file into the project
     */
    private async loadFiles() {
        await this.logger.time(LogLevel.log, ['load files'], async () => {
            let files = await this.logger.time(LogLevel.debug, ['getFilePaths'], async () => {
                return util.getFilePaths(this.options);
            });
            this.logger.trace('ProgramBuilder.loadFiles() files:', files);

            const typedefFiles = [] as ResolvedFilesArrayEntry[];
            const allOtherFiles = [] as ResolvedFilesArrayEntry[];
            let manifestFile: ResolvedFilesArrayEntry | null = null;

            for (const file of files) {
                // typedef files
                if (/\.d\.bs$/i.test(file.dest)) {
                    typedefFiles.push(file);

                    // all other files
                } else {
                    if (/^manifest$/i.test(file.dest)) {
                        //manifest file
                        manifestFile = file;
                    }
                    allOtherFiles.push(file);
                }
            }

            //load the manifest file first
            if (manifestFile) {
                this.program!.loadManifest(manifestFile, false);
            }

            const loadFile = async (fileObj: ResolvedFilesArrayEntry) => {
                try {
                    this.program!.setFile(fileObj, await this.getFileContents(fileObj.src));
                } catch (e) {
                    this.logger.log(e); // log the error, but don't fail this process because the file might be fixable later
                }
            };
            // preload every type definition file, which eliminates duplicate file loading
            await Promise.all(typedefFiles.map(loadFile));
            // load all other files
            await Promise.all(allOtherFiles.map(loadFile));
        });
    }

    /**
     * Remove all files from the program that are in the specified folder path
     * @param srcPath the path to the folder to remove
     */
    public removeFilesInFolder(srcPath: string): boolean {
        let removedSomeFiles = false;
        for (let filePath in this.program.files) {
            //if the file path starts with the parent path and the file path does not exactly match the folder path
            if (filePath.startsWith(srcPath) && filePath !== srcPath) {
                this.program.removeFile(filePath);
                removedSomeFiles = true;
            }
        }
        return removedSomeFiles;
    }

    /**
     * Scan every file and resolve all variable references.
     * If no errors were encountered, return true. Otherwise return false.
     */
    private validateProject() {
        this.program.validate();
    }

    public dispose() {
        if (this.watcher) {
            this.watcher.dispose();
        }
        if (this.program) {
            this.program.dispose?.();
        }
        if (this.watchInterval) {
            clearInterval(this.watchInterval);
        }
    }
}
