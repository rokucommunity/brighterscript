import * as path from 'path';
import type {
    CompletionItem,
    Connection,
    DidChangeWatchedFilesParams,
    InitializeParams,
    ServerCapabilities,
    TextDocumentPositionParams,
    ExecuteCommandParams,
    WorkspaceSymbolParams,
    DocumentSymbolParams,
    ReferenceParams,
    SignatureHelpParams,
    CodeActionParams,
    SemanticTokens,
    SemanticTokensParams,
    TextDocumentChangeEvent,
    HandlerResult,
    InitializeError,
    InitializeResult,
    CompletionParams,
    ResultProgressReporter,
    WorkDoneProgressReporter,
    SemanticTokensOptions,
    CompletionList,
    CancellationToken,
    DidChangeConfigurationParams,
    DidChangeConfigurationRegistrationOptions,
    SelectionRangeParams,
    RenameFilesParams,
    WorkspaceEdit,
    TextEdit,
    InlayHint,
    InlayHintParams,
    WorkspaceFolder
} from 'vscode-languageserver/node';
import {
    SemanticTokensRequest,
    createConnection,
    DidChangeConfigurationNotification,
    FileChangeType,
    ProposedFeatures,
    TextDocuments,
    TextDocumentSyncKind,
    CodeActionKind
} from 'vscode-languageserver/node';
import { URI } from 'vscode-uri';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { util } from './util';
import { DiagnosticCollection } from './DiagnosticCollection';
import { encodeSemanticTokens, semanticTokensLegend } from './SemanticTokenUtils';
import { LogLevel, createLogger, logger, setLspLoggerProps } from './logging';
import type { LogLevel as LogLevelText } from '@rokucommunity/logger';
import ignore from 'ignore';
import * as micromatch from 'micromatch';
import type { LspProject, LspDiagnostic } from './lsp/LspProject';
import { PathFilterer } from './lsp/PathFilterer';
import type { WorkspaceConfig } from './lsp/ProjectManager';
import { ProjectManager } from './lsp/ProjectManager';
import * as fsExtra from 'fs-extra';
import type { FileChange, MaybePromise } from './interfaces';
import { Deferred } from './deferred';
import { workerPool } from './lsp/worker/WorkerThreadProject';
import { getDefaultMaxWorkerThreads } from './lsp/worker/WorkerPool';
// eslint-disable-next-line @typescript-eslint/no-require-imports
import isEqual = require('lodash.isequal');

export class LanguageServer {
    /**
     * The default threading setting for the language server. Can be overridden by per-workspace settings
     */
    public static enableThreadingDefault = true;
    /**
     * The default project discovery setting for the language server. Can be overridden by per-workspace settings
     */
    public static enableProjectDiscoveryDefault = true;

    /**
     * The default number of projects that are permitted to activate concurrently.
     */
    private static projectActivationConcurrencyLimitDefault = 3;

    /**
     * The default maximum number of worker threads to use for running LSP projects. Can be overridden by
     * per-workspace settings. Once this limit is reached, additional projects are spread evenly across the
     * existing worker threads instead of each getting a dedicated one.
     */
    public static maxWorkerThreadsDefault = getDefaultMaxWorkerThreads();

    /**
     * The language server protocol connection, used to send and receive all requests and responses
     */
    private connection = undefined as Connection;

    /**
     * Manages all projects for this language server
     */
    private projectManager: ProjectManager;

    private hasConfigurationCapability = false;

    /**
     * Indicates whether the client supports workspace folders
     */
    private clientHasWorkspaceFolderCapability = false;

    /**
     * The workspace folders the client sent in the `initialize` request. Used when the client does not support the `workspace/workspaceFolders` request
     */
    private initialWorkspaceFolders: WorkspaceFolder[] = [];

    /**
     * Create a simple text document manager.
     * The text document manager supports full document sync only
     */
    private documents = new TextDocuments(TextDocument);

    private loggerSubscription: () => void;

    private onUnhandledRejection = (reason: any) => {
        this.logger.error('Unhandled promise rejection in the language server', reason?.stack ?? reason);
    };

    /**
     * Used to filter paths based on include/exclude lists (like .gitignore or vscode's `files.exclude`).
     * This is used to prevent the language server from being overwhelmed by files we don't actually want to handle
     */
    private pathFilterer: PathFilterer;

    public logger = createLogger({
        logLevel: LogLevel.log
    });

