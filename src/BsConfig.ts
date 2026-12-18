import type { DiagnosticSeverity } from 'vscode-languageserver-protocol';
import type { LogLevel } from './logging';

/**
 * An object entry in the `files` array of a bsconfig. Maps one or more source paths to a location in the package.
 */
export interface FilesArrayEntry {
    /**
     * A path or glob (or array of them) relative to `rootDir`. Prefix a pattern with `!` to exclude matches.
     */
    src: string | string[];
    /**
     * The path relative to the root of the package where the matched files should be placed.
     * If `src` is a single non-glob path, this is the full destination path for that file.
     */
    dest?: string;
}

/**
 * A `FilesArrayEntry` whose `src` has been resolved to a single file path.
 */
export interface ResolvedFilesArrayEntry {
    /**
     * The full path to the source file
     */
    src: string;
    /**
     * The path relative to the root of the package where the file should be placed
     */
    dest: string;
}

/**
 * An object entry in the `diagnosticFilters` array of a bsconfig.
 */
export interface DiagnosticFilter {
    /**
     * The files whose diagnostics should be filtered. Each entry is a glob matched against `src` paths,
     * or an object explicitly matching against `src` or `dest` paths. If omitted, applies to all files.
     */
    files?: string | Array<string | { src: string } | { dest: string }>;
    /**
     * The diagnostic codes to filter. If both `codes` and `minSeverity` are omitted, all diagnostics in the matched files are filtered.
     */
    codes?: Array<number | string>;
    /**
     * Filter diagnostics with a severity lower than this. When combined with `codes`, a diagnostic must match both to be filtered.
     */
    minSeverity?: BsDiagnosticSeverity;
}

export type BsDiagnosticSeverity = 'error' | 'warn' | 'info' | 'hint' | DiagnosticSeverity;

export interface BsConfig {
    /**
     * The inheritance tree for all parent configs used to generate this config. Do not set this, it is computed.
     */
    _ancestors?: string[];

    /**
     * A path to a project file. This is really only passed in from the command line, and should not be present in bsconfig.json files.
     * Prefix with a question mark (?) to prevent throwing an exception if the file does not exist.
     */
    project?: string;

    /**
     * @deprecated Moved to `compilerOptions.manifest`. If both are present, `compilerOptions.manifest` wins.
     */
    manifest?: {
        bs_const?: Record<string, boolean | null>;
    };

    /**
     * when set, bsconfig.json loading is disabled
     */
    noProject?: boolean;


    /**
     * Relative or absolute path to another bsconfig.json file that this file should import and then override.
     * Prefix with a question mark (?) to prevent throwing an exception if the file does not exist.
     */
    extends?: string;

    /**
     * Override the current working directory.
     */
    cwd?: string;

    /**
     * The root directory of your Roku project. Defaults to current directory.
     */
    rootDir?: string;

    /**
     * The list of file globs used to find all files for the project
     * If using the {src;dest;} format, you can specify a different destination directory
     * for the matched files in src.
     */
    files?: Array<string | FilesArrayEntry>;

    /**
     * If true, the files are not copied to outDir.
     */
    noEmit?: boolean;

    /**
     * @deprecated packaging is handled outside of `BsConfig`
     */
    createPackage?: boolean;

    /**
     * @deprecated deployment is handled outside of `BsConfig`
     */
    deploy?: boolean;

    /**
     * @deprecated staging copy behavior is handled outside of `BsConfig`
     */
    copyToStaging?: boolean;

    /**
     * If true, the server will keep running and will watch and recompile on every file change
     * @default false
     */
    watch?: boolean;

    /**
     * The path to the out folder
     * @default "./out"
     */
    outDir?: string;

    /**
     * @deprecated use `outDir` instead
     */
    stagingDir?: string;

    /**
     * @deprecated use `outDir` instead
     */
    stagingFolderPath?: string;

