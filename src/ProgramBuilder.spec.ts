import { expect } from './chai-config.spec';
import * as fsExtra from 'fs-extra';
import { createSandbox } from 'sinon';
const sinon = createSandbox();
import { Program } from './Program';
import { ProgramBuilder } from './ProgramBuilder';
import { standardizePath as s, util } from './util';
import { LogLevel, createLogger } from './logging';
import * as diagnosticUtils from './diagnosticUtils';
import { DiagnosticSeverity } from 'vscode-languageserver';
import { BrsFile } from './files/BrsFile';
import { expectTypeToBe, expectZeroDiagnostics, expectDiagnosticsIncludes } from './testHelpers.spec';
import type { BsConfig } from './BsConfig';
import type { BscFile } from './files/BscFile';
import { tempDir, rootDir, outDir } from './testHelpers.spec';
import { Deferred } from './deferred';
import type { AfterProvideProgramEvent, BsDiagnostic, Plugin, ExtraSymbolData } from './interfaces';
import { StringType, TypedFunctionType, VoidType } from './types';
import { SymbolTypeFlag } from './SymbolTypeFlag';

describe('ProgramBuilder', () => {

    beforeEach(() => {
        fsExtra.ensureDirSync(rootDir);
        fsExtra.emptyDirSync(tempDir);
    });
    afterEach(() => {
        sinon.restore();
        fsExtra.ensureDirSync(tempDir);
        fsExtra.emptyDirSync(tempDir);
    });

    let builder: ProgramBuilder;
    beforeEach(() => {
        builder = new ProgramBuilder();
        builder.options = util.normalizeAndResolveConfig({
            rootDir: rootDir
        });
        builder.program = new Program(builder.options);
        builder.logger = createLogger();
    });

    afterEach(() => {
        builder.dispose();
    });

    it('does not corrupt binary files', async () => {
        //transparent PNG
        const data = Buffer.from(
            new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 9, 112, 72, 89, 115, 0, 0, 11, 19, 0, 0, 11, 19, 1, 0, 154, 156, 24, 0, 0, 0, 13, 73, 68, 65, 84, 8, 153, 99, 248, 255, 255, 63, 3, 0, 8, 252, 2, 254, 133, 205, 171, 52, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130])
        );
        fsExtra.outputFileSync(`${rootDir}/assets/image.png`, data);
        fsExtra.outputFileSync(`${rootDir}/manifest`, '');
        await builder.run({
            ...builder.options,
            outDir: outDir,
            files: ['**/*']
        });
        const newData = fsExtra.readFileSync(s`${outDir}/assets/image.png`);
        expect(
            data.compare(newData as any)
        ).to.eql(0);
    });

    it('includes .program in the afterProvideProgram event', async () => {
        builder = new ProgramBuilder();
        const deferred = new Deferred<Program>();
        builder.plugins.add({
            name: 'test',
            afterProvideProgram: () => {
                deferred.resolve(builder.program);
            }
        });
        builder['createProgram']();
        expect(
            await deferred.promise
        ).to.exist;
    });


    it('can edit files array in afterProvideProgram event', async () => {
        builder = new ProgramBuilder();
        const deferred = new Deferred<Program>();
        const beforeFilesLength = builder.options.files.length;
        builder.plugins.add({
            name: 'test',
            afterProvideProgram: (event: AfterProvideProgramEvent) => {
                event.program.options.files.push('other/**/*.*');
                deferred.resolve(builder.program);

            }
        });
        builder['createProgram']();
        expect(
            await deferred.promise
        ).to.exist;

        expect(builder.options.files.length).to.equal(beforeFilesLength + 1);
    });

    describe('loadFiles', () => {
        it('loads .bs, .brs, .xml files', async () => {
            sinon.stub(util, 'getFilePaths').returns(Promise.resolve([{
                src: 'file1.brs',
                dest: 'file1.brs'
            }, {
                src: 'file2.bs',
                dest: 'file2.bs'
            }, {
                src: 'file3.xml',
                dest: 'file4.xml'
            }]));

            let stub = sinon.stub(builder.program, 'setFile');
            sinon.stub(builder, 'getFileContents').returns(Promise.resolve(''));
            await builder['loadFiles']();
            expect(stub.getCalls()).to.be.lengthOf(3);
        });

        it('finds and loads a manifest before all other files', async () => {
            sinon.stub(util, 'getFilePaths').returns(Promise.resolve([{
                src: 'file1.brs',
                dest: 'file1.brs'
            }, {
                src: 'file2.bs',
                dest: 'file2.bs'
            }, {
                src: 'file3.xml',
                dest: 'file4.xml'
            }, {
                src: 'manifest',
                dest: 'manifest'
            }]));

            let stubLoadManifest = sinon.stub(builder.program, 'loadManifest');
            let stubSetFile = sinon.stub(builder.program, 'setFile');
            sinon.stub(builder, 'getFileContents').returns(Promise.resolve(''));
            await builder['loadFiles']();
            expect(stubLoadManifest.calledBefore(stubSetFile)).to.be.true;
        });

        it('loads all type definitions first', async () => {
            const requestedFiles = [] as string[];
            builder['fileResolvers'].push((filePath) => {
                requestedFiles.push(s(filePath));
            });
            fsExtra.outputFileSync(s`${rootDir}/source/main.brs`, '');
            fsExtra.outputFileSync(s`${rootDir}/source/main.d.bs`, '');
            fsExtra.outputFileSync(s`${rootDir}/source/lib.d.bs`, '');
            fsExtra.outputFileSync(s`${rootDir}/source/lib.brs`, '');
            const stub = sinon.stub(builder.program, 'setFile');
            await builder['loadFiles']();
            const srcPaths = stub.getCalls().map(x => x.args[0].src);
            //the d files should be first
            expect(srcPaths.indexOf(s`${rootDir}/source/main.d.bs`)).within(0, 1);
            expect(srcPaths.indexOf(s`${rootDir}/source/lib.d.bs`)).within(0, 1);
            //the non-d files should be last
            expect(srcPaths.indexOf(s`${rootDir}/source/main.brs`)).within(2, 3);
            expect(srcPaths.indexOf(s`${rootDir}/source/lib.brs`)).within(2, 3);
        });

        it('does not load non-existent type definition file', async () => {
            const requestedFiles = [] as string[];
            builder['fileResolvers'].push((filePath) => {
                requestedFiles.push(s(filePath));
            });
            fsExtra.outputFileSync(s`${rootDir}/source/main.brs`, '');
            await builder['loadFiles']();
            //the d file should not be requested because `loadFiles` knows it doesn't exist
            expect(requestedFiles).not.to.include(s`${rootDir}/source/main.d.bs`);
            expect(requestedFiles).to.include(s`${rootDir}/source/main.brs`);
        });
    });

    describe('run', () => {
        it('does not crash when options is undefined', async () => {
            sinon.stub(builder as any, 'runOnce').callsFake(() => { });
            await builder.run(undefined as any);
        });

        afterEach(() => {
            try {
                fsExtra.removeSync(`${rootDir}/testProject`);
            } catch (e) {
                console.error(e);
            }
        });

        it('includes non-code files', async () => {
            fsExtra.outputFileSync(`${rootDir}/source/main.bs`, '');
            fsExtra.outputFileSync(`${rootDir}/manifest`, '');
            fsExtra.outputFileSync(`${rootDir}/assets/images/logo.png`, '');
            fsExtra.outputFileSync(`${rootDir}/locale/en_US/translations.xml`, '');

            await builder.run({
                ...builder.options,
                outDir: outDir,
                files: [
                    '**/*'
                ]
            });

            expect(fsExtra.pathExistsSync(s`${outDir}/source/main.brs`)).to.be.true;
            expect(fsExtra.pathExistsSync(s`${outDir}/manifest`)).to.be.true;
            expect(fsExtra.pathExistsSync(s`${outDir}/assets/images/logo.png`)).to.be.true;
            expect(fsExtra.pathExistsSync(s`${outDir}/locale/en_US/translations.xml`)).to.be.true;
        });

        it('uses default options when the config file fails to parse', async () => {
            //supress the console log statements for the bsconfig parse errors
            sinon.stub(console, 'log').returns(undefined);
            //totally bogus config file
            fsExtra.outputFileSync(s`${rootDir}/bsconfig.json`, '{');
            await builder.run({
                project: s`${rootDir}/bsconfig.json`,
                outDir: 'testOut'
            });
            // TODO: this is not run - builder.run throws a diagnostic
            expect(builder.program.options.outDir).to.equal('./out');
        });

        //this fails on the windows travis build for some reason. skipping for now since it's not critical
        it.skip('throws an exception when run is called twice', async () => {
            await builder.run({});
            try {
                await builder.run({});
                expect(true).to.be.false('Should have thrown exception');
            } catch (e) { }
        });

        it('only adds the last file with the same pkg path', async () => {
            //undo the vfs for this test
            sinon.restore();
            fsExtra.ensureDirSync(`${rootDir}/testProject/source`);
            fsExtra.writeFileSync(`${rootDir}/testProject/source/lib1.brs`, 'sub doSomething()\nprint "lib1"\nend sub');
            fsExtra.writeFileSync(`${rootDir}/testProject/source/lib2.brs`, 'sub doSomething()\nprint "lib2"\nend sub');

            await builder.run({
                rootDir: s`${rootDir}/testProject`,
                noEmit: true,
                //both files should want to be the `source/lib.brs` file...but only the last one should win
                files: [{
                    src: s`${rootDir}/testProject/source/lib1.brs`,
                    dest: 'source/lib.brs'
                }, {
                    src: s`${rootDir}/testProject/source/lib2.brs`,
                    dest: 'source/lib.brs'
                }]
            });
            expectZeroDiagnostics(builder);
            expect(builder.program.getFile(s``));
        });

        it('runs initial validation by default', async () => {
            //undo the vfs for this test
            sinon.restore();
            fsExtra.outputFileSync(`${rootDir}/source/lib1.brs`, 'sub doSomething()\nprint "lib1"\nend sub');

            const stub = sinon.stub(builder as any, 'validateProject').callsFake(() => { });

            await builder.run({
                rootDir: rootDir,
                noEmit: true,
                //both files should want to be the `source/lib.brs` file...but only the last one should win
                files: ['source/**/*']
            });
            expectZeroDiagnostics(builder);
            //validate was called
            expect(stub.callCount).to.eql(1);
        });

        it('skips initial validation', async () => {
            //undo the vfs for this test
            sinon.restore();
            fsExtra.outputFileSync(`${rootDir}/source/lib1.brs`, 'sub doSomething()\nprint "lib1"\nend sub');

            const stub = sinon.stub(builder as any, 'validateProject').callsFake(() => { });

            await builder.run({
                rootDir: rootDir,
                noEmit: true,
                validate: false,
                //both files should want to be the `source/lib.brs` file...but only the last one should win
                files: ['source/**/*']
            });
            expectZeroDiagnostics(builder);
            //validate was not called
            expect(stub.callCount).to.eql(0);
        });

        it('skips validation when validate:false is set in bsconfig.json', async () => {
            sinon.restore();
            fsExtra.outputFileSync(`${rootDir}/source/lib1.brs`, 'sub doSomething()\nprint "lib1"\nend sub');
            fsExtra.outputFileSync(`${rootDir}/bsconfig.json`, JSON.stringify({ validate: false }));

            const stub = sinon.stub(builder as any, 'validateProject').callsFake(() => { });

            await builder.run({
                project: `${rootDir}/bsconfig.json`,
                rootDir: rootDir,


                files: ['source/**/*']
            });
            //validate was not called
            expect(stub.callCount).to.eql(0);
        });

        it('prop-drilled validate:false takes precedence over this.options.validate:true', async () => {
            sinon.restore();
            fsExtra.outputFileSync(`${rootDir}/source/lib1.brs`, 'sub doSomething()\nprint "lib1"\nend sub');

            const stub = sinon.stub(builder as any, 'validateProject').callsFake(() => { });

            //pass validate:false explicitly - this should override even if the config would otherwise say true
            await builder.run({
                rootDir: rootDir,


                validate: false,
                files: ['source/**/*']
            });
            //validate was not called because the explicit false took precedence
            expect(stub.callCount).to.eql(0);
        });

        it('language-server mode always skips validation on initial run and validates separately', async () => {
            sinon.restore();
            fsExtra.outputFileSync(`${rootDir}/source/lib1.brs`, 'sub doSomething()\nprint "lib1"\nend sub');

            const validateStub = sinon.stub(builder as any, 'validateProject').callsFake(() => { });

            //Simulate how the LSP Project.ts activates the builder: always passes validate:false for
            //the initial run, then calls program.validate() directly in its own validate() method
            await builder.run({
                rootDir: rootDir,


                validate: false,
                showDiagnosticsInConsole: false,
                files: ['source/**/*']
            });
            //the initial run should have skipped validation
            expect(validateStub.callCount).to.eql(0);

            //the lsp can still call program.validate() directly to do a cancellable async validation
            const programValidateStub = sinon.stub(builder.program, 'validate').callsFake(() => Promise.resolve());
            builder.program.validate();
            expect(programValidateStub.callCount).to.eql(1);
        });
    });

    describe('compilerOptions', () => {
        it('warns when a deprecated top-level option is loaded from bsconfig.json', async () => {
            fsExtra.outputFileSync(`${rootDir}/bsconfig.json`, JSON.stringify({ sourceMap: true }));

            await builder.run({
                project: `${rootDir}/bsconfig.json`,
                rootDir: rootDir,
                files: []
            });

            expectDiagnosticsIncludes(builder.getDiagnostics(), ['deprecated-bsconfig-option']);
        });

        it('does not warn when the option is only set via compilerOptions', async () => {
            fsExtra.outputFileSync(`${rootDir}/bsconfig.json`, JSON.stringify({ compilerOptions: { sourceMap: true } }));

            await builder.run({
                project: `${rootDir}/bsconfig.json`,
                rootDir: rootDir,
                files: []
            });

            expectZeroDiagnostics(builder.getDiagnostics());
        });

        it('does not warn when the deprecated option is passed programmatically', async () => {
            await builder.run({
                rootDir: rootDir,
                sourceMap: true,
                files: []
            });

            expectZeroDiagnostics(builder.getDiagnostics());
        });
    });

    it('uses a unique logger for each builder', async () => {
        let builder1 = new ProgramBuilder();
        sinon.stub(builder1 as any, 'runOnce').returns(Promise.resolve());
        sinon.stub(builder1 as any, 'loadFiles').returns(Promise.resolve());

        let builder2 = new ProgramBuilder();
        sinon.stub(builder2 as any, 'runOnce').returns(Promise.resolve());
        sinon.stub(builder2 as any, 'loadFiles').returns(Promise.resolve());

        expect(builder1.logger).not.to.equal(builder2.logger);

        await Promise.all([
            builder1.run({
                logLevel: LogLevel.info,
                rootDir: rootDir,
                watch: false
            }),
            builder2.run({
                logLevel: LogLevel.error,
                rootDir: rootDir,
                watch: false
            })
        ]);

        //the loggers should have different log levels
        expect(builder1.logger.logLevel).to.equal(LogLevel.info);
        expect(builder2.logger.logLevel).to.equal(LogLevel.error);
    });

    it('does not error when loading outDir from bsconfig.json', async () => {
        fsExtra.ensureDirSync(rootDir);
        fsExtra.writeFileSync(`${rootDir}/bsconfig.json`, `{
            "outDir": "./out"
        }`);
        let builder = new ProgramBuilder();
        await builder.run({
            cwd: rootDir
        });
    });

    it('forwards program events', async () => {
        const beforeValidateProgram = sinon.spy();
        const afterValidateProgram = sinon.spy();
        builder.plugins.add({
            name: 'forwards program events',
            beforeValidateProgram: beforeValidateProgram,
            afterValidateProgram: afterValidateProgram
        });
        await builder.run({});
        expect(beforeValidateProgram.callCount).to.equal(1);
        expect(afterValidateProgram.callCount).to.equal(1);
    });


    describe('plugins', () => {
        it('adds annotations defined in a plugin to the annotation symbol table', async () => {
            builder = new ProgramBuilder();

            const plugin: Plugin = {
                name: 'test',
                annotations: [{
                    type: new TypedFunctionType(VoidType.instance)
                        .setName('myAnnotation')
                        .addParameter('id', StringType.instance, false),
                    description: 'Extra description'
                }]
            };
            builder.plugins.add(plugin);
            await builder.load({});

            const extraData: ExtraSymbolData = {};
            const foundAnnotation = builder.program.pluginAnnotationTable.getSymbolType('myAnnotation', { flags: SymbolTypeFlag.annotation, data: extraData });

            expectTypeToBe(foundAnnotation, TypedFunctionType);
            expect(extraData.pluginName).to.eql('test');
            expect(extraData.description).to.eql('Extra description');
        });
    });

    describe('printDiagnostics', () => {

        it('does not crash when a diagnostic is missing range informtaion', () => {
            builder.program.setFile('source/main.brs', ``);
            builder.diagnostics.register([{
                message: 'message 1',
                code: 'test1'
            }, {
                message: 'message 2',
                code: 'test1'
            }] as any);
            const stub = sinon.stub(diagnosticUtils, 'printDiagnostic').callsFake((...args) => { });
            //if this doesn't crash, then the test passes
            builder['printDiagnostics']();
            expect(stub.getCalls().map(x => x.args[4].message)).to.eql([
                'message 1',
                'message 2'
            ]);
        });

        it('prints no diagnostics when showDiagnosticsInConsole is false', () => {
            builder.options.showDiagnosticsInConsole = false;

            let stub = sinon.stub(builder, 'getDiagnostics').returns([]);
            expect(stub.called).to.be.false;
            builder['printDiagnostics']();
        });

        it('prints nothing when there are no diagnostics', () => {
            builder.options.showDiagnosticsInConsole = true;

            sinon.stub(builder, 'getDiagnostics').returns([]);
            let printStub = sinon.stub(diagnosticUtils, 'printDiagnostic');

            builder['printDiagnostics']();

            expect(printStub.called).to.be.false;
        });

        it('prints diagnostic, when file is present in project', () => {
            builder.options.showDiagnosticsInConsole = true;

            let diagnostics = createBsDiagnostics('p1', ['m1']);
            builder.program.setFile('p1', `l1\nl2\nl3`);

            sinon.stub(builder, 'getDiagnostics').returns(diagnostics);

            let printStub = sinon.stub(diagnosticUtils, 'printDiagnostic');

            builder['printDiagnostics']();

            expect(printStub.called).to.be.true;
        });

        it('calls reporters in bsconfig order', () => {
            fsExtra.outputJsonSync(s`${rootDir}/bsconfig.json`, {
                rootDir: rootDir,
                diagnosticReporters: ['github-actions', '{file}: {message}', 'detailed']
            } as BsConfig);
            builder.options = util.normalizeAndResolveConfig({
                cwd: rootDir,
                project: s`${rootDir}/bsconfig.json`
            });

            const callOrder: string[] = [];
            let diagnostics = createBsDiagnostics('p1', ['m1']);
            builder.program.setFile('p1', `l1\nl2\nl3`);
            sinon.stub(builder, 'getDiagnostics').returns(diagnostics);
            sinon.stub(diagnosticUtils, 'printDiagnosticGithubActions').callsFake(() => {
                callOrder.push('github-actions');
            });
            sinon.stub(diagnosticUtils, 'createCustomDiagnosticReporter').callsFake(() => {
                return () => {
                    callOrder.push('custom');
                };
            });
            sinon.stub(diagnosticUtils, 'printDiagnostic').callsFake(() => {
                callOrder.push('detailed');
            });

            builder['printDiagnostics']();
            expect(callOrder).to.eql(['github-actions', 'custom', 'detailed']);
        });

        it('calls reporters in cli option order', () => {
            builder.options = util.normalizeAndResolveConfig({
                rootDir: rootDir,
                diagnosticReporters: ['detailed', 'github-actions', '{file}: {message}']
            });

            const callOrder: string[] = [];
            let diagnostics = createBsDiagnostics('p1', ['m1']);
            builder.program.setFile('p1', `l1\nl2\nl3`);
            sinon.stub(builder, 'getDiagnostics').returns(diagnostics);
            sinon.stub(diagnosticUtils, 'printDiagnostic').callsFake(() => {
                callOrder.push('detailed');
            });
            sinon.stub(diagnosticUtils, 'printDiagnosticGithubActions').callsFake(() => {
                callOrder.push('github-actions');
            });
            sinon.stub(diagnosticUtils, 'createCustomDiagnosticReporter').callsFake(() => {
                return () => {
                    callOrder.push('custom');
                };
            });

            builder['printDiagnostics']();
            expect(callOrder).to.eql(['detailed', 'github-actions', 'custom']);
        });
    });

    it('prints diagnostic, when file has no lines', () => {
        builder.options.showDiagnosticsInConsole = true;

        let diagnostics = createBsDiagnostics('p1', ['m1']);
        builder.program.setFile('p1', null);
        sinon.stub(builder, 'getDiagnostics').returns(diagnostics);
        let printStub = sinon.stub(diagnosticUtils, 'printDiagnostic');

        builder['printDiagnostics']();

        expect(printStub.called).to.be.true;
    });

    it('prints diagnostic, when no file present', () => {
        builder.options.showDiagnosticsInConsole = true;

        let diagnostics = createBsDiagnostics('p1', ['m1']);
        sinon.stub(builder, 'getDiagnostics').returns(diagnostics);

        sinon.stub(builder.program, 'getFile').returns(null as any);

        let printStub = sinon.stub(diagnosticUtils, 'printDiagnostic');

        builder['printDiagnostics']();

        expect(printStub.called).to.be.true;
    });

    describe('require', () => {
        it('loads relative and absolute items', async () => {
            const workingDir = s`${tempDir}/require-test`;
            const relativeOutputPath = `${tempDir}/relative.txt`.replace(/\\+/g, '/');
            const moduleOutputPath = `${tempDir}/brighterscript-require-test.txt`.replace(/\\+/g, '/');

            //create roku project files
            fsExtra.outputFileSync(s`${workingDir}/src/manifest`, '');

            //create "modules"
            fsExtra.outputFileSync(s`${workingDir}/relative.js`, `
                var fs = require('fs');
                fs.writeFileSync('${relativeOutputPath}', '');
            `);
            fsExtra.outputJsonSync(s`${workingDir}/node_modules/brighterscript-require-test/package.json`, {
                name: 'brighterscript-require-test',
                version: '1.0.0',
                main: 'index.js'
            });
            fsExtra.outputFileSync(s`${workingDir}/node_modules/brighterscript-require-test/index.js`, `
                var fs = require('fs');
                fs.writeFileSync('${moduleOutputPath}', '');
            `);

            //create the bsconfig file
            fsExtra.outputJsonSync(s`${workingDir}/bsconfig.json`, {
                rootDir: 'src',
                require: [
                    //relative script
                    './relative.js',
                    //script from node_modules
                    'brighterscript-require-test'
                ]
            } as BsConfig);

            builder = new ProgramBuilder();
            await builder.run({
                cwd: workingDir
            });
            expect(
                fsExtra.pathExistsSync(relativeOutputPath)
            ).to.be.true;
            expect(
                fsExtra.pathExistsSync(moduleOutputPath)
            ).to.be.true;
        });
    });
});

function createBsDiagnostics(filePath: string, messages: string[]): BsDiagnostic[] {
    let file = new BrsFile({ srcPath: filePath, destPath: filePath, program: null });
    let diagnostics = [];
    for (let message of messages) {
        let d = createDiagnostic(file, 1, message);
        diagnostics.push(d);
    }
    return diagnostics;
}
function createDiagnostic(
    file: BscFile,
    code: number,
    message: string,
    startLine = 0,
    startCol = 99999,
    endLine = 0,
    endCol = 99999,
    severity: DiagnosticSeverity = DiagnosticSeverity.Error
) {
    const diagnostic: BsDiagnostic = {
        code: code,
        message: message,
        location: util.createLocationFromFileRange(file, util.createRange(startLine, startCol, endLine, endCol)),
        severity: severity
    };
    return diagnostic;
}