    constructor() {
        setLspLoggerProps();
        //replace the workerPool logger with our own so logging info can be synced
        workerPool.logger = this.logger.createLogger();

        this.pathFilterer = new PathFilterer({ logger: this.logger });

        this.projectManager = new ProjectManager({
            pathFilterer: this.pathFilterer,
            logger: this.logger.createLogger()
        });

        //anytime a project emits a collection of diagnostics, send them to the client
        this.projectManager.on('diagnostics', (event) => {
            this.logger.debug(`Received ${event.diagnostics.length} diagnostics from project ${event.project.projectNumber}`);
            this.sendDiagnostics(event).catch(logAndIgnoreError);
        });

        //notify the client if a project's worker thread crashes unexpectedly
        this.projectManager.on('critical-failure', (event) => {
            const message = `[${util.getProjectLogName(event.project)}] ${event.message}`;
            this.logger.error(message);
            this.sendCriticalFailure(message);
        });

        // Send all open document changes whenever a project is activated. This is necessary because at project startup, the project loads files from disk
        // and may not have the latest unsaved file changes. Any existing projects that already use these files will just ignore the changes
        // because the file contents haven't changed.

        this.projectManager.on('project-activate', (event) => {
            //keep logLevel in sync with the most verbose log level found across all projects
            this.syncLogLevel().catch(logAndIgnoreError);

            //resend all open document changes
            const documents = [...this.documents.all()];
            if (documents.length > 0) {
                this.logger.log(`[${util.getProjectLogName(event.project)}] loaded or changed. Resending all open document changes.`, documents.map(x => x.uri));
                for (const document of this.documents.all()) {
                    this.onTextDocumentDidChangeContent({
                        document: document
                    }).catch(logAndIgnoreError);
                }
            }
        });

        this.projectManager.busyStatusTracker.on('active-runs-change', (event) => {
            this.sendBusyStatus();
        });
    }

    //run the server
    public run() {
        // Create a connection for the server. The connection uses Node's IPC as a transport.
        this.connection = this.establishConnection();

        //disable logger colors when running in LSP mode
        logger.enableColor = false;

        //listen to all of the output log events and pipe them into the debug channel in the extension
        this.loggerSubscription = logger.subscribe((message) => {
            this.connection.tracer.log(message.argsText);
        });

        //notification handlers have no response to carry an error back to the client, so a rejection there would
        //otherwise be unhandled and Node would kill the whole server. Log it and keep running instead.
        process.on('unhandledRejection', this.onUnhandledRejection);

        //bind all our on* methods that share the same name from connection
        for (const name of Object.getOwnPropertyNames(LanguageServer.prototype)) {
            if (/on+/.test(name) && typeof this.connection?.[name] === 'function') {
                this.connection[name](this[name].bind(this));
            }
        }

        //Register semantic token requests. TODO switch to a more specific connection function call once they actually add it
        this.connection.onRequest(SemanticTokensRequest.method, this.onFullSemanticTokens.bind(this));

        //Register inlay hint requests. Inlay hints live under connection.languages and aren't picked up by the on* auto-bind loop above
        this.connection.languages.inlayHint.on(this.onInlayHint.bind(this));

        //file-operation requests live under connection.workspace, so they aren't picked up by the on* auto-bind loop above
        this.connection.workspace.onWillRenameFiles(this.onWillRenameFiles.bind(this));

        // The content of a text document has changed. This event is emitted
        // when the text document is first opened, when its content has changed,
        // or when document is closed without saving (original contents are sent as a change)
        //
        this.documents.onDidChangeContent(this.onTextDocumentDidChangeContent.bind(this));

        //whenever a document gets closed
        this.documents.onDidClose(this.onDocumentClose.bind(this));

        // listen for open, change and close text document events
        this.documents.listen(this.connection);

        // Listen on the connection
        this.connection.listen();
    }

    /**
     * Called when the client starts initialization
     */
    @AddStackToErrorMessage
    public onInitialize(params: InitializeParams): HandlerResult<InitializeResult, InitializeError> {
        let clientCapabilities = params.capabilities;

        // Does the client support the `workspace/configuration` request?
        // If not, we will fall back using global settings
        this.hasConfigurationCapability = !!(clientCapabilities.workspace && !!clientCapabilities.workspace.configuration);
        this.clientHasWorkspaceFolderCapability = !!(clientCapabilities.workspace && !!clientCapabilities.workspace.workspaceFolders);

        //remember the initial workspace folders (falling back to the deprecated `rootUri`) for clients that don't support `workspace/workspaceFolders`
        if (params.workspaceFolders) {
            this.initialWorkspaceFolders = params.workspaceFolders;
        } else if (params.rootUri) {
            this.initialWorkspaceFolders = [{
                uri: params.rootUri,
                name: path.basename(util.uriToPath(params.rootUri))
            }];
        }

        //return the capabilities of the server
        return {
            capabilities: {
                textDocumentSync: TextDocumentSyncKind.Full,
                // Tell the client that the server supports code completion
                completionProvider: {
                    resolveProvider: false,
                    //`.` auto-shows brightscript completions; `<` auto-shows xml element completions
                    triggerCharacters: ['.', '<'],
                    allCommitCharacters: ['.', '@']
                },
                documentSymbolProvider: true,
                workspaceSymbolProvider: true,
                semanticTokensProvider: {
                    legend: semanticTokensLegend,
                    full: true
                } as SemanticTokensOptions,
                referencesProvider: true,
                codeActionProvider: {
                    codeActionKinds: [
                        CodeActionKind.QuickFix,
                        CodeActionKind.Refactor,
                        CodeActionKind.SourceFixAll
                    ]
                },
                signatureHelpProvider: {
                    triggerCharacters: ['(', ',']
                },
                definitionProvider: true,
                hoverProvider: true,
                selectionRangeProvider: true,
                inlayHintProvider: true,
                executeCommandProvider: {
                    commands: [
                        CustomCommands.TranspileFile
                    ]
                },
                workspace: {
                    fileOperations: {
                        willRename: {
                            filters: [{
                                pattern: {
                                    glob: '**/*.{bs,brs,xml}',
                                    matches: 'file'
                                }
                            }]
                        }
                    }
                }
            } as ServerCapabilities
        };
    }