    /**
     * A list of error codes the compiler should NOT emit, even if encountered.
     */
    ignoreErrorCodes?: (number | string)[];

    /**
     * A map of error codes with their severity level override (error|warn|info)
     */
    diagnosticSeverityOverrides?: Record<number | string, 'error' | 'warn' | 'info' | 'hint'>;

    /**
     * @deprecated Moved to `compilerOptions.emitFullPaths`. If both are present, `compilerOptions.emitFullPaths` wins.
     */
    emitFullPaths?: boolean;

    /**
     * @deprecated Moved to `compilerOptions.emitDefinitions`. If both are present, `compilerOptions.emitDefinitions` wins.
     */
    emitDefinitions?: boolean;

    /**
     * @deprecated Moved to `compilerOptions.removeParameterTypes`. If both are present, `compilerOptions.removeParameterTypes` wins.
     */
    removeParameterTypes?: boolean;

    /**
     * A list of filters used to exclude diagnostics from the output
     */
    diagnosticFilters?: Array<string | number | DiagnosticFilter>;

    /**
     * Use the deprecated diagnosticFilters format from v0. This is useful for backwards compatibility.
     */
    diagnosticFiltersV0Compatibility?: boolean;

    /**
     * Specify what diagnostic types should be printed to the console. Defaults to 'warn'
     */
    diagnosticLevel?: 'info' | 'hint' | 'warn' | 'error';

    /**
     * Specify how diagnostics should be reported to the console.
     * Accepts a single value or an array. When given an array, each diagnostic is rendered
     * once per entry (so you can, for example, get both detailed terminal output and
     * github-actions PR annotations from a single run).
     *
     * Each value may be a preset name ('detailed', 'github-actions'), a custom template string
     * (any string containing a `{` placeholder), or an object with explicit `type`.
     *
     * Custom templates support the following placeholders, replaced per diagnostic:
     *   {file}, {line}, {col}, {endLine}, {endCol}, {severity}, {code}, {message}, {source}
     *
     * Examples:
     *   "detailed"
     *   "github-actions"
     *   "{file}:{line}:{col} {severity} {code}: {message}"
     *   { type: "custom", format: "{file}:{line}: {message}" }
     *   ["detailed", "github-actions"]
     *
     * @default "detailed"
     */
    diagnosticReporters?: DiagnosticReporter | DiagnosticReporter[];
    /**
     * A list of scripts or modules to add extra diagnostics or transform the AST.
     * Each entry can be a string (path/module name) or an object with `src` and optional `config` properties.
     */
    plugins?: Array<string | PluginDefinition>;

    /**
     * Runtime-only per-plugin config overrides (populated from CLI flags like `--plugin.<id>.foo=bar`).
     * Not loaded from `bsconfig.json`. Each key is a plugin identifier the user typed; the identifier
     * is matched against (in order): the bsconfig entry's `name`, the plugin factory's `name`, then the
     * bsconfig entry's `src`.
     */
    pluginOverrides?: Record<string, PluginConfigOverride>;

    /**
     * A list of scripts or modules to pass to node's `require()` on startup. This is useful for doing things like ts-node registration
     */
    require?: Array<string>;

    /**
     * @deprecated Moved to `compilerOptions.autoImportComponentScript`. If both are present, `compilerOptions.autoImportComponentScript` wins.
     */
    autoImportComponentScript?: boolean;
    /**
     * When enabled, diagnostics will be printed to the console.
     * When disabled, no diagnostics will be printed to the console.
     * @default true
     */
    showDiagnosticsInConsole?: boolean;
    /**
     * The log level.
     * @default LogLevel.log
     */
    logLevel?: LogLevel | 'error' | 'warn' | 'log' | 'info' | 'debug' | 'trace' | 'off';

