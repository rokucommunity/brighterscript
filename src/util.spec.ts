import { expect } from './chai-config.spec';
import * as path from 'path';
import { util, standardizePath as s } from './util';
import { Position, Range } from 'vscode-languageserver';
import type { BsConfig } from './BsConfig';
import * as fsExtra from 'fs-extra';
import { createSandbox } from 'sinon';
import { DiagnosticMessages } from './DiagnosticMessages';
import { tempDir, rootDir, expectTypeToBe, testLocatable } from './testHelpers.spec';
import { TypeChainEntry } from './interfaces';
import { NamespaceType } from './types/NamespaceType';
import { ClassType } from './types/ClassType';
import { ReferenceType } from './types/ReferenceType';
import { SymbolTypeFlag } from './SymbolTypeFlag';
import { BooleanType, DoubleType, DynamicType, FloatType, IntegerType, InterfaceType, InvalidType, LongIntegerType, ObjectType, StringType, TypedFunctionType, UninitializedType, UnionType, VoidType } from './types';
import { TokenKind } from './lexer/TokenKind';
import { bscFactory } from './factory/BscFactory';
import { Parser, ParseMode } from './parser/Parser';
import type { ExitStatement, FunctionStatement, InterfaceStatement } from './parser/Statement';
import { Lexer } from './lexer/Lexer';
import type { Locatable } from './lexer/Token';
import { isExitStatement } from './astUtils/reflection';
import { ComponentType } from './types/ComponentType';
import { SourceNode } from 'source-map';
import { DEFAULT_MIN_FIRMWARE_VERSION } from './RokuConstants';

const sinon = createSandbox();

let cwd = process.cwd();