    /**
     * Called when the client has finished initializing
     */
    @AddStackToErrorMessage
    public async onInitialized() {
        this.logger.log('onInitialized');

        //cache a copy of all workspace configurations to use for comparison later
        this.workspaceConfigsCache = new Map(
            (await this.getWorkspaceConfigs()).map(x => [x.workspaceFolder, x])
        );

        //set our logger to the most verbose logLevel found across any project
        await this.syncLogLevel();

        this.syncProjectActivationConcurrencyLimit();
        this.syncMaxWorkerThreads();

        try {
            if (this.hasConfigurationCapability) {
                // register for when the user changes workspace or user settings
                await this.connection.client.register(
                    DidChangeConfigurationNotification.type,
                    {
                        //we only care about when these settings sections change
                        section: [
                            'brightscript',
                            'files'
                        ]
                    } as DidChangeConfigurationRegistrationOptions
                );
            }

            //populate the path filterer with the client's include/exclude lists
            await this.rebuildPathFilterer();

            await this.syncProjects();

            if (this.clientHasWorkspaceFolderCapability) {
                //if the client changes their workspaces, we need to get our projects in sync
                this.connection.workspace.onDidChangeWorkspaceFolders(async (evt) => {
                    await this.syncProjects();
                });
            }
        } catch (e: any) {
            this.sendCriticalFailure(
                `Critical failure during BrighterScript language server startup.
                Please file a github issue and include the contents of the 'BrighterScript Language Server' output channel.

                Error message: ${e.message}`
            );
            throw e;
        }
    }

    /**
     * Set our logLevel to the most verbose log level found across all projects and workspaces
     */
    private async syncLogLevel() {
        /**
         * helper to get the logLevel from a list of items and return the item and level (if found), or undefined if not
         */
        const getLogLevel = async<T>(
            items: T[],
            fetcher: (item: T) => MaybePromise<LogLevel | string>
        ): Promise<{ logLevel: LogLevel; logLevelText: string; item: T }> => {
            const logLevels = await Promise.all(
                items.map(async (item) => {
                    let value = await fetcher(item);
                    //force string values to lower case (so we can support things like 'log' or 'Log' or 'LOG')
                    if (typeof value === 'string') {
                        value = value.toLowerCase();
                    }
                    const logLevelNumeric = this.logger.getLogLevelNumeric(value as LogLevelText | LogLevel);

                    if (typeof logLevelNumeric === 'number') {
                        return logLevelNumeric;
                    } else {
                        return -1;
                    }
                })
            );
            let idx = logLevels.findIndex(x => x > -1);
            if (idx > -1) {
                const mostVerboseLogLevel = Math.max(...logLevels);
                return {
                    logLevel: mostVerboseLogLevel,
                    logLevelText: this.logger.getLogLevelText(mostVerboseLogLevel),
                    //find the first item having the most verbose logLevel
                    item: items[logLevels.findIndex(x => x === mostVerboseLogLevel)]
                };
            }
        };

        const workspaces = await this.getWorkspaceConfigs();

        let workspaceResult = await getLogLevel(workspaces, workspace => workspace?.languageServer?.logLevel);

        if (workspaceResult) {
            this.logger.info(`Setting global logLevel to '${workspaceResult.logLevelText}' based on configuration from workspace '${workspaceResult?.item?.workspaceFolder}'`);
            this.logger.logLevel = workspaceResult.logLevel;
            return;
        }

        let projectResult = await getLogLevel(this.projectManager.projects, (project) => project.logger.logLevel);
        if (projectResult) {
            this.logger.info(`Setting global logLevel to '${projectResult.logLevelText}' based on project #${projectResult?.item?.projectNumber}`);
            this.logger.logLevel = projectResult.logLevel;
            return;
        }

        //use a default level if no other level was found
        this.logger.logLevel = LogLevel.log;
    }

    /**
     * Get the project activation concurrency limit from all workspaces and set the project manager's concurrency limit to the lowest value found.
     * This ensures that if the user has multiple workspaces open with different limits,
     * we respect the most restrictive limit to avoid overwhelming the user's machine.
     */
    private syncProjectActivationConcurrencyLimit() {
        const limits = [...this.workspaceConfigsCache]
            .map(x => x?.[1]?.languageServer?.projectActivationConcurrencyLimit)
            .filter(x => typeof x === 'number');

        //if we don't have any limits defined, use our default value
        if (limits.length === 0) {
            limits.push(LanguageServer.projectActivationConcurrencyLimitDefault);
        }

        let concurrencyLimit = Math.min(...limits);
        //we must always at least support 1 project activating at a time, otherwise no projects would ever activate
        if (!(concurrencyLimit >= 1)) {
            this.logger.log(`projectActivationConcurrencyLimit was set to ${concurrencyLimit}, which is not a valid value. Defaulting to 1.`);
            concurrencyLimit = 1;
        }
        this.projectManager.projectActivationConcurrencyLimit = concurrencyLimit;
        this.logger.info(`projectActivationConcurrencyLimit set to ${concurrencyLimit}`);
    }