    /**
     * @deprecated Moved to `compilerOptions.sourceRoot`. If both are present, `compilerOptions.sourceRoot` wins.
     */
    sourceRoot?: string;
    /**
     * @deprecated Moved to `compilerOptions.resolveSourceRoot`. If both are present, `compilerOptions.resolveSourceRoot` wins.
     */
    resolveSourceRoot?: boolean;
    /**
     * @deprecated Moved to `compilerOptions.sourceMap`. If both are present, `compilerOptions.sourceMap` wins.
     */
    sourceMap?: boolean;
    /**
     * @deprecated Moved to `compilerOptions.relativeSourceMaps`. If both are present, `compilerOptions.relativeSourceMaps` wins.
     */
    relativeSourceMaps?: boolean;
    /**
     * @deprecated Moved to `compilerOptions.pruneEmptyCodeFiles`. If both are present, `compilerOptions.pruneEmptyCodeFiles` wins.
     */
    pruneEmptyCodeFiles?: boolean;
    /**
     * @deprecated Moved to `compilerOptions.allowBrighterScriptInBrightScript`. If both are present, `compilerOptions.allowBrighterScriptInBrightScript` wins.
     */
    allowBrighterScriptInBrightScript?: boolean;

    /**
     * @deprecated Moved to `compilerOptions.bslibDestinationDir`. If both are present, `compilerOptions.bslibDestinationDir` wins.
     */
    bslibDestinationDir?: string;

    /**
     * @deprecated Moved to `compilerOptions.legacyCallfuncHandling`. If both are present, `compilerOptions.legacyCallfuncHandling` wins.
     */
    legacyCallfuncHandling?: boolean;

    /**
     * @deprecated Moved to `compilerOptions.minFirmwareVersion`. If both are present, `compilerOptions.minFirmwareVersion` wins.
     */
    minFirmwareVersion?: string;

    /**
     * When set to false, validation is skipped entirely. This can speed up builds when diagnostics
     * are not needed (e.g. when using the VSCode extension which already surfaces diagnostics in the
     * editor). Note that skipping validation may cause transpilation to fail or produce incorrect
     * output if the project contains errors that would normally be caught during validation.
     * @default true
     */
    validate?: boolean;

    /**
     * @deprecated Moved to `compilerOptions.strict`. If both are present, `compilerOptions.strict` wins.
     */
    strict?: boolean;

    /**
     * @deprecated Moved to `compilerOptions.strictCallFunc`. If both are present, `compilerOptions.strictCallFunc` wins.
     */
    strictCallFunc?: boolean;

    /**
     * @deprecated Moved to `compilerOptions.strictNodeMembers`. If both are present, `compilerOptions.strictNodeMembers` wins.
     */
    strictNodeMembers?: boolean;

    /**
     * Options that control how BrighterScript interprets, validates, and compiles your code
     * (as opposed to top-level options, which control project structure, file discovery, and
     * tooling/reporting behavior). Similar in spirit to TypeScript's `compilerOptions`.
     *
     * Several of these options used to live at the top level of `bsconfig.json`. Those top-level
     * options still work, but are deprecated: if an option is set in both places, the value in
     * `compilerOptions` wins, and a deprecation warning is emitted for the top-level usage.
     */
    compilerOptions?: BsConfigCompilerOptions;
}

export interface BsConfigCompilerOptions {
    /**
     * Allow brighterscript features (classes, interfaces, etc...) to be included in BrightScript (`.brs`) files, and force those files to be transpiled.
     * @default false
     */
    allowBrighterScriptInBrightScript?: boolean;

    /**
     * When enabled, every xml component will search for a .bs or .brs file with the same name
     * in the same folder, and add it as a script import if found. Disabled by default"
     */
    autoImportComponentScript?: boolean;

    /**
     * Override the destination directory for the bslib.brs file.  Use this if
     * you want to customize where the bslib.brs file is located in the staging
     * directory.  Note that using a location outside of `source` will break
     * scripts inside `source` that depend on bslib.brs.  Defaults to `source`.
     */
    bslibDestinationDir?: string;

    /**
     * Emit type definition files (`d.bs`)
     * @default false
     */
    emitDefinitions?: boolean;

