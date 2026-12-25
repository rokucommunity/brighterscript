import { expect } from './chai-config.spec';
import * as path from 'path';
import util, { standardizePath as s } from './util';
import { Position, Range } from 'vscode-languageserver';
import type { BsConfig } from './BsConfig';
import * as fsExtra from 'fs-extra';
import { createSandbox } from 'sinon';
import { DiagnosticMessages } from './DiagnosticMessages';
import { tempDir, rootDir } from './testHelpers.spec';
import { Program } from './Program';
import type { BsDiagnostic } from '.';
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

    describe('diagnosticIsSuppressed', () => {
        it('does not crash when diagnostic is missing location information', () => {
            const program = new Program({});
            const file = program.setFile('source/main.brs', '');
            const diagnostic: BsDiagnostic = {
                file: file,
                message: 'crash',
                //important part of the test. range must be missing
                range: undefined as any
            };

            file.commentFlags.push({
                affectedRange: util.createRange(1, 2, 3, 4),
                codes: [1, 2, 3],
                file: file,
                range: util.createRange(1, 2, 3, 4)
            });
            file.diagnostics.push(diagnostic);

            util.diagnosticIsSuppressed(diagnostic);

            //test passes if there's no crash
        });
    });

    describe('getRokuPkgPath', () => {
        it('replaces more than one windows slash in a path', () => {
            expect(util.getRokuPkgPath('source\\folder1\\folder2\\file.brs')).to.eql('pkg:/source/folder1/folder2/file.brs');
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
            expect(config?.plugins?.map(p => (p ? util.pathSepNormalize(p, '/') : undefined))).to.deep.equal([
                `${rootDir}/config/plugins.js`,
                `${rootDir}/config/scripts/plugins.js`,
                `${rootDir}/scripts/plugins.js`,
                'bsplugin'
            ].map(p => util.pathSepNormalize(p, '/')));
        });

        it('resolves path relatively to config file', () => {
            const mockConfig: BsConfig = {
                outFile: 'out/app.zip',
                rootDir: 'rootDir',
                cwd: 'cwd',
                stagingDir: 'stagingDir'
            };
            fsExtra.outputFileSync(s`${rootDir}/child.json`, JSON.stringify(mockConfig));
            let config = util.loadConfigFile(s`${rootDir}/child.json`);
            expect(config).to.deep.equal({
                '_ancestors': [
                    s`${rootDir}/child.json`
                ],
                'cwd': s`${rootDir}/cwd`,
                'outFile': s`${rootDir}/out/app.zip`,
                'rootDir': s`${rootDir}/rootDir`,
                'stagingDir': s`${rootDir}/stagingDir`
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
            expect(config?.plugins?.map(p => (p ? util.pathSepNormalize(p, '/') : undefined))).to.deep.equal([
                s`${process.cwd()}/config/plugins.js`,
                'bsplugin'
            ].map(p => util.pathSepNormalize(p, '/')));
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

        it('finds config file in the boundary directory', () => {
            fsExtra.outputFileSync(s`${tempDir}/rootDir/bsconfig.json`, '');
            expect(
                util.getConfigFilePath(s`${tempDir}/rootDir/source/lib`, s`${tempDir}/rootDir`)
            ).to.equal(
                s`${tempDir}/rootDir/bsconfig.json`
            );
        });

        it('does not search above the boundary directory', () => {
            fsExtra.outputFileSync(s`${tempDir}/bsconfig.json`, '');
            expect(
                util.getConfigFilePath(s`${tempDir}/rootDir/source`, s`${tempDir}/rootDir`)
            ).not.to.exist;
        });

        it('only searches cwd when cwd is outside the boundary directory', () => {
            fsExtra.outputFileSync(s`${tempDir}/bsconfig.json`, '');
            expect(
                util.getConfigFilePath(s`${tempDir}/other`, s`${tempDir}/rootDir`)
            ).not.to.exist;

            fsExtra.outputFileSync(s`${tempDir}/other/bsconfig.json`, '');
            expect(
                util.getConfigFilePath(s`${tempDir}/other`, s`${tempDir}/rootDir`)
            ).to.equal(
                s`${tempDir}/other/bsconfig.json`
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
                minFirmwareVersion: DEFAULT_MIN_FIRMWARE_VERSION,
                deploy: false,
                copyToStaging: true,
                createPackage: false,
                //loadConfigFile resolves paths relative to the config file
                stagingDir: s`${rootDir}/dist`,
                retainStagingDir: true,
                autoImportComponentScript: true,
                sourceMap: true,
                relativeSourceMaps: true
            });
        });

        it('includes the other supported options as comments', () => {
            const contents = fsExtra.readFileSync(util.createConfigFile(rootDir)!).toString();
            for (const key of [
                'allowBrighterScriptInBrightScript', 'bslibDestinationDir', 'cwd', 'diagnosticFilters', 'diagnosticLevel',
                'diagnosticReporters', 'diagnosticSeverityOverrides', 'emitDefinitions', 'emitFullPaths', 'extends', 'files',
                'host', 'logLevel', 'manifest', 'outFile', 'password', 'plugins', 'pruneEmptyCodeFiles', 'removeParameterTypes', 'require',
                'resolveSourceRoot', 'rootDir', 'showDiagnosticsInConsole', 'sourceRoot', 'username', 'validate', 'watch'
            ]) {
                expect(contents).to.include(`// "${key}":`);
            }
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
            expect(util.pathSepNormalize('c:/some\\path', '\\')).to.equal('c:\\some\\path');
            expect(util.pathSepNormalize('c:/some\\path', '/')).to.equal('c:/some/path');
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

            expect(await util.findClosestConfigFile(brsFilePath)).to.equal(currentDirBsConfigPath);
            fsExtra.removeSync(currentDirBsConfigPath);
            expect(await util.findClosestConfigFile(brsFilePath)).to.equal(currentDirBrsConfigPath);
            fsExtra.removeSync(currentDirBrsConfigPath);
            expect(await util.findClosestConfigFile(brsFilePath)).to.equal(parentDirBsConfigPath);
            fsExtra.removeSync(parentDirBsConfigPath);
            expect(await util.findClosestConfigFile(brsFilePath)).to.equal(parentDirBrsConfigPath);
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

        it('does not report an optional missing project file as the project', () => {
            expect(
                util.normalizeAndResolveConfig({ project: '?path/does/not/exist/bsconfig.json' }).project
            ).to.be.undefined;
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
            fsExtra.outputFileSync(s`${tempDir}/rootDir/bsconfig.json`, `{ "outFile": "customOutDir/pkg.zip" }`);
            let config = util.normalizeAndResolveConfig({
                project: s`${tempDir}/rootDir/bsconfig.json`
            });
            expect(
                config.outFile
            ).to.equal(
                s`${tempDir}/rootDir/customOutDir/pkg.zip`
            );
        });

        it('loads project from disc and extends it', () => {
            //the extends file
            fsExtra.outputFileSync(s`${tempDir}/rootDir/bsconfig.base.json`, `{
                "outFile": "customOutDir/pkg1.zip",
                "rootDir": "core"
            }`);

            //the project file
            fsExtra.outputFileSync(s`${tempDir}/rootDir/bsconfig.json`, `{
                "extends": "bsconfig.base.json",
                "watch": true
            }`);

            let config = util.normalizeAndResolveConfig({ project: s`${tempDir}/rootDir/bsconfig.json` });

            expect(config.outFile).to.equal(s`${tempDir}/rootDir/customOutDir/pkg1.zip`);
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
    });

    describe('areArraysEqual', () => {
        it('finds equal arrays', () => {
            expect(util.areArraysEqual([1, 2], [1, 2])).to.be.true;
            expect(util.areArraysEqual(['cat', 'dog'], ['cat', 'dog'])).to.be.true;
        });
        it('detects non-equal arrays', () => {
            expect(util.areArraysEqual([1, 2], [1])).to.be.false;
            expect(util.areArraysEqual([1, 2], [2])).to.be.false;
            expect(util.areArraysEqual([2], [1])).to.be.false;
            expect(util.areArraysEqual([2], [0])).to.be.false;
            expect(util.areArraysEqual(['cat', 'dog'], ['cat', 'dog', 'mouse'])).to.be.false;
            expect(util.areArraysEqual(['cat', 'dog'], ['dog', 'cat'])).to.be.false;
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

    describe('padLeft', () => {
        it('stops at an upper limit to prevent terrible memory explosions', () => {
            expect(util.padLeft('', Number.MAX_VALUE, ' ')).to.be.lengthOf(1000);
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
            const plugins = util.loadPlugins(cwd, [pluginPath]);
            expect(plugins[0].name).to.eql('AwesomePlugin');
            expect(stub.callCount).to.equal(1);
        });

        it('shows warning when loading plugin with old "object" format and exports.default', () => {
            fsExtra.writeFileSync(pluginPath, `
                module.exports.default = {
                    name: 'AwesomePlugin'
                };
            `);
            const stub = sinon.stub(console, 'warn').callThrough();
            const plugins = util.loadPlugins(cwd, [pluginPath]);
            expect(plugins[0].name).to.eql('AwesomePlugin');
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
            const plugins = util.loadPlugins(cwd, [pluginPath]);
            expect(plugins[0].name).to.eql('AwesomePlugin');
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
            const plugins = util.loadPlugins(cwd, [pluginPath]);
            expect(plugins[0].name).to.eql('AwesomePlugin');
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
            const plugins = util.loadPlugins(cwd, [pluginPath]);
            expect((plugins[0] as any).initOptions).to.eql({
                version: util.getBrighterScriptVersion()
            });
        });
    });

    describe('copyBslibToStaging', () => {
        it('copies from local bslib dependency', async () => {
            await util.copyBslibToStaging(tempDir);
            expect(fsExtra.pathExistsSync(`${tempDir}/source/bslib.brs`)).to.be.true;
            expect(
                /^function bslib_toString\(/mg.exec(
                    fsExtra.readFileSync(`${tempDir}/source/bslib.brs`).toString()
                )
            ).not.to.be.null;
        });

        it('copies from local bslib dependency to optionally specified destination directory', async () => {
            await util.copyBslibToStaging(tempDir, 'source/opt');
            expect(fsExtra.pathExistsSync(`${tempDir}/source/opt/bslib.brs`)).to.be.true;
            expect(
                /^function bslib_toString\(/mg.exec(
                    fsExtra.readFileSync(`${tempDir}/source/opt/bslib.brs`).toString()
                )
            ).not.to.be.null;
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
        it('works with no split items', () => {
            expect(
                util.splitGetRange('.', 'hello', util.createRange(2, 10, 2, 15))
            ).to.eql([{
                text: 'hello',
                range: util.createRange(2, 10, 2, 15)
            }]);
        });

        it('handles empty chunks', () => {
            expect(
                util.splitGetRange('l', 'hello', util.createRange(2, 10, 2, 15))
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
                util.splitGetRange('.', 'abc.d.efgh.i', util.createRange(2, 10, 2, 2))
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
                    file: undefined as any,
                    range: util.createRange(1, 2, 3, 4),
                    relatedInformation: [{
                        message: 'Alpha',
                        location: undefined as any
                    }]
                }, 'u/r/i').relatedInformation
            ).to.eql([{
                message: 'Alpha',
                location: util.createLocation(
                    'u/r/i', util.createRange(1, 2, 3, 4)
                )
            }]);
        });

        it('eliminates diagnostics with relatedInformation that are missing a uri', () => {
            expect(
                util.toDiagnostic({
                    ...DiagnosticMessages.cannotFindName('someVar'),
                    file: undefined as any,
                    range: util.createRange(1, 2, 3, 4),
                    relatedInformation: [{
                        message: 'Alpha',
                        location: util.createLocation(
                            'uri', util.createRange(2, 3, 4, 5)
                        )
                    }, {
                        message: 'Beta',
                        location: undefined as any
                    }]
                }, undefined as any).relatedInformation
            ).to.eql([{
                message: 'Alpha',
                location: util.createLocation(
                    'uri', util.createRange(2, 3, 4, 5)
                )
            }]);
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

        beforeEach(() => {
            util['standardizePathCache'].clear();
        });
        afterEach(() => {
            util['standardizePathCache'].clear();
            util['isWindows'] = isWindowsOrig;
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
    });
});