    /**
     * Get the max worker threads setting from all workspaces and set the worker pool's cap to the lowest value found.
     * This ensures that if the user has multiple workspaces open with different limits,
     * we respect the most restrictive limit to avoid overwhelming the user's machine.
     */
    private syncMaxWorkerThreads() {
        const limits = [...this.workspaceConfigsCache]
            .map(x => x?.[1]?.languageServer?.maxWorkerThreads)
            .filter(x => typeof x === 'number');

        //if we don't have any limits defined, use our default value
        if (limits.length === 0) {
            limits.push(LanguageServer.maxWorkerThreadsDefault);
        }

        let maxWorkerThreads = Math.min(...limits);
        //we must always support at least 1 worker, otherwise no threaded projects could ever activate
        if (!(maxWorkerThreads >= 1)) {
            this.logger.log(`maxWorkerThreads was set to ${maxWorkerThreads}, which is not a valid value. Defaulting to 1.`);
            maxWorkerThreads = 1;
        }
        workerPool.maxWorkers = maxWorkerThreads;
        this.logger.info(`maxWorkerThreads set to ${maxWorkerThreads}`);
    }

    @AddStackToErrorMessage
    private async onTextDocumentDidChangeContent(event: TextDocumentChangeEvent<TextDocument>) {
        this.logger.debug('onTextDocumentDidChangeContent', event.document.uri);

        await this.projectManager.handleFileChanges([{
            srcPath: URI.parse(event.document.uri).fsPath,
            type: FileChangeType.Changed,
            fileContents: event.document.getText(),
            allowStandaloneProject: true
        }]);
    }

    /**
     * Pending file changes waiting to be flushed after the debounce period
     */
    private pendingFileChanges: FileChange[] = [];

    /**
     * Timer handle for the file change debounce
     */
    private fileChangeDebounceTimer: ReturnType<typeof setTimeout> | undefined;

    /**
     * How long to wait (in ms) after the last file change event before processing the batch.
     * This prevents excessive revalidation during bulk operations like `git checkout` or package installs.
     */
    public fileChangeDebounceDelay = 300;

    /**
     * Called when watched files changed (add/change/delete).
     * The CLIENT is in charge of what files to watch, so all client
     * implementations should ensure that all valid project
     * file types are watched (.brs,.bs,.xml,manifest, and any json/text/image files)
     *
     * File changes are debounced to batch rapid successive events (e.g. during builds or VCS operations)
     * into a single processing pass, reducing redundant work across projects.
     */
    @AddStackToErrorMessage
    public async onDidChangeWatchedFiles(params: DidChangeWatchedFilesParams) {
        const workspacePaths = (await this.getWorkspaceFolders()).map(x => util.uriToPath(x.uri));

        const changes = params.changes
            .map(x => ({
                srcPath: util.uriToPath(x.uri),
                type: x.type,
                //if this is an open document, allow this file to be loaded in a standalone project (if applicable)
                allowStandaloneProject: this.documents.get(x.uri) !== undefined
            }))
            //exclude all explicit top-level workspace folder paths (to fix a weird macos fs watcher bug that emits events for the workspace folder itself)
            .filter(x => !workspacePaths.includes(x.srcPath));

        this.logger.debug('onDidChangeWatchedFiles', changes);

        //accumulate changes into the pending buffer
        this.pendingFileChanges.push(...changes);

        //reset the debounce timer so we batch rapid successive events
        clearTimeout(this.fileChangeDebounceTimer);

        //use a deferred so callers can await the completion of the flush
        if (!this.pendingFileChangesDeferred) {
            this.pendingFileChangesDeferred = new Deferred();
        }
        const deferred = this.pendingFileChangesDeferred;

        this.fileChangeDebounceTimer = setTimeout(() => {
            void this.flushFileChanges().then(
                () => deferred.resolve(),
                (err) => deferred.reject(err)
            );
        }, this.fileChangeDebounceDelay);

        return deferred.promise;
    }

    /**
     * Deferred for the current pending file changes batch
     */
    private pendingFileChangesDeferred: Deferred | undefined;

    /**
     * Flush all pending file changes accumulated during the debounce window
     */
    private async flushFileChanges() {
        //grab all pending changes and clear the buffer, deduping by srcPath (last event wins)
        const deduped = new Map<string, FileChange>();
        for (const change of this.pendingFileChanges.splice(0, this.pendingFileChanges.length)) {
            deduped.set(change.srcPath, change);
        }
        const changes = [...deduped.values()];
        this.pendingFileChangesDeferred = undefined;

        //if the client changed any files containing include/exclude patterns, rebuild the path filterer before processing these changes
        if (
            micromatch.some(changes.map(x => x.srcPath), [
                '**/.gitignore',
                '**/.git/info/exclude',
                '**/.vscode/settings.json',
                '**/*bsconfig*.json'
            ], {
                dot: true
            })
        ) {
            await this.rebuildPathFilterer();
        }

        //handle the file changes
        await this.projectManager.handleFileChanges(changes);
    }

    @AddStackToErrorMessage
    private async onDocumentClose(event: TextDocumentChangeEvent<TextDocument>): Promise<void> {
        this.logger.debug('onDocumentClose', event.document.uri);

        await this.projectManager.handleFileClose({
            srcPath: util.uriToPath(event.document.uri)
        });
    }