    /**
     * Emit full paths to files when printing diagnostics to the console. Defaults to false
     */
    emitFullPaths?: boolean;

    /* Legacy RokuOS versions required at least one argument in callfunc() invocations.
     * Previous brighterscript versions handled this by inserting invalid as an argument when no other args are present.
     * This is not necessary in modern RokuOS versions.
     */
    legacyCallfuncHandling?: boolean;

    manifest?: {
        bs_const?: Record<string, boolean | null>;
    };

    /**
     * The minimum Roku firmware version required to run this project.
     * When set, BrightScript (.brs) files are always validated against the version restriction.
     * BrighterScript (.bs) files are only validated for features that BrighterScript does not
     * transpile — for example, optional chaining is emitted as-is, so it is subject to the
     * restriction. Features that BrighterScript fully transpiles (such as classes) are not
     * restricted, since the transpiled output is compatible with older firmware.
     * Should be a semver-compatible string (e.g. "11.0.0").
     */
    minFirmwareVersion?: string;

    /**
     * Excludes empty files from being included in the output. Some Brighterscript files
     * are left empty or with only comments after transpilation to Brightscript.
     * The default behavior is to write these to disk after transpilation.
     * Setting this flag to `true` will prevent empty files being written and will
     * remove associated script tags from XML
     * @default false
     */
    pruneEmptyCodeFiles?: boolean;

    /**
     * If true, file paths in sourcemap `sources[]` will be written as relative paths instead of absolute.
     * Only has an effect when `sourceMap` is true.
     *
     * When false (default): `sources[]` contains absolute paths. If `sourceRoot` is set, the `rootDir`
     * portion is replaced with `sourceRoot` in-place; the map's `sourceRoot` field is never written.
     *
     * When true: `sources[]` entries are relative to the map file's directory, making sourcemaps
     * portable across machines. If `sourceRoot` is also set, the map's `sourceRoot` field is written
     * and `sources[]` entries are instead relative to `sourceRoot` (per the sourcemap spec — consumers
     * reconstruct the full path as `path.resolve(sourceRoot, sources[0])`).
     * @default false
     */
    relativeSourceMaps?: boolean;

    /**
     * If true, removes the explicit type to function's parameters and return (i.e. the `as type` syntax); otherwise keep this information.
     * @default false
     */
    removeParameterTypes?: boolean;

    /**
     * Should the `sourceRoot` property be resolve to an absolute path (relative to the bsconfig it's defined in)
     * @default false
     */
    resolveSourceRoot?: boolean;

    /**
     * Enables generating sourcemap files, which allow debugging tools to show the original source code while running the emitted files.
     * @default true
     */
    sourceMap?: boolean;

    /**
     * Overrides where source files appear to live, in both sourcemaps and the `SOURCE_FILE_PATH` /
     * `SOURCE_LOCATION` runtime literals. Only applies to files within `rootDir`.
     *
     * When `relativeSourceMaps` is false (default): the `rootDir` portion of each source path is
     * replaced with `sourceRoot` directly in `sources[]`. The map's `sourceRoot` field is not written.
     *
     * When `relativeSourceMaps` is true: the map's `sourceRoot` field is set to this value, and
     * `sources[]` entries are relative to `sourceRoot` (per the sourcemap spec).
     *
     * In both modes, `SOURCE_FILE_PATH` and `SOURCE_LOCATION` reflect the `sourceRoot`-substituted path.
     */
    sourceRoot?: string;

    /**
     * When true, enables all strict mode options (strictCallFunc, strictNodeMembers, and any future options added that are considered "strict"). This is a convenient way to enable strict mode without having to set each option individually.
     * @default false
     */
    strict?: boolean;

    /**
     * Enables stricter type-checking for callfunc() invocations. When true, callfunc() invocations will not be allowed on generic Node types.
     * @default false
     */
    strictCallFunc?: boolean;