describe('util', () => {
    beforeEach(() => {
        sinon.restore();
        fsExtra.ensureDirSync(tempDir);
        fsExtra.emptyDirSync(tempDir);
    });

    afterEach(() => {
        sinon.restore();
        fsExtra.ensureDirSync(tempDir);
        fsExtra.emptyDirSync(tempDir);
    });

    describe('fileExists', () => {
        it('returns false when no value is passed', async () => {
            expect(await util.pathExists(undefined)).to.be.false;
        });
    });

    describe('uriToPath', () => {
        it('retains original drive casing for windows', () => {
            expect(util.uriToPath(`file:///C:${path.sep}something`)).to.equal(`C:${path.sep}something`);
            expect(util.uriToPath(`file:///c:${path.sep}something`)).to.equal(`c:${path.sep}something`);
        });
    });

    describe('getAllDottedGetPartsAsString', () => {
        it('returns undefined when no value found', () => {
            expect(
                util.getAllDottedGetPartsAsString(undefined)
            ).to.eql(undefined);
        });

        it('returns var name', () => {
            expect(
                util.getAllDottedGetPartsAsString(bscFactory.ast.brs.createVariableExpression({ name: 'alpha' }))
            ).to.eql('alpha');
        });

        it('returns dotted get name', () => {
            expect(
                util.getAllDottedGetPartsAsString(bscFactory.ast.brs.createDottedIdentifier(['alpha', 'beta']))
            ).to.eql('alpha.beta');
        });
    });

    describe('sanitizePkgPath', () => {
        it('replaces more than one windows slash in a path', () => {
            expect(util.sanitizePkgPath('source\\folder1\\folder2\\file.brs')).to.eql('pkg:/source/folder1/folder2/file.brs');
        });
    });

    describe('loadConfigFile', () => {
        it('returns undefined when no path is provided', () => {
            expect(util.loadConfigFile(undefined)).to.be.undefined;
        });

        it('returns undefined when the path does not exist', () => {
            expect(util.loadConfigFile(`?${rootDir}/donotexist.json`)).to.be.undefined;
        });

        it('returns proper list of ancestor project paths', () => {
            fsExtra.outputFileSync(s`${rootDir}/child.json`, `{"extends": "parent.json"}`);
            fsExtra.outputFileSync(s`${rootDir}/parent.json`, `{"extends": "grandparent.json"}`);
            fsExtra.outputFileSync(s`${rootDir}/grandparent.json`, `{"extends": "greatgrandparent.json"}`);
            fsExtra.outputFileSync(s`${rootDir}/greatgrandparent.json`, `{}`);
            expect(
                util.loadConfigFile(s`${rootDir}/child.json`)?._ancestors?.map(x => s(x))
            ).to.eql([
                s`${rootDir}/child.json`,
                s`${rootDir}/parent.json`,
                s`${rootDir}/grandparent.json`,
                s`${rootDir}/greatgrandparent.json`
            ]);
        });

        it('resolves sourceRoot relative to the bsconfig file', () => {
            fsExtra.outputJsonSync(s`${rootDir}/folder1/parent.json`, { sourceRoot: './alpha/beta', resolveSourceRoot: true });
            fsExtra.outputJsonSync(s`${rootDir}/child.json`, { extends: 'folder1/parent.json' });
            expect(
                util.loadConfigFile(s`${rootDir}/child.json`).sourceRoot
            ).to.eql(
                s`${rootDir}/folder1/alpha/beta`
            );
        });

        it('leaves sourceRoot relative when defaulted to', () => {
            fsExtra.outputJsonSync(s`${rootDir}/folder1/parent.json`, { sourceRoot: './alpha/beta' });
            fsExtra.outputJsonSync(s`${rootDir}/child.json`, { extends: 'folder1/parent.json' });
            expect(
                util.loadConfigFile(s`${rootDir}/child.json`).sourceRoot
            ).to.eql(
                `./alpha/beta`
            );
        });

        it('returns empty ancestors list for non-extends files', () => {
            fsExtra.outputFileSync(s`${rootDir}/child.json`, `{}`);
            let config = util.loadConfigFile(s`${rootDir}/child.json`);
            expect(
                config?._ancestors?.map(x => s(x))
            ).to.eql([
                s`${rootDir}/child.json`
            ]);
        });

        it('resolves plugins path relatively to config file', () => {
            const config: BsConfig = {
                plugins: [
                    './plugins.js',
                    './scripts/plugins.js',
                    '../scripts/plugins.js',
                    'bsplugin'
                ]
            };
            util.resolvePathsRelativeTo(config, 'plugins', s`${rootDir}/config`);
            expect(config?.plugins?.map(p => (p ? pathSepNormalize(p as string, '/') : undefined))).to.deep.equal([
                `${rootDir}/config/plugins.js`,
                `${rootDir}/config/scripts/plugins.js`,
                `${rootDir}/scripts/plugins.js`,
                'bsplugin'
            ].map(p => pathSepNormalize(p, '/')));
        });

        it('resolves path relatively to config file', () => {
            const mockConfig: BsConfig = {
                rootDir: 'rootDir',
                cwd: 'cwd'
            };
            fsExtra.outputFileSync(s`${rootDir}/child.json`, JSON.stringify(mockConfig));
            let config = util.loadConfigFile(s`${rootDir}/child.json`);
            expect(config).to.deep.equal({
                '_ancestors': [
                    s`${rootDir}/child.json`
                ],
                '_deprecationDiagnostics': [],
                'cwd': s`${rootDir}/cwd`,
                'rootDir': s`${rootDir}/rootDir`
            });
        });

        it('removes duplicate plugins and undefined values', () => {
            const config: BsConfig = {
                plugins: [
                    './plugins.js',
                    'bsplugin',
                    '../config/plugins.js',
                    'bsplugin',
                    undefined as any
                ]
            };
            util.resolvePathsRelativeTo(config, 'plugins', s`${process.cwd()}/config`);
            expect(config?.plugins?.map(p => (p ? pathSepNormalize(p as string, '/') : undefined))).to.deep.equal([
                s`${process.cwd()}/config/plugins.js`,
                'bsplugin'
            ].map(p => pathSepNormalize(p, '/')));
        });

        it('resolves the `src` of plugin definition objects relative to the bsconfig dir', () => {
            const config: BsConfig = {
                plugins: [
                    { src: './my-plugin.js', config: { foo: 'bar' } },
                    { src: 'bsplugin', config: { foo: 'bar' } }
                ]
            };
            util.resolvePathsRelativeTo(config, 'plugins', s`${rootDir}/config`);
            const plugins = config.plugins as Array<{ src: string; config?: any }>;
            expect(pathSepNormalize(plugins[0].src, '/')).to.eql(pathSepNormalize(`${rootDir}/config/my-plugin.js`, '/'));
            expect(plugins[1].src).to.eql('bsplugin');
        });

        it('resolves a plugin definition `config` file path relative to the bsconfig dir', () => {
            const config: BsConfig = {
                plugins: [
                    { src: 'bsplugin', config: './bsplugin-config.json' }
                ]
            };
            util.resolvePathsRelativeTo(config, 'plugins', s`${rootDir}/config`);
            const plugins = config.plugins as Array<{ src: string; config?: any }>;
            expect(pathSepNormalize(plugins[0].config, '/')).to.eql(pathSepNormalize(`${rootDir}/config/bsplugin-config.json`, '/'));
        });

        it('leaves inline-object plugin configs untouched', () => {
            const config: BsConfig = {
                plugins: [
                    { src: 'bsplugin', config: { foo: 'bar' } }
                ]
            };
            util.resolvePathsRelativeTo(config, 'plugins', s`${rootDir}/config`);
            const plugins = config.plugins as Array<{ src: string; config?: any }>;
            expect(plugins[0].config).to.eql({ foo: 'bar' });
        });
    });

    describe('getConfigFilePath', () => {
        it('returns undefined when it does not find the file', () => {
            let configFilePath = util.getConfigFilePath(s`${process.cwd()}/testProject/project1`);
            expect(configFilePath).not.to.exist;
        });

        it('returns path to file when found', () => {
            fsExtra.outputFileSync(s`${tempDir}/rootDir/bsconfig.json`, '');
            expect(
                util.getConfigFilePath(s`${tempDir}/rootDir`)
            ).to.equal(
                s`${tempDir}/rootDir/bsconfig.json`
            );
        });

        it('finds config file in parent directory', () => {
            const bsconfigPath = s`${tempDir}/rootDir/bsconfig.json`;
            fsExtra.outputFileSync(bsconfigPath, '');
            fsExtra.ensureDirSync(`${tempDir}/rootDir/source`);
            expect(
                util.getConfigFilePath(s`${tempDir}/rootDir/source`)
            ).to.equal(
                s`${tempDir}/rootDir/bsconfig.json`
            );
        });

        it('uses cwd when not provided', () => {
            //sanity check
            expect(util.getConfigFilePath()).not.to.exist;

            const rootDir = s`${tempDir}/rootDir`;

            fsExtra.outputFileSync(`${rootDir}/bsconfig.json`, '');

            fsExtra.ensureDirSync(rootDir);
            process.chdir(rootDir);
            try {
                expect(
                    util.getConfigFilePath()
                ).to.equal(
                    s`${rootDir}/bsconfig.json`
                );
            } finally {
                process.chdir(cwd);
            }
        });
    });

    describe('createConfigFile', () => {
        beforeEach(() => {
            fsExtra.ensureDirSync(rootDir);
        });

        it('creates a bsconfig.json file', () => {
            const configPath = util.createConfigFile(rootDir);
            expect(configPath).to.equal(s`${rootDir}/bsconfig.json`);
            expect(fsExtra.pathExistsSync(configPath!)).to.be.true;
        });

        it('uses cwd when not provided', () => {
            process.chdir(rootDir);
            try {
                util.createConfigFile();
            } finally {
                process.chdir(cwd);
            }
            expect(fsExtra.pathExistsSync(s`${rootDir}/bsconfig.json`)).to.be.true;
        });

        it('includes the recommended defaults, and nothing else uncommented', () => {
            const config = util.loadConfigFile(util.createConfigFile(rootDir))!;
            delete config._ancestors;
            expect(config).to.eql({
                //loadConfigFile resolves paths relative to the config file
                outDir: s`${rootDir}/dist`,
                compilerOptions: {
                    minFirmwareVersion: DEFAULT_MIN_FIRMWARE_VERSION,
                    autoImportComponentScript: true,
                    sourceMap: true,
                    relativeSourceMaps: true
                },
                //none of the generated settings are deprecated
                _deprecationDiagnostics: []
            });
        });

        it('includes the other supported options as comments', () => {
            const contents = fsExtra.readFileSync(util.createConfigFile(rootDir)!).toString();
            for (const key of [
                'allowBrighterScriptInBrightScript', 'bslibDestinationDir', 'cwd', 'diagnosticFilters', 'diagnosticLevel',
                'diagnosticReporters', 'diagnosticSeverityOverrides', 'emitDefinitions', 'emitFullPaths', 'extends', 'files',
                'legacyCallfuncHandling', 'logLevel', 'manifest', 'noEmit', 'plugins', 'pruneEmptyCodeFiles', 'removeParameterTypes', 'require',
                'resolveSourceRoot', 'rootDir', 'showDiagnosticsInConsole', 'sourceRoot', 'strict', 'strictCallFunc', 'strictNodeMembers',
                'validate', 'watch'
            ]) {
                expect(contents).to.include(`// "${key}":`);
            }
        });

        it('only includes v1 options, in the right section', () => {
            const contents = fsExtra.readFileSync(util.createConfigFile(rootDir)!).toString();
            const topLevelKeys: string[] = [];
            const compilerOptionKeys: string[] = [];
            //every setting (commented or not) starts its line. 4 spaces of indent is top-level, 8 is inside `compilerOptions`
            for (const line of contents.split('\n')) {
                const match = /^( +)(?:\/\/ )?"(\w+)":/.exec(line);
                if (match) {
                    (match[1].length === 4 ? topLevelKeys : compilerOptionKeys).push(match[2]);
                }
            }
            //an exact list, so a deprecated option (`stagingDir`, `deploy`, top-level compiler options, etc.) or a
            //v0-only option (`host`, `password`, `outFile`, etc.) can't sneak in
            expect(topLevelKeys.sort()).to.eql([
                'compilerOptions', 'cwd', 'diagnosticFilters', 'diagnosticLevel', 'diagnosticReporters', 'diagnosticSeverityOverrides',
                'extends', 'files', 'logLevel', 'noEmit', 'outDir', 'plugins', 'require', 'rootDir', 'showDiagnosticsInConsole',
                'validate', 'watch'
            ]);
            expect(compilerOptionKeys.sort()).to.eql([
                'allowBrighterScriptInBrightScript', 'autoImportComponentScript', 'bslibDestinationDir', 'emitDefinitions',
                'emitFullPaths', 'legacyCallfuncHandling', 'manifest', 'minFirmwareVersion', 'pruneEmptyCodeFiles', 'relativeSourceMaps',
                'removeParameterTypes', 'resolveSourceRoot', 'sourceMap', 'sourceRoot', 'strict', 'strictCallFunc', 'strictNodeMembers'
            ]);
        });

        it('puts each description on the same line as its setting', () => {
            const contents = fsExtra.readFileSync(util.createConfigFile(rootDir)!).toString();
            const settingLines = contents.split('\n').filter(line => line.includes('": '));
            expect(settingLines.length).to.be.greaterThan(0);
            for (const line of settingLines) {
                expect(line).to.match(/\/\* .+ \*\/$/);
            }
        });

        it('does not overwrite an existing bsconfig.json file', () => {
            const configPath = s`${rootDir}/bsconfig.json`;
            fsExtra.outputFileSync(configPath, '{ "rootDir": "custom" }');

            expect(util.createConfigFile(rootDir)).to.be.undefined;
            expect(fsExtra.readFileSync(configPath).toString()).to.equal('{ "rootDir": "custom" }');
        });

        it('writes to the provided project path resolved against cwd', () => {
            fsExtra.outputFileSync(s`${rootDir}/bsconfig.json`, '{ "rootDir": "existing" }');

            const configPath = util.createConfigFile(rootDir, 'sub/bsconfig.json');
            expect(configPath).to.equal(s`${rootDir}/sub/bsconfig.json`);
            expect(fsExtra.pathExistsSync(configPath!)).to.be.true;
            expect(fsExtra.readFileSync(s`${rootDir}/bsconfig.json`).toString()).to.equal('{ "rootDir": "existing" }');
        });

        it('does not overwrite an existing file at the provided project path', () => {
            const configPath = s`${rootDir}/sub/bsconfig.json`;
            fsExtra.outputFileSync(configPath, '{ "rootDir": "custom" }');

            expect(util.createConfigFile(rootDir, 'sub/bsconfig.json')).to.be.undefined;
            expect(fsExtra.readFileSync(configPath).toString()).to.equal('{ "rootDir": "custom" }');
        });
    });

    describe('pathSepNormalize', () => {
        it('works for both types of separators', () => {
            expect(pathSepNormalize('c:/some\\path', '\\')).to.equal('c:\\some\\path');
            expect(pathSepNormalize('c:/some\\path', '/')).to.equal('c:/some/path');
        });
        it('does not throw when given `undefined`', () => {
            expect(undefined).to.be.undefined;
        });
    });

    describe('lowerDrivePath', () => {
        it('forces drive letters to lower case', () => {
            //unix slashes
            expect(util.driveLetterToLower('C:/projects')).to.equal('c:/projects');
            //windows slashes
            expect(util.driveLetterToLower('C:\\projects')).to.equal(('c:\\projects'));
        });
    });

    describe('findClosestConfigFile', () => {

        /**
         * Walks up the chain to find the closest bsconfig.json file
         */
        async function findClosestConfigFile(currentPath: string): Promise<string | undefined> {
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
                if (await util.pathExists(bsPath)) {
                    return bsPath;
                } else if (await util.pathExists(brsPath)) {
                    return brsPath;
                } else {
                    //walk upwards one directory
                    currentPath = path.resolve(path.join(currentPath, '../'));
                }
            }
            //got to the root path, no config file exists
        }

        it('finds config up the chain', async () => {
            const brsFilePath = s`${rootDir}/src/app.brs`;
            const currentDirBsConfigPath = s`${rootDir}/src/bsconfig.json`;
            const currentDirBrsConfigPath = s`${rootDir}/src/brsconfig.json`;
            const parentDirBsConfigPath = s`${rootDir}/bsconfig.json`;
            const parentDirBrsConfigPath = s`${rootDir}/brsconfig.json`;
            fsExtra.outputFileSync(brsFilePath, '');
            fsExtra.outputFileSync(currentDirBsConfigPath, '');
            fsExtra.outputFileSync(currentDirBrsConfigPath, '');
            fsExtra.outputFileSync(parentDirBsConfigPath, '');
            fsExtra.outputFileSync(parentDirBrsConfigPath, '');

            expect(await findClosestConfigFile(brsFilePath)).to.equal(currentDirBsConfigPath);
            fsExtra.removeSync(currentDirBsConfigPath);
            expect(await findClosestConfigFile(brsFilePath)).to.equal(currentDirBrsConfigPath);
            fsExtra.removeSync(currentDirBrsConfigPath);
            expect(await findClosestConfigFile(brsFilePath)).to.equal(parentDirBsConfigPath);
            fsExtra.removeSync(parentDirBsConfigPath);
            expect(await findClosestConfigFile(brsFilePath)).to.equal(parentDirBrsConfigPath);
        });

    });

    describe('normalizeAndResolveConfig', () => {
        it('loads project by default', () => {
            fsExtra.outputJsonSync(`${rootDir}/bsconfig.json`, {
                rootDir: s`${cwd}/TEST`
            });
            expect(
                util.normalizeAndResolveConfig({
                    cwd: rootDir
                }).rootDir
            ).to.eql(
                s`${cwd}/TEST`
            );
        });

        it('noproject skips loading the local bsconfig.json', () => {
            fsExtra.outputJsonSync(`${rootDir}/bsconfig.json`, {
                rootDir: s`${cwd}/TEST`
            });
            expect(
                util.normalizeAndResolveConfig({
                    cwd: rootDir,
                    noProject: true
                }).rootDir
            ).to.be.undefined;
        });

        it('throws for missing project file', () => {
            expect(() => {
                util.normalizeAndResolveConfig({ project: 'path/does/not/exist/bsconfig.json' });
            }).to.throw;
        });

        it('does not throw for optional missing', () => {
            expect(() => {
                util.normalizeAndResolveConfig({ project: '?path/does/not/exist/bsconfig.json' });

            }).not.to.throw;
        });

        it('throws for missing extends file', () => {
            try {
                fsExtra.outputFileSync(s`${rootDir}/bsconfig.json`, `{ "extends": "path/does/not/exist/bsconfig.json" }`);
                expect(() => {
                    util.normalizeAndResolveConfig({
                        project: s`${rootDir}/bsconfig.json`
                    });
                }).to.throw;
            } finally {
                process.chdir(cwd);
            }
        });

        it('throws for missing extends file', () => {
            fsExtra.outputFileSync(s`${rootDir}/bsconfig.json`, `{ "extends": "?path/does/not/exist/bsconfig.json" }`);
            expect(() => {
                util.normalizeAndResolveConfig({
                    project: s`${rootDir}/bsconfig.json`
                });
            }).not.to.throw;
        });

        it('remaps stagingDir to outDir', () => {
            expect(util.normalizeAndResolveConfig({
                stagingDir: './staging'
            })).to.include({
                outDir: './staging'
            });
        });

        it('remaps stagingFolderPath to outDir', () => {
            expect(util.normalizeAndResolveConfig({
                stagingFolderPath: './staging'
            })).to.include({
                outDir: './staging'
            });
        });

        it('uses provided outDir', () => {
            expect(util.normalizeAndResolveConfig({
                outDir: './staging'
            })).to.include({
                outDir: './staging'
            });
        });

        it('uses default outDir', () => {
            expect(util.normalizeAndResolveConfig({})).to.include({
                outDir: './out'
            });
        });

        it('honors stagingFolderPath from a loaded project file', () => {
            fsExtra.outputJsonSync(s`${rootDir}/bsconfig.json`, {
                stagingFolderPath: './staging'
            });
            expect(
                util.normalizeAndResolveConfig({ project: s`${rootDir}/bsconfig.json` }).outDir
            ).to.eql(
                s`${rootDir}/staging`
            );
        });

        it('honors stagingDir from a loaded project file', () => {
            fsExtra.outputJsonSync(s`${rootDir}/bsconfig.json`, {
                stagingDir: './staging'
            });
            expect(
                util.normalizeAndResolveConfig({ project: s`${rootDir}/bsconfig.json` }).outDir
            ).to.eql(
                s`${rootDir}/staging`
            );
        });

        it('prefers outDir over stagingFolderPath when both are in the project file', () => {
            fsExtra.outputJsonSync(s`${rootDir}/bsconfig.json`, {
                outDir: './modern',
                stagingFolderPath: './legacy'
            });
            expect(
                util.normalizeAndResolveConfig({ project: s`${rootDir}/bsconfig.json` }).outDir
            ).to.eql(
                s`${rootDir}/modern`
            );
        });

        it('prefers a provided outDir option over the project file stagingFolderPath', () => {
            fsExtra.outputJsonSync(s`${rootDir}/bsconfig.json`, {
                stagingFolderPath: './legacy'
            });
            expect(
                util.normalizeAndResolveConfig({
                    project: s`${rootDir}/bsconfig.json`,
                    outDir: './cli-out'
                }).outDir
            ).to.eql(
                './cli-out'
            );
        });

        it('resolves stagingFolderPath relative to the bsconfig file that declared it', () => {
            fsExtra.outputJsonSync(s`${rootDir}/folder1/parent.json`, {
                stagingFolderPath: './staging'
            });
            fsExtra.outputJsonSync(s`${rootDir}/bsconfig.json`, {
                extends: 'folder1/parent.json'
            });
            expect(
                util.normalizeAndResolveConfig({ project: s`${rootDir}/bsconfig.json` }).outDir
            ).to.eql(
                s`${rootDir}/folder1/staging`
            );
        });

        it('lets a child config stagingFolderPath override the parent outDir', () => {
            fsExtra.outputJsonSync(s`${rootDir}/parent.json`, {
                outDir: './parent-out'
            });
            fsExtra.outputJsonSync(s`${rootDir}/bsconfig.json`, {
                extends: 'parent.json',
                stagingFolderPath: './child-staging'
            });
            expect(
                util.normalizeAndResolveConfig({ project: s`${rootDir}/bsconfig.json` }).outDir
            ).to.eql(
                s`${rootDir}/child-staging`
            );
        });

        it('passes deprecated staging options from project files through to the final options', () => {
            fsExtra.outputJsonSync(s`${rootDir}/bsconfig.json`, {
                stagingFolderPath: './staging',
                stagingDir: './staging'
            });
            const result = util.normalizeAndResolveConfig({ project: s`${rootDir}/bsconfig.json` });
            expect(result.stagingFolderPath).to.eql('./staging');
            expect(result.stagingDir).to.eql('./staging');
        });

        it('honors copyToStaging from a loaded project file', () => {
            fsExtra.outputJsonSync(s`${rootDir}/bsconfig.json`, {
                copyToStaging: false
            });
            expect(
                util.normalizeAndResolveConfig({ project: s`${rootDir}/bsconfig.json` }).noEmit
            ).to.be.true;
        });

        describe('compilerOptions', () => {
            it('honors a deprecated top-level option from a loaded project file', () => {
                fsExtra.outputJsonSync(s`${rootDir}/bsconfig.json`, {
                    sourceMap: true
                });
                const result = util.normalizeAndResolveConfig({ project: s`${rootDir}/bsconfig.json` });
                expect(result.sourceMap).to.be.true;
                expect(result.compilerOptions.sourceMap).to.be.true;
            });

            it('flags a deprecated top-level option from a loaded project file with a warning diagnostic', () => {
                fsExtra.outputJsonSync(s`${rootDir}/bsconfig.json`, {
                    sourceMap: true
                });
                const result = util.normalizeAndResolveConfig({ project: s`${rootDir}/bsconfig.json` });
                const diagnostics = (result as any)._deprecationDiagnostics as Array<{ code: string }>;
                expect(diagnostics.map(d => d.code)).to.include('deprecated-bsconfig-option');
            });

            it('does not flag options set only in compilerOptions', () => {
                fsExtra.outputJsonSync(s`${rootDir}/bsconfig.json`, {
                    compilerOptions: {
                        sourceMap: true
                    }
                });
                const result = util.normalizeAndResolveConfig({ project: s`${rootDir}/bsconfig.json` });
                expect(result.sourceMap).to.be.true;
                const diagnostics = (result as any)._deprecationDiagnostics as Array<{ code: string }>;
                expect(diagnostics).to.be.empty;
            });

            it('prefers compilerOptions over a deprecated top-level option in the same file', () => {
                fsExtra.outputJsonSync(s`${rootDir}/bsconfig.json`, {
                    strict: false,
                    compilerOptions: {
                        strict: true
                    }
                });
                const result = util.normalizeAndResolveConfig({ project: s`${rootDir}/bsconfig.json` });
                expect(result.strict).to.be.true;
                expect(result.compilerOptions.strict).to.be.true;
            });

            it('does not flag options passed programmatically (not from a bsconfig.json file)', () => {
                const result = util.normalizeAndResolveConfig({
                    sourceMap: true
                });
                const diagnostics = (result as any)._deprecationDiagnostics as Array<{ code: string }> | undefined;
                expect(diagnostics ?? []).to.be.empty;
            });

            it('deep-merges compilerOptions across an extends chain', () => {
                fsExtra.outputJsonSync(s`${rootDir}/parent.json`, {
                    compilerOptions: {
                        sourceMap: true,
                        strict: true
                    }
                });
                fsExtra.outputJsonSync(s`${rootDir}/bsconfig.json`, {
                    extends: 'parent.json',
                    compilerOptions: {
                        strictCallFunc: true
                    }
                });
                const result = util.normalizeAndResolveConfig({ project: s`${rootDir}/bsconfig.json` });
                expect(result.compilerOptions.sourceMap).to.be.true;
                expect(result.compilerOptions.strict).to.be.true;
                expect(result.compilerOptions.strictCallFunc).to.be.true;
            });

            it('lets a child compilerOptions value override the parent', () => {
                fsExtra.outputJsonSync(s`${rootDir}/parent.json`, {
                    compilerOptions: {
                        strict: true
                    }
                });
                fsExtra.outputJsonSync(s`${rootDir}/bsconfig.json`, {
                    extends: 'parent.json',
                    compilerOptions: {
                        strict: false
                    }
                });
                const result = util.normalizeAndResolveConfig({ project: s`${rootDir}/bsconfig.json` });
                expect(result.compilerOptions.strict).to.be.false;
                expect(result.strict).to.be.false;
            });

            it('resolves a compilerOptions.sourceRoot relative to the bsconfig file that declared it', () => {
                fsExtra.outputJsonSync(s`${rootDir}/bsconfig.json`, {
                    compilerOptions: {
                        sourceRoot: './src',
                        resolveSourceRoot: true
                    }
                });
                const result = util.normalizeAndResolveConfig({ project: s`${rootDir}/bsconfig.json` });
                expect(result.sourceRoot).to.eql(s`${rootDir}/src`);
            });
        });
    });

    describe('normalizeConfig', () => {
        it('sets emitDefinitions to false by default and in edge cases', () => {
            expect(util.normalizeConfig({}).emitDefinitions).to.be.false;
            expect((util as any).normalizeConfig().emitDefinitions).to.be.false;
            expect(util.normalizeConfig(<any>{ emitDefinitions: 123 }).emitDefinitions).to.be.false;
            expect(util.normalizeConfig(<any>{ emitDefinitions: undefined }).emitDefinitions).to.be.false;
            expect(util.normalizeConfig(<any>{ emitDefinitions: 'true' }).emitDefinitions).to.be.false;
        });

        it('sets pruneEmptyCodeFiles to false by default, or true if explicitly true', () => {
            expect(util.normalizeConfig({}).pruneEmptyCodeFiles).to.be.false;
            expect(util.normalizeConfig({ pruneEmptyCodeFiles: true }).pruneEmptyCodeFiles).to.be.true;
            expect(util.normalizeConfig({ pruneEmptyCodeFiles: false }).pruneEmptyCodeFiles).to.be.false;
        });

        it('sets validate to true by default, or false if explicitly false', () => {
            expect(util.normalizeConfig({}).validate).to.be.true;
            expect(util.normalizeConfig({ validate: true }).validate).to.be.true;
            expect(util.normalizeConfig({ validate: false }).validate).to.be.false;
        });

        it('loads project from disc', () => {
            fsExtra.outputFileSync(s`${tempDir}/rootDir/bsconfig.json`, `{ "outDir": "customOutDir" }`);
            let config = util.normalizeAndResolveConfig({
                project: s`${tempDir}/rootDir/bsconfig.json`
            });
            expect(
                config.outDir
            ).to.equal(
                s`${tempDir}/rootDir/customOutDir`
            );
        });

        it('loads project from disc and extends it', () => {
            //the extends file
            fsExtra.outputFileSync(s`${tempDir}/rootDir/bsconfig.base.json`, `{
                "outDir": "customOutDir",
                "rootDir": "core"
            }`);

            //the project file
            fsExtra.outputFileSync(s`${tempDir}/rootDir/bsconfig.json`, `{
                "extends": "bsconfig.base.json",
                "watch": true
            }`);

            let config = util.normalizeAndResolveConfig({ project: s`${tempDir}/rootDir/bsconfig.json` });

            expect(config.outDir).to.equal(s`${tempDir}/rootDir/customOutDir`);
            expect(config.rootDir).to.equal(s`${tempDir}/rootDir/core`);
            expect(config.watch).to.equal(true);
        });

        it('overrides parent files array with child files array', () => {
            //the parent file
            fsExtra.outputFileSync(s`${tempDir}/rootDir/bsconfig.parent.json`, `{
                "files": ["base.brs"]
            }`);

            //the project file
            fsExtra.outputFileSync(s`${tempDir}/rootDir/bsconfig.json`, `{
                "extends": "bsconfig.parent.json",
                "files": ["child.brs"]
            }`);

            let config = util.normalizeAndResolveConfig({ project: s`${tempDir}/rootDir/bsconfig.json` });

            expect(config.files).to.eql(['child.brs']);
        });

        it('catches circular dependencies', () => {
            fsExtra.outputFileSync(s`${rootDir}/bsconfig.json`, `{
                "extends": "bsconfig2.json"
            }`);
            fsExtra.outputFileSync(s`${rootDir}/bsconfig2.json`, `{
                "extends": "bsconfig.json"
            }`);

            let threw = false;
            try {
                util.normalizeAndResolveConfig({ project: s`${rootDir}/bsconfig.json` });
            } catch (e) {
                threw = true;
            }
            process.chdir(cwd);
            expect(threw).to.equal(true, 'Should have thrown an error');
            //the test passed
        });

        it('properly handles default for watch', () => {
            let config = util.normalizeAndResolveConfig({ watch: true });
            expect(config.watch).to.be.true;
        });

        it('sets default value for bslibDestinationDir', () => {
            expect(util.normalizeConfig(<any>{}).bslibDestinationDir).to.equal('source');
        });

        it('strips leading and/or trailing slashes from bslibDestinationDir', () => {
            ['source/opt', '/source/opt', 'source/opt/', '/source/opt/'].forEach(input => {
                expect(util.normalizeConfig(<any>{ bslibDestinationDir: input }).bslibDestinationDir).to.equal('source/opt');
            });
        });

        it('used default noEmit value', () => {
            let config = util.normalizeConfig({} as any);
            expect(config.noEmit).to.be.false;
        });

        it('used noEmit value over copyToStaging', () => {
            let config = util.normalizeConfig({ noEmit: true, copyToStaging: false } as any);
            expect(config.noEmit).to.be.true;
            config = util.normalizeConfig({ noEmit: false, copyToStaging: false } as any);
            expect(config.noEmit).to.be.false;
        });

        it('used copyToStaging when noEmit is not present', () => {
            let config = util.normalizeConfig({ copyToStaging: true } as any);
            expect(config.noEmit).to.be.false;
            config = util.normalizeConfig({ copyToStaging: false } as any);
            expect(config.noEmit).to.be.true;
        });

        it('defaults outDir to ./out', () => {
            let config = util.normalizeConfig({} as any);
            expect(config.outDir).to.equal('./out');
        });

        it('uses stagingDir when outDir is not provided', () => {
            let config = util.normalizeConfig({ stagingDir: 'staging' } as any);
            expect(config.outDir).to.equal('staging');
        });

        it('uses stagingFolderPath when outDir is not provided', () => {
            let config = util.normalizeConfig({ stagingFolderPath: 'stagingPath' } as any);
            expect(config.outDir).to.equal('stagingPath');
        });

        it('uses outDir when stagingDir is provided', () => {
            let config = util.normalizeConfig({ outDir: 'outTest', stagingDir: 'staging' } as any);
            expect(config.outDir).to.equal('outTest');
        });

        it('uses outDir when stagingFolderPath is provided', () => {
            let config = util.normalizeConfig({ outDir: 'outTest', stagingFolderPath: 'stagingPath' } as any);
            expect(config.outDir).to.equal('outTest');
        });

        it('uses outDir when stagingFolderPath and stagingDir are provided', () => {
            let config = util.normalizeConfig({ outDir: 'outTest', stagingDir: 'staging', stagingFolderPath: 'stagingPath' } as any);
            expect(config.outDir).to.equal('outTest');
        });

        it('sets correct strict* values when strict is true', () => {
            let config = util.normalizeConfig({ strict: true } as any);
            expect(config.strict).to.be.true;
            expect(config.strictCallFunc).to.be.true;
            expect(config.strictNodeMembers).to.be.true;
        });

        it('allows strict* values to override strict', () => {
            let config = util.normalizeConfig({ strict: true, strictCallFunc: false, strictNodeMembers: false } as any);
            expect(config.strict).to.be.true;
            expect(config.strictCallFunc).to.be.false;
            //expect(config.strictNodeMembers).to.be.false;
        });

        it('defaults strict* values to false when strict is not set', () => {
            let config = util.normalizeConfig({} as any);
            expect(config.strict).to.be.false;
            expect(config.strictCallFunc).to.be.false;
            expect(config.strictNodeMembers).to.be.false;
        });
    });

    describe('areArraysEqual', () => {
        /**
         * Determine if two arrays containing primitive values are equal.
         * This considers order and compares by equality.
         */
        function areArraysEqual(arr1: any[], arr2: any[]) {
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

        it('finds equal arrays', () => {
            expect(areArraysEqual([1, 2], [1, 2])).to.be.true;
            expect(areArraysEqual(['cat', 'dog'], ['cat', 'dog'])).to.be.true;
        });
        it('detects non-equal arrays', () => {
            expect(areArraysEqual([1, 2], [1])).to.be.false;
            expect(areArraysEqual([1, 2], [2])).to.be.false;
            expect(areArraysEqual([2], [1])).to.be.false;
            expect(areArraysEqual([2], [0])).to.be.false;
            expect(areArraysEqual(['cat', 'dog'], ['cat', 'dog', 'mouse'])).to.be.false;
            expect(areArraysEqual(['cat', 'dog'], ['dog', 'cat'])).to.be.false;
        });
    });

    describe('getPkgPathFromTarget', () => {
        it('works with both types of separators', () => {
            expect(util.getPkgPathFromTarget('components/component1.xml', '../lib.brs')).to.equal('lib.brs');
            expect(util.getPkgPathFromTarget('components\\component1.xml', '../lib.brs')).to.equal('lib.brs');
        });

        it('resolves single dot directory', () => {
            expect(util.getPkgPathFromTarget('components/component1.xml', './lib.brs')).to.equal(s`components/lib.brs`);
        });

        it('resolves absolute pkg paths as relative paths', () => {
            expect(util.getPkgPathFromTarget('components/component1.xml', 'pkg:/source/lib.brs')).to.equal(s`source/lib.brs`);
            expect(util.getPkgPathFromTarget('components/component1.xml', 'pkg:/lib.brs')).to.equal(`lib.brs`);
        });

        it('resolves gracefully for invalid values', () => {
            expect(util.getPkgPathFromTarget('components/component1.xml', 'pkg:/')).to.equal(null);
            expect(util.getPkgPathFromTarget('components/component1.xml', 'pkg:')).to.equal(null);
            expect(util.getPkgPathFromTarget('components/component1.xml', 'pkg')).to.equal(s`components/pkg`);
        });

        it('supports pkg:/ and libpkg:/', () => {
            expect(util.getPkgPathFromTarget('components/component1.xml', 'pkg:/source/lib.brs')).to.equal(s`source/lib.brs`);
            expect(util.getPkgPathFromTarget('components/component1.xml', 'libpkg:/source/lib.brs')).to.equal(s`source/lib.brs`);
        });

        it('works case insensitive', () => {
            expect(util.getPkgPathFromTarget('components/component1.xml', 'PKG:/source/lib.brs')).to.equal(s`source/lib.brs`);
            expect(util.getPkgPathFromTarget('components/component1.xml', 'LIBPKG:/source/lib.brs')).to.equal(s`source/lib.brs`);
        });
    });

    describe('computeRenamedReferencePath', () => {
        it('preserves pkg:/ scheme when original used it', () => {
            expect(
                util.computeRenamedReferencePath('pkg:/source/old.bs', 'source/main.bs', s`source/new.bs`)
            ).to.equal('pkg:/source/new.bs');
        });
        it('preserves libpkg:/ scheme', () => {
            expect(
                util.computeRenamedReferencePath('libpkg:/source/old.bs', 'source/main.bs', s`source/new.bs`)
            ).to.equal('libpkg:/source/new.bs');
        });
        it('recomputes a relative path within the same folder', () => {
            expect(
                util.computeRenamedReferencePath('old.bs', s`source/main.bs`, s`source/new.bs`)
            ).to.equal('new.bs');
        });
        it('recomputes a relative path across folders', () => {
            expect(
                util.computeRenamedReferencePath('../lib/old.bs', s`source/main.bs`, s`utils/new.bs`)
            ).to.equal('../utils/new.bs');
        });
        it('always emits forward slashes regardless of platform', () => {
            const result = util.computeRenamedReferencePath('pkg:/a/b.bs', s`a/main.bs`, s`a/c/d.bs`);
            expect(result).to.not.contain('\\');
        });
        it('returns null for empty input', () => {
            expect(util.computeRenamedReferencePath('', 'a.bs', 'b.bs')).to.be.null;
        });
    });

    describe('getRelativePath', () => {
        it('works when both files are at the root', () => {
            expect(util.getRelativePath('file.xml', 'file.brs')).to.equal('file.brs');
        });
        it('works when both files are in subfolder', () => {
            expect(util.getRelativePath('sub/file.xml', 'sub/file.brs')).to.equal('file.brs');
        });
        it('works when source in root, target in subdir', () => {
            expect(util.getRelativePath('file.xml', 'sub/file.brs')).to.equal(s`sub/file.brs`);
        });
        it('works when source in sub, target in root', () => {
            expect(util.getRelativePath('sub/file.xml', 'file.brs')).to.equal(s`../file.brs`);
        });
        it('works when source and target are in different subs', () => {
            expect(util.getRelativePath('sub1/file.xml', 'sub2/file.brs')).to.equal(s`../sub2/file.brs`);
        });
    });

    describe('pushAll', () => {
        it('appends items in order and returns the target', () => {
            const target = [1, 2];
            expect(util.pushAll(target, [3, 4])).to.equal(target);
            expect(target).to.eql([1, 2, 3, 4]);
        });

        it('handles arrays too large to spread into push', () => {
            const items = new Array<number>(500_000).fill(1);
            expect(() => [].push(...items)).to.throw(RangeError);
            expect(util.pushAll([0], items)).to.be.lengthOf(500_001);
        });
    });

    describe('getTextForRange', () => {
        const testArray = ['The quick', 'brown fox', 'jumps over', 'the lazy dog'];
        const testString = testArray.join('\n');
        it('should work if string is passed in', () => {
            const result = util.getTextForRange(testString, Range.create(0, 0, 1, 5));
            expect(result).to.equal('The quick\nbrown');
        });

        it('should work if array is passed in', () => {
            const result = util.getTextForRange(testArray, Range.create(0, 0, 1, 5));
            expect(result).to.equal('The quick\nbrown');
        });

        it('should work if start and end are on the same line', () => {
            const result = util.getTextForRange(testArray, Range.create(0, 4, 0, 7));
            expect(result).to.equal('qui');
        });
    });

    describe('comparePositionToRange', () => {
        it('does not crash on undefined props', () => {
            expect(
                util.comparePositionToRange(undefined, util.createRange(0, 0, 0, 0))
            ).to.eql(0);
            expect(
                util.comparePositionToRange(util.createPosition(1, 1), undefined)
            ).to.eql(0);
        });

        it('correctly compares positions to ranges with one line range line', () => {
            let range = Range.create(1, 10, 1, 15);
            expect(util.comparePositionToRange(Position.create(0, 13), range)).to.equal(-1);
            expect(util.comparePositionToRange(Position.create(1, 1), range)).to.equal(-1);
            expect(util.comparePositionToRange(Position.create(1, 9), range)).to.equal(-1);
            expect(util.comparePositionToRange(Position.create(1, 10), range)).to.equal(0);
            expect(util.comparePositionToRange(Position.create(1, 13), range)).to.equal(0);
            expect(util.comparePositionToRange(Position.create(1, 15), range)).to.equal(0);
            expect(util.comparePositionToRange(Position.create(1, 16), range)).to.equal(1);
            expect(util.comparePositionToRange(Position.create(2, 10), range)).to.equal(1);
        });
        it('correctly compares positions to ranges with multiline range', () => {
            let range = Range.create(1, 10, 3, 15);
            expect(util.comparePositionToRange(Position.create(0, 13), range)).to.equal(-1);
            expect(util.comparePositionToRange(Position.create(1, 1), range)).to.equal(-1);
            expect(util.comparePositionToRange(Position.create(1, 9), range)).to.equal(-1);
            expect(util.comparePositionToRange(Position.create(1, 10), range)).to.equal(0);
            expect(util.comparePositionToRange(Position.create(1, 13), range)).to.equal(0);
            expect(util.comparePositionToRange(Position.create(1, 15), range)).to.equal(0);
            expect(util.comparePositionToRange(Position.create(2, 0), range)).to.equal(0);
            expect(util.comparePositionToRange(Position.create(2, 10), range)).to.equal(0);
            expect(util.comparePositionToRange(Position.create(2, 13), range)).to.equal(0);
            expect(util.comparePositionToRange(Position.create(3, 0), range)).to.equal(0);
            expect(util.comparePositionToRange(Position.create(3, 10), range)).to.equal(0);
            expect(util.comparePositionToRange(Position.create(3, 13), range)).to.equal(0);
            expect(util.comparePositionToRange(Position.create(3, 16), range)).to.equal(1);
            expect(util.comparePositionToRange(Position.create(4, 10), range)).to.equal(1);
        });
    });
    describe('getExtension', () => {
        it('handles edge cases', () => {
            expect(util.getExtension('main.bs')).to.eql('.bs');
            expect(util.getExtension('main.brs')).to.eql('.brs');
            expect(util.getExtension('main.spec.bs')).to.eql('.bs');
            expect(util.getExtension('main.d.bs')).to.eql('.d.bs');
            expect(util.getExtension('main.xml')).to.eql('.xml');
            expect(util.getExtension('main.component.xml')).to.eql('.xml');
        });
    });

    describe('loadPlugins', () => {

        let pluginPath: string;
        let id = 1;

        beforeEach(() => {
            // `require` caches plugins, so generate a unique plugin name for every test
            pluginPath = `${tempDir}/plugin${id++}.js`;
        });

        it('shows warning when loading plugin with old "object" format', () => {
            fsExtra.writeFileSync(pluginPath, `
                module.exports = {
                    name: 'AwesomePlugin'
                };
            `);
            const stub = sinon.stub(console, 'warn').callThrough();
            const entries = util.loadPlugins(cwd, [pluginPath]);
            expect(entries[0].plugin.name).to.eql('AwesomePlugin');
            expect(stub.callCount).to.equal(1);
        });

        it('shows warning when loading plugin with old "object" format and exports.default', () => {
            fsExtra.writeFileSync(pluginPath, `
                module.exports.default = {
                    name: 'AwesomePlugin'
                };
            `);
            const stub = sinon.stub(console, 'warn').callThrough();
            const entries = util.loadPlugins(cwd, [pluginPath]);
            expect(entries[0].plugin.name).to.eql('AwesomePlugin');
            expect(stub.callCount).to.equal(1);
        });

        it('loads plugin with factory pattern', () => {
            fsExtra.writeFileSync(pluginPath, `
                module.exports = function() {
                    return {
                        name: 'AwesomePlugin'
                    };
                };
            `);
            const stub = sinon.stub(console, 'warn').callThrough();
            const entries = util.loadPlugins(cwd, [pluginPath]);
            expect(entries[0].plugin.name).to.eql('AwesomePlugin');
            //does not warn about factory pattern
            expect(stub.callCount).to.equal(0);
        });

        it('loads plugin with factory pattern and `default`', () => {
            fsExtra.writeFileSync(pluginPath, `
                module.exports.default = function() {
                    return {
                        name: 'AwesomePlugin'
                    };
                };
            `);
            const stub = sinon.stub(console, 'warn').callThrough();
            const entries = util.loadPlugins(cwd, [pluginPath]);
            expect(entries[0].plugin.name).to.eql('AwesomePlugin');
            //does not warn about factory pattern
            expect(stub.callCount).to.equal(0);
        });

        it('passes factory options', () => {
            fsExtra.writeFileSync(pluginPath, `
                module.exports.default = function(options) {
                    return {
                        name: 'AwesomePlugin',
                        initOptions: options
                    };
                };
            `);
            sinon.stub(console, 'warn').callThrough();
            const entries = util.loadPlugins(cwd, [pluginPath]);
            expect((entries[0].plugin as any).initOptions).to.eql({
                version: util.getBrighterScriptVersion()
            });
        });

        it('returns undefined config for string plugin entries', () => {
            fsExtra.writeFileSync(pluginPath, `
                module.exports = function() {
                    return { name: 'AwesomePlugin' };
                };
            `);
            sinon.stub(console, 'warn').callThrough();
            const entries = util.loadPlugins(cwd, [pluginPath]);
            expect(entries[0].config).to.be.undefined;
        });

        it('overrides plugin name when entry has a name property', () => {
            fsExtra.writeFileSync(pluginPath, `
                module.exports = function() {
                    return { name: 'OriginalName' };
                };
            `);
            sinon.stub(console, 'warn').callThrough();
            const entries = util.loadPlugins(cwd, [{ src: pluginPath, name: 'OverriddenName' }]);
            expect(entries[0].plugin.name).to.eql('OverriddenName');
        });

        it('does not override plugin name when entry has no name property', () => {
            fsExtra.writeFileSync(pluginPath, `
                module.exports = function() {
                    return { name: 'OriginalName' };
                };
            `);
            sinon.stub(console, 'warn').callThrough();
            const entries = util.loadPlugins(cwd, [{ src: pluginPath }]);
            expect(entries[0].plugin.name).to.eql('OriginalName');
        });

        it('returns inline object config for object plugin entries', () => {
            fsExtra.writeFileSync(pluginPath, `
                module.exports = function() {
                    return { name: 'AwesomePlugin' };
                };
            `);
            sinon.stub(console, 'warn').callThrough();
            const entries = util.loadPlugins(cwd, [{ src: pluginPath, config: { foo: 'bar', count: 42 } }]);
            expect(entries[0].plugin.name).to.eql('AwesomePlugin');
            expect(entries[0].config).to.eql({ foo: 'bar', count: 42 });
        });

        it('loads config from a JSONC file path', () => {
            fsExtra.writeFileSync(pluginPath, `
                module.exports = function() {
                    return { name: 'AwesomePlugin' };
                };
            `);
            const configPath = `${tempDir}/plugin-config.json`;
            fsExtra.writeFileSync(configPath, `{ "key": "value", "num": 99 }`);
            sinon.stub(console, 'warn').callThrough();
            const entries = util.loadPlugins(cwd, [{ src: pluginPath, config: configPath }]);
            expect(entries[0].config).to.eql({ key: 'value', num: 99 });
        });

        it('loads config from a JSONC file with comments', () => {
            fsExtra.writeFileSync(pluginPath, `
                module.exports = function() {
                    return { name: 'AwesomePlugin' };
                };
            `);
            const configPath = `${tempDir}/plugin-config.jsonc`;
            fsExtra.writeFileSync(configPath, `{
                // this is a comment
                "enabled": true,
                "level": "verbose" /* another comment */
            }`);
            sinon.stub(console, 'warn').callThrough();
            const entries = util.loadPlugins(cwd, [{ src: pluginPath, config: configPath }]);
            expect(entries[0].config).to.eql({ enabled: true, level: 'verbose' });
        });

        it('resolves relative config file paths against cwd', () => {
            fsExtra.writeFileSync(pluginPath, `
                module.exports = function() {
                    return { name: 'AwesomePlugin' };
                };
            `);
            const configPath = `${tempDir}/plugin-config.json`;
            fsExtra.writeFileSync(configPath, `{ "mode": "test" }`);
            sinon.stub(console, 'warn').callThrough();
            // pass a relative path from cwd
            const entries = util.loadPlugins(tempDir, [{ src: pluginPath, config: 'plugin-config.json' }]);
            expect(entries[0].config).to.eql({ mode: 'test' });
        });

        it('throws when config file path does not exist', () => {
            fsExtra.writeFileSync(pluginPath, `
                module.exports = function() {
                    return { name: 'AwesomePlugin' };
                };
            `);
            sinon.stub(console, 'warn').callThrough();
            expect(() => {
                util.loadPlugins(cwd, [{ src: pluginPath, config: 'does-not-exist.json' }]);
            }).to.throw;
        });

        it('calls onError when a plugin fails to load', () => {
            const errors: string[] = [];
            util.loadPlugins(cwd, ['nonexistent-plugin-module'], (pathOrModule, err) => {
                errors.push(pathOrModule);
            });
            expect(errors).to.eql(['nonexistent-plugin-module']);
        });
    });

    describe('deepMerge', () => {
        it('merges top-level keys from source into target', () => {
            expect(util.deepMerge({ a: 1 }, { b: 2 })).to.eql({ a: 1, b: 2 });
        });

        it('source values overwrite target values', () => {
            expect(util.deepMerge({ a: 1 }, { a: 99 })).to.eql({ a: 99 });
        });

        it('recursively merges nested objects', () => {
            expect(util.deepMerge(
                { foo: { a: 1, b: 2 } },
                { foo: { a: 99 } }
            )).to.eql({ foo: { a: 99, b: 2 } });
        });

        it('handles deeply nested merges', () => {
            expect(util.deepMerge(
                { foo: { bar: { a: 1, b: 2 } } },
                { foo: { bar: { a: 99 } } }
            )).to.eql({ foo: { bar: { a: 99, b: 2 } } });
        });

        it('source array replaces target array (no element-wise merge)', () => {
            expect(util.deepMerge({ arr: [1, 2, 3] }, { arr: [4, 5] })).to.eql({ arr: [4, 5] });
        });

        it('does not mutate the target object', () => {
            const target = { a: 1, nested: { x: 1 } };
            util.deepMerge(target, { a: 2, nested: { x: 9 } });
            expect(target).to.eql({ a: 1, nested: { x: 1 } });
        });

        it('handles empty source', () => {
            expect(util.deepMerge({ a: 1 }, {})).to.eql({ a: 1 });
        });

        it('handles empty target', () => {
            expect(util.deepMerge({}, { a: 1 })).to.eql({ a: 1 });
        });
    });

    describe('extractPluginEntriesFromArgv', () => {
        it('returns empty entries when no --plugin pairs are present', () => {
            const result = util.extractPluginEntriesFromArgv(['--watch', '--rootDir', './src']);
            expect(result.pluginEntries).to.eql([]);
            expect(result.remainingArgv).to.eql(['--watch', '--rootDir', './src']);
        });

        it('captures a src+name pair', () => {
            const result = util.extractPluginEntriesFromArgv(['--plugin', '@rokucommunity/bslint', 'bslint']);
            expect(result.pluginEntries).to.eql([{ src: '@rokucommunity/bslint', name: 'bslint' }]);
            expect(result.remainingArgv).to.eql([]);
        });

        it('captures a src-only --plugin when at end of args', () => {
            const result = util.extractPluginEntriesFromArgv(['--plugin', '@rokucommunity/bslint']);
            expect(result.pluginEntries).to.eql([{ src: '@rokucommunity/bslint' }]);
            expect(result.remainingArgv).to.eql([]);
        });

        it('captures a src-only --plugin when followed by another flag', () => {
            const result = util.extractPluginEntriesFromArgv(['--plugin', '@rokucommunity/bslint', '--watch']);
            expect(result.pluginEntries).to.eql([{ src: '@rokucommunity/bslint' }]);
            expect(result.remainingArgv).to.eql(['--watch']);
        });

        it('supports the --plugin=src single-token form (no inline name)', () => {
            const result = util.extractPluginEntriesFromArgv(['--plugin=@rokucommunity/bslint', '--watch']);
            expect(result.pluginEntries).to.eql([{ src: '@rokucommunity/bslint' }]);
            expect(result.remainingArgv).to.eql(['--watch']);
        });

        it('handles multiple --plugin pairs', () => {
            const result = util.extractPluginEntriesFromArgv([
                '--plugin', '@rokucommunity/bslint', 'bslint',
                '--plugin', './scripts/local.js', 'mylocal',
                '--watch'
            ]);
            expect(result.pluginEntries).to.eql([
                { src: '@rokucommunity/bslint', name: 'bslint' },
                { src: './scripts/local.js', name: 'mylocal' }
            ]);
            expect(result.remainingArgv).to.eql(['--watch']);
        });

        it('leaves --plugin.<id>... override keys alone', () => {
            const result = util.extractPluginEntriesFromArgv([
                '--plugin.bslint.enabled=false',
                '--plugin.bslint.rules.noUnderscores=warn'
            ]);
            expect(result.pluginEntries).to.eql([]);
            expect(result.remainingArgv).to.eql([
                '--plugin.bslint.enabled=false',
                '--plugin.bslint.rules.noUnderscores=warn'
            ]);
        });

        it('coexists with --plugin pairs and --plugin.<id>... overrides in the same argv', () => {
            const result = util.extractPluginEntriesFromArgv([
                '--plugin', '@rokucommunity/bslint', 'bslint',
                '--plugin.bslint.enabled=false',
                '--watch'
            ]);
            expect(result.pluginEntries).to.eql([{ src: '@rokucommunity/bslint', name: 'bslint' }]);
            expect(result.remainingArgv).to.eql(['--plugin.bslint.enabled=false', '--watch']);
        });

        it('throws when --plugin is the last argument', () => {
            expect(() => util.extractPluginEntriesFromArgv(['--watch', '--plugin'])).to.throw(/--plugin requires a source/);
        });

        it('throws when --plugin is followed immediately by another flag', () => {
            expect(() => util.extractPluginEntriesFromArgv(['--plugin', '--watch'])).to.throw(/--plugin requires a source/);
        });

        it('throws when --plugin= has an empty source', () => {
            expect(() => util.extractPluginEntriesFromArgv(['--plugin='])).to.throw(/non-empty source/);
        });

        it('does not consume --plugins (plural) array entries', () => {
            const result = util.extractPluginEntriesFromArgv(['--plugins', 'a', 'b', 'c']);
            expect(result.pluginEntries).to.eql([]);
            expect(result.remainingArgv).to.eql(['--plugins', 'a', 'b', 'c']);
        });
    });

    describe('parsePluginOverrideKey', () => {
        it('parses simple id with a single property', () => {
            expect(util.parsePluginOverrideKey('bslint.enabled')).to.eql({ id: 'bslint', path: ['enabled'] });
        });

        it('parses id with no dotted path', () => {
            expect(util.parsePluginOverrideKey('bslint')).to.eql({ id: 'bslint', path: [] });
        });

        it('parses nested property path', () => {
            expect(util.parsePluginOverrideKey('bslint.rules.noUnderscores')).to.eql({ id: 'bslint', path: ['rules', 'noUnderscores'] });
        });

        it('treats `@` and `/` as part of the id when unquoted', () => {
            expect(util.parsePluginOverrideKey('@rokucommunity/bslint.enabled')).to.eql({ id: '@rokucommunity/bslint', path: ['enabled'] });
        });

        it('honors quoted id segment to include dots', () => {
            expect(util.parsePluginOverrideKey('"my-module.with.dots".enabled')).to.eql({ id: 'my-module.with.dots', path: ['enabled'] });
        });

        it('honors quoted property segment to include dots', () => {
            expect(util.parsePluginOverrideKey('bslint."rules.no-underscores"')).to.eql({ id: 'bslint', path: ['rules.no-underscores'] });
        });

        it('honors quoting on any combination of segments', () => {
            expect(util.parsePluginOverrideKey('"a.b"."c.d"."e.f"')).to.eql({ id: 'a.b', path: ['c.d', 'e.f'] });
        });

        it('returns undefined for empty input', () => {
            expect(util.parsePluginOverrideKey('')).to.be.undefined;
        });

        it('returns undefined for unterminated quote', () => {
            expect(util.parsePluginOverrideKey('"unterminated')).to.be.undefined;
        });

        it('returns undefined when a quoted segment is not followed by a dot or end-of-string', () => {
            expect(util.parsePluginOverrideKey('"id"extra.foo')).to.be.undefined;
        });

        it('returns undefined for a trailing dot', () => {
            expect(util.parsePluginOverrideKey('bslint.')).to.be.undefined;
        });
    });

    describe('extractPluginOverridesFromArgv', () => {
        it('returns empty object when no plugin keys are present', () => {
            expect(util.extractPluginOverridesFromArgv({ foo: 'bar', _: [] })).to.eql({});
        });

        it('ignores keys that do not start with `plugin.`', () => {
            expect(util.extractPluginOverridesFromArgv({
                plugins: ['a', 'b'],
                pluginOverrides: 'ignored'
            })).to.eql({});
        });

        it('extracts a single merge override', () => {
            expect(util.extractPluginOverridesFromArgv({
                'plugin.bslint.enabled': false
            })).to.eql({
                bslint: { merge: { enabled: false } }
            });
        });

        it('extracts a nested merge override', () => {
            expect(util.extractPluginOverridesFromArgv({
                'plugin.bslint.rules.noUnderscores': true
            })).to.eql({
                bslint: { merge: { rules: { noUnderscores: true } } }
            });
        });

        it('combines multiple merge overrides for the same id', () => {
            expect(util.extractPluginOverridesFromArgv({
                'plugin.bslint.enabled': false,
                'plugin.bslint.rules.noUnderscores': true
            })).to.eql({
                bslint: { merge: { enabled: false, rules: { noUnderscores: true } } }
            });
        });

        it('treats a bare --plugin.<id>=<value> as a replace', () => {
            expect(util.extractPluginOverridesFromArgv({
                'plugin.bslint': './bslint.jsonc'
            })).to.eql({
                bslint: { replace: './bslint.jsonc' }
            });
        });

        it('keeps both replace and merge entries for the same id (regardless of cli order)', () => {
            expect(util.extractPluginOverridesFromArgv({
                'plugin.bslint': './bslint.jsonc',
                'plugin.bslint.enabled': false
            })).to.eql({
                bslint: { replace: './bslint.jsonc', merge: { enabled: false } }
            });
        });

        it('handles quoted id with dots', () => {
            expect(util.extractPluginOverridesFromArgv({
                'plugin."my.id".foo': 'bar'
            })).to.eql({
                'my.id': { merge: { foo: 'bar' } }
            });
        });

        it('handles scoped npm package id without quoting', () => {
            expect(util.extractPluginOverridesFromArgv({
                'plugin.@rokucommunity/bslint.enabled': true
            })).to.eql({
                '@rokucommunity/bslint': { merge: { enabled: true } }
            });
        });

        it('does not pick up `plugins.foo` (plural) keys', () => {
            expect(util.extractPluginOverridesFromArgv({
                'plugins.foo': 'bar'
            })).to.eql({});
        });
    });

    describe('getLocation', () => {
        function getRanges(code: string) {
            return Lexer.scan(code).tokens.map(x => [x.kind, util.getLocation(x)?.range]);
        }

        it('returns undefined for synthetic items', () => {
            expect(util.getLocation(bscFactory.ast.brs.createToken(TokenKind.Identifier, 'a'))).to.be.undefined;
            expect(util.getLocation(undefined)).to.be.undefined;
        });

        it('uses the uri from the source', () => {
            const token = Lexer.scan('a', { srcPath: s`${rootDir}/source/main.brs` }).tokens[0];
            expect(util.getLocation(token).uri).to.eql(util.pathToUri(s`${rootDir}/source/main.brs`));
        });

        it('keeps a LF newline token on its own line', () => {
            expect(getRanges('a\nb')).to.eql([
                [TokenKind.Identifier, util.createRange(0, 0, 0, 1)],
                [TokenKind.Newline, util.createRange(0, 1, 0, 2)],
                [TokenKind.Identifier, util.createRange(1, 0, 1, 1)],
                [TokenKind.Eof, util.createRange(1, 1, 1, 2)]
            ]);
        });

        it('keeps a CRLF newline token on its own line', () => {
            expect(getRanges('a\r\nb')).to.eql([
                [TokenKind.Identifier, util.createRange(0, 0, 0, 1)],
                [TokenKind.Newline, util.createRange(0, 1, 0, 3)],
                [TokenKind.Identifier, util.createRange(1, 0, 1, 1)],
                [TokenKind.Eof, util.createRange(1, 1, 1, 2)]
            ]);
        });

        it('handles a trailing newline at the end of the file', () => {
            expect(getRanges('a\n')).to.eql([
                [TokenKind.Identifier, util.createRange(0, 0, 0, 1)],
                [TokenKind.Newline, util.createRange(0, 1, 0, 2)],
                [TokenKind.Eof, util.createRange(1, 0, 1, 1)]
            ]);
        });

        it('counts surrogate pairs as two characters', () => {
            const tokens = Lexer.scan('x = "😀" + y').tokens;
            expect(util.getLocation(tokens.find(x => x.text === 'y')).range).to.eql(util.createRange(0, 11, 0, 12));
        });

        it('tracks lines through multi-line template strings', () => {
            // eslint-disable-next-line no-template-curly-in-string
            const tokens = Lexer.scan('x = `one\ntwo ${y}\r\nthree`\nz').tokens;
            expect(util.getLocation(tokens.find(x => x.text === 'y')).range).to.eql(util.createRange(1, 6, 1, 7));
            expect(util.getLocation(tokens.find(x => x.text === 'z')).range).to.eql(util.createRange(3, 0, 3, 1));
        });

        it('handles the split `elseif` tokens', () => {
            const tokens = Lexer.scan('if a then\nelseif b then\nend if').tokens;
            expect(util.getLocation(tokens.find(x => x.kind === TokenKind.Else)).range).to.eql(util.createRange(1, 0, 1, 4));
            expect(util.getLocation(tokens.filter(x => x.kind === TokenKind.If)[1]).range).to.eql(util.createRange(1, 4, 1, 6));
        });

        it('handles the split `exitwhile` tokens', () => {
            const { ast } = Parser.parse('sub main()\n    while true\n        exitwhile\n    end while\nend sub');
            const exitStatement = ast.findChild<ExitStatement>(isExitStatement);
            expect(util.getLocation(exitStatement.tokens.exit).range).to.eql(util.createRange(2, 8, 2, 12));
            expect(util.getLocation(exitStatement.tokens.loopType).range).to.eql(util.createRange(2, 12, 2, 17));
        });

        it('builds locations for multi-line nodes', () => {
            const { ast } = Parser.parse('sub main()\r\n    print 1\r\nend sub');
            expect(util.getLocation(ast.statements[0]).range).to.eql(util.createRange(0, 0, 2, 7));
        });

        it('ends an empty print statement on its own line', () => {
            const { ast } = Parser.parse('sub main()\n    print\n    x = 1\nend sub');
            const print = (ast.statements[0] as FunctionStatement).func.body.statements[0];
            expect(util.getLocation(print).range).to.eql(util.createRange(1, 4, 1, 9));
        });

        it('ends a `new` without a class name on its own line', () => {
            const { ast } = Parser.parse('sub main()\n    new\n    x = 1\nend sub', { mode: ParseMode.BrighterScript });
            const statement = (ast.statements[0] as FunctionStatement).func.body.statements[0];
            expect(util.getLocation(statement).range.end.line).to.eql(1);
        });
    });

    describe('setBounds', () => {
        it('uses the min start and max end of the locatables', () => {
            const result = util.setBounds({} as Locatable, testLocatable(1, 5, 1, 8), undefined, testLocatable(0, 2, 0, 4), bscFactory.ast.brs.createToken(TokenKind.Identifier, 'synthetic'));
            expect(util.getLocation(result).range).to.eql(util.createRange(0, 2, 1, 8));
        });

        it('ignores locatables from a different source', () => {
            const other = Lexer.scan('\n\nabcdef').tokens[2];
            const result = util.setBounds({} as Locatable, testLocatable(0, 2, 0, 4), other);
            expect(util.getLocation(result).range).to.eql(util.createRange(0, 2, 0, 4));
        });

        it('prefers a source with a uri over one parsed from a snippet, no matter the order', () => {
            const real = Lexer.scan('\n\nabcdef', { srcPath: s`${rootDir}/source/main.brs` }).tokens[2];
            const snippet = Lexer.scan('xyz').tokens[0];
            expect(util.getLocation(util.setBounds({} as Locatable, snippet, real))).to.eql(util.getLocation(real));
            expect(util.getLocation(util.setBounds({} as Locatable, real, snippet))).to.eql(util.getLocation(real));
        });

        it('clears the bounds when nothing has a source', () => {
            const result = util.setBounds({ startPosition: 1, endPosition: 2, sourceInfo: testLocatable(0, 0, 0, 0).sourceInfo }, bscFactory.ast.brs.createToken(TokenKind.Identifier, 'a'));
            expect(result).to.eql({ startPosition: undefined, endPosition: undefined, sourceInfo: undefined });
        });

        it('does not end at the start of the next line when the last locatable is a LF newline', () => {
            const tokens = Lexer.scan('print\nx').tokens;
            const result = util.setBounds({} as Locatable, tokens[0], tokens[1]);
            expect(util.getLocation(result).range).to.eql(util.createRange(0, 0, 0, 5));
        });

        it('does not end at the start of the next line when the last locatable is a CRLF newline', () => {
            const tokens = Lexer.scan('print\r\nx').tokens;
            const result = util.setBounds({} as Locatable, tokens[0], tokens[1]);
            expect(util.getLocation(result).range).to.eql(util.createRange(0, 0, 0, 5));
        });
    });

    describe('getContentEnd', () => {
        it('excludes trailing newlines', () => {
            const tokens = Lexer.scan('a\nb\r\nc').tokens;
            expect(tokens.map(x => [x.text, util.getContentEnd(x)])).to.eql([
                ['a', 1],
                ['\n', 1],
                ['b', 3],
                ['\r\n', 3],
                ['c', 6],
                ['', 7]
            ]);
        });

        it('uses the end for nodes', () => {
            expect(util.getContentEnd(testLocatable(0, 2, 0, 4))).to.eql(4);
        });
    });

    describe('getStartPosition', () => {
        it('matches the start of getLocation', () => {
            const tokens = Lexer.scan('a\n  bb\r\n    ccc').tokens;
            for (const token of tokens) {
                expect(util.getStartPosition(token)).to.eql(util.getLocation(token).range.start);
            }
        });

        it('returns undefined for synthetic items', () => {
            expect(util.getStartPosition(bscFactory.ast.brs.createToken(TokenKind.Identifier, 'a'))).to.be.undefined;
            expect(util.getStartPosition(undefined)).to.be.undefined;
        });
    });

    describe('firstLocatable', () => {
        it('returns the first item that has a sourceInfo', () => {
            const [a, b] = Lexer.scan('a b').tokens;
            const synthetic = bscFactory.ast.brs.createToken(TokenKind.Identifier, 'c');
            expect(util.firstLocatable(undefined, synthetic, a, b)).to.equal(a);
            expect(util.firstLocatable(b, a)).to.equal(b);
        });

        it('returns undefined when nothing has a sourceInfo', () => {
            expect(util.firstLocatable(undefined, bscFactory.ast.brs.createToken(TokenKind.Identifier, 'c'))).to.be.undefined;
            expect(util.firstLocatable()).to.be.undefined;
        });
    });

    describe('getOffset', () => {
        const source = Lexer.scan('ab\ncd\nef').tokens[0].sourceInfo;

        it('converts positions to offsets', () => {
            expect(util.getOffset(source, util.createPosition(0, 0))).to.eql(0);
            expect(util.getOffset(source, util.createPosition(1, 1))).to.eql(4);
            expect(util.getOffset(source, util.createPosition(2, 2))).to.eql(8);
        });

        it('clamps characters past the end of the line to that line', () => {
            expect(util.getOffset(source, util.createPosition(0, 99))).to.eql(2);
        });

        it('returns undefined for a missing source or line', () => {
            expect(util.getOffset(undefined, util.createPosition(0, 0))).to.be.undefined;
            expect(util.getOffset(source, util.createPosition(99, 0))).to.be.undefined;
            expect(util.getOffset(source, undefined)).to.be.undefined;
        });
    });

    describe('setLocation', () => {
        const srcPath = s`${rootDir}/source/main.brs`;

        it('maps the location into the source, so it combines with that source', () => {
            const tokens = Lexer.scan('a = 1\nbb = 2', { srcPath: srcPath }).tokens;
            const sourceInfo = tokens[0].sourceInfo;
            const location = util.createLocation(1, 0, 1, 2, sourceInfo.uri);
            const result = util.setLocation({} as Locatable, location, sourceInfo);
            expect(result.sourceInfo).to.equal(sourceInfo);
            expect(result.startPosition).to.eql(6);
            expect(result.endPosition).to.eql(8);
            expect(util.getLocation(result)).to.eql(location);
            expect(util.getLocation(util.setBounds({} as Locatable, tokens[0], result)).range).to.eql(util.createRange(0, 0, 1, 2));
        });

        it('clears the position when given no location or source', () => {
            const sourceInfo = Lexer.scan('a = 1', { srcPath: srcPath }).tokens[0].sourceInfo;
            expect(util.setLocation(testLocatable(0, 0, 0, 1), undefined, sourceInfo)).to.include({ startPosition: undefined, endPosition: undefined, sourceInfo: undefined });
            expect(util.setLocation(testLocatable(0, 0, 0, 1), util.createLocation(0, 0, 0, 1), undefined)).to.include({ startPosition: undefined, endPosition: undefined, sourceInfo: undefined });
        });

        it('clears the position for a location in a different file', () => {
            const sourceInfo = Lexer.scan('a = 1', { srcPath: srcPath }).tokens[0].sourceInfo;
            const result = util.setLocation(testLocatable(0, 0, 0, 1), util.createLocation(0, 0, 0, 1, 'file:///other.brs'), sourceInfo);
            expect(util.getLocation(result)).to.be.undefined;
        });

        it('clears the position for lines that are not in the source', () => {
            const sourceInfo = Lexer.scan('a = 1', { srcPath: srcPath }).tokens[0].sourceInfo;
            //bsc builds ranges like this for comment flags that run to the end of the file
            const result = util.setLocation({} as Locatable, util.createLocation(0, 0, Number.MAX_SAFE_INTEGER, 0, sourceInfo.uri), sourceInfo);
            expect(util.getLocation(result)).to.be.undefined;
        });

        it('keeps a character past the end of a line on that line', () => {
            const sourceInfo = Lexer.scan('a = 1\nb = 2', { srcPath: srcPath }).tokens[0].sourceInfo;
            //bsc builds ranges like this for whole-file diagnostics
            const result = util.setLocation({} as Locatable, util.createLocation(0, 0, 0, Number.MAX_VALUE, sourceInfo.uri), sourceInfo);
            expect(util.getLocation(result).range.end.line).to.eql(0);
        });
    });

    describe('range creation', () => {
        it('createRangeFromPositions', () => {
            const pos11 = { line: 1, character: 1 };
            const pos99 = { line: 9, character: 9 };

            expect(util.createRangeFromPositions(pos11, pos99)).to.eql(util.createRange(1, 1, 9, 9));
            expect(util.createRangeFromPositions(null, pos99)).to.eql(util.createRange(9, 9, 9, 9));
            expect(util.createRangeFromPositions(pos11, null)).to.eql(util.createRange(1, 1, 1, 1));
        });


        it('createBoundingRange', () => {
            const range1 = util.createRange(1, 1, 2, 2);
            const range2 = util.createRange(2, 2, 3, 3);
            const range3 = util.createRange(100, 100, 100, 100);

            expect(util.createBoundingRange(range1)).to.eql(util.createRange(1, 1, 2, 2));
            expect(util.createBoundingRange(range1, range2)).to.eql(util.createRange(1, 1, 3, 3));
            expect(util.createBoundingRange(range2, range1)).to.eql(util.createRange(1, 1, 3, 3));
            expect(util.createBoundingRange(range2, range3, range1)).to.eql(util.createRange(1, 1, 100, 100));
        });
    });

    describe('rangesIntersect', () => {
        it('does not crash on undefined range', () => {
            expect(
                util.rangesIntersect(undefined, util.createRange(0, 0, 0, 0))
            ).to.be.false;
            expect(
                util.rangesIntersect(util.createRange(0, 0, 0, 0), undefined)
            ).to.be.false;
        });

        it('does not match when ranges do not touch (a < b)', () => {
            // AA BB
            expect(util.rangesIntersectOrTouch(
                util.createRange(0, 0, 0, 1),
                util.createRange(0, 2, 0, 3)
            )).to.be.false;
        });

        it('does not match when ranges do not touch (a < b)', () => {
            // BB AA
            expect(util.rangesIntersectOrTouch(
                util.createRange(0, 2, 0, 3),
                util.createRange(0, 0, 0, 1)
            )).to.be.false;
        });

        it('does not match when ranges touch at right edge', () => {
            // AABB
            expect(util.rangesIntersect(
                util.createRange(0, 0, 0, 1),
                util.createRange(0, 1, 0, 2)
            )).to.be.false;
        });

        it('does not match when ranges touch at left edge', () => {
            // BBAA
            expect(util.rangesIntersect(
                util.createRange(0, 1, 0, 2),
                util.createRange(0, 0, 0, 1)
            )).to.be.false;
        });

        it('matches when range overlaps by single character on the right', () => {
            // A BA B
            expect(util.rangesIntersect(
                util.createRange(0, 1, 0, 3),
                util.createRange(0, 2, 0, 4)
            )).to.be.true;
        });

        it('matches when range overlaps by single character on the left', () => {
            // B AB A
            expect(util.rangesIntersect(
                util.createRange(0, 2, 0, 4),
                util.createRange(0, 1, 0, 3)
            )).to.be.true;
        });

        it('matches when A is contained by B at the edges', () => {
            // B AA B
            expect(util.rangesIntersect(
                util.createRange(0, 2, 0, 3),
                util.createRange(0, 1, 0, 4)
            )).to.be.true;
        });

        it('matches when B is contained by A at the edges', () => {
            // A BB A
            expect(util.rangesIntersect(
                util.createRange(0, 1, 0, 4),
                util.createRange(0, 2, 0, 3)
            )).to.be.true;
        });

        it('matches when A and B are identical', () => {
            // ABBA
            expect(util.rangesIntersect(
                util.createRange(0, 1, 0, 2),
                util.createRange(0, 1, 0, 2)
            )).to.be.true;
        });

        it('matches when A spans multiple lines', () => {
            // ABBA
            expect(util.rangesIntersect(
                util.createRange(0, 1, 2, 0),
                util.createRange(0, 1, 0, 3)
            )).to.be.true;
        });

        it('matches when B spans multiple lines', () => {
            // ABBA
            expect(util.rangesIntersect(
                util.createRange(0, 1, 0, 3),
                util.createRange(0, 1, 2, 0)
            )).to.be.true;
        });
    });

    describe('rangesIntersectOrTouch', () => {
        it('does not crash on undefined range', () => {
            expect(
                util.rangesIntersectOrTouch(undefined, util.createRange(0, 0, 0, 0))
            ).to.be.false;
            expect(
                util.rangesIntersectOrTouch(util.createRange(0, 0, 0, 0), undefined)
            ).to.be.false;
        });

        it('does not match when ranges do not touch (a < b)', () => {
            // AA BB
            expect(util.rangesIntersectOrTouch(
                util.createRange(0, 0, 0, 1),
                util.createRange(0, 2, 0, 3)
            )).to.be.false;
        });

        it('does not match when ranges do not touch (a < b)', () => {
            // BB AA
            expect(util.rangesIntersectOrTouch(
                util.createRange(0, 2, 0, 3),
                util.createRange(0, 0, 0, 1)
            )).to.be.false;
        });

        it('matches when ranges touch at right edge', () => {
            // AABB
            expect(util.rangesIntersectOrTouch(
                util.createRange(0, 0, 0, 1),
                util.createRange(0, 1, 0, 2)
            )).to.be.true;
        });

        it('matches when ranges touch at left edge', () => {
            // BBAA
            expect(util.rangesIntersectOrTouch(
                util.createRange(0, 1, 0, 2),
                util.createRange(0, 0, 0, 1)
            )).to.be.true;
        });

        it('matches when range overlaps by single character on the right', () => {
            // A BA B
            expect(util.rangesIntersectOrTouch(
                util.createRange(0, 1, 0, 3),
                util.createRange(0, 2, 0, 4)
            )).to.be.true;
        });

        it('matches when range overlaps by single character on the left', () => {
            // B AB A
            expect(util.rangesIntersectOrTouch(
                util.createRange(0, 2, 0, 4),
                util.createRange(0, 1, 0, 3)
            )).to.be.true;
        });

        it('matches when A is contained by B at the edges', () => {
            // B AA B
            expect(util.rangesIntersectOrTouch(
                util.createRange(0, 2, 0, 3),
                util.createRange(0, 1, 0, 4)
            )).to.be.true;
        });

        it('matches when B is contained by A at the edges', () => {
            // A BB A
            expect(util.rangesIntersectOrTouch(
                util.createRange(0, 1, 0, 4),
                util.createRange(0, 2, 0, 3)
            )).to.be.true;
        });

        it('matches when A and B are identical', () => {
            // ABBA
            expect(util.rangesIntersectOrTouch(
                util.createRange(0, 1, 0, 2),
                util.createRange(0, 1, 0, 2)
            )).to.be.true;
        });

        it('matches when A spans multiple lines', () => {
            // ABBA
            expect(util.rangesIntersectOrTouch(
                util.createRange(0, 1, 2, 0),
                util.createRange(0, 1, 0, 3)
            )).to.be.true;
        });

        it('matches when B spans multiple lines', () => {
            // ABBA
            expect(util.rangesIntersectOrTouch(
                util.createRange(0, 1, 0, 3),
                util.createRange(0, 1, 2, 0)
            )).to.be.true;
        });
    });

    it('isRangeInRange', () => {
        expect(util.isRangeInRange(
            util.createRange(0, 1, 1, 3),
            util.createRange(0, 0, 2, 0)
        )).to.be.true;

        expect(util.isRangeInRange(
            util.createRange(0, 0, 2, 0),
            util.createRange(0, 1, 1, 3)
        )).to.be.false;
    });

    it('sortByRange', () => {
        const front = {
            range: util.createRange(1, 1, 1, 2)
        };
        const middle = {
            range: util.createRange(1, 3, 1, 4)
        };
        const back = {
            range: util.createRange(1, 5, 1, 6)
        };
        expect(
            util.sortByRange([middle, front, back])
        ).to.eql([
            front, middle, back
        ]);
    });

    describe('splitWithLocation', () => {
        /**
         * Split the given text and return ranges for each chunk.
         * Only works for single-line strings
         */
        function splitGetRange(separator: string, text: string, range: Range) {
            const chunks = text.split(separator);
            const result = [] as Array<{ text: string; range: Range }>;
            let offset = 0;
            for (let chunk of chunks) {
                //only keep nonzero chunks
                if (chunk.length > 0) {
                    result.push({
                        text: chunk,
                        range: util.createRange(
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
        it('works with no split items', () => {
            expect(
                splitGetRange('.', 'hello', util.createRange(2, 10, 2, 15))
            ).to.eql([{
                text: 'hello',
                range: util.createRange(2, 10, 2, 15)
            }]);
        });

        it('handles empty chunks', () => {
            expect(
                splitGetRange('l', 'hello', util.createRange(2, 10, 2, 15))
            ).to.eql([{
                text: 'he',
                range: util.createRange(2, 10, 2, 12)
            }, {
                text: 'o',
                range: util.createRange(2, 14, 2, 15)
            }]);
        });

        it('handles multiple non-empty chunks', () => {
            expect(
                splitGetRange('.', 'abc.d.efgh.i', util.createRange(2, 10, 2, 2))
            ).to.eql([{
                text: 'abc',
                range: util.createRange(2, 10, 2, 13)
            }, {
                text: 'd',
                range: util.createRange(2, 14, 2, 15)
            }, {
                text: 'efgh',
                range: util.createRange(2, 16, 2, 20)
            }, {
                text: 'i',
                range: util.createRange(2, 21, 2, 22)
            }]);
        });
    });

    describe('toDiagnostic', () => {
        it('uses a uri on relatedInfo missing location', () => {
            expect(
                util.toDiagnostic({
                    ...DiagnosticMessages.cannotFindName('someVar'),
                    location: { uri: null, range: util.createRange(1, 2, 3, 4) },
                    relatedInformation: [{
                        message: 'Alpha',
                        location: undefined as any
                    }]
                }, 'u/r/i').relatedInformation
            ).to.eql([{
                message: 'Alpha',
                location: util.createLocationFromRange(
                    'u/r/i', util.createRange(1, 2, 3, 4)
                )
            }]);
        });

        it('eliminates diagnostics with relatedInformation that are missing a uri', () => {
            expect(
                util.toDiagnostic({
                    ...DiagnosticMessages.cannotFindName('someVar'),
                    location: { uri: null, range: util.createRange(1, 2, 3, 4) },
                    relatedInformation: [{
                        message: 'Alpha',
                        location: util.createLocationFromRange(
                            'uri', util.createRange(2, 3, 4, 5)
                        )
                    }, {
                        message: 'Beta',
                        location: undefined as any
                    }]
                }, undefined as any).relatedInformation
            ).to.eql([{
                message: 'Alpha',
                location: util.createLocationFromRange(
                    'uri', util.createRange(2, 3, 4, 5)
                )
            }]);
        });
    });

    describe('processTypeChain', () => {
        it('should  find the correct details in a list of type resolutions', () => {
            const nodes = [
                bscFactory.ast.brs.createVariableExpression({ name: bscFactory.ast.brs.createIdentifier('Alpha', testLocatable(1, 1, 2, 2)) }),
                bscFactory.ast.brs.createVariableExpression({ name: bscFactory.ast.brs.createIdentifier('Beta', testLocatable(2, 2, 3, 3)) }),
                bscFactory.ast.brs.createVariableExpression({ name: bscFactory.ast.brs.createIdentifier('CharlieProp', testLocatable(3, 3, 4, 4)) })
            ];

            const chain = [
                new TypeChainEntry({ name: 'AlphaNamespace', type: new NamespaceType('Alpha'), data: { flags: SymbolTypeFlag.runtime }, astNode: nodes[0] }),
                new TypeChainEntry({ name: 'BetaProp', type: new ClassType('Beta'), data: { flags: SymbolTypeFlag.runtime }, astNode: nodes[1] }),
                new TypeChainEntry({ name: 'CharlieProp', type: new ReferenceType('Charlie', 'Alpha.Beta.CharlieProp', SymbolTypeFlag.runtime, () => null), data: { flags: SymbolTypeFlag.runtime }, astNode: nodes[2] })
            ];

            const result = util.processTypeChain(chain);
            expect(result.itemName).to.eql('CharlieProp');
            expect(result.fullChainName).to.eql('AlphaNamespace.BetaProp.CharlieProp');
            expect(result.itemParentTypeName).to.eql('Beta');
            expect(result.fullNameOfItem).to.eql('Beta.CharlieProp');
            expect(result.location.range).to.eql(util.createRange(3, 3, 4, 4));
        });

        it('respects the separatorToken', () => {
            const nodes = [
                bscFactory.ast.brs.createVariableExpression({ name: bscFactory.ast.brs.createIdentifier('Custom', testLocatable(1, 1, 2, 2)) }),
                bscFactory.ast.brs.createVariableExpression({ name: bscFactory.ast.brs.createIdentifier('someCallFunc', testLocatable(2, 2, 3, 3)) })
            ];
            const chain = [
                new TypeChainEntry({ name: 'roSGNodeCustom', type: new ComponentType('Custom'), data: { flags: SymbolTypeFlag.runtime }, astNode: nodes[0] }),
                new TypeChainEntry({ name: 'someCallFunc', type: new TypedFunctionType(VoidType.instance), data: { flags: SymbolTypeFlag.runtime }, astNode: nodes[1], separatorToken: bscFactory.ast.brs.createToken(TokenKind.Callfunc) })
            ];

            const result = util.processTypeChain(chain);
            expect(result.fullChainName).to.eql('roSGNodeCustom@.someCallFunc');
        });
    });

    describe('binaryOperatorResultType', () => {
        it('returns the correct type for math operations', () => {
            // String + String is string
            expectTypeToBe(util.binaryOperatorResultType(StringType.instance, bscFactory.ast.brs.createToken(TokenKind.Plus), StringType.instance), StringType);
            // string plus anything else is an error - return dynamic
            expect(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Plus), StringType.instance)).to.be.undefined;

            const boxedInt = new InterfaceType('roInt');
            boxedInt.isBuiltIn = true;
            const boxedFloat = new InterfaceType('roFloat');
            boxedFloat.isBuiltIn = true;

            // Plus
            expectTypeToBe(util.binaryOperatorResultType(DoubleType.instance, bscFactory.ast.brs.createToken(TokenKind.Plus), IntegerType.instance), DoubleType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Plus), FloatType.instance), FloatType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Plus), LongIntegerType.instance), LongIntegerType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Plus), IntegerType.instance), IntegerType);
            expectTypeToBe(util.binaryOperatorResultType(boxedInt, bscFactory.ast.brs.createToken(TokenKind.Plus), IntegerType.instance), IntegerType);
            expectTypeToBe(util.binaryOperatorResultType(boxedInt, bscFactory.ast.brs.createToken(TokenKind.Plus), boxedFloat), FloatType);

            // Subtract
            expectTypeToBe(util.binaryOperatorResultType(DoubleType.instance, bscFactory.ast.brs.createToken(TokenKind.Minus), IntegerType.instance), DoubleType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Minus), FloatType.instance), FloatType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Minus), LongIntegerType.instance), LongIntegerType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Minus), IntegerType.instance), IntegerType);
            expectTypeToBe(util.binaryOperatorResultType(boxedInt, bscFactory.ast.brs.createToken(TokenKind.Plus), IntegerType.instance), IntegerType);
            expectTypeToBe(util.binaryOperatorResultType(boxedInt, bscFactory.ast.brs.createToken(TokenKind.Plus), boxedFloat), FloatType);

            // Multiply
            expectTypeToBe(util.binaryOperatorResultType(DoubleType.instance, bscFactory.ast.brs.createToken(TokenKind.Star), IntegerType.instance), DoubleType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Star), FloatType.instance), FloatType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Star), LongIntegerType.instance), LongIntegerType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Star), IntegerType.instance), IntegerType);
            expectTypeToBe(util.binaryOperatorResultType(boxedInt, bscFactory.ast.brs.createToken(TokenKind.Star), IntegerType.instance), IntegerType);
            expectTypeToBe(util.binaryOperatorResultType(boxedInt, bscFactory.ast.brs.createToken(TokenKind.Star), boxedFloat), FloatType);

            // Mod
            expectTypeToBe(util.binaryOperatorResultType(DoubleType.instance, bscFactory.ast.brs.createToken(TokenKind.Mod), IntegerType.instance), DoubleType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Mod), FloatType.instance), FloatType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Mod), LongIntegerType.instance), LongIntegerType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Mod), IntegerType.instance), IntegerType);
            expectTypeToBe(util.binaryOperatorResultType(boxedInt, bscFactory.ast.brs.createToken(TokenKind.Mod), IntegerType.instance), IntegerType);
            expectTypeToBe(util.binaryOperatorResultType(boxedInt, bscFactory.ast.brs.createToken(TokenKind.Mod), boxedFloat), FloatType);

            // Divide
            expectTypeToBe(util.binaryOperatorResultType(DoubleType.instance, bscFactory.ast.brs.createToken(TokenKind.Forwardslash), IntegerType.instance), DoubleType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Forwardslash), FloatType.instance), FloatType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Forwardslash), LongIntegerType.instance), LongIntegerType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Forwardslash), IntegerType.instance), FloatType); // int/int -> float
            expectTypeToBe(util.binaryOperatorResultType(boxedInt, bscFactory.ast.brs.createToken(TokenKind.Plus), IntegerType.instance), IntegerType);
            expectTypeToBe(util.binaryOperatorResultType(boxedInt, bscFactory.ast.brs.createToken(TokenKind.Plus), boxedFloat), FloatType);


            // Exponent
            expectTypeToBe(util.binaryOperatorResultType(DoubleType.instance, bscFactory.ast.brs.createToken(TokenKind.Caret), IntegerType.instance), DoubleType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Caret), FloatType.instance), FloatType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Caret), LongIntegerType.instance), DoubleType);// long^int -> Double, int^long -> Double
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Caret), IntegerType.instance), IntegerType);
            expectTypeToBe(util.binaryOperatorResultType(boxedInt, bscFactory.ast.brs.createToken(TokenKind.Caret), IntegerType.instance), IntegerType);
            expectTypeToBe(util.binaryOperatorResultType(boxedInt, bscFactory.ast.brs.createToken(TokenKind.Caret), boxedFloat), FloatType);
        });

        it('returns the correct type for Bitshift operations', () => {
            const boxedInt = new InterfaceType('roInt');
            boxedInt.isBuiltIn = true;
            const boxedFloat = new InterfaceType('roFloat');
            boxedFloat.isBuiltIn = true;

            // <<
            expectTypeToBe(util.binaryOperatorResultType(DoubleType.instance, bscFactory.ast.brs.createToken(TokenKind.LeftShift), IntegerType.instance), IntegerType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.LeftShift), FloatType.instance), IntegerType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.LeftShift), LongIntegerType.instance), LongIntegerType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.LeftShift), IntegerType.instance), IntegerType);
            expectTypeToBe(util.binaryOperatorResultType(boxedInt, bscFactory.ast.brs.createToken(TokenKind.LeftShift), IntegerType.instance), IntegerType);
            expectTypeToBe(util.binaryOperatorResultType(boxedInt, bscFactory.ast.brs.createToken(TokenKind.LeftShift), boxedFloat), IntegerType);

            // >>
            expectTypeToBe(util.binaryOperatorResultType(DoubleType.instance, bscFactory.ast.brs.createToken(TokenKind.RightShift), IntegerType.instance), IntegerType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.RightShift), FloatType.instance), IntegerType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.RightShift), LongIntegerType.instance), LongIntegerType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.RightShift), IntegerType.instance), IntegerType);
            expectTypeToBe(util.binaryOperatorResultType(boxedInt, bscFactory.ast.brs.createToken(TokenKind.RightShift), IntegerType.instance), IntegerType);
            expectTypeToBe(util.binaryOperatorResultType(boxedInt, bscFactory.ast.brs.createToken(TokenKind.RightShift), boxedFloat), IntegerType);
        });

        it('returns the correct type for Comparison operations', () => {
            const boxedInt = new InterfaceType('roInt');
            boxedInt.isBuiltIn = true;
            const boxedFloat = new InterfaceType('roFloat');
            boxedFloat.isBuiltIn = true;

            // =
            expectTypeToBe(util.binaryOperatorResultType(DoubleType.instance, bscFactory.ast.brs.createToken(TokenKind.Equal), IntegerType.instance), BooleanType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Equal), FloatType.instance), BooleanType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Equal), LongIntegerType.instance), BooleanType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Equal), IntegerType.instance), BooleanType);
            expectTypeToBe(util.binaryOperatorResultType(InvalidType.instance, bscFactory.ast.brs.createToken(TokenKind.Equal), IntegerType.instance), BooleanType); // = accepts invalid
            expect(util.binaryOperatorResultType(StringType.instance, bscFactory.ast.brs.createToken(TokenKind.Equal), IntegerType.instance)).to.be.undefined; // only one string is not accepted
            expectTypeToBe(util.binaryOperatorResultType(StringType.instance, bscFactory.ast.brs.createToken(TokenKind.Equal), StringType.instance), BooleanType); // both strings is accepted
            expectTypeToBe(util.binaryOperatorResultType(boxedInt, bscFactory.ast.brs.createToken(TokenKind.Equal), IntegerType.instance), BooleanType);
            expectTypeToBe(util.binaryOperatorResultType(boxedInt, bscFactory.ast.brs.createToken(TokenKind.Equal), boxedFloat), BooleanType);
            // <>
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.LessGreater), InvalidType.instance), BooleanType); // <> accepts invalid
            expectTypeToBe(util.binaryOperatorResultType(boxedInt, bscFactory.ast.brs.createToken(TokenKind.LessGreater), InvalidType.instance), BooleanType);
            expectTypeToBe(util.binaryOperatorResultType(boxedFloat, bscFactory.ast.brs.createToken(TokenKind.LessGreater), InvalidType.instance), BooleanType);
            // > - does not accept invalid
            expectTypeToBe(util.binaryOperatorResultType(DoubleType.instance, bscFactory.ast.brs.createToken(TokenKind.Greater), IntegerType.instance), BooleanType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Greater), FloatType.instance), BooleanType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Greater), LongIntegerType.instance), BooleanType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Greater), IntegerType.instance), BooleanType);
            expect(util.binaryOperatorResultType(InvalidType.instance, bscFactory.ast.brs.createToken(TokenKind.Greater), IntegerType.instance)).to.be.undefined; // invalid not accepted
            // etc. - all should be boolean
        });

        it('returns the correct type for Logical/bitwise operations', () => {
            // and
            expectTypeToBe(util.binaryOperatorResultType(DoubleType.instance, bscFactory.ast.brs.createToken(TokenKind.And), IntegerType.instance), IntegerType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.And), FloatType.instance), IntegerType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.And), BooleanType.instance), BooleanType);
            expectTypeToBe(util.binaryOperatorResultType(BooleanType.instance, bscFactory.ast.brs.createToken(TokenKind.And), IntegerType.instance), BooleanType);
            expect(util.binaryOperatorResultType(InvalidType.instance, bscFactory.ast.brs.createToken(TokenKind.And), IntegerType.instance)).to.be.undefined; // invalid not accepted
            expect(util.binaryOperatorResultType(StringType.instance, bscFactory.ast.brs.createToken(TokenKind.And), IntegerType.instance)).to.be.undefined; // strings are not accepted
            // or
            expectTypeToBe(util.binaryOperatorResultType(DoubleType.instance, bscFactory.ast.brs.createToken(TokenKind.Or), IntegerType.instance), IntegerType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Or), FloatType.instance), IntegerType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Or), LongIntegerType.instance), LongIntegerType);
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Or), IntegerType.instance), IntegerType);
            expect(util.binaryOperatorResultType(InvalidType.instance, bscFactory.ast.brs.createToken(TokenKind.Or), IntegerType.instance)).to.be.undefined;
        });

        it('assumes a dynamic type is a valid type', () => {
            expectTypeToBe(util.binaryOperatorResultType(StringType.instance, bscFactory.ast.brs.createToken(TokenKind.Plus), DynamicType.instance), StringType);
            expectTypeToBe(util.binaryOperatorResultType(DynamicType.instance, bscFactory.ast.brs.createToken(TokenKind.Plus), StringType.instance), StringType);
            expectTypeToBe(util.binaryOperatorResultType(FloatType.instance, bscFactory.ast.brs.createToken(TokenKind.ForwardslashEqual), DynamicType.instance), FloatType);

            // "and" / "or" are logic operators with booleans
            expectTypeToBe(util.binaryOperatorResultType(DynamicType.instance, bscFactory.ast.brs.createToken(TokenKind.And), BooleanType.instance), BooleanType);

            // "and" / "or" are bitwise operators with number
            expectTypeToBe(util.binaryOperatorResultType(IntegerType.instance, bscFactory.ast.brs.createToken(TokenKind.Or), DynamicType.instance), IntegerType);
        });

        it('handles union types ', () => {
            const floatIntUnion = new UnionType([IntegerType.instance, FloatType.instance]);
            expectTypeToBe(util.binaryOperatorResultType(floatIntUnion, bscFactory.ast.brs.createToken(TokenKind.Plus), DoubleType.instance), DoubleType);
        });

        it('handles 2 union types', () => {
            const floatIntUnion = new UnionType([IntegerType.instance, FloatType.instance]);
            expectTypeToBe(util.binaryOperatorResultType(floatIntUnion, bscFactory.ast.brs.createToken(TokenKind.Plus), floatIntUnion), FloatType);
        });

        it('handles union types with diverse member types', () => {
            const myUnion = new UnionType([FloatType.instance, StringType.instance, BooleanType.instance]);
            expectTypeToBe(util.binaryOperatorResultType(myUnion, bscFactory.ast.brs.createToken(TokenKind.Plus), myUnion), DynamicType);
        });

        it('handles union types with self-referencing unions', () => {
            const myUnion = new UnionType([FloatType.instance, StringType.instance, DynamicType.instance]);
            myUnion.addType(myUnion);
            expectTypeToBe(util.binaryOperatorResultType(myUnion, bscFactory.ast.brs.createToken(TokenKind.Plus), myUnion), DynamicType);
        });

        it('handles object Types', () => {
            expectTypeToBe(util.binaryOperatorResultType(new ObjectType(), bscFactory.ast.brs.createToken(TokenKind.Plus), IntegerType.instance), IntegerType);
        });

        it('handles object Types', () => {
            expectTypeToBe(util.binaryOperatorResultType(new ObjectType(), bscFactory.ast.brs.createToken(TokenKind.Plus), IntegerType.instance), IntegerType);
        });

        it('allows = and <> comparisons of a void type against invalid', () => {
            expectTypeToBe(util.binaryOperatorResultType(VoidType.instance, bscFactory.ast.brs.createToken(TokenKind.Equal), InvalidType.instance), BooleanType);
            expectTypeToBe(util.binaryOperatorResultType(InvalidType.instance, bscFactory.ast.brs.createToken(TokenKind.Equal), VoidType.instance), BooleanType);
            expectTypeToBe(util.binaryOperatorResultType(VoidType.instance, bscFactory.ast.brs.createToken(TokenKind.LessGreater), InvalidType.instance), BooleanType);
            expectTypeToBe(util.binaryOperatorResultType(InvalidType.instance, bscFactory.ast.brs.createToken(TokenKind.LessGreater), VoidType.instance), BooleanType);
        });

        it('allows = and <> comparisons of a void type against dynamic', () => {
            expectTypeToBe(util.binaryOperatorResultType(VoidType.instance, bscFactory.ast.brs.createToken(TokenKind.Equal), DynamicType.instance), BooleanType);
            expectTypeToBe(util.binaryOperatorResultType(VoidType.instance, bscFactory.ast.brs.createToken(TokenKind.LessGreater), DynamicType.instance), BooleanType);
        });

        it('still disallows non-comparison operators on a void type', () => {
            expect(util.binaryOperatorResultType(VoidType.instance, bscFactory.ast.brs.createToken(TokenKind.Plus), InvalidType.instance)).to.be.undefined;
            expect(util.binaryOperatorResultType(VoidType.instance, bscFactory.ast.brs.createToken(TokenKind.Less), InvalidType.instance)).to.be.undefined;
        });

        it('still disallows comparisons of a void type against non-invalid/dynamic types', () => {
            expect(util.binaryOperatorResultType(VoidType.instance, bscFactory.ast.brs.createToken(TokenKind.Equal), StringType.instance)).to.be.undefined;
        });

        it('still disallows = and <> comparisons of an uninitialized type against invalid', () => {
            expect(util.binaryOperatorResultType(UninitializedType.instance, bscFactory.ast.brs.createToken(TokenKind.Equal), InvalidType.instance)).to.be.undefined;
            expect(util.binaryOperatorResultType(UninitializedType.instance, bscFactory.ast.brs.createToken(TokenKind.LessGreater), InvalidType.instance)).to.be.undefined;
        });
    });

    describe('unaryOperatorResultType', () => {
        it('returns the correct type for minus operation', () => {
            let minus = bscFactory.ast.brs.createToken(TokenKind.Minus);
            expectTypeToBe(util.unaryOperatorResultType(minus, IntegerType.instance), IntegerType);
            expectTypeToBe(util.unaryOperatorResultType(minus, FloatType.instance), FloatType);
            expect(util.unaryOperatorResultType(minus, BooleanType.instance)).to.be.undefined;
            expectTypeToBe(util.unaryOperatorResultType(minus, DoubleType.instance), DoubleType);
            expect(util.unaryOperatorResultType(minus, StringType.instance)).to.be.undefined;
            expectTypeToBe(util.unaryOperatorResultType(minus, DynamicType.instance), DynamicType);
            expect(util.unaryOperatorResultType(minus, VoidType.instance)).to.be.undefined;

            const boxedFloat = new InterfaceType('roFloat');
            boxedFloat.isBuiltIn = true;
            expectTypeToBe(util.unaryOperatorResultType(minus, boxedFloat), FloatType);
        });

        it('returns the correct type for not operation', () => {
            let notToken = bscFactory.ast.brs.createToken(TokenKind.Not);
            const boxedFloat = new InterfaceType('roFloat');
            boxedFloat.isBuiltIn = true;
            expectTypeToBe(util.unaryOperatorResultType(notToken, IntegerType.instance), IntegerType);
            expectTypeToBe(util.unaryOperatorResultType(notToken, FloatType.instance), IntegerType);
            expectTypeToBe(util.unaryOperatorResultType(notToken, BooleanType.instance), BooleanType);
            expectTypeToBe(util.unaryOperatorResultType(notToken, DoubleType.instance), IntegerType);
            expect(util.unaryOperatorResultType(notToken, StringType.instance)).to.be.undefined;
            expectTypeToBe(util.unaryOperatorResultType(notToken, LongIntegerType.instance), LongIntegerType);
            expect(util.unaryOperatorResultType(notToken, VoidType.instance)).to.be.undefined;
            expectTypeToBe(util.unaryOperatorResultType(notToken, boxedFloat), IntegerType);
        });

        it('handles object Types', () => {
            expectTypeToBe(util.unaryOperatorResultType(bscFactory.ast.brs.createToken(TokenKind.Minus), new ObjectType()), ObjectType);
        });
    });

    describe('getTokenDocumentation', () => {
        it('should return a string of the comment', () => {
            const { ast } = Parser.parse(`
                ' This is a comment.
                ' it has two lines
                function getOne() as integer
                    return 1
                end function
            `);
            const func = (ast.statements[0] as FunctionStatement).func;
            const docs = util.getNodeDocumentation(func);
            expect(docs).to.eql('This is a comment.\nit has two lines');
        });

        it('should pay attention to @param, @return, etc. (jsdoc tags)', () => {
            const { ast } = Parser.parse(`
                ' Add 1 to a number
                '
                ' @public
                ' @param {integer} the number to add to
                ' @return {integer} the result
                function addOne(num as integer) as integer
                    return num + 1
                end function
            `);
            const func = (ast.statements[0] as FunctionStatement).func;
            const docs = util.getNodeDocumentation(func);
            expect(docs).to.eql('Add 1 to a number\n\n\n_@public_\n\n_@param_ {integer} the number to add to\n\n_@return_ {integer} the result');
        });


        it('only includes comments directly above token', () => {
            const { ast } = Parser.parse(`
                const abc = "ABC" ' comment at end of line

                ' plus one
                function addOne(num as integer) as integer
                    return num + 1
                end function
            `);
            const func = (ast.statements[1] as FunctionStatement).func;
            const docs = util.getNodeDocumentation(func);
            expect(docs).to.eql('plus one');
        });

        it('allows jsdoc style comment blocks', () => {
            const { ast } = Parser.parse(`
                ' /**
                '  plus one
                ' */
                function addOne(num as integer) as integer
                    return num + 1
                end function
            `);
            const func = (ast.statements[0] as FunctionStatement).func;
            const docs = util.getNodeDocumentation(func);
            expect(docs).to.eql('plus one');
        });

        it('allows jsdoc style comment blocks with leading *', () => {
            const { ast } = Parser.parse(`
                ' /**
                '  * plus one
                '  */
                function addOne(num as integer) as integer
                    return num + 1
                end function
            `);
            const func = (ast.statements[0] as FunctionStatement).func;
            const docs = util.getNodeDocumentation(func);
            expect(docs).to.eql('plus one');
        });
    });

    describe('truncate', () => {
        const items = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];

        it('returns whole string when under the limit', () => {
            expect(
                util.truncate({
                    leadingText: 'We have numbers: ',
                    items: items,
                    partBuilder: (item) => item,
                    maxLength: 1000
                })
            ).to.eql(
                'We have numbers: ' + items.join(', ')
            );
        });

        it('truncates to max length', () => {
            expect(
                util.truncate({
                    leadingText: 'We have numbers: ',
                    items: items,
                    partBuilder: (item) => item,
                    maxLength: 50
                })
            ).to.eql(
                'We have numbers: one, two, three, ...and 17 more'
            );
        });

        it('shows at least 2 items, even if going over the length', () => {
            expect(
                util.truncate({
                    leadingText: 'We have numbers: ',
                    items: items,
                    partBuilder: (item) => item,
                    maxLength: 30
                })
            ).to.eql(
                'We have numbers: one, two, ...and 18 more'
            );
        });

        it('Accounts for extra wrapping around items', () => {
            expect(
                util.truncate({
                    leadingText: 'We have numbers: ',
                    items: items,
                    partBuilder: (item) => `--${item}--`,
                    maxLength: 60
                })
            ).to.eql(
                'We have numbers: --one--, --two--, --three--, ...and 17 more'
            );
        });

        it('includes trailing text', () => {
            expect(
                util.truncate({
                    leadingText: 'We have numbers: ',
                    trailingText: '!',
                    items: items,
                    partBuilder: (item) => item,
                    maxLength: 50
                })
            ).to.eql(
                'We have numbers: one, two, three, ...and 17 more!'
            );
        });
    });
    describe('promiseRaceMatch', () => {
        async function resolveAfter<T = any>(value: T, timeout: number) {
            await util.sleep(timeout);
            return value;
        }

        it('returns the value from the first promise that resolves that matches the matcher', async () => {
            expect(
                await util.promiseRaceMatch([
                    resolveAfter('a', 1),
                    resolveAfter('b', 20),
                    resolveAfter('c', 30)
                ], x => true)
            ).to.eql('a');

            expect(
                await util.promiseRaceMatch([
                    resolveAfter('a', 30),
                    resolveAfter('b', 1),
                    resolveAfter('c', 20)
                ], x => true)
            ).to.eql('b');

            expect(
                await util.promiseRaceMatch([
                    resolveAfter('a', 20),
                    resolveAfter('b', 30),
                    resolveAfter('c', 1)
                ], x => true)
            ).to.eql('c');
        });

        it('does not throw when there were zero promises', async () => {
            expect(
                await util.promiseRaceMatch([], x => true)
            ).to.be.undefined;
        });

        it('returns a value even if one of the promises never resolves', async () => {
            expect(
                await util.promiseRaceMatch([
                    new Promise(() => {
                        //i will never resolve
                    }),
                    resolveAfter('a', 1)
                ], x => true)
            ).to.eql('a');
        });

        it('rejects if all the promises fail', async () => {
            let error: Error;
            try {
                await util.promiseRaceMatch([
                    Promise.reject(new Error('error 1')),
                    Promise.reject(new Error('error 2')),
                    Promise.reject(new Error('error 3'))
                ], x => true);
            } catch (e) {
                error = e as any;
            }
            expect(
                (error as AggregateError).errors.map(x => x.message)
            ).to.eql([
                'error 1',
                'error 2',
                'error 3'
            ]);
        });

        it('returns a value when one of the promises rejects', async () => {
            expect(
                await util.promiseRaceMatch([
                    Promise.reject(new Error('crash')),
                    resolveAfter('a', 1)
                ], x => true)
            ).to.eql('a');
        });

        it('returns undefined if no valuees match the matcher', async () => {
            expect(
                await util.promiseRaceMatch([
                    resolveAfter('a', 1),
                    resolveAfter('b', 20),
                    resolveAfter('c', 30)
                ], x => false)
            ).to.be.undefined;
        });

        it('returns undefined if no matcher is provided', async () => {
            expect(
                await util.promiseRaceMatch([
                    resolveAfter('a', 1),
                    resolveAfter('b', 20),
                    resolveAfter('c', 30)
                ], undefined)
            ).to.be.undefined;
        });
    });

    describe('standardizePath', () => {
        let isWindowsOrig = util['isWindows'];
        let isWindows = isWindowsOrig;
        let standardizePathCacheLimitOrig = util['standardizePathCacheLimit'];

        beforeEach(() => {
            util['standardizePathCache'].clear();
        });
        afterEach(() => {
            util['standardizePathCache'].clear();
            util['isWindows'] = isWindowsOrig;
            util['standardizePathCacheLimit'] = standardizePathCacheLimitOrig;
        });

        function test(incoming: string, expected: string) {
            util['isWindows'] = isWindows;
            expect(
                util.standardizePath(incoming)
            ).to.eql(
                expected
            );
            util['isWindows'] = isWindowsOrig;
        }

        describe('windows paths on windows', () => {
            beforeEach(() => {
                isWindows = true;
            });

            it('mismatched slashes', () => {
                test('c:/one/two/three', 'c:\\one\\two\\three');
                test('c:\\one\\two\\three', 'c:\\one\\two\\three');
                test('c:/one\\two/three', 'c:\\one\\two\\three');
            });

            it('trailing slashes', () => {
                test('c:/one/two/three/', 'c:\\one\\two\\three\\');
                test('c:/one/two/three\\', 'c:\\one\\two\\three\\');
            });

            it('drive letter case', () => {
                test('D:/one/two/three', 'd:\\one\\two\\three');
            });

            it('consecutive slashes', () => {
                test('c://one//two//three//', 'c:\\one\\two\\three\\');
                test('c:\\\\one\\\\two\\\\three\\\\', 'c:\\one\\two\\three\\');
            });
        });

        describe('windows paths on unix', () => {
            beforeEach(() => {
                isWindows = false;
            });

            it('mismatched slashes', () => {
                test('c:/one/two/three', 'c:/one/two/three');
                test('c:\\one\\two\\three', 'c:/one/two/three');
                test('c:/one\\two/three', 'c:/one/two/three');
            });

            it('trailing slashes', () => {
                test('c:/one/two/three/', 'c:/one/two/three/');
                test('c:/one/two/three\\', 'c:/one/two/three/');
            });

            it('drive letter case', () => {
                test('D:/one/two/three', 'd:/one/two/three');
            });

            it('consecutive slashes', () => {
                test('c://one//two//three//', 'c:/one/two/three/');
                test('c:\\\\one\\\\two\\\\three\\\\', 'c:/one/two/three/');
            });
        });

        describe('unix paths on windows', () => {
            beforeEach(() => {
                isWindows = true;
            });

            it('mismatched slashes', () => {
                test('/one/two/three', '\\one\\two\\three');
                test('\\one\\two\\three', '\\one\\two\\three');
                test('/one\\two/three', '\\one\\two\\three');
            });

            it('trailing slashes', () => {
                test('/one/two/three/', '\\one\\two\\three\\');
                test('/one/two/three\\', '\\one\\two\\three\\');
            });

            it('consecutive slashes', () => {
                test('/one//two///three//', '\\one\\two\\three\\');
                test('\\one\\\\two\\\\\\three\\\\', '\\one\\two\\three\\');
            });
        });

        describe('unix paths on unix', () => {
            beforeEach(() => {
                isWindows = false;
            });

            it('mismatched slashes', () => {
                test('/one/two/three', '/one/two/three');
                test('\\one\\two\\three', '/one/two/three');
                test('/one\\two/three', '/one/two/three');
            });

            it('trailing slashes', () => {
                test('/one/two/three/', '/one/two/three/');
                test('/one/two/three\\', '/one/two/three/');
            });

            it('consecutive slashes', () => {
                test('/one//two///three//', '/one/two/three/');
                test('\\\\one\\\\two\\\\three\\\\', '/one/two/three/');
            });

        });

        describe('virtual:/ paths', () => {
            it('preserves virtual:/ prefix on windows', () => {
                isWindows = true;
                test('virtual:/ButtonPrimary.brs', 'virtual:/buttonprimary.brs');
                test('virtual:\\ButtonPrimary.brs', 'virtual:/buttonprimary.brs');
            });

            it('preserves virtual:/ prefix on unix', () => {
                isWindows = false;
                test('virtual:/ButtonPrimary.brs', 'virtual:/buttonprimary.brs');
                test('virtual:\\ButtonPrimary.brs', 'virtual:/buttonprimary.brs');
            });

            it('normalizes consecutive slashes in virtual paths', () => {
                isWindows = true;
                test('virtual://one//two.brs', 'virtual:/one/two.brs');
                isWindows = false;
                test('virtual://one//two.brs', 'virtual:/one/two.brs');
            });

            it('lowercases virtual path content', () => {
                test('virtual:/UPPER/CasePath.brs', 'virtual:/upper/casepath.brs');
            });
        });
    });

    describe('isClassUsedAsFunction', () => {
        it('does not crash when class type has no name', () => {
            util.isClassUsedAsFunction(new ClassType(undefined), undefined, { flags: SymbolTypeFlag.runtime });
        });
    });

    describe('hasLeadingComments', () => {
        it('does not crash on undefined trivia', () => {
            expect(util.hasLeadingComments(undefined)).to.be.false;
        });

        it('returns false when there are no leading comments', () => {
            const token = bscFactory.ast.brs.createToken(TokenKind.Identifier);
            token.leadingTrivia = [];
            expect(util.hasLeadingComments(token)).to.be.false;
        });

        it('returns true when there are leading comments', () => {
            const token = bscFactory.ast.brs.createToken(TokenKind.Identifier);
            token.leadingTrivia = [bscFactory.ast.brs.createToken(TokenKind.Comment, `'comment`)];
            expect(util.hasLeadingComments(token)).to.be.true;
        });

        it('does not crash on unexpected trivia item types', () => {
            const token = bscFactory.ast.brs.createToken(TokenKind.Identifier);
            token.leadingTrivia = [undefined, null, 1, true, 'string', {}, bscFactory.ast.brs.createToken(TokenKind.Comment, `'comment`)] as any[];
            expect(util.hasLeadingComments(token)).to.be.true;
        });
    });

    describe('getLeadingComments', () => {
        it('does not crash on undefined trivia', () => {
            expect(util.getLeadingComments(undefined)).to.eql([]);
        });

        it('returns [] when there are no leading comments', () => {
            const token = bscFactory.ast.brs.createToken(TokenKind.Identifier);
            token.leadingTrivia = [];
            expect(util.getLeadingComments(token)).to.eql([]);
        });

        it('returns true when there are leading comments', () => {
            const token = bscFactory.ast.brs.createToken(TokenKind.Identifier);
            token.leadingTrivia = [bscFactory.ast.brs.createToken(TokenKind.Comment, `'comment 1`)];
            expect(util.getLeadingComments(token)).eql([bscFactory.ast.brs.createToken(TokenKind.Comment, `'comment 1`)]);
        });

        it('does not crash on unexpected trivia item types', () => {
            const token = bscFactory.ast.brs.createToken(TokenKind.Identifier);
            token.leadingTrivia = [undefined, null, 1, true, 'string', {}, bscFactory.ast.brs.createToken(TokenKind.Comment, `'comment 2`)] as any[];
            expect(util.getLeadingComments(token)).eql([bscFactory.ast.brs.createToken(TokenKind.Comment, `'comment 2`)]);
        });
    });

    describe('isDynamicKeywordTypeExpression', () => {
        function getParentInterfaceName(source: string) {
            const { ast } = Parser.parse(source, { mode: ParseMode.BrighterScript });
            const interfaceStatement = ast.statements.find(x => x.constructor.name === 'InterfaceStatement') as InterfaceStatement;
            return interfaceStatement.parentInterfaceName;
        }

        it('returns true for the dynamic keyword, case-insensitively', () => {
            expect(util.isDynamicKeywordTypeExpression(getParentInterfaceName('interface Child extends dynamic\nend interface'))).to.be.true;
            expect(util.isDynamicKeywordTypeExpression(getParentInterfaceName('interface Child extends DYNAMIC\nend interface'))).to.be.true;
        });

        it('sees through grouping parentheses', () => {
            expect(util.isDynamicKeywordTypeExpression(getParentInterfaceName('interface Child extends (dynamic)\nend interface'))).to.be.true;
        });

        it('returns false for a type alias of dynamic', () => {
            expect(util.isDynamicKeywordTypeExpression(getParentInterfaceName('alias Anything = dynamic\ninterface Child extends Anything\nend interface'))).to.be.false;
        });

        it('returns false for a non-dynamic name', () => {
            expect(util.isDynamicKeywordTypeExpression(getParentInterfaceName('interface Parent\nend interface\ninterface Child extends Parent\nend interface'))).to.be.false;
        });

        it('returns false for undefined', () => {
            expect(util.isDynamicKeywordTypeExpression(undefined)).to.be.false;
        });
    });

    describe('stripTrailingSourceMappingURLComment', () => {
        it('strips the comment from a simpleMap node whose source ends with a trailing newline', () => {
            //reproduces https://github.com/rokucommunity/brighterscript/issues/1818: the file's final
            //line is empty (trailing newline), so the last SourceNode produced by simpleMap has no children
            const fileContents = 'sub p()\nend sub\n\'//# sourceMappingURL=./p.brs.map\n';
            const sourceMapNode = util.simpleMap('source/p.brs', fileContents);
            const strippedNode = util.stripTrailingSourceMappingURLComment(sourceMapNode);
            expect(strippedNode.toString()).to.eql('sub p()\nend sub');
        });

        it('guards against a plugin-produced SourceNode whose rightmost descendant has no children', () => {
            //a SourceNode can end up with an empty rightmost child from any producer, not just simpleMap
            const emptyTrailingNode = new SourceNode(1, 0, 'source/plugin-output.brs', []);
            const rootNode = new SourceNode(null, null, 'source/plugin-output.brs', [
                'sub p()\nend sub\n\'//# sourceMappingURL=./plugin-output.brs.map\n',
                emptyTrailingNode
            ]);
            const strippedNode = util.stripTrailingSourceMappingURLComment(rootNode);
            expect(strippedNode.toString()).to.eql('sub p()\nend sub');
        });

        it('does not eat real content when the tree contains a SourceNode from a different installed copy of `source-map`', () => {
            //a plugin bundling its own `source-map` dependency can produce SourceNodes that fail `instanceof` against
            //this copy of the class, so this stand-in duck-types the same way source-map's own code does internally
            const foreignSourceNodeStandIn = {
                //this is the exact marker property name/spelling that source-map itself uses to identify SourceNodes
                '$$$isSourceNode$$$': true,
                children: ['\n'],
                walk: function walk(visitChunk: (chunk: string) => void) {
                    for (const child of this.children) {
                        visitChunk(child);
                    }
                }
            };
            const rootNode = new SourceNode(null, null, 'source/plugin-output.brs', [
                'sub p()\nend sub\n\'//# sourceMappingURL=./plugin-output.brs.map',
                foreignSourceNodeStandIn as unknown as SourceNode
            ]);
            const strippedNode = util.stripTrailingSourceMappingURLComment(rootNode);
            expect(strippedNode.toString()).to.eql('sub p()\nend sub');
        });

        it('only needs the end of the output, however the text is split into nodes', () => {
            const pattern = /(?:\r?\n)?[ \t]*(?:'\/\/# sourceMappingURL=\S+|<!--[ \t]*\/\/# sourceMappingURL=\S+[ \t]*-->)\s*$/;
            const texts = [
                `sub p()\nend sub\n'//# sourceMappingURL=./p.brs.map`,
                `sub p()\r\nend sub\r\n'//# sourceMappingURL=./p.brs.map\r\n\r\n`,
                `sub p()\nend sub\n  '//# sourceMappingURL=./p.brs.map  \n`,
                `<component>\n</component>\n<!-- //# sourceMappingURL=./p.xml.map -->\n`,
                `'//# sourceMappingURL=./p.brs.map`,
                `\n'//# sourceMappingURL=./p.brs.map`,
                `sub p()\nend sub\n`,
                `sub p()\nend sub\n'//# sourceMappingURL=./p.brs.map\nprint 1`,
                `print "a"`,
                `\n\n`,
                ``
            ];
            for (const text of texts) {
                const match = pattern.exec(text);
                const expected = match ? text.slice(0, text.length - match[0].length) : text;
                //split into 3 strings at every pair of positions, with the middle and last ones nested in child nodes
                for (let i = 0; i <= text.length; i++) {
                    for (let j = i; j <= text.length; j++) {
                        const node = new SourceNode(null, null, 'source/p.brs', [
                            text.slice(0, i),
                            new SourceNode(1, 0, 'source/p.brs', [text.slice(i, j), new SourceNode(1, 0, 'source/p.brs', [text.slice(j)])])
                        ]);
                        expect(util.stripTrailingSourceMappingURLComment(node).toString(), JSON.stringify({ text: text, i: i, j: j })).to.eql(expected);
                    }
                }
            }
        });
    });
});


/**
 * Given a path to a file/directory, replace all path separators with the current system's version.
 */
function pathSepNormalize(filePath: string, separator?: string) {
    if (!filePath) {
        return filePath;
    }
    separator = separator ? separator : path.sep;
    return filePath.replace(/[\\/]+/g, separator);
}