    /**
     * Provide a list of completion items based on the current cursor position
     */
    @AddStackToErrorMessage
    public async onCompletion(params: CompletionParams, cancellationToken?: CancellationToken, workDoneProgress?: WorkDoneProgressReporter, resultProgress?: ResultProgressReporter<CompletionItem[]>): Promise<CompletionList> {
        this.logger.debug('onCompletion', params, cancellationToken);

        const srcPath = util.uriToPath(params.textDocument.uri);

        //`<` is registered as a trigger character for xml element completions, but it's the less-than
        //operator everywhere else, so ignore it for non-xml files
        if (params.context?.triggerCharacter === '<' && !srcPath.toLowerCase().endsWith('.xml')) {
            return {
                items: [],
                isIncomplete: false
            };
        }

        const completions = await this.projectManager.getCompletions({
            srcPath: srcPath,
            position: params.position,
            cancellationToken: cancellationToken
        });
        return completions;
    }

    /**
     * The most recent workspace folder list successfully fetched from the client
     */
    private lastKnownWorkspaceFolders: WorkspaceFolder[];

    /**
     * Get the client's workspace folders. Only sends the `workspace/workspaceFolders` request if the client supports it.
     * The client can reject that request while it's busy or restarting (i.e. `Unhandled method workspace/workspaceFolders`
     * during a branch switch), so on failure fall back to the last known folders (or the folders the client sent during
     * `initialize`) rather than letting the rejection crash the server.
     */
    private async getWorkspaceFolders(): Promise<WorkspaceFolder[]> {
        if (this.clientHasWorkspaceFolderCapability) {
            try {
                const folders = await this.connection.workspace.getWorkspaceFolders() ?? [];
                this.lastKnownWorkspaceFolders = folders;
                return folders;
            } catch (e) {
                this.logger.warn('Failed to get workspace folders from the client. Using the last known folders instead.', (e as Error)?.message ?? e);
            }
        }
        return this.lastKnownWorkspaceFolders ?? this.initialWorkspaceFolders;
    }

    /**
     * Get a list of workspaces, and their configurations.
     * Get only the settings for the workspace that are relevant to the language server. We do this so we can cache this object for use in change detection in the future.
     */
    private async getWorkspaceConfigs(): Promise<WorkspaceConfig[]> {
        //get all workspace folders (we'll use these to get settings)
        let workspaces = await Promise.all(
            (await this.getWorkspaceFolders()).map(async (x) => {
                const workspaceFolder = util.uriToPath(x.uri);
                const brightscriptConfig = await this.getClientConfiguration<BrightScriptClientConfiguration>(x.uri, 'brightscript');
                return {
                    workspaceFolder: workspaceFolder,
                    excludePatterns: await this.getWorkspaceExcludeGlobs(workspaceFolder),
                    projects: this.normalizeProjectPaths(workspaceFolder, brightscriptConfig?.projects),
                    languageServer: {
                        enableThreading: brightscriptConfig?.languageServer?.enableThreading ?? LanguageServer.enableThreadingDefault,
                        enableProjectDiscovery: brightscriptConfig?.languageServer?.enableProjectDiscovery ?? LanguageServer.enableProjectDiscoveryDefault,
                        projectDiscoveryMaxDepth: brightscriptConfig?.languageServer?.projectDiscoveryMaxDepth ?? 15,
                        projectDiscoveryExclude: brightscriptConfig?.languageServer?.projectDiscoveryExclude,
                        logLevel: brightscriptConfig?.languageServer?.logLevel,
                        projectActivationConcurrencyLimit: brightscriptConfig?.languageServer?.projectActivationConcurrencyLimit,
                        maxWorkerThreads: brightscriptConfig?.languageServer?.maxWorkerThreads
                    }
                };
            })
        );
        return workspaces;
    }

    /**
     * Extract project paths from settings' projects list, expanding the workspaceFolder variable if necessary
     */
    private normalizeProjectPaths(workspaceFolder: string, projects: (string | BrightScriptProjectConfiguration)[]): BrightScriptProjectConfiguration[] | undefined {
        return projects?.reduce<BrightScriptProjectConfiguration[]>((acc, project) => {
            if (typeof project === 'string') {
                acc.push({ path: project });
            } else if (typeof project.path === 'string') {
                acc.push(project);
            }
            return acc;
        }, []).map(project => ({
            ...project,
            // eslint-disable-next-line no-template-curly-in-string
            path: util.standardizePath(project.path.replace('${workspaceFolder}', workspaceFolder))
        }));
    }

    private workspaceConfigsCache = new Map<string, WorkspaceConfig>();

    @AddStackToErrorMessage
    public async onDidChangeConfiguration(args: DidChangeConfigurationParams) {
        this.logger.log('onDidChangeConfiguration', 'Reloading all projects');

        const configs = new Map(
            (await this.getWorkspaceConfigs()).map(x => [x.workspaceFolder, x])
        );

        //find any changed configs. This includes newly created workspaces, deleted workspaces, etc.
        //TODO: enhance this to only reload specific projects, depending on the change
        if (!isEqual(configs, this.workspaceConfigsCache)) {
            //now that we've processed any config diffs, update the cached copy of them
            this.workspaceConfigsCache = configs;

            this.syncProjectActivationConcurrencyLimit();
            this.syncMaxWorkerThreads();

            //if configuration changed, rebuild the path filterer
            await this.rebuildPathFilterer();

            //if the user changes any user/workspace config settings, just mass-reload all projects
            await this.syncProjects(true);
        }
    }