    /**
     * Enables stricter type-checking for Node members. When true, unknown members on Node types will be treated as errors instead of dynamic values.
     * @default false
     */
    strictNodeMembers?: boolean;
}

/**
 * The list of `BsConfig` keys that were moved into `compilerOptions`. Kept in one place so the
 * legacy-option shimming/deprecation logic in `util.ts` and the JSON schema stay in sync.
 */
export const deprecatedCompilerOptionKeys: ReadonlyArray<keyof BsConfigCompilerOptions & keyof BsConfig> = [
    'allowBrighterScriptInBrightScript',
    'autoImportComponentScript',
    'bslibDestinationDir',
    'emitDefinitions',
    'emitFullPaths',
    'legacyCallfuncHandling',
    'manifest',
    'minFirmwareVersion',
    'pruneEmptyCodeFiles',
    'relativeSourceMaps',
    'removeParameterTypes',
    'resolveSourceRoot',
    'sourceMap',
    'sourceRoot',
    'strict',
    'strictCallFunc',
    'strictNodeMembers'
];

/**
 * Runtime-only override for a single plugin's config, sourced from CLI flags like `--plugin.<id>...`.
 *
 * When both `replace` and `merge` are present, `replace` is applied first (entirely replacing the
 * bsconfig `config` value), and then `merge` is deep-merged on top.
 */
export interface PluginConfigOverride {
    /**
     * Total replacement for the plugin's config. A string is treated as a path to a JSONC config file.
     * Sourced from a bare `--plugin.<id>=<value>` (no dotted property path).
     */
    replace?: string | Record<string, any>;
    /**
     * Properties to deep-merge on top of the plugin's config (after `replace`, if set).
     * Sourced from `--plugin.<id>.<prop>[.<prop>...]=<value>`.
     */
    merge?: Record<string, any>;
}

/**
 * Defines a plugin entry in bsconfig, either as a string shorthand or an object with src and config.
 */
export interface PluginDefinition {
    /**
     * The path to the plugin file or npm package name.
     */
    src: string;
    /**
     * Overrides the plugin's `name` property. Useful for distinguishing multiple instances of the same plugin.
     */
    name?: string;
    /**
     * Plugin-specific configuration. Can be an object (passed directly to the plugin)
     * or a path to a JSONC config file to be loaded.
     */
    config?: Record<string, any> | string;
}

/**
 * Discriminated union describing how diagnostics are rendered to the console.
 * - String shorthand: a preset name ('detailed' | 'github-actions') or a template string
 *   (any string containing a `{` is treated as a custom template).
 * - Object form: explicit `type` so config files can stay strictly typed.
 */
export type DiagnosticReporter =
    | 'detailed'
    | 'github-actions'
    // eslint-disable-next-line @typescript-eslint/ban-types -- string & {} preserves autocomplete for the literals above
    | (string & {})
    | { type: 'detailed' }
    | { type: 'github-actions' }
    | { type: 'custom'; format: string };

/**
 * Object form of `DiagnosticReporter` after string shorthand has been resolved.
 */
export type NormalizedDiagnosticReporter =
    | { type: 'detailed' }
    | { type: 'github-actions' }
    | { type: 'custom'; format: string };

type OptionalBsConfigFields =
    | '_ancestors'
    | 'sourceRoot'
    | 'project'
    | 'manifest'
    | 'noProject'
    | 'extends'
    | 'require'
    | 'outDir'
    | 'createPackage'
    | 'deploy'
    | 'copyToStaging'
    | 'diagnosticLevel'
    | 'rootDir'
    | 'stagingDir'
    | 'stagingFolderPath'
    | 'minFirmwareVersion'
    | 'diagnosticReporters'
    | 'compilerOptions'
    | 'pluginOverrides';

export type FinalizedBsConfig =
    Omit<Required<BsConfig>, OptionalBsConfigFields>
    & Pick<BsConfig, OptionalBsConfigFields>;