    @AddStackToErrorMessage
    public async onHover(params: TextDocumentPositionParams) {
        this.logger.debug('onHover', params);

        const srcPath = util.uriToPath(params.textDocument.uri);
        const result = await this.projectManager.getHover({ srcPath: srcPath, position: params.position });
        return result;
    }

    @AddStackToErrorMessage
    public async onWorkspaceSymbol(params: WorkspaceSymbolParams) {
        this.logger.debug('onWorkspaceSymbol', params);

        const result = await this.projectManager.getWorkspaceSymbol();
        return result;
    }

    @AddStackToErrorMessage
    public async onSelectionRanges(params: SelectionRangeParams) {
        this.logger.debug('onSelectionRanges', params);

        const srcPath = util.uriToPath(params.textDocument.uri);
        return this.projectManager.getSelectionRanges({ srcPath: srcPath, positions: params.positions });
    }

    @AddStackToErrorMessage
    public async onInlayHint(params: InlayHintParams): Promise<InlayHint[]> {
        this.logger.debug('onInlayHint', params);

        const srcPath = util.uriToPath(params.textDocument.uri);
        const result = await this.projectManager.getInlayHints({ srcPath: srcPath, range: params.range });
        return result ?? [];
    }

    @AddStackToErrorMessage
    public async onDocumentSymbol(params: DocumentSymbolParams) {
        this.logger.debug('onDocumentSymbol', params);

        const srcPath = util.uriToPath(params.textDocument.uri);
        const result = await this.projectManager.getDocumentSymbol({ srcPath: srcPath });
        return result;
    }

    @AddStackToErrorMessage
    public async onDefinition(params: TextDocumentPositionParams) {
        this.logger.debug('onDefinition', params);

        const srcPath = util.uriToPath(params.textDocument.uri);

        const result = await this.projectManager.getDefinition({ srcPath: srcPath, position: params.position });
        return result;
    }

    @AddStackToErrorMessage
    public async onSignatureHelp(params: SignatureHelpParams) {
        this.logger.debug('onSignatureHelp', params);

        const srcPath = util.uriToPath(params.textDocument.uri);
        const result = await this.projectManager.getSignatureHelp({ srcPath: srcPath, position: params.position });
        if (result) {
            return result;
        } else {
            return {
                signatures: [],
                activeSignature: null,
                activeParameter: null
            };
        }

    }

    @AddStackToErrorMessage
    public async onReferences(params: ReferenceParams) {
        this.logger.debug('onReferences', params);

        const srcPath = util.uriToPath(params.textDocument.uri);
        const result = await this.projectManager.getReferences({ srcPath: srcPath, position: params.position });
        return result ?? [];
    }

    @AddStackToErrorMessage
    public async onWillRenameFiles(params: RenameFilesParams): Promise<WorkspaceEdit | null> {
        this.logger.debug('onWillRenameFiles', params);

        const changes: Record<string, TextEdit[]> = {};
        for (const file of params.files ?? []) {
            const oldSrcPath = util.uriToPath(file.oldUri);
            const newSrcPath = util.uriToPath(file.newUri);
            const edits = await this.projectManager.getFileRenameEdits({ oldSrcPath: oldSrcPath, newSrcPath: newSrcPath });
            for (const edit of edits) {
                (changes[edit.uri] ??= []).push({
                    range: edit.range,
                    newText: edit.newText
                });
            }
        }

        if (Object.keys(changes).length === 0) {
            return null;
        }
        return { changes: changes };
    }


    @AddStackToErrorMessage
    private async onFullSemanticTokens(params: SemanticTokensParams) {
        this.logger.debug('onFullSemanticTokens', params);

        const srcPath = util.uriToPath(params.textDocument.uri);
        const result = await this.projectManager.getSemanticTokens({ srcPath: srcPath });

        return {
            data: encodeSemanticTokens(result)
        } as SemanticTokens;
    }

    @AddStackToErrorMessage
    public async onCodeAction(params: CodeActionParams) {
        this.logger.debug('onCodeAction', params);

        const srcPath = util.uriToPath(params.textDocument.uri);
        const requestedKinds = params.context?.only ?? [];
        const wantsAnyKind = requestedKinds.length === 0;

        // Fix-all is opt-in and expensive, so only fetch when the client asks for it.
        const fixAllKind = CodeActionKind.SourceFixAll;
        const wantsFixAll = wantsAnyKind ||
            requestedKinds.some(kind => kind.startsWith(fixAllKind) || fixAllKind.startsWith(kind));

        // Standard actions (quickfix, refactor, etc.) all come through getCodeActions,
        // so only skip that pipeline when the client explicitly asked for fix-all only.
        const wantsStandardActions = wantsAnyKind ||
            requestedKinds.some(kind => !kind.startsWith(fixAllKind));

        const [standardActions, fixAllActions] = await Promise.all([
            wantsStandardActions ? this.projectManager.getCodeActions({ srcPath: srcPath, range: params.range }) : [],
            wantsFixAll ? this.projectManager.getFixAllCodeActions({ srcPath: srcPath }) : []
        ]);

        const result = [...(standardActions ?? []), ...(fixAllActions ?? [])];

        // filter out any code actions with a kind that the client did not ask for (if the client specified any kinds at all)
        if (!wantsAnyKind) {
            return result.filter(x => x.kind && requestedKinds.some(only => x.kind === only || x.kind.startsWith(only + '.')));
        }
        return result;
    }


    @AddStackToErrorMessage
    public async onExecuteCommand(params: ExecuteCommandParams) {
        this.logger.debug('onExecuteCommand', params);

        if (params.command === CustomCommands.TranspileFile) {
            const args = {
                srcPath: params.arguments[0] as string
            };
            const result = await this.projectManager.transpileFile(args);
            //back-compat: include `pathAbsolute` property so older vscode versions still work
            (result as any).pathAbsolute = result.srcPath;
            return result;
        }
    }

    /**
     * Establish a connection to the client if not already connected
     */
    private establishConnection() {
        if (!this.connection) {
            this.connection = createConnection(ProposedFeatures.all);
        }
        return this.connection;
    }

    /**
     * Send a new busy status notification to the client based on the current busy status
     */
    private sendBusyStatus() {
        this.busyStatusIndex = ++this.busyStatusIndex <= 0 ? 0 : this.busyStatusIndex;

        this.connection.sendNotification(NotificationName.busyStatus, {
            status: this.projectManager.busyStatusTracker.status,
            timestamp: Date.now(),
            index: this.busyStatusIndex,
            activeRuns: [
                //extract only specific information from the active run so we know what's going on
                ...this.projectManager.busyStatusTracker.activeRuns.map(x => ({
                    scope: util.getProjectLogName(x.scope),
                    label: x.label,
                    startTime: x.startTime.getTime()
                }))
            ]
        })?.catch(logAndIgnoreError);
    }
    private busyStatusIndex = -1;

    private pathFiltererDisposables: Array<() => void> = [];

    /**
     * Populate the path filterer with the client's include/exclude lists and the projects include lists
     * @returns the instance of the path filterer
     */
    private async rebuildPathFilterer() {
        //dispose of any previous pathFilterer disposables
        this.pathFiltererDisposables?.forEach(dispose => dispose());
        //keep track of all the pathFilterer disposables so we can dispose them later
        this.pathFiltererDisposables = [];

        const workspaceConfigs = await this.getWorkspaceConfigs();
        await Promise.all(workspaceConfigs.map(async (workspaceConfig) => {
            const rootDir = util.uriToPath(workspaceConfig.workspaceFolder);

            //always exclude everything from these common folders
            this.pathFiltererDisposables.push(
                this.pathFilterer.registerExcludeList(rootDir, [
                    '**/node_modules/**/*',
                    '**/.git/**/*',
                    'out/**/*',
                    '**/.roku-deploy-staging/**/*'
                ])
            );
            //get any `files.exclude` patterns from the client from this workspace
            this.pathFiltererDisposables.push(
                this.pathFilterer.registerExcludeList(rootDir, workspaceConfig.excludePatterns)
            );

            //get any .gitignore and .git/info/exclude patterns from this workspace (both use the same syntax)
            const ignoreFilePaths = [
                path.resolve(rootDir, '.gitignore'),
                path.resolve(rootDir, '.git', 'info', 'exclude')
            ];
            const ignoreFileContents: string[] = [];
            for (const ignoreFilePath of ignoreFilePaths) {
                if (await fsExtra.pathExists(ignoreFilePath)) {
                    ignoreFileContents.push(
                        (await fsExtra.readFile(ignoreFilePath)).toString()
                    );
                }
            }
            if (ignoreFileContents.length > 0) {
                const matcher = ignore({ ignoreCase: true }).add(ignoreFileContents);
                this.pathFiltererDisposables.push(
                    this.pathFilterer.registerExcludeMatcher((p: string) => {
                        const relPath = path.relative(rootDir, p);
                        if (ignore.isPathValid(relPath)) {
                            return matcher.test(relPath).ignored;
                        } else {
                            //we do not have a valid relative path, so we cannot determine if it is ignored...thus it is NOT ignored
                            return false;
                        }
                    })
                );
            }
        }));
        this.logger.log('pathFilterer successfully reconstructed');

        return this.pathFilterer;
    }

    /**
     * Ask the client for the list of `files.exclude` and `files.watcherExclude` patterns. Useful when determining if we should process a file
     */
    private async getWorkspaceExcludeGlobs(workspaceFolder: string): Promise<string[]> {
        const filesConfig = await this.getClientConfiguration<{ exclude: Record<string, boolean>; watcherExclude: Record<string, boolean> }>(workspaceFolder, 'files');
        const searchConfig = await this.getClientConfiguration<{ exclude: Record<string, boolean> }>(workspaceFolder, 'search');
        const languageServerConfig = await this.getClientConfiguration<BrightScriptClientConfiguration>(workspaceFolder, 'brightscript');

        return [
            ...this.extractExcludes(filesConfig?.exclude),
            ...this.extractExcludes(filesConfig?.watcherExclude),
            ...this.extractExcludes(searchConfig?.exclude),
            ...this.extractExcludes(languageServerConfig?.languageServer?.projectDiscoveryExclude)
        ];
    }

    private extractExcludes(exclude: Record<string, boolean>): string[] {
        //if the exclude is not defined, return an empty array
        if (!exclude) {
            return [];
        }
        return Object
            .keys(exclude)
            .filter(x => exclude[x])
            //vscode files.exclude patterns support ignoring folders without needing to add `**/*`. So for our purposes, we need to
            //append **/* to everything without a file extension or magic at the end
            .map(pattern => {
                const result = [
                    //send the pattern as-is (this handles weird cases and exact file matches)
                    pattern
                ];
                //treat the pattern as a directory (no harm in doing this because if it's a file, the pattern will just never match anything)
                if (!pattern.endsWith('/**/*')) {
                    result.push(`${pattern}/**/*`);
                }
                return result;
            })
            .flat(1);
    }

    /**
     * Ask the project manager to sync all projects found within the list of workspaces
     * @param forceReload if true, all projects are discarded and recreated from scratch
     */
    private async syncProjects(forceReload = false) {
        const workspaces = await this.getWorkspaceConfigs();

        await this.projectManager.syncProjects(workspaces, forceReload);

        //set our logLevel to the most verbose log level found across all projects and workspaces
        await this.syncLogLevel();
    }

    /**
     * Given a workspaceFolder path, get the specified configuration from the client (if applicable).
     * Be sure to use optional chaining to traverse the result in case that configuration doesn't exist or the client doesn't support `getConfiguration`
     * @param workspaceFolder the folder for the workspace in the client
     */
    private async getClientConfiguration<T extends Record<string, any>>(workspaceFolder: string, section: string): Promise<T> {
        const scopeUri = util.pathToUri(workspaceFolder);
        let config = {};

        //if the client supports configuration, look for config group called "brightscript"
        if (this.hasConfigurationCapability) {
            config = await this.connection.workspace.getConfiguration({
                scopeUri: scopeUri,
                section: section
            });
        }
        return config as T;
    }

    /**
     * Send a critical failure notification to the client, which should show a notification of some kind
     */
    private sendCriticalFailure(message: string) {
        this.connection.sendNotification('critical-failure', message).catch(logAndIgnoreError);
    }

    /**
     * Send diagnostics to the client
     */
    private async sendDiagnostics(options: { project: LspProject; diagnostics: LspDiagnostic[] }) {
        const patch = this.diagnosticCollection.getPatch(options.project.projectNumber, options.diagnostics);

        await Promise.all(Object.keys(patch).map(async (srcPath) => {
            const uri = URI.file(srcPath).toString();
            const diagnostics = patch[srcPath].map(d => util.toDiagnostic(d, uri));

            await this.connection.sendDiagnostics({
                uri: uri,
                diagnostics: diagnostics
            });
        }));
    }
    private diagnosticCollection = new DiagnosticCollection();

    protected dispose() {
        clearTimeout(this.fileChangeDebounceTimer);
        this.loggerSubscription?.();
        process.off('unhandledRejection', this.onUnhandledRejection);
        this.projectManager?.dispose?.();
    }
}

export enum CustomCommands {
    TranspileFile = 'TranspileFile'
}

export enum NotificationName {
    busyStatus = 'busyStatus'
}

/**
 * Wraps a method. If there's an error (either sync or via a promise),
 * this appends the error's stack trace at the end of the error message so that the connection will
 */
function AddStackToErrorMessage(target: any, propertyKey: string, descriptor: PropertyDescriptor) {
    let originalMethod = descriptor.value;

    //wrapping the original method
    descriptor.value = function value(...args: any[]) {
        try {
            let result = originalMethod.apply(this, args);
            //if the result looks like a promise, log if there's a rejection
            if (result?.then) {
                return Promise.resolve(result).catch((e: Error) => {
                    if (e?.stack) {
                        e.message = e.stack;
                    }
                    return Promise.reject(e);
                });
            } else {
                return result;
            }
        } catch (e: any) {
            if (e?.stack) {
                e.message = e.stack;
            }
            throw e;
        }
    };
}

type Handler<T> = {
    [K in keyof T as K extends `on${string}` ? K : never]:
    T[K] extends (arg: infer U) => void ? (arg: U) => void : never;
};
// Extracts the argument type from the function and constructs the desired interface
export type OnHandler<T> = {
    [K in keyof Handler<T>]: Handler<T>[K] extends (arg: infer U) => void ? U : never;
};

export interface BrightScriptProjectConfiguration {
    name?: string;
    path: string;
    disabled?: boolean;
}

export interface BrightScriptClientConfiguration {
    projects?: (string | BrightScriptProjectConfiguration)[];
    languageServer: {
        enableThreading: boolean;
        enableProjectDiscovery: boolean;
        projectDiscoveryExclude?: Record<string, boolean>;
        logLevel: LogLevel | string;
        projectDiscoveryMaxDepth?: number;
        projectActivationConcurrencyLimit?: number;
        maxWorkerThreads?: number;
    };
}

function logAndIgnoreError(error: Error) {
    if (error?.stack) {
        error.message = error.stack;
    }
    console.error(error);
}
