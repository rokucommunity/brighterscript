import { assert, expect } from '../chai-config.spec';
import * as path from 'path';
import * as sinonImport from 'sinon';
import { Position, Range } from 'vscode-languageserver';
import type { Callable, CommentFlag, VariableDeclaration } from '../interfaces';
import { Program } from '../Program';
import { DynamicType } from '../types/DynamicType';
import { TypedFunctionType } from '../types/TypedFunctionType';
import { IntegerType } from '../types/IntegerType';
import { StringType } from '../types/StringType';
import { BrsFile } from './BrsFile';
import { SourceMapConsumer } from 'source-map';
import { BrighterScriptSourceLiterals, TokenKind } from '../lexer/TokenKind';
import { DiagnosticMessages } from '../DiagnosticMessages';
import util, { standardizePath as s } from '../util';
import { expectDiagnostics, expectHasDiagnostics, expectTypeToBe, expectZeroDiagnostics, expectDiagnosticsIncludes, getTestGetTypedef, getTestTranspile, trim, trimMap } from '../testHelpers.spec';
import { ParseMode, Parser } from '../parser/Parser';
import { Block, FunctionStatement } from '../parser/Statement';
import { ImportStatement, PrintStatement } from '../parser/Statement';
import { bscFactory } from '../factory/BscFactory';
import * as fsExtra from 'fs-extra';
import undent from 'undent';
import { tempDir, rootDir } from '../testHelpers.spec';
import { SymbolTypeFlag } from '../SymbolTypeFlag';
import { ClassType, EnumType, FloatType, InterfaceType, VoidType } from '../types';
import type { StandardizedFileEntry } from 'roku-deploy';
import type { AALiteralExpression, SourceLiteralExpression } from '../parser/Expression';
import { CallExpression, FunctionExpression, LiteralExpression } from '../parser/Expression';
import { BrsFileValidator, maximumLiteralsPerType } from '../bscPlugin/validation/BrsFileValidator';
import { BrsTranspileState } from '../parser/BrsTranspileState';
import { Logger } from '@rokucommunity/logger';
import { isFunctionExpression, isAALiteralExpression, isBlock, isBrsFile, isSourceLiteralExpression } from '../astUtils/reflection';
import { createVisitor, WalkMode } from '../astUtils/visitors';

let sinon = sinonImport.createSandbox();

describe('BrsFile', () => {
    let program: Program;
    let srcPath = s`${rootDir}/source/main.brs`;
    let destPath = 'source/main.brs';
    let file: BrsFile;
    let testTranspile = getTestTranspile(() => [program, rootDir]);
    let testGetTypedef = getTestGetTypedef(() => [program, rootDir]);

    function validateFile(...files: BrsFile[]) {
        for (const file of files) {
            program.plugins.emit('validateFile', { program: program, file: file });
        }
        for (const file of files) {
            program.plugins.emit('afterValidateFile', { program: program, file: file });
        }

    }

    beforeEach(() => {
        fsExtra.emptyDirSync(tempDir);
        program = new Program({ rootDir: rootDir, sourceMap: true });
        file = new BrsFile({
            srcPath: srcPath,
            destPath: destPath,
            program: program
        });
    });
    afterEach(() => {
        sinon.restore();
        program.dispose();
    });

    describe('constructor', () => {
        it('calculates correct paths when no pkgPath specified', () => {
            expect(
                new BrsFile({
                    srcPath: s`${rootDir}/source/main.bs`,
                    destPath: s`source/main.bs`,
                    program: program
                })
            ).to.include({
                srcPath: s`${rootDir}/source/main.bs`,
                destPath: s`source/main.bs`,
                pkgPath: s`source/main.brs`
            });
        });

        it('uses supplied pkgPath', () => {
            expect(
                new BrsFile({
                    srcPath: s`${rootDir}/source/main.bs`,
                    destPath: s`source/main.bs`,
                    pkgPath: s`source/main.transpiled.brs`,
                    program: program
                })
            ).to.include({
                srcPath: s`${rootDir}/source/main.bs`,
                destPath: s`source/main.bs`,
                pkgPath: s`source/main.transpiled.brs`
            });
        });
    });

    describe('dispose', () => {
        it('does not crash the program after it has been disposed', () => {
            const file = program.setFile('source/main.bs', `sub main(): end sub`);
            file.dispose();
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('clears cached lookups', () => {
            const file = program.setFile('source/main.bs', `sub main(): end sub`);
            // prime lookup cache
            void file['_cachedLookups'].functionStatements;
            const cache = file['_cachedLookups']['cache'];
            expect(cache.size).to.be.greaterThan(0);

            file.dispose();

            expect(cache.size).to.equal(0);
        });
    });

    describe('allowBrighterScriptInBrightScript', () => {
        it('is false by default', () => {
            program.setFile('source/main.brs', `
                namespace CustomApp
                end namespace
            `);
            program.validate();
            expectDiagnostics(program, [{
                ...DiagnosticMessages.bsFeatureNotSupportedInBrsFiles('namespace')
            }]);
        });

        it('allows bs features in brs', () => {
            program.options.allowBrighterScriptInBrightScript = true;
            program.setFile('source/main.brs', `
                namespace CustomApp
                end namespace
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });
    });

    describe('line continuation', () => {
        it('does not allow binary operator continuation in .brs files by default', () => {
            program.setFile('source/main.brs', `
                sub main()
                    result = 1 +
                             2
                end sub
            `);
            program.validate();
            expectDiagnosticsIncludes(program, [
                DiagnosticMessages.unexpectedToken('\n'),
                DiagnosticMessages.expectedStatement()
            ]);
        });

        it('allows binary operator continuation in .bs files', () => {
            program.setFile('source/main.bs', `
                sub main()
                    result = 1 +
                             2
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('transpiles binary operator continuation in .bs files to a single line', async () => {
            await testTranspile(`
                sub main()
                    result = 1 +
                             2
                end sub
            `, `
                sub main()
                    result = 1 + 2
                end sub
            `);
        });

        it('allows binary operator continuation in .brs files when allowBrighterScriptInBrightScript is enabled', () => {
            program.options.allowBrighterScriptInBrightScript = true;
            program.setFile('source/main.brs', `
                sub main()
                    result = 1 +
                             2
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('does not allow multi-line function call args in .brs files by default', () => {
            program.setFile('source/main.brs', `
                sub main()
                    foo(
                        1,
                        2
                    )
                end sub
                sub foo(a, b)
                end sub
            `);
            program.validate();
            expectDiagnosticsIncludes(program, [
                DiagnosticMessages.unexpectedToken('\n'),
                DiagnosticMessages.unmatchedLeftToken('(', 'function call arguments'),
                DiagnosticMessages.expectedStatement()
            ]);
        });

        it('allows multi-line array literals as function call args in .brs files by default', () => {
            program.setFile('source/main.brs', `
                sub main()
                    foo([
                        1,
                        2
                    ])
                end sub
                sub foo(arg)
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('allows multi-line associative array literals as function call args in .brs files by default', () => {
            program.setFile('source/main.brs', `
                sub main()
                    foo({
                        name: "bob",
                        age: 1
                    })
                end sub
                sub foo(arg)
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('allows multi-line function call args in .bs files', () => {
            program.setFile('source/main.bs', `
                sub main()
                    foo(
                        1,
                        2
                    )
                end sub
                sub foo(a, b)
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('transpiles multi-line function call args in .bs files to a single line', async () => {
            await testTranspile(`
                sub main()
                    foo(
                        1,
                        2
                    )
                end sub

                sub foo(a, b)
                end sub
            `, `
                sub main()
                    foo(1, 2)
                end sub

                sub foo(a, b)
                end sub
            `);
        });

        it('allows multi-line function call args in .brs files when allowBrighterScriptInBrightScript is enabled', () => {
            program.options.allowBrighterScriptInBrightScript = true;
            program.setFile('source/main.brs', `
                sub main()
                    foo(
                        1,
                        2
                    )
                end sub
                sub foo(a, b)
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('allows binary operator continuation in .brs files when minFirmwareVersion is 15.3', () => {
            program = new Program({ rootDir: rootDir, minFirmwareVersion: '15.3' });
            program.setFile('source/main.brs', `
                sub main()
                    result = 1 +
                             2
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('allows binary operator continuation in .brs files when minFirmwareVersion is above 15.3', () => {
            program = new Program({ rootDir: rootDir, minFirmwareVersion: '16.0.0' });
            program.setFile('source/main.brs', `
                sub main()
                    result = 1 +
                             2
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('does not allow binary operator continuation in .brs files when minFirmwareVersion is below 15.3', () => {
            program = new Program({ rootDir: rootDir, minFirmwareVersion: '11.0.0' });
            program.setFile('source/main.brs', `
                sub main()
                    result = 1 +
                             2
                end sub
            `);
            program.validate();
            expectDiagnosticsIncludes(program, [
                DiagnosticMessages.unexpectedToken('\n'),
                DiagnosticMessages.expectedStatement()
            ]);
        });

        it('allows multi-line function call args in .brs files when minFirmwareVersion is 15.3', () => {
            program = new Program({ rootDir: rootDir, minFirmwareVersion: '15.3.0' });
            program.setFile('source/main.brs', `
                sub main()
                    foo(
                        1,
                        2
                    )
                end sub
                sub foo(a, b)
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('does not allow multi-line function call args in .brs files when minFirmwareVersion is below 15.3', () => {
            program = new Program({ rootDir: rootDir, minFirmwareVersion: '15.2.9' });
            program.setFile('source/main.brs', `
                sub main()
                    foo(
                        1,
                        2
                    )
                end sub
                sub foo(a, b)
                end sub
            `);
            program.validate();
            expectDiagnosticsIncludes(program, [
                DiagnosticMessages.unexpectedToken('\n'),
                DiagnosticMessages.unmatchedLeftToken('(', 'function call arguments'),
                DiagnosticMessages.expectedStatement()
            ]);
        });

        it('always allows binary operator continuation in .bs files regardless of minFirmwareVersion', () => {
            program = new Program({ rootDir: rootDir, minFirmwareVersion: '10.0.0' });
            program.setFile('source/main.bs', `
                sub main()
                    result = 1 +
                             2
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });
    });

    it('does not show "missing function" diagnostic for `call().dottedGet` as a statement', () => {
        program.setFile(`source/main.brs`, `
            sub main()
                test().disabled
            end sub
            sub test()
            end sub
        `);
        program.validate();
        expectDiagnostics(program, [
            {
                location: { range: util.createRange(2, 22, 2, 31) },
                message: DiagnosticMessages.propAccessNotPermittedAfterFunctionCallInExpressionStatement('Property').message
            }
        ]);
    });

    it('does not show "missing function" diagnostic for `call()["indexedGet"]` as a statement', () => {
        program.setFile(`source/main.brs`, `
            sub main()
                test()["disabled"]
            end sub
            sub test()
            end sub
        `);
        program.validate();
        expectDiagnostics(program, [
            {
                location: { range: util.createRange(2, 22, 2, 34) },
                message: DiagnosticMessages.propAccessNotPermittedAfterFunctionCallInExpressionStatement('Index').message
            }
        ]);
    });

    it('does not show "missing function" diagnostic for `call()@xmlAttr` as a statement', () => {
        program.setFile(`source/main.brs`, `
            sub main()
                test()@disabled
            end sub
            sub test()
            end sub
        `);
        program.validate();
        expectDiagnostics(program, [
            {
                location: { range: util.createRange(2, 22, 2, 31) },
                message: DiagnosticMessages.propAccessNotPermittedAfterFunctionCallInExpressionStatement('XML attribute').message
            }
        ]);
    });

    it('does not flag two chained calls together', () => {
        program.setFile(`source/main.brs`, `
            sub main()
                test().test()
            end sub
            function test()
                print "test"
                return {
                    test: test
                }
            end function
        `);
        program.validate();
        expectDiagnostics(program, []);
    });

    it('flags namespaces used as variables', () => {
        const file = program.setFile('source/main.bs', `
            sub main()
                alpha.beta.charlie.test()
                print alpha
                print alpha.beta
                print alpha.beta.charlie
            end sub

            namespace alpha
                namespace beta
                    namespace charlie
                        sub test()
                        end sub
                    end namespace
                end namespace
            end namespace
        `);
        program.validate();
        expectDiagnostics(program, [{
            ...DiagnosticMessages.itemCannotBeUsedAsVariable('namespace'),
            location: util.createLocationFromFileRange(file, util.createRange(3, 22, 3, 27))
        }, {
            ...DiagnosticMessages.itemCannotBeUsedAsVariable('namespace'),
            location: util.createLocationFromFileRange(file, util.createRange(4, 22, 4, 32))
        }, {
            ...DiagnosticMessages.itemCannotBeUsedAsVariable('namespace'),
            location: util.createLocationFromFileRange(file, util.createRange(5, 22, 5, 40))
        }]);
    });

    it('allows namespaces with the name `optional`', () => {
        program.setFile('source/main.bs', `
            namespace optional
                namespace optional
                end namespace
            end namespace
            namespace alpha
                namespace optional
                end namespace
            end namespace
            namespace alpha.beta.optional
            end namespace
        `);
        program.validate();
        expectZeroDiagnostics(program);
    });

    it('flags enums used as variables', () => {
        program.setFile('source/main.bs', `
            enum Foo
                bar
                baz
            end enum

            sub main()
                print getFooValue()
                print getFoo()
            end sub

            function getFoo() as Foo
                return Foo ' Error - cannot return an enum, just an enum value
            end function

            function getFooValue() as Foo
                return Foo.bar
            end function
        `);
        program.validate();
        expectDiagnostics(program, [DiagnosticMessages.itemCannotBeUsedAsVariable('enum').message]);
    });

    it('does not crazy during validation with unique binary operator', () => {
        //monitor the logging system, if we detect an error, this test fails
        const spy = sinon.spy(Logger.prototype, 'error');
        const file = program.setFile<BrsFile>('source/main.bs', `
            namespace date
                function timeElapsedInDay()
                    time = 1
                    if true then
                        time = getInteger()
                    end if
                    clockSeconds = getInteger() + 1
                    assumedMidnight = time - clockSeconds
                    offset = assumedMidnight - 1
                end function

                function getInteger()
                    return 1
                end function
            end namespace

        `);
        program.validate();
        expectZeroDiagnostics(program);
        expect(
            spy.getCalls().map(x => (x.args?.[0] as string)?.toString()).filter(x => x?.includes('Error when calling plugin'))
        ).to.eql([]);

        // Check the result type too
        const sourceScope = program.getScopeByName('source');
        sourceScope.linkSymbolTable();
        const timeElapsedFunc = file.ast.findChild<FunctionExpression>(isFunctionExpression);
        const symbolTable = timeElapsedFunc.body.getSymbolTable();
        const offsetType = symbolTable.getSymbolType('offset', { flags: SymbolTypeFlag.runtime });
        expectTypeToBe(offsetType, IntegerType);
    });

    it('supports the third parameter in CreateObject', () => {
        program.setFile('source/main.brs', `
            sub main()
                regexp = CreateObject("roRegex", "[a-z]+", "i")
            end sub
        `);
        program.validate();
        expectZeroDiagnostics(program);
    });

    it('supports the 6 params in CreateObject for roRegion', () => {
        program.setFile('source/main.brs', `
            sub createRegion(bitmap as object)
                region = CreateObject("roRegion", bitmap, 20, 40, 100, 200)
            end sub
        `);
        program.validate();
        expectZeroDiagnostics(program);
    });

    it('supports roUtils as a brightscript object', () => {
        program.setFile('source/main.brs', `
            sub test()
                utils = CreateObject("roUtils")
            end sub
        `);
        program.validate();
        expectZeroDiagnostics(program);
    });

    it('supports roRenderThreadQueue as a brightscript object', () => {
        program.setFile('source/main.brs', `
            sub test()
                utils = CreateObject("roRenderThreadQueue")
            end sub
        `);
        program.validate();
        expectZeroDiagnostics(program);
    });

    it('supports roUtils methods from ifUtils', () => {
        program.setFile('source/main.brs', `
            sub test()
                utils = CreateObject("roUtils")
                copy = utils.DeepCopy({ name: "bob" })
                print utils.IsSameObject(copy, copy)
            end sub
        `);
        program.validate();
        expectZeroDiagnostics(program);
    });

    it('supports roWebSocket and its ifWebSocket methods', () => {
        program.setFile('source/main.brs', `
            sub test()
                port = CreateObject("roMessagePort")
                ws = CreateObject("roWebSocket")
                ws.SetMessagePort(port)
                ws.AddHeader("Authorization", "Bearer abc")
                ws.SetUrl("wss://example.com/socket")
                ws.Open()
                ws.PingTest(1000, "ping")
                ws.SetTimer("heartbeat", 5000)
                ws.Close(1000, "done")
            end sub
        `);
        program.validate();
        expectZeroDiagnostics(program);
    });

    it('supports the Effect node', () => {
        program.setFile('source/main.brs', `
            sub test()
                effect = CreateObject("roSGNode", "Effect")
                effect.borderRadius = [12]
                effect.gradientStyle = "linear"
                poster = CreateObject("roSGNode", "Poster")
                poster.effect = effect
            end sub
        `);
        program.validate();
        expectZeroDiagnostics(program);
    });

    it('sets needsTranspiled to true for .bs files', () => {
        //BrightScript
        expect(new BrsFile({
            srcPath: `${rootDir}/source/main.brs`,
            destPath: 'source/main.brs',
            program: program
        })['needsTranspiled']).to.be.false;
        //BrighterScript
        expect(new BrsFile({
            srcPath: `${rootDir}/source/main.bs`,
            destPath: 'source/main.bs',
            program: program
        })['needsTranspiled']).to.be.true;
    });

    it('computes new import statements after clearing parser references', () => {
        const file = program.setFile<BrsFile>('source/main.bs', ``);
        expect(file.ownScriptImports).to.be.empty;
        file.parser.ast.statements.push(
            new ImportStatement({
                import: bscFactory.ast.brs.createToken(TokenKind.Import),
                path: bscFactory.ast.brs.createToken(TokenKind.StringLiteral, 'pkg:/source/lib.brs')
            })
        );
        expect(file.ownScriptImports).to.be.empty;
        file['_cachedLookups'].invalidate();
        expect(file.ownScriptImports.map(x => x.text)).to.eql(['pkg:/source/lib.brs']);
    });

    describe('getPartialVariableName', () => {
        let entry = {
            src: `${rootDir}/source/lib.brs`,
            dest: `source/lib.brs`
        } as StandardizedFileEntry;

        it('creates proper tokens', () => {
            file = program.setFile<BrsFile>(entry, `call(ModuleA.ModuleB.ModuleC.`);
            expect(file['getPartialVariableName'](file.parser.tokens[7])).to.equal('ModuleA.ModuleB.ModuleC.');
            expect(file['getPartialVariableName'](file.parser.tokens[6])).to.equal('ModuleA.ModuleB.ModuleC');
            expect(file['getPartialVariableName'](file.parser.tokens[5])).to.equal('ModuleA.ModuleB.');
            expect(file['getPartialVariableName'](file.parser.tokens[4])).to.equal('ModuleA.ModuleB');
            expect(file['getPartialVariableName'](file.parser.tokens[3])).to.equal('ModuleA.');
            expect(file['getPartialVariableName'](file.parser.tokens[2])).to.equal('ModuleA');
        });
    });

    describe('canBePruned', () => {
        it('returns false is target file has contains a function statement', () => {
            program.setFile('source/main.brs', `
                sub main()
                    print \`pkg:\`
                end sub
            `);
            const file = program.getFile('source/main.brs');
            expect(file.canBePruned).to.be.false;
        });

        it('returns false if target file contains a class statement', () => {
            program.setFile('source/main.brs', `
                class Animal
                    public name as string
                end class
            `);
            const file = program.getFile('source/main.brs');
            expect(file.canBePruned).to.be.false;
        });

        it('returns false if target file contains a class statement', () => {
            program.setFile('source/main.brs', `
                namespace Vertibrates.Birds
                    function GetDucks()
                    end function
                end namespace
            `);
            const file = program.getFile('source/main.brs');
            expect(file.canBePruned).to.be.false;
        });

        it('returns true if target file contains only enum', () => {
            program.setFile('source/main.brs', `
                enum Direction
                    up
                    down
                    left
                    right
                end enum
            `);
            const file = program.getFile('source/main.brs');
            expect(file.canBePruned).to.be.true;
        });

        it('returns true if target file is empty', () => {
            program.setFile('source/main.brs', '');
            const file = program.getFile('source/main.brs');
            expect(file.canBePruned).to.be.true;
        });

        it('returns true if target file only has comments', () => {
            program.setFile('source/main.brs', `
                ' this is an interesting comment
            `);
            const file = program.getFile('source/main.brs');
            expect(file.canBePruned).to.be.true;
        });
    });

    describe('getScopesForFile', () => {
        it('finds the scope for the file', () => {
            let file = program.setFile('source/main.brs', ``);
            expect(program.getScopesForFile(file)[0]?.name).to.equal('source');
        });
    });

    describe('comment flags', () => {
        describe('bs:disable-next-line', () => {
            it('disables critical diagnostic issues', () => {
                program.setFile('source/main.brs', `
                    sub main()
                        Dim requestData
                    end sub
                `);
                //should have an error
                program.validate();
                expectHasDiagnostics(program);

                program.setFile('source/main.brs', `
                    sub main()
                        'bs:disable-next-line
                        Dim requestData
                    end sub
                `);
                //should not have an error
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('works with leading whitespace', () => {
                program.setFile('source/main.brs', `
                    sub main()
                        ' bs:disable-next-line
                        =asdf=sadf=
                    end sub
                `);
                //should have an error
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('works for all', () => {
                let file = program.setFile<BrsFile>({ src: `${rootDir}/source/main.brs`, dest: 'source/main.brs' }, `
                    sub Main()
                        'bs:disable-next-line
                        name = "bob
                    end sub
                `);
                expect(file.commentFlags[0]).to.exist;
                expect(file.commentFlags[0]).to.deep.include({
                    codes: null,
                    range: Range.create(2, 24, 2, 45),
                    affectedRange: util.createRange(3, 0, 3, Number.MAX_SAFE_INTEGER)
                } as CommentFlag);
                program.validate();
                //the "unterminated string" error should be filtered out
                expectZeroDiagnostics(program);
            });

            it('works for specific codes', () => {
                let file = program.setFile<BrsFile>({ src: `${rootDir}/source/main.brs`, dest: 'source/main.brs' }, `
                    sub Main()
                        'bs:disable-next-line: 1083, 1001
                        name = "bob
                    end sub
                `);
                expect(file.commentFlags[0]).to.exist;
                expect(file.commentFlags[0]).to.deep.include({
                    codes: [1083, 1001],
                    range: Range.create(2, 24, 2, 57),
                    affectedRange: util.createRange(3, 0, 3, Number.MAX_SAFE_INTEGER)
                } as CommentFlag);
                //the "unterminated string" error should be filtered out
                expectZeroDiagnostics(program);
            });

            it('recognizes non-numeric codes', () => {
                let file = program.setFile<BrsFile>({ src: `${rootDir}/source/main.brs`, dest: 'source/main.brs' }, `
                    sub Main()
                        'bs:disable-next-line: LINT9999
                        name = "bob
                    end sub
                `);
                expect(file.commentFlags[0]).to.exist;
                expectHasDiagnostics(program);
            });

            it('supports disabling non-numeric error codes', () => {
                const program = new Program({});
                const file = program.setFile('source/main.brs', `
                    sub main()
                        something = true 'bs:disable-line: LINT1005
                    end sub
                `) as BrsFile;
                program.diagnostics.register({
                    code: 'LINT1005',
                    message: 'Something is not right',
                    location: util.createLocationFromFileRange(file, util.createRange(2, 16, 2, 26))
                });
                expectZeroDiagnostics(program);
            });

            it('adds diagnostics for unknown numeric diagnostic codes', () => {
                const file = program.setFile('source/main.brs', `
                    sub main()
                        print "hi" 'bs:disable-line: 123456 999999   aaaab
                    end sub
                `);

                program.validate();
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.unknownDiagnosticCode(123456),
                    location: util.createLocationFromFileRange(file, Range.create(2, 53, 2, 59))
                }, {
                    ...DiagnosticMessages.unknownDiagnosticCode(999999),
                    location: util.createLocationFromFileRange(file, Range.create(2, 60, 2, 66))
                }]);
            });

            it('recognizes diagnostic names', () => {
                let file = program.setFile<BrsFile>({ src: `${rootDir}/source/main.brs`, dest: 'source/main.brs' }, `
                    sub Main()
                        'bs:disable-next-line: cannot-find-name
                        name = unknown
                    end sub
                `);
                expect(file.commentFlags[0]).to.exist;
                program.validate();
                expectZeroDiagnostics(program);
            });

        });

        describe('bs:disable-line', () => {
            it('works for all', () => {
                let file = program.setFile<BrsFile>({ src: `${rootDir}/source/main.brs`, dest: 'source/main.brs' }, `
                    sub Main()
                        z::;;%%%%%% 'bs:disable-line
                    end sub
                `);
                expect(file.commentFlags[0]).to.exist;
                expect(file.commentFlags[0]).to.deep.include({
                    codes: null,
                    range: Range.create(2, 36, 2, 52),
                    affectedRange: Range.create(2, 0, 2, 36)
                } as CommentFlag);
                program.validate();
                //the "unterminated string" error should be filtered out
                expectZeroDiagnostics(program);
            });

            it('works for specific codes', () => {
                const file = program.setFile('source/main.brs', `
                    sub main()
                        'should not have any errors
                        DoSomething(1) 'bs:disable-line:1002
                        'should have an error because the param-count error is not being suppressed
                        DoSomething(1) 'bs:disable-line:1000
                    end sub
                    sub DoSomething()
                    end sub
                `);

                program.validate();

                expectDiagnostics(program, [{
                    location: util.createLocationFromFileRange(file, Range.create(5, 24, 5, 35))
                }]);
            });

            it('handles the erraneous `stop` keyword', () => {
                //the current version of BRS causes parse errors after the `parse` keyword, showing error in comments
                //the program should ignore all diagnostics found in brs:* comment lines EXCEPT
                //for the diagnostics about using unknown error codes
                program.setFile('source/main.brs', `
                    sub main()
                        stop 'bs:disable-line
                        print "need a valid line to fix stop error"
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });
        });

        describe('bs:disable / bs:enable block directives', () => {
            it('a bare bs:disable with no closing bs:enable suppresses every diagnostic in the file', () => {
                let file = program.setFile<BrsFile>({ src: `${rootDir}/source/main.brs`, dest: 'source/main.brs' }, `
                    'bs:disable
                    sub Main()
                        name = "bob
                    end sub
                `);
                const blockFlag = file.commentFlags.find(flag => flag.codes === null && flag.affectedRange.end.line === Number.MAX_SAFE_INTEGER);
                expect(blockFlag, 'a bs:disable flag should be emitted').to.exist;
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('suppresses only the listed codes', () => {
                program.setFile('source/main.brs', `
                    'bs:disable: 1083
                    sub Main()
                        name = "bob
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('does not suppress unlisted codes', () => {
                program.setFile('source/main.brs', `
                    'bs:disable: 9999
                    sub Main()
                        name = "bob
                    end sub
                `);
                program.validate();
                expectHasDiagnostics(program);
            });

            it('honors a directive that follows other comment-only lines and blank lines', () => {
                program.setFile('source/main.brs', `
                    'leading comment
                    'bs:disable
                    sub Main()
                        name = "bob
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('a bs:enable closes the bs:disable block, leaving later code un-suppressed', () => {
                program.setFile('source/main.brs', `
                    'bs:disable
                    'bs:enable
                    sub Main()
                        name = "bob
                    end sub
                `);
                program.validate();
                expectHasDiagnostics(program);
            });

            it('bs:enable: <code> after a bare bs:disable carves out an exception for that code', () => {
                program.setFile('source/main.brs', `
                    'bs:disable
                    'bs:enable: 1083
                    sub Main()
                        name = "bob
                    end sub
                `);
                //code 1083 is now re-enabled, so the diagnostic surfaces
                program.validate();
                expectHasDiagnostics(program);
            });
        });

        describe('unknown diagnostic codes', () => {
            it('reports an unknown-code warning for bs:disable-next-line: <unknown>', () => {
                program.setFile('source/main.brs', `
                    sub main()
                        'bs:disable-next-line: 999999
                        print "hi"
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.unknownDiagnosticCode(999999)
                }]);
            });

            it('reports an unknown-code warning for bs:disable: <unknown> (block directive)', () => {
                program.setFile('source/main.brs', `
                    'bs:disable: 999999
                    sub main()
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.unknownDiagnosticCode(999999)
                }]);
            });

            it('reports an unknown-code warning for bs:enable: <unknown>', () => {
                program.setFile('source/main.brs', `
                    'bs:disable
                    'bs:enable: 999999
                    sub main()
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.unknownDiagnosticCode(999999)
                }]);
            });

            it('still suppresses the valid code when an unknown code is mixed in', () => {
                program.setFile('source/main.brs', `
                    sub Main()
                        'bs:disable-next-line: 1083 999999
                        name = "bob
                    end sub
                `);
                program.validate();
                //the unterminated string (1083) is suppressed; 999999 is still reported as unknown
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.unknownDiagnosticCode(999999)
                }]);
            });
        });
    });

    describe('parse', () => {
        it('allows class as parameter type', () => {
            program.setFile(`source/main.bs`, `
                class Person
                    name as string
                end class

                sub PrintPerson(p as Person)
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('allows interface as parameter type', () => {
            program.setFile(`source/main.bs`, `
                interface Person
                    name as string
                end interface

                sub PrintPerson(p as Person)
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('allows enum as parameter type', () => {
            program.setFile(`source/main.bs`, `
                enum Direction
                    up
                    down
                end enum

                sub PrintDirection(d as Direction)
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('supports iife in assignment', () => {
            program.setFile('source/main.brs', `
                sub main()
                    result = sub()
                    end sub()
                    result = (sub()
                    end sub)()
                end sub
            `);
            expectZeroDiagnostics(program);
        });

        it('uses the proper parse mode based on file extension', () => {
            function testParseMode(destPath: string, expectedParseMode: ParseMode) {
                const file = program.setFile<BrsFile>(destPath, '');
                expect(file.parseMode).to.equal(expectedParseMode);
            }

            testParseMode('source/main.brs', ParseMode.BrightScript);
            testParseMode('source/main.spec.brs', ParseMode.BrightScript);
            testParseMode('source/main.d.brs', ParseMode.BrightScript);

            testParseMode('source/main.bs', ParseMode.BrighterScript);
            testParseMode('source/main.d.bs', ParseMode.BrighterScript);
            testParseMode('source/main.spec.bs', ParseMode.BrighterScript);
        });

        it('supports labels and goto statements', () => {
            program.setFile('source/main.brs', `
                sub Main()
                    'multiple goto statements on one line
                    goto myLabel : goto myLabel
                    myLabel:
                end sub
            `);
            expectZeroDiagnostics(program);
        });

        it('supports empty print statements', () => {
            program.setFile('source/main.brs', `
                sub main()
                   print
                end sub
            `);
            expectZeroDiagnostics(program);
        });

        describe('conditional compile', () => {

            it('transpiles conditional compilation directives', async () => {
                await testTranspile(`
                    sub main()
                        #const thing = true
                        #if thing
                            print "if"
                        #elseif false
                            print "elseif"
                            #error crash
                        #else
                            print "else"
                        #endif
                    end sub
                `);
            });


            it('transpiles conditional compilation directives with not', async () => {
                await testTranspile(`
                    sub main()
                        #const thing = true
                        #if not thing
                            print "if"
                        #elseif not false
                            print "elseif"
                        #else
                            #error crash
                            print "else"
                        #endif
                    end sub
                `);
            });

            it('supports whitespace-separated directives', async () => {
                const file = program.setFile<BrsFile>('source/main.bs', `
                    sub main()
                        #\t const thing=true
                        #\t if thing
                            print "if"
                        #\t elseif false
                            print "elseif"
                            #\t error crash
                        #\t else
                            print "else"
                        #\t endif
                    end sub
                `);
                expectZeroDiagnostics(program);
                await testTranspile(file.fileContents, `
                    sub main()
                        #\t const thing = true
                        #\t if thing
                            print "if"
                        #\t elseif false
                            print "elseif"
                            #\t error crash
                        #\t else
                            print "else"
                        #\t endif
                    end sub
                `);
            });

            it('supports case-insensitive bs_const variables', () => {
                fsExtra.outputFileSync(`${rootDir}/manifest`, undent`
                    bs_const=SomeKey=true
                `);
                program.setFile('source/main.brs', `
                    sub something()
                        #if somekey
                            print "lower"
                        #end if
                        #if SOMEKEY
                            print "UPPER"
                        #end if
                        #if SomeKey
                            print "MiXeD"
                        #end if
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('works for upper case keywords', () => {
                program.setFile('source/main.brs', `
                    sub main()
                        #CONST someFlag = true
                        #IF someFlag
                            'code to execute when someFlag is true
                        #ELSEIF someFlag
                            'code to execute when anotherFlag is true
                        #ELSE
                            'code
                        #ENDIF
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [
                    { ...DiagnosticMessages.inactiveConditionalCompileBranch(), location: { range: util.createRange(6, 0, 7, 0) } },
                    { ...DiagnosticMessages.inactiveConditionalCompileBranch(), location: { range: util.createRange(8, 0, 9, 0) } }
                ]);
            });

            it('supports single-word #elseif and #endif', () => {
                program.setFile('source/main.brs', `
                    sub main()
                        #const someFlag = true
                        #if someFlag
                            'code to execute when someFlag is true
                        #elseif someFlag
                            'code to execute when anotherFlag is true
                        #endif
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [
                    { ...DiagnosticMessages.inactiveConditionalCompileBranch(), location: { range: util.createRange(6, 0, 7, 0) } }
                ]);
            });

            it('supports multi-word #else if and #end if', () => {
                program.setFile('source/main.brs', `
                    sub main()
                        #const someFlag = true
                        #if someFlag
                            'code to execute when someFlag is true
                        #else if someFlag
                            'code to execute when anotherFlag is true
                        #end if
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [
                    { ...DiagnosticMessages.inactiveConditionalCompileBranch(), location: { range: util.createRange(6, 0, 7, 0) } }
                ]);
            });

            it('does not choke on invalid code inside a false conditional compile', () => {
                program.setFile('source/main.brs', `
                    sub main()
                        #if false
                            non-commented code here should not cause parse errors
                        #end if
                    end sub
                `);
                program.validate();
                //no parse errors, just the hint that fades the branch
                expectDiagnostics(program, [
                    { ...DiagnosticMessages.inactiveConditionalCompileBranch(), location: { range: util.createRange(3, 0, 4, 0) } }
                ]);
            });

            it('detects syntax error in #if', () => {
                program.setFile('source/main.brs', `
                    sub main()
                        #if true1
                            print "true"
                        #end if
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.hashConstDoesNotExist(),
                    //an undeclared constant is false, so the branch is inactive
                    { ...DiagnosticMessages.inactiveConditionalCompileBranch(), location: { range: util.createRange(3, 0, 4, 0) } }
                ]);
            });

            it('detects syntax error in #if not', () => {
                program.setFile('source/main.brs', `
                    sub main()
                        #if not true1
                            print "true"
                        #end if
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.hashConstDoesNotExist()
                ]);
            });

            it('detects syntax error in #const', () => {
                program.setFile('source/main.brs', `
                    sub main()
                        #if %
                            print "true"
                        #end if
                    end sub
                `);
                expectDiagnostics(program, [
                    DiagnosticMessages.unexpectedCharacter('%'),
                    DiagnosticMessages.invalidHashIfValue()
                ]);
            });

            it('detects #const name using reserved word', () => {
                program.setFile('source/main.brs', `
                    sub main()
                        #const function = true
                    end sub
                `);
                expectDiagnostics(program, [
                    DiagnosticMessages.cannotUseReservedWordAsIdentifier('function')
                ]);
            });

            it('detects an invalid #const value', () => {
                program.setFile('source/main.brs', `
                    sub main()
                        #const someConst = 123
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.invalidHashConstValue()
                ]);
            });
        });

        it('supports stop statement', () => {
            program.setFile('source/main.brs', `
                sub main()
                   stop
                end sub
            `);
            expectZeroDiagnostics(program);
        });

        it('supports single-line if statements', () => {
            program.setFile('source/main.brs', `
                sub main()
                    if 1 < 2: return true: end if
                    if 1 < 2: return true
                    end if
                    if false : print "true" : end if
                    if true: print "8 worked": else if true: print "not run": else: print "not run": end if
                    if true then : test = sub() : print "yes" : end sub : end if
                end sub
            `);
            expectZeroDiagnostics(program);
        });

        it('supports line_num as global variable', () => {
            file.parse(`
                sub Main()
                    print LINE_NUM
                end sub
            `);
            expectZeroDiagnostics(program);
        });

        it('supports many keywords as object property names', () => {
            file.parse(`
                sub Main()
                    person = {}
                    person.and = true
                    person.box = true
                    person.createobject = true
                    person.dim = true
                    person.double = true
                    person.each = true
                    person.else = true
                    person.elseif = true
                    person.end = true
                    person.endfor = true
                    person.endfunction = true
                    person.endif = true
                    person.endsub = true
                    person.endwhile = true
                    person.eval = true
                    person.exit = true
                    person.exitfor = true
                    person.exitwhile = true
                    person.false = true
                    person.float = true
                    person.for = true
                    person.foreach = true
                    person.function = true
                    person.getglobalaa = true
                    person.getlastruncompileerror = true
                    person.getlastrunruntimeerror = true
                    person.goto = true
                    person.if = true
                    person.integer = true
                    person.invalid = true
                    person.let = true
                    person.line_num = true
                    person.longinteger = true
                    person.next = true
                    person.not = true
                    person.objfun = true
                    person.or = true
                    person.pos = true
                    person.print = true
                    person.rem = true
                    person.return = true
                    person.run = true
                    person.step = true
                    person.stop = true
                    person.string = true
                    person.sub = true
                    person.tab = true
                    person.then = true
                    person.to = true
                    person.true = true
                    person.type = true
                    person.while = true
                    person.public = true
                    person.protected = true
                    person.private = true
                    person.class = true
                    person.override = true
                    person.new = true
                end sub
            `);
            expectZeroDiagnostics(program);
        });
        it('does not error on numeric literal type designators', () => {
            file.parse(`
                sub main()
                    print &he2
                    print 1.2E+2
                    print 2!
                    print 12D-12
                    print 2.3#
                    print &hFEDCBA9876543210&
                    print 9876543210&
                end sub
            `);
            expectZeroDiagnostics(program);
        });

        it('does not error when encountering sub with return type', () => {
            file.parse(`
                sub main() as integer
                    return
                end sub
            `);
            expectZeroDiagnostics(program);
        });

        it('does not lose function scopes when mismatched end sub', () => {
            file.parse(`
                sub main()
                    sayHi()
                end function

                sub sayHi()
                    print "hello world"
                end sub
            `);
            expect(file.functionScopes).to.be.lengthOf(2);
        });

        it('does not lose sub scope when mismatched end function', () => {
            file.parse(`
                function main()
                    sayHi()
                end sub

                sub sayHi()
                    print "hello world"
                end sub
            `);
            expect(file.functionScopes).to.be.lengthOf(2);
        });

        it('does not error with boolean in RHS of set statement', () => {
            file.parse(`
                sub main()
                    foo = {
                        bar: false
                    }
                    foo.bar = true and false or 3 > 4
                end sub
            `);
            expectZeroDiagnostics(program);
        });

        it('does not error with boolean in RHS of set statement', () => {
            file.parse(`
                sub main()
                    m = {
                        isTrue: false
                    }
                    m.isTrue = true = true
                    m.isTrue = m.isTrue = true
                    m.isTrue = m.isTrue = m.isTrue
                end sub
            `);
            expectZeroDiagnostics(program);
        });

        it('supports variable names ending with type designators', () => {
            file.parse(`
                sub main()
                  name$ = "bob"
                  age% = 1
                  height! = 5.5
                  salary# = 9.87654321
                  someHex& = 13
                end sub
            `);
            expectZeroDiagnostics(program);
        });

        it('supports multiple spaces between two-word keywords', () => {
            file.parse(`
                sub main()
                    if true then
                        print "true"
                    else    if true then
                        print "also true"
                    end if
                end sub
            `);
            expectZeroDiagnostics(program);
        });

        it('does not error with `stop` as object key', () => {
            file.parse(`
                function GetObject()
                    obj = {
                        stop: function() as void

                        end function
                    }
                    return obj
                end function
            `);
            expectZeroDiagnostics(program);
        });

        it('does not error with `run` as object key', () => {
            file.parse(`
                function GetObject()
                    obj = {
                        run: function() as void

                        end function
                    }
                    return obj
                end function
            `);
            expectZeroDiagnostics(program);
        });

        it('supports assignment operators', () => {
            file.parse(`
                function Main()
                    x = 1
                    x += 1
                    x += 2
                    x -= 1
                    x /= 2
                    x = 9
                    x \\= 2
                    x *= 3.0
                    x -= 1
                    print x
                end function
            `);
            expectZeroDiagnostics(program);
        });

        it('supports `then` as object property', () => {
            file.parse(`
                function Main()
                    promise = {
                        then: sub()
                        end sub
                    }
                    promise.then()
                end function
            `);
            expectZeroDiagnostics(program);
        });

        it('supports function as parameter type', () => {
            file.parse(`
                sub Main()
                    doWork = function(callback as function)
                        callback()
                    end function
                end sub
            `);
            expectZeroDiagnostics(program);
        });

        it('supports increment operator', () => {
            file.parse(`
                function Main()
                    x = 3
                    x++
                end function
            `);
            expectZeroDiagnostics(program);
        });

        it('supports decrement operator', () => {
            file.parse(`
                function Main()
                    x = 3
                    x--
                end function
            `);
            expectZeroDiagnostics(program);
        });

        it('supports writing numbers with decimal but no trailing digit', () => {
            file.parse(`
                function Main()
                    x = 3.
                    print x
                end function
            `);
            expectZeroDiagnostics(program);
        });

        it('supports assignment operators against object properties', () => {
            file.parse(`
                function Main()
                    m.age = 1

                    m.age += 1
                    m.age -= 1
                    m.age *= 1
                    m.age /= 1
                    m.age \\= 1

                    m["age"] += 1
                    m["age"] -= 1
                    m["age"] *= 1
                    m["age"] /= 1
                    m["age"] \\= 1

                    print m.age
                end function
            `);
            expectZeroDiagnostics(program);
        });

        //skipped until `brs` supports this
        it('supports bitshift assignment operators', () => {
            file.parse(`
                function Main()
                    x = 1
                    x <<= 8
                    x >>= 4
                    print x
                end function
            `);
            expectZeroDiagnostics(program);
        });

        //skipped until `brs` supports this
        it('supports bitshift assignment operators on objects', () => {
            file.parse(`
                    function Main()
                        m.x = 1
                        m.x <<= 1
                        m.x >>= 1
                        print m.x
                    end function
                `);
            expectZeroDiagnostics(program);
        });

        it('supports leading and trailing periods for numeric literals', () => {
            file.parse(`
                function Main()
                    one = 1.
                    print one
                    pointOne = .1
                    print pointOne
                end function
            `);
            expectZeroDiagnostics(program);
        });

        it('supports bitshift assignment operators on object properties accessed by array syntax', () => {
            file.parse(`
                    function Main()
                        m.x = 1
                        'm['x'] << 1
                        'm['x'] >> 1
                        print m.x
                    end function
                `);
            expectZeroDiagnostics(program);
        });

        it('supports weird period AA accessor', () => {
            file.parse(`
                function Main()
                    m._uuid = "123"
                    print m.["_uuid"]
                end function
            `);
            expectZeroDiagnostics(program);
        });

        it('adds error for library statements NOT at top of file', () => {
            program.setFile('source/file.brs', ``);
            program.setFile('source/main.bs', `
                sub main()
                end sub
                import "file.brs"
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.unexpectedStatementLocation('import', 'at the top of the file')
            ]);
        });

        it('supports library imports', () => {
            program.setFile('source/main.brs', `
                Library "v30/bslCore.brs"
            `);
            expectZeroDiagnostics(program);
        });

        it('adds error for library statements NOT at top of file', () => {
            program.setFile('source/main.brs', `
                sub main()
                end sub
                Library "v30/bslCore.brs"
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.unexpectedStatementLocation('library', 'at the top of the file')
            ]);
        });

        it('adds error for library statements inside of function body', () => {
            program.setFile('source/main.brs', `
                sub main()
                    Library "v30/bslCore.brs"
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.unexpectedStatementLocation('library', 'at the top of the file')
            ]);
        });

        it('supports colons as separators in associative array properties', () => {
            file.parse(`
                sub Main()
                    obj = {x:0 : y: 1}
                end sub
            `);
            expectZeroDiagnostics(program);
        });

        it('succeeds when finding variables with "sub" in them', () => {
            let file = program.setFile<BrsFile>('source/main.brs', `
                function DoSomething()
                    return value.subType()
                end function
            `);

            expect(file.callables[0]).to.deep.include({
                file: file,
                nameRange: Range.create(1, 25, 1, 36)
            });
        });

        it('succeeds when finding variables with the word "function" in them', () => {
            file.parse(`
                function Test()
                    typeCheckFunction = RBS_CMN_GetFunction(invalid, methodName)
                end function
            `);
        });

        it('finds line and column numbers for functions', () => {
            let file = new BrsFile({
                srcPath: 'absolute_path/file.brs',
                destPath: 'relative_path/file.brs',
                program: program
            });
            file.parse(`
                function DoA()
                    print "A"
                end function

                 function DoB()
                     print "B"
                 end function
            `);
            expect(file.callables[0].name).to.equal('DoA');
            expect(file.callables[0].nameRange).to.eql(Range.create(1, 25, 1, 28));

            expect(file.callables[1].name).to.equal('DoB');
            expect(file.callables[1].nameRange).to.eql(Range.create(5, 26, 5, 29));
        });

        it('throws an error if the file has already been parsed', () => {
            let file = new BrsFile({
                srcPath: 'abspath',
                destPath: 'relpath',
                program: program
            });
            file.parse(`'a comment`);
            try {
                file.parse(`'a new comment`);
                assert.fail(null, null, 'Should have thrown an exception, but did not');
            } catch (e) {
                //test passes
            }
        });

        it('finds and registers duplicate callables', () => {
            let file = new BrsFile({
                srcPath: 'absolute_path/file.brs',
                destPath: 'relative_path/file.brs',
                program: program
            });
            file.parse(`
                function DoA()
                    print "A"
                end function

                 function DoA()
                     print "A"
                 end function
            `);
            expect(file.callables.length).to.equal(2);
            expect(file.callables[0].name).to.equal('DoA');
            expect(file.callables[0].nameRange!.start.line).to.equal(1);

            expect(file.callables[1].name).to.equal('DoA');
            expect(file.callables[1].nameRange!.start.line).to.equal(5);
        });

        it('finds function calls that are unfinished', () => {
            let file = new BrsFile({
                srcPath: 'absolute_path/file.brs',
                destPath: 'relative_path/file.brs',
                program: program
            });
            file.parse(`
                function DoA()
                    DoB("a"
                end function
                function DoB(a as string)
                    DoC(
                end function
            `);
            expectDiagnostics(file.parser.diagnostics, [
                DiagnosticMessages.unmatchedLeftToken('(', 'function call arguments'),
                DiagnosticMessages.expectedNewlineOrColon(),
                DiagnosticMessages.unexpectedToken('end function'),
                DiagnosticMessages.unmatchedLeftToken('(', 'function call arguments'),
                DiagnosticMessages.expectedNewlineOrColon()
            ]);
        });

        it('sanitizes brs errors', () => {
            let file = new BrsFile({
                srcPath: 'absolute_path/file.brs',
                destPath: 'relative_path/file.brs',
                program: program
            });
            file.parse(`
                function DoSomething
                end function
            `);
            expectHasDiagnostics(program);
            expect(program.getDiagnostics()[0].location.uri).to.equal(util.pathToUri(file?.srcPath));
            expect(program.getDiagnostics()[0].location.range.start.line).to.equal(1);
        });

        it('supports using the `next` keyword in a for loop', () => {
            let file = new BrsFile({
                srcPath: 'absolute_path/file.brs',
                destPath: 'relative_path/file.brs',
                program: program
            });
            file.parse(`
                sub countit()
                    for each num in [1,2,3]
                        print num
                    next
                end sub
            `);
            expectZeroDiagnostics(program);
        });

        //test is not working yet, but will be enabled when brs supports this syntax
        it('supports assigning functions to objects', () => {
            let file = new BrsFile({
                srcPath: 'absolute_path/file.brs',
                destPath: 'relative_path/file.brs',
                program: program
            });
            file.parse(`
                function main()
                    o = CreateObject("roAssociativeArray")
                    o.sayHello = sub()
                        print "hello"
                    end sub
                end function
            `);
            expectZeroDiagnostics(program);
        });

        it('supports parameter types in functions in AA literals', () => {
            program.setFile('source/main.brs', `
                sub main()
                    aa = {
                        name: "test"
                        addInts: function(a as integer, b as integer) as integer
                            return a + b
                        end function
                    }
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });
    });

    describe('findCallables', () => {
        it('finds range', () => {
            let file = new BrsFile({
                srcPath: 'absolute_path/file.brs',
                destPath: 'relative_path/file.brs',
                program: program
            });
            file.parse(`
                sub Sum()
                    print "hello world"
                end sub
            `);
            let callable = file.callables[0];
            expect(callable.range).to.eql(Range.create(1, 16, 3, 23));
        });

        it('finds correct body range even with inner function', () => {
            let file = new BrsFile({
                srcPath: 'absolute_path/file.brs',
                destPath: 'relative_path/file.brs',
                program: program
            });
            file.parse(`
                sub Sum()
                    sayHi = sub()
                        print "Hi"
                    end sub
                    sayHi()
                end sub
            `);
            let callable = file.callables[0];
            expect(callable.range).to.eql(Range.create(1, 16, 6, 23));
        });

        it('finds callable parameters', () => {
            let file = new BrsFile({
                srcPath: 'absolute_path/file.brs',
                destPath: 'relative_path/file.brs',
                program: program
            });
            file.parse(`
                function Sum(a, b, c)

                end function
            `);
            let callable = file.callables[0];
            expect(callable.params[0]).to.deep.include({
                name: 'a',
                isOptional: false,
                isRestArgument: false
            });
            expect(callable.params[0].type).instanceof(DynamicType);

            expect(callable.params[1]).to.deep.include({
                name: 'b',
                isOptional: false,
                isRestArgument: false
            });
            expect(callable.params[1].type).instanceof(DynamicType);

            expect(callable.params[2]).to.deep.include({
                name: 'c',
                isOptional: false,
                isRestArgument: false
            });
            expect(callable.params[2].type).instanceof(DynamicType);
        });

        it('finds optional parameters', () => {
            let file = new BrsFile({
                srcPath: 'absolute_path/file.brs',
                destPath: 'relative_path/file.brs',
                program: program
            });
            file.parse(`
                function Sum(a=2)

                end function
            `);
            let callable = file.callables[0];
            expect(callable.params[0]).to.deep.include({
                name: 'a',
                isOptional: true,
                isRestArgument: false
            });
            expect(callable.params[0].type).instanceof(IntegerType);
        });

        it('finds parameter types', () => {
            let file = new BrsFile({
                srcPath: 'absolute_path/file.brs',
                destPath: 'relative_path/file.brs',
                program: program
            });
            file.parse(`
                function Sum(a, b as integer, c as string)

                end function
            `);
            let callable = file.callables[0];
            expect(callable.params[0]).to.deep.include({
                name: 'a',
                isOptional: false,
                isRestArgument: false
            });
            expect(callable.params[0].type).instanceof(DynamicType);

            expect(callable.params[1]).to.deep.include({
                name: 'b',
                isOptional: false,
                isRestArgument: false
            });
            expect(callable.params[1].type).instanceof(IntegerType);

            expect(callable.params[2]).to.deep.include({
                name: 'c',
                isOptional: false,
                isRestArgument: false
            });
            expect(callable.params[2].type).instanceof(StringType);
        });
    });

    describe('findCallables', () => {
        //this test is to help with code coverage
        it('skips top-level statements', () => {
            let file = new BrsFile({
                srcPath: 'absolute',
                destPath: 'relative',
                program: program
            });
            file.parse('name = "Bob"');
            expect(file.callables.length).to.equal(0);
        });

        it('finds return type', () => {
            let file = program.setFile<BrsFile>('source/main.brs', `
                function DoSomething() as string
                end function
            `);
            expect(file.callables[0]).to.deep.include(<Partial<Callable>>{
                file: file,
                nameRange: Range.create(1, 25, 1, 36),
                name: 'DoSomething',
                params: []
            });
            expect(file.callables[0].type.returnType).instanceof(StringType);
        });
    });

    describe('createFunctionScopes', () => {
        it('creates range properly', () => {
            file.parse(`
                sub Main()
                    name = 'bob"
                end sub
            `);
            expect(file.functionScopes[0].range).to.eql(Range.create(1, 16, 3, 23));
        });

        it('creates scopes for parent and child functions', () => {
            file.parse(`
                sub Main()
                    sayHi = sub()
                        print "hi"
                    end sub

                    scheduleJob(sub()
                        print "job completed"
                    end sub)
                end sub
            `);
            expect(file.functionScopes).to.length(3);
        });

        it('outer function does not capture inner statements', () => {
            file.parse(`
                sub Main()
                    name = "john"
                    sayHi = sub()
                        age = 12
                    end sub
                end sub
            `);
            let outerScope = file.getFunctionScopeAtPosition(Position.create(2, 25));
            expect(outerScope.variableDeclarations).to.be.lengthOf(2);

            let innerScope = file.getFunctionScopeAtPosition(Position.create(4, 10));
            expect(innerScope.variableDeclarations).to.be.lengthOf(1);
        });

        it('finds variables declared in function scopes', () => {
            file.parse(`
                sub Main()
                    sayHi = sub()
                        age = 12
                    end sub

                    scheduleJob(sub()
                        name = "bob"
                    end sub)
                end sub
            `);
            expect(file.functionScopes[0].variableDeclarations).to.be.length(1);
            expect(file.functionScopes[0].variableDeclarations[0]).to.deep.include(<VariableDeclaration>{
                lineIndex: 2,
                name: 'sayHi'
            });
            expect(file.functionScopes[0].variableDeclarations[0].getType()).instanceof(TypedFunctionType);

            expect(file.functionScopes[1].variableDeclarations).to.be.length(1);
            expect(file.functionScopes[1].variableDeclarations[0]).to.deep.include(<VariableDeclaration>{
                lineIndex: 3,
                name: 'age'
            });
            expect(file.functionScopes[1].variableDeclarations[0].getType()).instanceof(IntegerType);

            expect(file.functionScopes[2].variableDeclarations).to.be.length(1);
            expect(file.functionScopes[2].variableDeclarations[0]).to.deep.include(<VariableDeclaration>{
                lineIndex: 7,
                name: 'name'
            });
            expect(file.functionScopes[2].variableDeclarations[0].getType()).instanceof(StringType);
        });

        it('finds variable declarations inside of if statements', () => {
            file.parse(`
                sub Main()
                    if true then
                        theLength = 1
                    end if
                end sub
            `);
            let scope = file.getFunctionScopeAtPosition(Position.create(3, 0));
            expect(scope.variableDeclarations[0]).to.exist;
            expect(scope.variableDeclarations[0].name).to.equal('theLength');
        });

        it('finds value from global return', () => {
            let file = program.setFile<BrsFile>('source/main.brs', `
                sub Main()
                   myName = GetName()
                end sub

                function GetName() as string
                    return "bob"
                end function
            `);
            // Types are only guaranteed after validation
            program.validate();
            expectZeroDiagnostics(program);

            expect(file.functionScopes[0].variableDeclarations).to.be.length(1);
            expect(file.functionScopes[0].variableDeclarations[0]).to.deep.include(<VariableDeclaration>{
                lineIndex: 2,
                name: 'myName'
            });
            expectTypeToBe(file.functionScopes[0].variableDeclarations[0].getType(), StringType);
        });

        it('finds variable type from other variable', () => {
            let file = program.setFile<BrsFile>('source/main.brs', `
                sub Main()
                   name = "bob"
                   nameCopy = name
                end sub
            `);
            // Types are only guaranteed after validation
            program.validate();

            expect(file.functionScopes[0].variableDeclarations).to.be.length(2);
            expect(file.functionScopes[0].variableDeclarations[1]).to.deep.include(<VariableDeclaration>{
                lineIndex: 3,
                name: 'nameCopy'
            });
            expectTypeToBe(file.functionScopes[0].variableDeclarations[1].getType(), StringType);
        });

        it('sets proper range for functions', () => {
            file.parse(`
                sub Main()
                    getName = function()
                        return "bob"
                    end function
                end sub
            `);

            expect(file.functionScopes).to.be.length(2);
            expect(file.functionScopes[0].range).to.eql(Range.create(1, 16, 5, 23));
            expect(file.functionScopes[1].range).to.eql(Range.create(2, 30, 4, 32));
        });
    });

    it('handles mixed case `then` partions of conditionals', () => {
        program.setFile('source/main.brs', `
            sub Main()
                if true then
                    print "works"
                end if
            end sub
        `);

        expectZeroDiagnostics(program);
        program.setFile('source/main.brs', `
            sub Main()
                if true Then
                    print "works"
                end if
            end sub
        `);
        expectZeroDiagnostics(program);

        program.setFile('source/main.brs', `
            sub Main()
                if true THEN
                    print "works"
                end if
            end sub
        `);
        expectZeroDiagnostics(program);
    });

    it('does not throw when encountering incomplete import statement', () => {
        program.setFile('source/main.brs', `
            import
            sub main()
            end sub
        `);
        program.validate();
        //this test will throw an exception if something went wrong
    });

    describe('transpile', () => {
        it('does not crash when AA is missing closing curly token', async () => {
            const file = program.setFile<BrsFile>('source/main.bs', `
                sub main()
                    aa = {}
                end sub
            `);
            //delete the ending token `}`
            const aa = file.ast.findChild<AALiteralExpression>(isAALiteralExpression);
            delete (aa.tokens as any).close;

            await testTranspile(file, `
                sub main()
                    aa = {}
                end sub
            `, undefined, undefined, false);
        });

        it('namespaced functions default param values in d.bs files are transpiled correctly', async () => {
            await testGetTypedef(`
               namespace promises
                    function onThen(promise as dynamic, callback = promises.internal.defaultThenCallback as function, context = "__INVALID__" as object) as dynamic
                        return true
                    end function
                end namespace
                namespace promises.internal
                    function defaultThenCallback(value = invalid as dynamic, _ = invalid as dynamic) as dynamic
                    end function
                end namespace
            `, `
               namespace promises
                   function onThen(promise as dynamic, callback = promises.internal.defaultThenCallback as function, context = "__INVALID__" as object) as dynamic
                   end function
               end namespace
               namespace promises.internal
                   function defaultThenCallback(value = invalid as dynamic, _ = invalid as dynamic) as dynamic
                   end function
               end namespace
            `);
        });

        it('namespaced functions default param values in d.bs files are transpiled correctly', async () => {
            await testGetTypedef(`
                namespace alpha
                    function beta()
                    end function
                    function charlie(fn = alpha.beta, fn2 = beta)
                    end function
                end namespace
                function delta(fn = alpha.beta)
                end function
            `);
        });

        describe('null tokens', () => {
            it('succeeds when token locations are omitted', () => {
                doTest(`
                    library "something" 'comment before func
                    sub main(arg0, arg1 as string, arg2 = invalid)
                        'comment
                        aa = {
                            'comment
                            one: 1
                            "two": 2
                        }
                        arr = [
                            'comment
                            1
                            'comment
                            2
                        ]
                        val = + m.val
                        print "hello"
                        'comment after print
                        num = 1
                        num++
                        num += 2
                        num = +num
                        test(num)
                        for i = 0 to 10 step 1
                            exit for
                        end for
                        while true
                            exit while
                        end while
                        if true then
                            print 1
                        else if true
                            print 1
                        else
                            print 1
                        end if
                        dim thing[1, 2]
                        label1:
                        goto label1
                        end
                        stop
                        stuff = [
                            1
                            2
                            3
                        ]
                        for each item in stuff
                            print item
                        end for
                        m.thing = 1
                        m.thing += 1
                        m[1] = 1
                        m[1] += 1
                        m[1, 2] = 2
                        try
                            print m.b.c
                        catch e
                            print e
                        end try
                        throw "crash"
                        for i = 0 to 10
                            continue
                        end for
                        print m@name
                        print (1 + 2)
                    end sub

                    function test(p1)
                        return p1
                    end function
                `);
            });

            it('works for bs content', () => {
                program.addAnnotationSymbol('annotation', new TypedFunctionType(VoidType.instance));
                program.setFile('source/lib.bs', ``);
                doTest(`
                    import "pkg:/source/lib.bs"
                    @annotation()
                    sub test()
                        two = 2
                        print \`1\${two}\${3}\n\`
                        print (1 as integer)
                        print SOURCE_LINE_NUM
                        print FUNCTION_NAME
                        print SOURCE_FUNCTION_NAME
                        print PKG_LOCATION
                        print PKG_PATH
                        print LINE_NUM
                        print new Person()
                        m.node@.someCallfunc()
                        m.node@.someCallfunc(1, 2)
                        print tag\`stuff\${LINE_NUM}\${LINE_NUM}\`
                        print 1 = 1 ? 1 : 2
                        print 1 = 1 ? m.one : m.two
                        print 1 ?? 2
                        print m.one ?? m.two
                        print /123/gi
                    end sub
                    function tag(param1, param2)
                    end function
                    const a = 1
                    namespace alpha
                        function beta()
                            throw "An error has occurred"
                        end function
                        function charlie()
                        end function
                    end namespace
                    sub test2()
                        ' alpha.charlie()
                    end sub

                    enum Direction
                        up = "up"
                    end enum

                    class Person
                        name as string
                        sub new()
                            print m.name
                        end sub

                        sub test()
                        end sub
                    end class

                    interface Beta
                        name as string
                    end interface
                `, `
                    'import "pkg:/source/lib.bs"

                    sub test()
                        two = 2
                        print ("1" + bslib_toString(two) + bslib_toString(3) + chr(10))
                        print 1
                        print -1
                        print "test"
                        print "test"
                        print "pkg:/source/main.brs:" + str(LINE_NUM)
                        print "pkg:/source/main.brs"
                        print LINE_NUM
                        print Person()
                        m.node.callfunc("someCallfunc")
                        m.node.callfunc("someCallfunc", 1, 2)
                        print tag(["stuff", "", ""], [LINE_NUM, LINE_NUM])
                        print bslib_ternary(1 = 1, 1, 2)
                        print (function(__bsCondition, m)
                                if __bsCondition then
                                    return m.one
                                else
                                    return m.two
                                end if
                            end function)(1 = 1, m)
                        print bslib_coalesce(1, 2)
                        print (function(m)
                                __bsConsequent = m.one
                                if __bsConsequent <> invalid then
                                    return __bsConsequent
                                else
                                    return m.two
                                end if
                            end function)(m)
                        print CreateObject("roRegex", "123", "gi")
                    end sub

                    function tag(param1, param2)
                    end function

                    function alpha_beta()
                        throw "An error has occurred"
                    end function

                    function alpha_charlie()
                    end function

                    sub test2()
                        ' alpha.charlie()
                    end sub

                    sub __Person_method_new()
                        m.name = invalid
                        print m.name
                    end sub
                    sub __Person_method_test()
                    end sub
                    function __Person_builder()
                        instance = {}
                        instance.new = __Person_method_new
                        instance.test = __Person_method_test
                        return instance
                    end function
                    function Person()
                        instance = __Person_builder()
                        instance.new()
                        return instance
                    end function
                `);
            });

            it('handles source literals properly', () => {
                const pathUrl = util.fileUrl(rootDir);
                let text = `"${pathUrl.substring(0, 4)}" + "${pathUrl.substring(4)}`;
                doTest(`
                    sub test()
                        print SOURCE_FILE_PATH
                        print SOURCE_LOCATION
                    end sub
                `, `
                    sub test()
                        print ${text}/source/main.bs"
                        print ${text}/source/main.bs:-1"
                    end sub
                `);
            });
            function doTest(source: string, expected = source) {
                const file = program.setFile<BrsFile>('source/main.bs', '');
                //override the parser with our locationless parser
                file['_parser'] = Parser.parse(source, { mode: ParseMode.BrighterScript, trackLocations: false, srcPath: s`${rootDir}/source/main.brs` });
                program.getScopesForFile(file).forEach(x => x['cache'].clear());
                program.validate();
                expectZeroDiagnostics(program);
                const result = file.transpile();
                expect(
                    trimMap(undent(result.code))
                ).to.eql(
                    undent(expected)
                );
            }

            it('transpiles call expression when paren tokens are missing', async () => {
                const file = program.setFile<BrsFile>('source/main.bs', `
                    sub main()
                    end sub
                `);
                const body = file.ast.findChild<Block>(isBlock);
                body.statements.push(new CallExpression({
                    callee: new LiteralExpression({ value: bscFactory.ast.brs.createIdentifier('lcase') }),
                    args: [bscFactory.ast.brs.createStringLiteral('HELLO')]
                }));

                await testTranspile(file, `
                    sub main()
                        lcase("HELLO")
                    end sub
                `, undefined, undefined, false);
            });

            it('transpiles print expression when print token is missing', async () => {
                const file = program.setFile<BrsFile>('source/main.bs', `
                    sub main()
                    end sub
                `);
                const body = file.ast.findChild<Block>(isBlock);
                body.statements.push(new PrintStatement({
                    expressions: [bscFactory.ast.brs.createStringLiteral('HELLO')]
                }));

                await testTranspile(file, `
                    sub main()
                        print "HELLO"
                    end sub
                `, undefined, undefined, false);
            });


            it('transpiles function expression when paren tokens are missing', async () => {
                const file = program.setFile<BrsFile>('source/main.bs', `
                `);
                file.ast.statements.push(new FunctionStatement({
                    func: new FunctionExpression({
                        body: new Block({ statements: [] })
                    }),
                    name: bscFactory.ast.brs.createIdentifier('main')
                }));

                await testTranspile(file, `
                    function main()
                    end function
                `, undefined, undefined, false);
            });

            function removeAsTokens(file: BrsFile) {
                file.ast.walk(createVisitor({
                    FunctionExpression: (func) => {
                        (func.tokens as any).as = undefined;
                    },
                    FunctionParameterExpression: (param) => {
                        (param.tokens as any).as = undefined;
                    }
                }), { walkMode: WalkMode.visitAllRecursive });
            }

            it('transpiles function return type when as token is missing', async () => {
                const file = program.setFile<BrsFile>('source/main.bs', `
                    sub main(name as string) as dynamic
                        return name
                    end sub
                `);
                removeAsTokens(file);

                await testTranspile(file, `
                    sub main(name as string) as dynamic
                        return name
                    end sub
                `, undefined, undefined, false);
            });

            it('transpiles required sub return type when as token is missing and removeParameterTypes is enabled', async () => {
                program.options.removeParameterTypes = true;
                const file = program.setFile<BrsFile>('source/main.bs', `
                    sub main() as integer
                        return 1
                    end sub
                `);
                removeAsTokens(file);

                await testTranspile(file, `
                    sub main() as integer
                        return 1
                    end sub
                `, undefined, undefined, false);
            });

            it('includes function return type and param types in typedef when as tokens are missing', () => {
                const file = program.setFile<BrsFile>('source/main.bs', `
                    function main(name as string) as string
                        return name
                    end function
                `);
                removeAsTokens(file);

                expect(file.getTypedef().trim()).to.eql('function main(name as string) as string\nend function');
            });

        });

        it('transpilies libpkg:/ paths when encountered', async () => {
            program.setFile('source/lib.bs', `
                import "libpkg:/source/numbers.bs"
            `);
            program.setFile('source/numbers.bs', `
                sub test()
                end sub
            `);
            await testTranspile(`
                <component name="TestButton" extends="Group">
                    <script type="text/brightscript" uri="libpkg:/source/lib.bs"/>
                </component>
            `, `
                <component name="TestButton" extends="Group">
                    <script type="text/brightscript" uri="libpkg:/source/lib.brs" />
                    <script type="text/brightscript" uri="pkg:/source/numbers.brs" />
                    <script type="text/brightscript" uri="pkg:/source/bslib.brs" />
                </component>
            `, undefined, 'components/TestButton.xml');
        });

        it('excludes trailing commas in array literals', async () => {
            await testTranspile(`
                sub main()
                    arr = [
                        1,
                        2,
                        3
                    ]
                    obj = {
                        one: 1,
                        two: 2,
                        three: 3
                    }
                end sub
            `, `
                sub main()
                    arr = [
                        1
                        2
                        3
                    ]
                    obj = {
                        one: 1
                        two: 2
                        three: 3
                    }
                end sub
            `);
        });

        it('transpiles if statement keywords as provided', async () => {
            const code = `
                sub main()
                    If True Then
                        Print True
                    Else If True Then
                        print True
                    Else If False Then
                        Print False
                    Else
                        Print False
                    End If
                end sub
            `;
            await testTranspile(code);
            await testTranspile(code.toLowerCase());
            await testTranspile(code.toUpperCase());
        });

        it('does not transpile `then` tokens', async () => {
            await testTranspile(`
                sub main()
                    if true
                        print true
                    else if true
                        print false
                    end if
                end sub
            `);
        });

        it('honors spacing between multi-word tokens', async () => {
            await testTranspile(`
                sub main()
                    if true
                        print true
                    elseif true
                        print false
                    endif
                end sub
            `);
        });

        it('handles when only some of the statements have `then`', async () => {
            await testTranspile(`
                sub main()
                    if true
                    else if true then
                    else if true
                    else if true then
                        if true then
                            return
                        end if
                    end if
                end sub
            `);
        });

        it('retains casing of parameter types', async () => {
            async function test(type: string) {
                await testTranspile(`
                    sub one(a as ${type}, b as ${type.toUpperCase()}, c as ${type.toLowerCase()})
                    end sub
                `);
            }
            await test('Boolean');
            await test('Double');
            await test('Dynamic');
            await test('Float');
            await test('Integer');
            await test('LongInteger');
            await test('Object');
            await test('String');
        });

        it('retains casing of return types', async () => {
            async function test(type: string, result: string) {
                await testTranspile(`
                    sub one() as ${type}
                        return ${result}
                    end sub

                    sub two() as ${type.toLowerCase()}
                        return ${result}
                    end sub

                    sub three() as ${type.toUpperCase()}
                        return ${result}
                    end sub
                `);
            }
            await test('Boolean', 'true');
            await test('Double', '1.23');
            await test('Dynamic', 'invalid');
            await test('Float', '1.23');
            await test('Integer', '123');
            await test('LongInteger', '123');
            await test('Object', '{}');
            await test('String', '"test"');
            await test('Void', '');
        });

        it('retains casing of literal types', async () => {
            async function test(type: string) {
                await testTranspile(`
                    sub main()
                        thing = ${type}
                        thing = ${type.toLowerCase()}
                        thing = ${type.toUpperCase()}
                    end sub
                `);
            }
            await test('Invalid');
            await test('True');
            await test('False');
        });
        describe('throwStatement', () => {
            it('transpiles properly', async () => {
                await testTranspile(`
                    sub main()
                        try
                            throw "some message"
                        catch e
                        end try
                    end sub
                `);
            });

            it('transpiles empty throw with "User-specified exception"', async () => {
                await testTranspile(`
                    sub main()
                        try
                            throw 'bs:disable-line
                        catch e
                        end try
                    end sub
                `, `
                    sub main()
                        try
                            throw "User-specified exception"
                        'bs:disable-line
                        catch e
                        end try
                    end sub
                `);
            });
        });

        describe('try/catch', () => {
            it('transpiles properly', async () => {
                await testTranspile(`
                    sub main()
                        try
                            print m.b.c
                        catch e
                            print "crash"
                        end try
                    end sub
                `);
            });

            it('recognizes the exception variable', async () => {
                await testTranspile(`
                    sub main()
                        try
                            print m.b.c
                        catch e
                            message = e.message
                            print message
                        end try
                    end sub
                `);
            });

            it('supports omitting the exception variable in brighterscript mode (we auto-add it at transpile time)', async () => {
                await testTranspile(`
                    sub new()
                        try
                            print "hello"
                        catch
                            print "error"
                        end try
                    end sub
                `, `
                    sub new()
                        try
                            print "hello"
                        catch e
                            print "error"
                        end try
                    end sub
                `, undefined, 'source/main.bs');
            });

            it('uses alternate name when `e` is already a local var', async () => {
                await testTranspile(`
                    sub new()
                        e = "ello love"
                        try
                            print "hello"
                        catch
                            print "error"
                        end try
                    end sub
                `, `
                    sub new()
                        e = "ello love"
                        try
                            print "hello"
                        catch __bsc_error
                            print "error"
                        end try
                    end sub
                `, undefined, 'source/main.bs');
            });
        });

        describe('namespaces', () => {
            it('properly transpiles namespace functions for assignments', async () => {
                await testTranspile(`
                    namespace NameA.NameB
                        sub Speak()
                        end sub
                    end namespace
                    sub main()
                        sayHello = NameA.NameB.Speak
                        sayHello()
                        someOtherObject = m.other.object
                    end sub
                `, `
                    sub NameA_NameB_Speak()
                    end sub

                    sub main()
                        sayHello = NameA_NameB_Speak
                        sayHello()
                        someOtherObject = m.other.object
                    end sub
                `);
            });

            it('transpiles namespace calls from within an array', async () => {
                await testTranspile(`
                    namespace Vertibrates.Birds
                        function GetAllBirds()
                            return [
                                GetDuck(),
                                GetGoose()
                            ]
                        end function

                        function GetDuck()
                        end function

                        function GetGoose()
                        end function
                    end namespace
                    `, `
                        function Vertibrates_Birds_GetAllBirds()
                            return [
                                Vertibrates_Birds_GetDuck()
                                Vertibrates_Birds_GetGoose()
                            ]
                        end function

                        function Vertibrates_Birds_GetDuck()
                        end function

                        function Vertibrates_Birds_GetGoose()
                        end function
                `, undefined, 'components/NobodyImportsMe.bs', false);
            });

            it('properly transpiles inferred namespace function for assignment', async () => {
                await testTranspile(`
                    namespace NameA.NameB
                        sub Speak()
                        end sub
                        sub main()
                            sayHello = Speak
                            sayHello()
                        end sub
                    end namespace
                `, `
                    sub NameA_NameB_Speak()
                    end sub

                    sub NameA_NameB_main()
                        sayHello = NameA_NameB_Speak
                        sayHello()
                    end sub
                `);
            });

            it('does not prefix global function names', async () => {
                await testTranspile(`
                    namespace is
                        function valid(thing) as boolean
                            return invalid <> thing
                        end function

                        function node(thing) as boolean
                            return valid(thing) and valid(getInterface(thing, "ifSgNodeChildren"))
                        end function
                    end namespace`, `
                    function is_valid(thing) as boolean
                        return invalid <> thing
                    end function

                    function is_node(thing) as boolean
                        return is_valid(thing) and is_valid(getInterface(thing, "ifSgNodeChildren"))
                    end function`
                );
            });

            it('does not prefix unnamespaced function names', async () => {
                await testTranspile(`
                    function valid(thing) as boolean
                        return invalid <> thing
                    end function

                    namespace is
                          function node(thing) as boolean
                            return valid(thing) and valid(getInterface(thing, "ifSgNodeChildren"))
                        end function
                    end namespace`, `
                    function valid(thing) as boolean
                        return invalid <> thing
                    end function
                    function is_node(thing) as boolean
                        return valid(thing) and valid(getInterface(thing, "ifSgNodeChildren"))
                    end function`
                );
            });

            it('does not prefix unnamespaced function names in deep namespace', async () => {
                await testTranspile(`
                     namespace is.a.deep.namespace
                        function valid(thing) as boolean
                            return invalid <> thing
                        end function

                        function node(thing) as boolean
                            return valid(thing) and valid(getInterface(thing, "ifSgNodeChildren"))
                        end function
                    end namespace`, `
                    function is_a_deep_namespace_valid(thing) as boolean
                        return invalid <> thing
                    end function

                    function is_a_deep_namespace_node(thing) as boolean
                        return is_a_deep_namespace_valid(thing) and is_a_deep_namespace_valid(getInterface(thing, "ifSgNodeChildren"))
                    end function`
                );
            });

            it('transpiles namespaced functions when used as variables', async () => {
                await testTranspile(`
                    namespace Vertibrates.Birds
                        function GetAllBirds()
                            return [
                                GetDuck(),
                                GetGoose()
                            ]
                        end function

                        function GetDuck()
                        end function

                        function GetGoose()
                        end function

                        function Test()
                            duckGetter = Vertibrates.Birds.GetDuck
                            gooseGetter = GetGoose
                        end function
                    end namespace`, `
                    function Vertibrates_Birds_GetAllBirds()
                        return [
                            Vertibrates_Birds_GetDuck()
                            Vertibrates_Birds_GetGoose()
                        ]
                    end function

                    function Vertibrates_Birds_GetDuck()
                    end function

                    function Vertibrates_Birds_GetGoose()
                    end function

                    function Vertibrates_Birds_Test()
                        duckGetter = Vertibrates_Birds_GetDuck
                        gooseGetter = Vertibrates_Birds_GetGoose
                    end function
               `);
            });
        });

        describe('shadowing', () => {

            it('does not add underscores when variable shadows namespace', async () => {
                await testTranspile(`
                    namespace alpha
                        function toStr()
                            return "ALPHA"
                        end function

                        sub foo()
                            alpha = 1
                            print alpha.toStr()
                        end sub
                    end namespace
                `, `
                    function alpha_toStr()
                        return "ALPHA"
                    end function

                    sub alpha_foo()
                        alpha = 1
                        print alpha.toStr()
                    end sub
                `);
            });

            it('does not add underscores when parameter shadows namespace', async () => {
                await testTranspile(`
                    namespace alpha
                        function toStr()
                            return "ALPHA"
                        end function
                    end namespace

                    sub foo(alpha)
                        print alpha.toStr()
                    end sub
                `, `
                    function alpha_toStr()
                        return "ALPHA"
                    end function

                    sub foo(alpha)
                        print alpha.toStr()
                    end sub
                `);
            });

            it('does not add underscores when var shadows namespaced func, used as an argument', async () => {
                await testTranspile(`
                    namespace alpha
                        function foo()
                        end function

                        function bar()
                            foo = 1
                            m.data = []
                            m.data.push(foo)
                        end function
                    end namespace
                `, `
                    function alpha_foo()
                    end function

                    function alpha_bar()
                        foo = 1
                        m.data = []
                        m.data.push(foo)
                    end function
                `);
            });

            it('does not add underscores when inline func var shadows namespaced func, used as an argument', async () => {
                await testTranspile(`
                    namespace alpha
                        function foo()
                        end function

                        function bar()
                            foo = function()
                                return 1
                            end function
                            m.data = []
                            m.data.push(foo)
                        end function
                    end namespace
                `, `
                    function alpha_foo()
                    end function

                    function alpha_bar()
                        foo = function()
                            return 1
                        end function
                        m.data = []
                        m.data.push(foo)
                    end function
                `);
            });

            it('does not add underscores when param shadows namespaced func, used as an argument', async () => {
                await testTranspile(`
                    namespace alpha
                        function foo()
                        end function

                        function bar(foo)
                            m.data = []
                            m.data.push(foo)
                        end function
                    end namespace
                `, `
                    function alpha_foo()
                    end function

                    function alpha_bar(foo)
                        m.data = []
                        m.data.push(foo)
                    end function
                `);
            });

            it('does not add underscores when param shadows namespaced class, used as an argument', async () => {
                await testTranspile(`
                    namespace alpha
                        class foo
                        end class

                        function bar(foo)
                            m.data = []
                            m.data.push(foo)
                        end function
                    end namespace
                `, `
                    sub __alpha_foo_method_new()
                    end sub
                    function __alpha_foo_builder()
                        instance = {}
                        instance.new = __alpha_foo_method_new
                        return instance
                    end function
                    function alpha_foo()
                        instance = __alpha_foo_builder()
                        instance.new()
                        return instance
                    end function

                    function alpha_bar(foo)
                        m.data = []
                        m.data.push(foo)
                    end function
                `);
            });

            it('does not insert const value when param shadows namespaced const', async () => {
                await testTranspile(`
                    namespace alpha
                        const foo = 1222

                        function bar(foo)
                            print foo
                        end function
                    end namespace
                `, `
                    function alpha_bar(foo)
                        print foo
                    end function
                `);
            });

            it('does not insert const value when param shadows const', async () => {
                await testTranspile(`
                    const foo = 1222

                    function bar(foo)
                        print foo
                    end function
                `, `
                    function bar(foo)
                        print foo
                    end function
                `);
            });

            it('does not insert enum value when param shadows namespaced const', async () => {
                await testTranspile(`
                    namespace alpha
                        enum foo
                            up
                            down
                        end enum

                        function bar(foo)
                            print foo.whatever
                        end function
                    end namespace
                `, `
                    function alpha_bar(foo)
                        print foo.whatever
                    end function
                `);
            });

            it('inserts const value when using namespaced const defined in other namespace statement', async () => {
                await testTranspile(`
                    namespace alpha
                        const foo = 1222
                    end namespace

                    namespace alpha
                        function bar()
                            print foo
                        end function
                    end namespace
                `, `
                    function alpha_bar()
                        print 1222
                    end function
                `);
            });

            it('does not replace variable arg that shadows namespace name', async () => {
                await testTranspile(`
                    namespace alpha
                        const foo = 1222
                    end namespace

                    function bar(alpha)
                        print alpha.foo
                    end function
                `, `
                    function bar(alpha)
                        print alpha.foo
                    end function
                `);
            });

            it('does not replace defined variable that shadows namespace name', async () => {
                await testTranspile(`
                    namespace alpha
                        const foo = 1222
                    end namespace

                    function bar()
                        alpha = {
                            foo: 1
                        }
                        print alpha.foo
                    end function
                `, `
                    function bar()
                        alpha = {
                            foo: 1
                        }
                        print alpha.foo
                    end function
                `);
            });
        });

        it('includes all text to end of line for a non-terminated string', async () => {
            await testTranspile(
                'sub main()\n    name = "john \nend sub',
                'sub main()\n    name = "john "\nend sub',
                null as any,
                'source/main.bs',
                false
            );
        });
        it('escapes quotes in string literals', async () => {
            await testTranspile(`
                sub main()
                    expected = "Hello"
                    expected += chr(10) + " version=""2.0"""
                end sub
            `);
        });
        it('keeps function parameter types in proper order', async () => {
            await testTranspile(`
                function CreateTestStatistic(name as string, result = "Success" as string, time = 0 as integer, errorCode = 0 as integer, errorMessage = "" as string) as object
                    return {}
                end function
            `);
        });

        it('discard parameter types when removeParameterTypes is true', async () => {
            program.options.removeParameterTypes = true;
            await testTranspile(`
                sub one(a as integer, b = "" as string, c = invalid as dynamic)
                end sub
            `, `
                sub one(a, b = "", c = invalid)
                end sub
            `);
        });

        describe('type designators', () => {
            it('drops an `as` type that conflicts with the parameter type designator', async () => {
                await testTranspile(`
                    sub one(a$ as integer, c! as dynamic, d# as object, e& as float, b% = 1 as string)
                    end sub
                `, `
                    sub one(a$, c!, d#, e&, b% = 1)
                    end sub
                `, 'trim', 'source/main.bs', false);
            });

            it('keeps an `as` type that matches the parameter type designator', async () => {
                await testTranspile(`
                    sub one(a$ as string, c! as float, d# as double, e& as LongInteger, b% = 1 as integer)
                    end sub
                `);
            });

            it('keeps `as` types on parameters without a type designator', async () => {
                await testTranspile(`
                    sub one(a as integer, c as dynamic, d as object, b = "" as string)
                    end sub
                `);
            });
        });

        it('discard return type when removeParameterTypes is true', async () => {
            program.options.removeParameterTypes = true;
            await testTranspile(`
                function one() as string
                    return ""
                end function
            `, `
                function one()
                    return ""
                end function
            `);
        });

        it('does not remove `as void` when removeParameterTypes is true', async () => {
            program.options.removeParameterTypes = true;
            await testTranspile(`
                function one() as void
                    return
                end function
            `, `
                function one() as void
                    return
                end function
            `);
        });

        it('does not remove `as <type>` for sub when removeParameterTypes is true', async () => {
            program.options.removeParameterTypes = true;
            await testTranspile(`
                sub one() as string
                    return "hello"
                end sub
            `, `
                sub one() as string
                    return "hello"
                end sub
            `);
        });

        it('does not remove `as boolean` from onKeyEvent when removeParameterTypes is true', async () => {
            program.options.removeParameterTypes = true;
            await testTranspile(`
                function onKeyEvent(p1) as boolean
                    return true
                end function

                function somethingElse() as string
                    return "hello"
                end function
            `, `
                function onKeyEvent(p1) as boolean
                    return true
                end function

                function somethingElse()
                    return "hello"
                end function
            `);
        });

        it('transpiles local var assignment operators', async () => {
            await testTranspile(`
                sub main()
                    count = 0
                    count += 1
                    count -= 1
                    count *= 1
                    count /= 1
                    count \\= 1
                    count <<= 1
                    count >>= 1
                end sub
            `);
        });

        it('transpiles AA property assignment operators', async () => {
            await testTranspile(`
                sub main()
                    person = {
                        count: 0
                    }
                    person.count += 1
                end sub
            `);
        });

        it('transpiles AA indexed assignment operators', async () => {
            await testTranspile(`
                sub main()
                    person = {
                        count: 0
                    }
                    person["count"] += 1
                end sub
            `);
        });

        it('relative-referenced namespaced functions get prefixed', async () => {
            await testTranspile(`
                namespace Vertibrates.Birds
                    function GetAllBirds()
                        return [
                            GetDuck(),
                            GetGoose()
                        ]
                    end function

                    function GetDuck()
                    end function

                    function GetGoose()
                    end function
                end namespace
            `, `
                function Vertibrates_Birds_GetAllBirds()
                    return [
                        Vertibrates_Birds_GetDuck()
                        Vertibrates_Birds_GetGoose()
                    ]
                end function

                function Vertibrates_Birds_GetDuck()
                end function

                function Vertibrates_Birds_GetGoose()
                end function
            `, 'trim', 'source/main.bs');
        });

        it('transpiles namespaced functions', async () => {
            await testTranspile(`
                namespace NameA
                    sub alert()
                    end sub
                end namespace
                namespace NameA.NameB
                    sub alert()
                    end sub
                end namespace
            `, `
                sub NameA_alert()
                end sub
                sub NameA_NameB_alert()
                end sub
            `, 'trim', 'source/main.bs');
        });

        it('transpiles dim', async () => {
            async function doTest(code: string) {
                await testTranspile(`
                    sub main()
                        requestList = []
                        ${code}
                    end sub
                `, `
                    sub main()
                        requestList = []
                        ${code}
                    end sub
                `);
            }
            await doTest(`Dim c[5]`);
            await doTest(`Dim c[5, 4]`);
            await doTest(`Dim c[5, 4, 6]`);
            await doTest(`Dim requestData[requestList.count()]`);
            await doTest(`Dim requestData[1, requestList.count()]`);
            await doTest(`Dim requestData[1, requestList.count(), 2]`);
            await doTest(`Dim requestData[requestList[2]]`);
            await doTest(`Dim requestData[1, requestList[2]]`);
            await doTest(`Dim requestData[1, requestList[2], 2]`);
            await doTest(`Dim requestData[requestList["2"]]`);
            await doTest(`Dim requestData[1, requestList["2"]]`);
            await doTest(`Dim requestData[1, requestList["2"], 2]`);
            await doTest(`Dim requestData[1, StrToI("1"), 2]`);
            await testTranspile(`
                function getValue(param1)
                end function

                sub main()
                    requestList = []
                    Dim requestData[1, getValue({
                        key: "value"
                    }), 2]
                end sub
            `);
        });

        it('handles multi-index multi-dimensional arrays', async () => {
            await testTranspile(`
                sub main()
                    myMultiArray = [[[[[[[[["hello"]]]]]]]]]
                    myMultiArray[0][0][0][0][0][0][0][0][0] = "goodbye"
                    print myMultiArray[0, 0, 0, 0, 0, 0, 0, 0, 0]
                end sub
            `, `
                sub main()
                    myMultiArray = [
                        [
                            [
                                [
                                    [
                                        [
                                            [
                                                [
                                                    [
                                                        "hello"
                                                    ]
                                                ]
                                            ]
                                        ]
                                    ]
                                ]
                            ]
                        ]
                    ]
                    myMultiArray[0][0][0][0][0][0][0][0][0] = "goodbye"
                    print myMultiArray[0, 0, 0, 0, 0, 0, 0, 0, 0]
                end sub
            `);
        });

        it('transpiles calls to fully-qualified namespaced functions', async () => {
            await testTranspile(`
                namespace NameA
                    sub alert()
                    end sub
                end namespace
                namespace NameA.NameB
                    sub alert()
                    end sub
                end namespace
                sub main()
                    NameA.alert()
                    NameA.NameB.alert()
                end sub
            `, `
                sub NameA_alert()
                end sub
                sub NameA_NameB_alert()
                end sub

                sub main()
                    NameA_alert()
                    NameA_NameB_alert()
                end sub
            `, 'trim', 'source/main.bs');
        });

        it('does not crash on undefined trivia', async () => {
            //plugin that mangles trivia collections
            program.plugins.add({
                name: 'test-plugin',
                prepareFile: (event) => {
                    if (isBrsFile(event.file)) {
                        //delete trivia from the eof token
                        event.file.parser.eofToken.leadingTrivia = [];
                        event.file.ast.walk(createVisitor({
                            AstNode: (node) => {
                                //delete all trivia from the node
                                for (let i = 0; i < (node.leadingTrivia?.length ?? 0); i++) {
                                    delete node.leadingTrivia[i];
                                }
                                for (let i = 0; i < (node.endTrivia.length ?? 0); i++) {
                                    delete node.endTrivia[i];
                                }
                            }
                        }), {
                            walkMode: WalkMode.visitAllRecursive
                        });
                        console.log('trivia removed');
                    }
                }
            });

            //ensure plugin errors are not suppressed
            program.plugins['suppressErrors'] = false;

            await testTranspile(`
                'comment 1
                sub main() 'comment 2
                    'comment 3
                    'comment 4
                    print "main" 'comment 5
                end sub 'comment 6
                'comment 7
            `, `
                sub main()
                    print "main"
                end sub
            `, undefined, 'source/main.bs');
        });

        it('does not crash when annotation has undefined leadingTrivia', async () => {
            //the lexer emits leadingTrivia as `undefined` (rather than `[]`) when a token has no preceding trivia,
            //so an `@annotation` whose `at` token has no preceding whitespace/comments/newlines produces
            //`at.leadingTrivia === undefined`. `AnnotationExpression.transpile` forwards that directly to
            //`state.transpileComments`, which must tolerate a nullish input rather than crashing on `.filter`
            //of undefined. Feed source that starts at column 0 with no leading newline to ensure no trivia
            //is attached to the `@` token.
            program.addAnnotationSymbol('annotation', new TypedFunctionType(VoidType.instance));
            program.setFile('source/main.bs', `@annotation\nsub main()\n    print "main"\nend sub`);
            program.validate();
            expectZeroDiagnostics(program);
            //this should not throw
            const result = await program.getTranspiledFileContents('source/main.bs');
            expect(result.code).to.include('sub main()');
        });

        it('includes annotation comments for class', async () => {
            program.addAnnotationSymbol('annotation', new TypedFunctionType(VoidType.instance));
            await testTranspile(`
                'comment1
                @annotation
                'comment2
                @annotation()
                'comment3
                class Beta
                end class
            `, `
                sub __Beta_method_new()
                end sub
                function __Beta_builder()
                    instance = {}
                    instance.new = __Beta_method_new
                    return instance
                end function
                'comment1
                'comment2
                'comment3
                function Beta()
                    instance = __Beta_builder()
                    instance.new()
                    return instance
                end function
            `, undefined, 'source/main.bs');
        });

        it('includes annotation comments for function', async () => {
            program.addAnnotationSymbol('annotation', new TypedFunctionType(VoidType.instance));
            await testTranspile(`
                'comment1
                @annotation
                'comment2
                @annotation()
                'comment3
                function alpha()
                end function
            `, `
                'comment1
                'comment2
                'comment3
                function alpha()
                end function
            `, undefined, 'source/main.bs');
        });

        it('includes annotation comments for enum', async () => {
            program.addAnnotationSymbol('annotation', new TypedFunctionType(VoidType.instance));
            await testTranspile(`
                'comment1
                @annotation
                'comment2
                @annotation()
                'comment3
                enum Direction
                    up = "up"
                end enum
            `, `
                'comment1
                'comment2
                'comment3
            `, undefined, 'source/main.bs');
        });

        it('includes annotation comments for const', async () => {
            program.addAnnotationSymbol('annotation', new TypedFunctionType(VoidType.instance));
            await testTranspile(`
                'comment1
                @annotation
                'comment2
                @annotation()
                'comment3
                const direction = "up"
            `, `
                'comment1
                'comment2
                'comment3
            `, undefined, 'source/main.bs');
        });

        it('includes annotation comments for empty namespaces', async () => {
            program.addAnnotationSymbol('annotation', new TypedFunctionType(VoidType.instance));
            await testTranspile(`
                'comment1
                @annotation
                'comment2
                @annotation()
                'comment3
                namespace alpha
                    'comment4
                    @annotation
                    'comment5
                    @annotation()
                    'comment6
                    namespace beta
                    end namespace
                end namespace
            `, `
                'comment1
                'comment2
                'comment3
                'comment4
                'comment5
                'comment6
            `, undefined, 'source/main.bs');
        });

        it('includes comments above namespaced method call', async () => {
            await testTranspile(`
                sub main()
                    'do nothing
                    utils.noop()
                end sub
                namespace utils
                    sub noop()
                    end sub
                end namespace
            `, `
                sub main()
                    'do nothing
                    utils_noop()
                end sub
                sub utils_noop()
                end sub
            `, undefined, 'source/main.bs');
        });

        it('includes comments above inferred namespace function call', async () => {
            await testTranspile(`
                namespace utils
                    sub test()
                        'do nothing
                        noop()
                    end sub
                    sub noop()
                    end sub
                end namespace
            `, `
                sub utils_test()
                    'do nothing
                    utils_noop()
                end sub

                sub utils_noop()
                end sub
            `, undefined, 'source/main.bs');
        });

        it('keeps end-of-line comments with their line', async () => {
            await testTranspile(`
                function DoSomething() 'comment 1
                    name = "bob" 'comment 2
                end function 'comment 3
            `);
        });

        it('works for functions', async () => {
            await testTranspile(`
                function DoSomething()
                    'lots of empty white space
                    'that will be removed during transpile
                    'since there are newlines below this comment one newline will be preserved



                end function
            `, `
                function DoSomething()
                    'lots of empty white space
                    'that will be removed during transpile
                    'since there are newlines below this comment one newline will be preserved

                end function
            `);
        });

        it('keeps empty AAs and arrays on same line', async () => {
            await testTranspile(`
                sub a()
                    person = {}
                    stuff = []
                end sub
        `, null as any, 'trim');
        });

        it('does not add leading or trailing newlines', async () => {
            await testTranspile(`function abc()\nend function`, undefined, 'none');
        });

        it('generates proper sourcemap comment', () => {
            program.options.sourceMap = true;
            const file = program.setFile<BrsFile>('source/main.bs', `
                sub main()
                end sub
            `);
            expect(file.transpile().code).to.eql(undent`
                sub main()
                end sub
                '//# sourceMappingURL=./main.brs.map
            `);
        });

        it('replaces existing trailing sourceMappingURL comment instead of appending a second one', () => {
            program.options.sourceMap = true;
            //file already has a sourceMappingURL comment at the bottom (e.g. ingested from a previous build)
            const file = program.setFile<BrsFile>('source/main.bs', undent`
                sub main()
                end sub
                '//# sourceMappingURL=./some-old-path.brs.map
            `);
            file.needsTranspiled = false;
            const code = file.transpile().code;
            //should only contain a single sourceMappingURL comment (the new one)
            expect(code.match(/sourceMappingURL=/g)?.length).to.eql(1);
            expect(code.endsWith(`'//# sourceMappingURL=./main.brs.map`)).to.be.true;
        });

        it('does not crash when a non-transpiled file ends with a sourceMappingURL comment plus a trailing newline', () => {
            //reproduces https://github.com/rokucommunity/brighterscript/issues/1818
            program.options.sourceMap = true;
            const file = program.setFile<BrsFile>('source/main.brs', 'sub p()\nend sub\n\'//# sourceMappingURL=./p.brs.map\n');
            file.needsTranspiled = false;
            const code = file.transpile().code;
            expect(code.match(/sourceMappingURL=/g)?.length).to.eql(1);
            expect(code).to.eql(undent`
                sub p()
                end sub
                '//# sourceMappingURL=./main.brs.map
            `);
        });

        it('replaces existing trailing sourceMappingURL comment when AST-transpiling', () => {
            program.options.sourceMap = true;
            const file = program.setFile<BrsFile>('source/main.bs', undent`
                sub main()
                end sub
                '//# sourceMappingURL=./some-old-path.brs.map
            `);
            file.needsTranspiled = true;
            const code = file.transpile().code;
            expect(code.match(/sourceMappingURL=/g)?.length).to.eql(1);
            expect(code.endsWith(`'//# sourceMappingURL=./main.brs.map`)).to.be.true;
        });

        it('includes sourcemap.name property', () => {
            program.options.sourceMap = true;
            const file = program.setFile<BrsFile>('source/main.bs', `
                sub main()
                end sub
            `);
            expect(file.transpile().map.toJSON().file).to.eql('main.brs');
        });

        it('sourcemap sources array contains absolute path by default', () => {
            program.options.sourceMap = true;
            const file = program.setFile('source/main.bs', `
                sub main()
                end sub
            `) as any;
            const map = file.transpile().map.toJSON();
            expect(map.sources).to.have.lengthOf(1);
            expect(path.isAbsolute(map.sources[0])).to.be.true;
            expect(s`${map.sources[0]}`).to.eql(s`${rootDir}/source/main.bs`);
        });

        it('handles sourcemap edge case', async () => {
            let source =
                'sub main()\n' +
                '\n' +
                '    print 1\n' +
                '\n' +
                'end sub';
            program.options.sourceMap = true;
            let result = await testTranspile(source, `sub main()\n    print 1\nend sub`, 'none', 'source/main.bs');
            //load the source map
            let location = await SourceMapConsumer.with(result.map, null, (consumer) => {
                return consumer.generatedPositionFor({
                    line: 3,
                    column: 0,
                    source: s`${rootDir}/source/main.bs`,
                    bias: SourceMapConsumer.LEAST_UPPER_BOUND
                });
            });
            expect(location.line).to.eql(2);
            expect(location.column).eql(4);
        });

        describe('jump statements', () => {
            it('handles exit for', async () => {
                await testTranspile(`
                    sub main()
                        for i = 1 to 10
                            exit for
                        end for
                    end sub
                `);
            });

            it('handles exit while', async () => {
                await testTranspile(`
                    sub main()
                        while true
                            exit while
                        end while
                    end sub
                `);
            });

            it('handles exitWhile (one word)', async () => {
                await testTranspile(`
                    sub main()
                        while true
                            exitWhile
                        end while
                    end sub
                `);
            });

            it('transpiles case correctly', async () => {
                await testTranspile(`
                    sub main()
                        for i = 1 to 10
                            eXiT fOr
                        end for
                        while true
                            exIt whILE
                        end while
                        while true
                            eXitWhile
                        end while
                    end sub
                `);
            });
        });


        describe('sourcemap validation', () => {
            it('computes correct source and position in sourcemap', async () => {
                program.options.sourceMap = true;

                const file = program.setFile<BrsFile>('source/main.bs', `function abc(name)\n    firstName = name\nend function`);
                let i = 0;
                //remove newlines and EOF
                //set each token to a different file
                for (const token of file.parser.tokens) {
                    util.getLocation(token).uri = util.pathToUri(s`${rootDir}/source/file${i++}.bs`);
                }

                const result = await program.getTranspiledFileContents(file.srcPath);
                const tokens = file.parser.tokens.filter(x => x.kind !== TokenKind.Eof && x.kind !== TokenKind.Newline);

                //load the source map
                await SourceMapConsumer.with(result.map.toString(), null, (consumer) => {
                    let sourcemapResult = tokens.map(token => {
                        let originalPosition = consumer.originalPositionFor({
                            //convert token 0-based line to source-map 1-based line for the lookup
                            line: util.getLocation(token)?.range.start.line + 1,
                            column: util.getLocation(token)?.range.start.character
                        });
                        return {
                            kind: token.kind,
                            start: Position.create(
                                //convert source-map 1-based line to token 0-based line
                                originalPosition.line! - 1,
                                originalPosition.column!
                            ),
                            source: originalPosition.source
                        };
                    });
                    expect(sourcemapResult).to.eql(
                        tokens.map(token => ({
                            kind: token.kind,
                            start: util.getLocation(token)?.range.start,
                            source: util.uriToPath(util.getLocation(token).uri)
                        }))
                    );
                });
            });

            it('supports merging AST from one file into another', async () => {
                program.options.sourceMap = true;

                const alpha = program.setFile<BrsFile>('source/alpha.bs', `
                    function alpha()
                        print "alpha"
                    end function
                `);
                const beta = program.setFile<BrsFile>('source/beta.bs', `
                    function beta()
                        print "beta"
                    end function
                `);
                //merge alpha into beta
                beta.ast.statements.push(alpha.ast.statements[0]);

                const result = await program.getTranspiledFileContents(beta.srcPath);
                expect(result.code).to.eql(undent`
                    function beta()
                        print "beta"
                    end function

                    function alpha()
                        print "alpha"
                    end function
                    '//# sourceMappingURL=./beta.brs.map
                `);

                //load the source map
                await SourceMapConsumer.with(result.map.toString(), null, (consumer) => {

                    //prin|t "beta"
                    doTest(1, 8, s`${rootDir}/source/beta.bs`, 2, 24);
                    //prin|t "alpha"
                    doTest(5, 8, s`${rootDir}/source/alpha.bs`, 2, 24);

                    function doTest(destLine: number, destChar: number, srcPath: string, sourceLine: number, sourceChar: number) {
                        let originalPosition = consumer.originalPositionFor({
                            //convert token 0-based line to source-map 1-based line for the lookup
                            line: destLine + 1,
                            column: destChar
                        });
                        expect({
                            start: Position.create(
                                //convert source-map 1-based line to token 0-based line
                                originalPosition.line! - 1,
                                originalPosition.column!
                            ),
                            source: originalPosition.source
                        }).to.eql({
                            start: Position.create(
                                //convert source-map 1-based line to token 0-based line
                                sourceLine,
                                sourceChar
                            ),
                            source: srcPath
                        });
                    }
                });
            });

        });

        /* eslint-disable no-template-curly-in-string */
        describe('location boundaries', () => {
            interface OriginalPosition {
                line: number;
                column: number;
                source: string;
            }

            /**
             * Transpile the file and look up the original position for each of the given generated positions.
             * NOTE: all lines (generated and original) are 1-based, all columns are 0-based (source-map convention)
             */
            async function getOriginalPositions(pkgPath: string, generatedPositions: Array<[line: number, column: number]>) {
                const result = await program.getTranspiledFileContents(s`${rootDir}/${pkgPath}`);
                const positions = await SourceMapConsumer.with(result.map.toString(), null, (consumer) => {
                    return generatedPositions.map(([line, column]) => {
                        const position = consumer.originalPositionFor({ line: line, column: column });
                        return {
                            line: position.line,
                            column: position.column,
                            source: position.source
                        } as OriginalPosition;
                    });
                });
                return {
                    code: result.code,
                    positions: positions
                };
            }

            it('maps tokens in a .bs file with CRLF, multi-line template strings, ternaries, emojis, and exitwhile', async () => {
                program.options.sourceMap = true;
                program.setFile('source/main.bs', [
                    'sub main(cond)',
                    '    msg = `line1',
                    'line2 ${cond}',
                    'end`',
                    '    print msg',
                    '    result = cond ? "yes" : "no"',
                    '    print "😀" : print result',
                    '    while true',
                    '        exitwhile',
                    '    end while',
                    'end sub'
                ].join('\r\n'));
                const srcPath = s`${rootDir}/source/main.bs`;

                const { code, positions } = await getOriginalPositions('source/main.bs', [
                    //sub
                    [1, 0],
                    //cond
                    [1, 9],
                    //msg
                    [2, 4],
                    //"line1"
                    [2, 11],
                    //first chr(13) (the \r in the template string)
                    [2, 21],
                    //first chr(10) (the \n in the template string)
                    [2, 31],
                    //"line2 "
                    [2, 41],
                    //cond (inside the template expression)
                    [2, 67],
                    //second chr(13)
                    [2, 75],
                    //second chr(10)
                    [2, 85],
                    //"end"
                    [2, 95],
                    //print (after the multi-line template string)
                    [3, 4],
                    //msg
                    [3, 10],
                    //if (generated from the ternary)
                    [4, 4],
                    //cond
                    [4, 7],
                    //then (generated from the ternary)
                    [4, 12],
                    //result
                    [5, 8],
                    //=
                    [5, 15],
                    //"yes"
                    [5, 17],
                    //else (generated from the ternary)
                    [6, 4],
                    //result
                    [7, 8],
                    //"no"
                    [7, 17],
                    //end if (generated from the ternary)
                    [8, 4],
                    //print
                    [9, 4],
                    //"😀"
                    [9, 10],
                    //print (after the emoji)
                    [10, 4],
                    //result (after the emoji)
                    [10, 10],
                    //while
                    [11, 4],
                    //exit (first half of exitwhile)
                    [12, 8],
                    //while (second half of exitwhile)
                    [12, 12],
                    //end while
                    [13, 4],
                    //end sub
                    [14, 0]
                ]);

                expect(code).to.eql([
                    'sub main(cond)',
                    '    msg = ("line1" + chr(13) + chr(10) + "line2 " + bslib_toString(cond) + chr(13) + chr(10) + "end")',
                    '    print msg',
                    '    if cond then',
                    '        result = "yes"',
                    '    else',
                    '        result = "no"',
                    '    end if',
                    '    print "😀"',
                    '    print result',
                    '    while true',
                    '        exitwhile',
                    '    end while',
                    'end sub',
                    `'//# sourceMappingURL=./main.brs.map`
                ].join('\n'));

                expect(positions).to.eql([
                    { line: 1, column: 0, source: srcPath },
                    { line: 1, column: 9, source: srcPath },
                    { line: 2, column: 4, source: srcPath },
                    { line: 2, column: 11, source: srcPath },
                    { line: 2, column: 16, source: srcPath },
                    { line: 2, column: 17, source: srcPath },
                    { line: 3, column: 0, source: srcPath },
                    { line: 3, column: 8, source: srcPath },
                    { line: 3, column: 13, source: srcPath },
                    { line: 3, column: 14, source: srcPath },
                    { line: 4, column: 0, source: srcPath },
                    { line: 5, column: 4, source: srcPath },
                    { line: 5, column: 10, source: srcPath },
                    //if, cond, then
                    { line: 6, column: 18, source: srcPath },
                    { line: 6, column: 13, source: srcPath },
                    { line: 6, column: 18, source: srcPath },
                    //result = "yes"
                    { line: 6, column: 4, source: srcPath },
                    { line: 6, column: 11, source: srcPath },
                    { line: 6, column: 20, source: srcPath },
                    //else
                    { line: 6, column: 18, source: srcPath },
                    //result = "no"
                    { line: 6, column: 4, source: srcPath },
                    { line: 6, column: 28, source: srcPath },
                    //end if
                    { line: 6, column: 18, source: srcPath },
                    //print "😀"
                    { line: 7, column: 4, source: srcPath },
                    { line: 7, column: 10, source: srcPath },
                    //print result
                    { line: 7, column: 17, source: srcPath },
                    { line: 7, column: 23, source: srcPath },
                    //while
                    { line: 8, column: 4, source: srcPath },
                    //exitwhile
                    { line: 9, column: 8, source: srcPath },
                    { line: 9, column: 12, source: srcPath },
                    //end while
                    { line: 10, column: 4, source: srcPath },
                    //end sub
                    { line: 11, column: 0, source: srcPath }
                ]);
            });

            it('maps tokens in a .brs file mixing LF and CRLF with an emoji', async () => {
                program.options.sourceMap = true;
                program.options.allowBrighterScriptInBrightScript = true;
                program.setFile('source/main.brs',
                    'sub main()\r\n' +
                    '    a = 1\n' +
                    '    print a\r\n' +
                    '    b = "😀" : print b\n' +
                    '    while true\r\n' +
                    '        exitwhile\r\n' +
                    '    end while\n' +
                    'end sub'
                );
                const srcPath = s`${rootDir}/source/main.brs`;

                const { code, positions } = await getOriginalPositions('source/main.brs', [
                    //a
                    [2, 4],
                    //1
                    [2, 8],
                    //a
                    [3, 10],
                    //b
                    [4, 4],
                    //"😀"
                    [4, 8],
                    //print (after the emoji)
                    [5, 4],
                    //b (after the emoji)
                    [5, 10],
                    //while
                    [6, 4],
                    //exit (first half of exitwhile)
                    [7, 8],
                    //while (second half of exitwhile)
                    [7, 12],
                    //end while
                    [8, 4],
                    //end sub (last token in the file, no trailing newline)
                    [9, 0]
                ]);

                expect(code).to.eql([
                    'sub main()',
                    '    a = 1',
                    '    print a',
                    '    b = "😀"',
                    '    print b',
                    '    while true',
                    '        exitwhile',
                    '    end while',
                    'end sub',
                    `'//# sourceMappingURL=./main.brs.map`
                ].join('\n'));

                expect(positions).to.eql([
                    { line: 2, column: 4, source: srcPath },
                    { line: 2, column: 8, source: srcPath },
                    { line: 3, column: 10, source: srcPath },
                    { line: 4, column: 4, source: srcPath },
                    { line: 4, column: 8, source: srcPath },
                    { line: 4, column: 15, source: srcPath },
                    { line: 4, column: 21, source: srcPath },
                    { line: 5, column: 4, source: srcPath },
                    { line: 6, column: 8, source: srcPath },
                    { line: 6, column: 12, source: srcPath },
                    { line: 7, column: 4, source: srcPath },
                    { line: 8, column: 0, source: srcPath }
                ]);
            });

            it('maps lines in an untranspiled .brs file mixing LF and CRLF', async () => {
                program.options.sourceMap = true;
                program.setFile('source/main.brs',
                    'sub main()\r\n' +
                    '    a = 1\n' +
                    '    print a\r\n' +
                    '    b = "😀" : print b\n' +
                    'end sub'
                );
                const srcPath = s`${rootDir}/source/main.brs`;

                const { positions } = await getOriginalPositions('source/main.brs', [
                    [1, 0],
                    [2, 0],
                    [3, 0],
                    [4, 0],
                    [5, 0]
                ]);

                expect(positions).to.eql([
                    { line: 1, column: 0, source: srcPath },
                    { line: 2, column: 0, source: srcPath },
                    { line: 3, column: 0, source: srcPath },
                    { line: 4, column: 0, source: srcPath },
                    { line: 5, column: 0, source: srcPath }
                ]);
            });

            it('maps tokens to the correct source file when transpiling multiple files', async () => {
                program.options.sourceMap = true;
                program.setFile('source/alpha.bs', 'sub alpha()\r\n    print `a\r\nb`: print "alpha"\r\nend sub');
                program.setFile('source/beta.bs', 'sub beta()\n    print "😀": print "beta"\nend sub');

                const alpha = await getOriginalPositions('source/alpha.bs', [
                    //print "alpha"
                    [3, 4],
                    [3, 10]
                ]);
                expect(alpha.positions).to.eql([
                    { line: 3, column: 4, source: s`${rootDir}/source/alpha.bs` },
                    { line: 3, column: 10, source: s`${rootDir}/source/alpha.bs` }
                ]);

                const beta = await getOriginalPositions('source/beta.bs', [
                    //print "beta"
                    [3, 4],
                    [3, 10]
                ]);
                expect(beta.positions).to.eql([
                    { line: 2, column: 16, source: s`${rootDir}/source/beta.bs` },
                    { line: 2, column: 22, source: s`${rootDir}/source/beta.bs` }
                ]);
            });
        });
        /* eslint-enable no-template-curly-in-string */

        it('handles empty if block', async () => {
            await testTranspile(`
                sub main()
                    if true then
                    end if
                    if true then
                    else
                        print "else"
                    end if
                    if true then
                    else if true then
                        print "else"
                    end if
                    if true then
                    else if true then
                        print "elseif"
                    else
                        print "else"
                    end if
                end sub
            `);
        });

        it('handles empty elseif block', async () => {
            await testTranspile(`
                sub main()
                    if true then
                        print "if"
                    else if true then
                    end if
                    if true then
                        print "if"
                    else if true then
                    else if true then
                    end if
                end sub
            `);
        });

        it('handles empty else block', async () => {
            await testTranspile(`
                sub main()
                    if true then
                        print "if"
                    else
                    end if
                    if true then
                        print "if"
                    else if true then
                        print "elseif"
                    else
                    end if
                end sub
            `);
        });

        it('handles else block with a leading comment', async () => {
            await testTranspile(`
                sub main()
                    if true then
                        print "if"
                    else
                        ' leading comment
                        print "else"
                    end if
                end sub
            `);
        });

        it('works for function parameters', async () => {
            await testTranspile(`
                function DoSomething(name, age as integer, text as string)
                end function
            `, `
                function DoSomething(name, age as integer, text as string)
                end function
            `);
        });

        it('adds newlines between top-level statements', async () => {
            await testTranspile(`
                function a()
                end function

                function b()
                end function
            `);
        });

        it('properly indents nested AA literals', async () => {
            await testTranspile(`
                sub doSomething()
                    grandparent = {
                        parent: {
                            child: {
                                grandchild: {
                                    name: "baby"
                                }
                            }
                        }
                    }
                end sub
            `);
        });

        it('does not add comma after final object property even when comments are present', async () => {
            await testTranspile(`
                sub doSomething()
                    person = {
                        age: 12 'comment
                        name: "child"
                    }
                    person = {
                        age: 12 'comment
                        name: "child" 'comment
                    }
                    person = {
                        age: 12 'comment
                        name: "child"
                        'comment
                    }
                    person = {
                        age: 12 'comment
                        name: "child" 'comment
                        'comment
                    }
                end sub
            `);
        });

        it('keeps spaces in between comments when a statement ends in a comment ', async () => {
            await testTranspile(`
                sub foo()
                end sub 'comment

                'a function that does something
                sub foo2()
                end sub
            `);
        });


        it('keeps comment in correct place in empty function', async () => {
            await testTranspile(`
                sub noop1()
                end sub

                sub noop2() 'comment in empty function
                end sub
            `);
        });

        it('works for a complex function with comments all over the place', async () => {
            await testTranspile(`
                'import some library
                library "v30/bslCore.brs" 'comment

                'a function that does something
                function doSomething(age as integer, name = "bob") 'comment
                    person = { 'comment
                        name: "parent" 'comment
                        "age": 12
                        'comment as whole line
                        child: { 'comment
                            name: "child" 'comment
                        }
                    }
                    person.name = "john" 'comment
                    person.child.name = "baby" 'comment
                    person["name"] = person.child["name"] 'comment
                    age = 12 + 2 'comment
                    name = "tim" 'comment
                    age = 12 'comment
                    while true 'comment
                        age = age + 1 'comment
                        exit while 'comment
                    end while 'comment
                    while age < 12 or age < 15 'comment
                        age++ 'comment
                        exit while 'comment
                    end while 'comment
                    if true or 1 = 1 or name = "tim" then 'comment
                        print false 'comment
                    else if false or "cat" = "dog" or true then 'comment
                        print "true" 'comment
                    else 'comment
                        print "else" 'comment
                    end if 'comment
                    someBool = (true or false) or ((true) or (false)) 'comment
                    mylabel: 'comment
                    goto mylabel 'comment
                    age++ 'comment
                    age-- 'comment
                    end 'comment
                    stop 'comment
                    indexes = [ 'comment
                        'comment on its own line
                        1 'comment
                        2 'comment
                        3 'comment
                    ] 'comment
                    firstIndex = indexes[0] 'comment
                    for each idx in indexes 'comment
                        indexes[idx] = idx + 1 'comment
                    end for 'comment
                    if not true then 'comment
                        print "false" 'comment
                    end if 'comment 'comment
                    for i = 0 to 10 step 1 'comment
                        name = "bob" 'comment
                        age = 12 'comment
                        exit for 'comment
                    end for 'comment
                    callback = function(name, age as integer, cb as Function) as integer 'comment
                        returnValue = 12 'comment
                        return returnValue 'comment
                    end function 'comment
                    print "a"; "b"; 3 'comment
                    a(1, 2, 3) 'comment
                    person.functionCall(1, 2, 3) 'comment
                    if true then 'comment
                        level = 1 'comment
                        if false then 'comment
                            level = 2 'comment
                            if true or false then 'comment
                                level = 3 'comment
                                if false and true then 'comment
                                    level = 4 'comment
                                end if 'comment
                            end if 'comment
                        end if 'comment
                    end if 'comment
                end function

                function a(p1, p2, p3) 'comment
                end function 'comment
            `);
        });

        it('simple mapped files include a reference to the source map', () => {
            let file = program.setFile<BrsFile>('source/logger.brs', trim`
                sub logInfo()
                end sub
            `);
            file['needsTranspiled'] = false;
            const { code } = file.transpile();
            expect(code.endsWith(`'//# sourceMappingURL=./logger.brs.map`)).to.be.true;
        });

        it('AST generated files include a reference to the source map', () => {
            let file = program.setFile<BrsFile>('source/logger.brs', trim`
                sub logInfo()
                end sub
            `);
            file['needsTranspiled'] = true;
            const { code } = file.transpile();
            expect(code.endsWith(`'//# sourceMappingURL=./logger.brs.map`)).to.be.true;
        });

        it('replaces custom types in parameter types and return types', async () => {
            program.setFile('source/SomeKlass.bs', `
                class SomeKlass
                end class
            `);
            await testTranspile(`
                function foo() as SomeKlass
                    return new SomeKlass()
                end function

                sub bar(obj as SomeKlass)
                end sub
            `, `
                function foo() as dynamic
                    return SomeKlass()
                end function

                sub bar(obj as dynamic)
                end sub
            `);
        });

        it('allows typecasts wrapped in parens', async () => {
            program.setFile('source/SomeKlass.bs', `
                class SomeKlass
                end class
            `);
            await testTranspile(`
                sub foo(obj as SomeKlass)
                    (obj as roAssociativeArray).append({key:"value"})
                    print 3 + (obj as roAssociativeArray).count()
                end sub
            `, `
                sub foo(obj as dynamic)
                    obj.append({
                        key: "value"
                    })
                    print 3 + obj.count()
                end sub
            `);
        });

        it('allows multiple typecasts wrapped in parens', async () => {
            program.setFile('source/SomeKlass.bs', `
                class SomeKlass
                    function value()
                        return 0.123
                    end function
                end class
            `);
            await testTranspile(`
                sub foo(obj)
                    print val( sin( (0.707 + (obj as SomeKlass).value()) as float ).toStr() as string)
                end sub
            `, `
                sub foo(obj)
                    print val(sin((0.707 + obj.value())).toStr())
                end sub
            `);
        });

        it('allows a string of typecasts wrapped in parens', async () => {
            program.setFile('source/SomeKlass.bs', `
                class SomeKlass
                    function data()
                        return {key: "value"}
                    end function
                end class

                interface SomeIFace
                    key
                end interface
            `);
            await testTranspile(`
                sub foo(obj)
                    print (((obj as SomeKlass).data() as SomeIFace).key as string).len() as integer
                end sub
            `, `
                sub foo(obj)
                    print obj.data().key.len()
                end sub
            `);
        });

        describe('alias', () => {
            it('comments out the alias statement', async () => {
                await testTranspile(`
                    alias l = lcase
                `, `
                    'alias l = lcase
                `);
            });

            it('replaces aliased consts', async () => {
                program.setFile('source/types.bs', `
                    const MyConst = 3.14
                `);
                await testTranspile(`
                    import "pkg:/source/types.bs"
                    alias myc = MyConst

                    namespace alpha
                        const MyConst = 100
                        sub someFunc()
                            print myc
                        end sub
                    end namespace
                `, `
                    'import "pkg:/source/types.bs"
                    'alias myc = MyConst


                    sub alpha_someFunc()
                        print 3.14
                    end sub
                `);
            });

            it('replaces aliased function names', async () => {
                program.setFile('source/types.bs', `
                    sub someFunc()
                    end sub
                `);
                await testTranspile(`
                    import "pkg:/source/types.bs"
                    alias sf = someFunc

                    namespace alpha
                        sub someFunc()
                            sf()
                        end sub
                    end namespace
                `, `
                    'import "pkg:/source/types.bs"
                    'alias sf = someFunc
                    sub alpha_someFunc()
                        someFunc()
                    end sub
                `);
            });

            it('replaces aliased consts', async () => {
                program.setFile('source/types.bs', `
                    const PI = 3.14
                `);
                await testTranspile(`
                    import "pkg:/source/types.bs"
                    alias p = PI

                    namespace alpha
                        function pi() as string
                            return "apple"
                        end function

                        sub printPi()
                            print p
                        end sub
                    end namespace
                `, `
                    'import "pkg:/source/types.bs"
                    'alias p = PI
                    function alpha_pi() as string
                        return "apple"
                    end function

                    sub alpha_printPi()
                        print 3.14
                    end sub
                `);
            });

            it('replaces aliased enums', async () => {
                program.setFile('source/types.bs', `
                    enum Direction
                        north = "North"
                        south = "South"
                    end enum
                `);
                await testTranspile(`
                    import "pkg:/source/types.bs"
                    alias dir = Direction
                    alias dirN = Direction.north

                    namespace alpha
                        function Direction() as string
                            return "apple"
                        end function

                        sub printDir()
                            print dir.north
                            print dirN
                        end sub
                    end namespace
                `, `
                    'import "pkg:/source/types.bs"
                    'alias dir = Direction
                    'alias dirN = Direction.north
                    function alpha_Direction() as string
                        return "apple"
                    end function

                    sub alpha_printDir()
                        print "North"
                        print "North"
                    end sub
                `);
            });

            it('can deep alias a namespaced thing', async () => {
                program.setFile('source/types.bs', `
                    namespace alpha.beta.charlie
                        sub foo(text as string)
                            print text
                        end sub

                        const pi = 3.14
                    end namespace
                `);
                await testTranspile(`
                    import "pkg:/source/types.bs"
                    alias abcfoo = alpha.beta.charlie.foo
                    alias abcpi = alpha.beta.charlie.pi

                    namespace SomeNamespace
                        sub foo()
                            abcfoo(abcpi.toStr())
                        end sub
                    end namespace
                `, `
                    'import "pkg:/source/types.bs"
                    'alias abcfoo = alpha_beta_charlie_foo
                    'alias abcpi = alpha_beta_charlie_pi
                    sub SomeNamespace_foo()
                        alpha_beta_charlie_foo(3.14.toStr())
                    end sub
                `);
            });

            it('can alias a namespace', async () => {
                await testTranspile(`
                    alias get2 = get

                    namespace http
                        'Do an HTTP request
                        sub get()
                            print get2.aa()
                            print get2.aa().name
                            print get2.ABC
                            print get2.beta.DEF
                            print get2.beta.AnimalSounds.dog
                            print get2.MY_AA.id
                        end sub
                    end namespace

                    namespace get
                        function aa()
                            return {name: "John doe"}
                        end function

                        const ABC = "ABC"

                        const MY_AA = {id: 0}

                        namespace beta
                            const DEF = "DEF"
                            enum AnimalSounds
                                dog = "bark"
                                cat = "meow"
                            end enum
                        end namespace
                    end namespace
                `, `
                    'alias get2 = get
                    'Do an HTTP request
                    sub http_get()
                        print get_aa()
                        print get_aa().name
                        print "ABC"
                        print "DEF"
                        print "bark"
                        print ({
                            id: 0
                        }).id
                    end sub
                    function get_aa()
                        return {
                            name: "John doe"
                        }
                    end function
                `);
            });

            it('can alias a class', async () => {
                program.setFile('source/types.bs', `
                    class Person
                    end class
                `);
                await testTranspile(`
                    import "types.bs"
                    alias Person2 = Person
                    sub test()
                        dude = new Person2()
                    end sub
                `, `
                    'import "types.bs"
                    'alias Person2 = Person

                    sub test()
                        dude = Person()
                    end sub
                `);
            });

        });

        it('allows comments after alias/typecast/import statements', async () => {
            program.setFile('source/types.bs', `
                class Person
                end class

                interface MyComponent
                    name as string
                end interface
            `);
            await testTranspile(`
                typecast m as MyComponent ' typecast comment
                import "types.bs" ' import comment
                alias Person2 = Person ' alias comment

                sub test()
                    dude = new Person2()
                    print m.name
                end sub
            `, `
                'typecast m as MyComponent ' typecast comment
                'import "types.bs" ' import comment
                'alias Person2 = Person ' alias comment

                sub test()
                    dude = Person()
                    print m.name
                end sub
            `);
        });

        it('allows comments on same line as alias before namespace', async () => {
            program.setFile('source/types.bs', `
                class Person
                end class
            `);
            await testTranspile(`
                import "types.bs" ' import comment
                alias Person2 = Person ' alias comment

                namespace alpha
                    sub foo()
                    end sub
                end namespace
            `, `
                'import "types.bs" ' import comment
                'alias Person2 = Person ' alias comment

                sub alpha_foo()
                end sub
            `);
        });

        it('adds comments before eventually empty nodes', async () => {
            await testTranspile(`
                ' comment before enum
                enum Direction
                    north
                    south
                end enum

                ' comment before const
                const myconst = 1234

                ' comment before interface
                interface ABC
                    id as integer
                    function func() as string
                end interface

                ' comment before empty namespace
                namespace alpha
                end namespace
            `, `
                ' comment before enum

                ' comment before const

                ' comment before interface

                ' comment before empty namespace
            `);
        });

        describe('augmented assignments', () => {
            it('transpiles directly', async () => {
                await testTranspile(`
                    sub testAugmentedAssigns()
                        num = 7
                        num++
                        num += 2
                        num -= 2
                        num >>= 8
                    end sub
                `);
            });

            it('transpiles directly when LHS is a dotted get or indexed get', async () => {
                await testTranspile(`
                    sub testAugmentedAssigns(x)
                        x[0]++
                        x[0] += 2
                        x.prop += "hello"
                    end sub
                `);
            });
        });

        describe('leading and end trivia', () => {
            it('transpiles leading/end trivia', async () => {
                await testTranspile(`
                    'comment before function
                    sub test(x) 'comment end of line
                        'comment at start of function
                        print x 'comment at end of line
                        'comment at end of function
                    end sub
                    'comment after function
                `);
            });

            it('allows editing leading trivia', async () => {
                const mainFile = program.setFile<BrsFile>('source/amain.bs', `
                    sub test(x)
                        print x
                    end sub
                `);
                program.validate();
                const funcStmt = mainFile.ast.statements[0] as FunctionStatement;
                funcStmt.leadingTrivia.push(bscFactory.ast.brs.createToken(TokenKind.Comment, `'comment before function`), bscFactory.ast.brs.createToken(TokenKind.Newline));
                funcStmt.func.body.statements[0].leadingTrivia.unshift(bscFactory.ast.brs.createToken(TokenKind.Comment, `'comment after func declaration`));

                funcStmt.func.body.statements[0].leadingTrivia.push(
                    bscFactory.ast.brs.createToken(TokenKind.Comment, `'comment at start of function`),
                    bscFactory.ast.brs.createToken(TokenKind.Newline)
                );

                funcStmt.func.endTrivia.push(
                    bscFactory.ast.brs.createToken(TokenKind.Comment, `'comment at end of function`),
                    bscFactory.ast.brs.createToken(TokenKind.Newline)
                );

                mainFile.parser.eofToken.leadingTrivia.push(bscFactory.ast.brs.createToken(TokenKind.Comment, `'comment at end of file`));


                await testTranspile(mainFile, `
                    'comment before function
                    sub test(x)
                        'comment after func declaration
                        'comment at start of function
                        print x
                        'comment at end of function
                    end sub
                    'comment at end of file
                `);
            });
        });

        describe('enums', () => {

            it('handles shadowed enum names', async () => {
                await testTranspile(`
                    sub foo()
                        event = {}
                        event.event.append({})
                    end sub

                    enum event
                    end enum
                    `, `
                    sub foo()
                        event = {}
                        event.event.append({})
                    end sub
                `);
            });

            it('does not inline an enum member when the first part of the expression is shadowed', async () => {
                await testTranspile(`
                    sub shadowed()
                        direction = { up: "north" }
                        print direction.up
                    end sub

                    sub notShadowed()
                        print direction.up
                    end sub

                    enum Direction
                        up = "up"
                    end enum
                    `, `
                    sub shadowed()
                        direction = {
                            up: "north"
                        }
                        print direction.up
                    end sub

                    sub notShadowed()
                        print "up"
                    end sub
                `);
            });

            it('handles shadowed enum names in namespace', async () => {
                await testTranspile(`
                    namespace alpha
                        sub foo()
                            event = {}
                            event.event.append({})
                        end sub

                        enum event
                        end enum
                    end namespace
                    `, `
                    sub alpha_foo()
                        event = {}
                        event.event.append({})
                    end sub
                `);
            });

            it('handles shadowed enum names in previous namespace', async () => {
                await testTranspile(`
                    namespace alpha
                        namespace beta
                            sub foo()
                                event = {}
                                event.event.append({})
                                print 1
                            end sub
                        end namespace

                        enum event
                        end enum
                    end namespace
                    `, `
                    sub alpha_beta_foo()
                        event = {}
                        event.event.append({})
                        print 1
                    end sub
                `);
            });
        });

        describe('inline interfaces', () => {
            it('transpiles to "dynamic"', async () => {
                await testTranspile(`
                    function foo(input as {name as string}) as {id as string}
                        output as {id as string} = {id: input.name}
                        return output
                    end function
                    `, `
                    function foo(input as dynamic) as dynamic
                        output = {
                            id: input.name
                        }
                        return output
                    end function
                `);
            });

            it('handles this complicated typecast with intersection and inline interfaces', async () => {
                const file = program.setFile<BrsFile>('source/main.bs', `
                    sub someFunc()
                        typecast m as { top as roSGNode, optional subscreen as SomeInterface, mainGroup as roSGNodeCustomComponent, config as roAssociativeArray } and SomeOtherInterface
                        print m.top.title
                    end sub
                `);

                await testTranspile(file, `
                    sub someFunc()
                        'typecast m as { top as roSGNode, optional subscreen as SomeInterface, mainGroup as roSGNodeCustomComponent, config as roAssociativeArray } and SomeOtherInterface
                        print m.top.title
                    end sub
                `, undefined, undefined, false);
            });

            it('handles typecasts to other complex types', async () => {
                const file = program.setFile<BrsFile>('source/main.bs', `
                    sub arrays()
                        typecast m as SomeInterface[][]
                        print m
                    end sub

                    sub unions()
                        typecast m as (SomeInterface or SomeOtherInterface) and { name as string }
                        print m
                    end sub

                    sub functions()
                        typecast m as function(a as integer, b as SomeInterface) as string
                        print m
                    end sub
                `);

                await testTranspile(file, `
                    sub arrays()
                        'typecast m as SomeInterface[][]
                        print m
                    end sub

                    sub unions()
                        'typecast m as (SomeInterface or SomeOtherInterface) and { name as string }
                        print m
                    end sub

                    sub functions()
                        'typecast m as function(a as integer, b as SomeInterface) as string
                        print m
                    end sub
                `, undefined, undefined, false);
            });
        });
    });

    describe('union types', () => {

        it('use dynamic for union of unlike primitives', async () => {
            await testTranspile(`
                function test1() as string or integer
                    return "hello"
                end function

                function test2() as double or float
                    return 1.23
                end function

                function test3() as integer or longinteger
                    return 5
                end function

                function test4() as integer or integer or integer
                    return 5
                end function
            `, `
                function test1() as dynamic
                    return "hello"
                end function

                function test2() as dynamic
                    return 1.23
                end function

                function test3() as dynamic
                    return 5
                end function

                function test4() as integer
                    return 5
                end function
            `);
        });

        it('use object for union of object', async () => {
            await testTranspile(`
                function test1() as object
                    return 1
                end function

                function test2() as object or object
                    return 1
                end function

                function test3() as object or object or object
                    return 1
                end function
                `, `
                function test1() as object
                    return 1
                end function

                function test2() as object
                    return 1
                end function

                function test3() as object
                    return 1
                end function
            `);
        });
    });

    describe('callfunc operator', () => {
        describe('transpile', () => {
            it('does not produce diagnostics on plain roSGNode', () => {
                program.setFile('source/main.bs', `
                    sub test()
                        someNode = createObject("roSGNode", "Node")
                        someNode@.someFunction({test: "value"})
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('transpiles optional chaining on callfunc', async () => {
                await testTranspile(`
                    sub main(focusedRow, m)
                        a = focusedRow?@.getProgram(m.focusedTime)
                        b = focusedRow@.getProgram?(m.focusedTime)
                        c = focusedRow?@.getProgram?(m.focusedTime)
                        d = m.a?.b?@.getProgram()
                    end sub
                `, `
                    sub main(focusedRow, m)
                        a = focusedRow?.callfunc("getProgram", m.focusedTime)
                        b = focusedRow.callfunc?("getProgram", m.focusedTime)
                        c = focusedRow?.callfunc?("getProgram", m.focusedTime)
                        d = m.a?.b?.callfunc("getProgram")
                    end sub
                `);
            });

            it('flags optional callfunc on the left side of an assignment', () => {
                program.setFile('source/main.bs', `
                    sub main(node)
                        node?@.getChild().title = "x"
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.noOptionalChainingInLeftHandSideOfAssignment()
                ]);
            });

            it('sets invalid on empty callfunc with legacyCallfuncHandling=true', async () => {
                program.options.legacyCallfuncHandling = true;
                await testTranspile(`
                    sub main(node)
                        node@.doSomething()
                        m.top.node@.doSomething()
                        m.top.node@.doSomething(1)
                    end sub
                `, `
                    sub main(node)
                        node.callfunc("doSomething", invalid)
                        m.top.node.callfunc("doSomething", invalid)
                        m.top.node.callfunc("doSomething", 1)
                    end sub
                `);
            });

            it('empty callfunc allowed by default', async () => {
                await testTranspile(`
                    sub main(node)
                        node@.doSomething()
                        m.top.node@.doSomething()
                        m.top.node@.doSomething(1)
                    end sub
                `, `
                    sub main(node)
                        node.callfunc("doSomething")
                        m.top.node.callfunc("doSomething")
                        m.top.node.callfunc("doSomething", 1)
                    end sub
                `);
            });

            it('includes original arguments', async () => {
                await testTranspile(`
                    sub main(node)
                        node@.doSomething(1, true, m.top.someVal)
                    end sub
                `, `
                    sub main(node)
                        node.callfunc("doSomething", 1, true, m.top.someVal)
                    end sub
                `);
            });
        });
    });

    describe('transform callback', () => {
        function parseFileWithCallback(ext: string, onParsed: () => void) {
            const rootDir = process.cwd();
            const program = new Program({
                rootDir: rootDir
            });
            program.plugins.add({
                name: 'transform callback',
                afterProvideFile: onParsed
            });
            file = program.setFile(`source/file${ext}`, `
                sub Sum()
                    print "hello world"
                end sub
            `);
            expect(file.extension).to.equal(ext);
            return file;
        }

        it('called for BRS file', () => {
            const onParsed = sinon.spy();
            parseFileWithCallback('.brs', onParsed);
            expect(onParsed.callCount).to.equal(1);
        });

        it('called for BR file', () => {
            const onParsed = sinon.spy();
            parseFileWithCallback('.bs', onParsed);
            expect(onParsed.callCount).to.equal(1);
        });
    });

    describe('typedefKey', () => {
        it('works for .brs files', () => {
            expect(
                s((program.setFile<BrsFile>('source/main.brs', '')).typedefKey)
            ).to.equal(
                s`${rootDir.toLowerCase()}/source/main.d.bs`
            );
        });
        it('returns undefined for files that should not have a typedef', () => {
            expect((program.setFile<BrsFile>('source/main.bs', '')).typedefKey).to.be.undefined;

            expect((program.setFile<BrsFile>('source/main.d.bs', '')).typedefKey).to.be.undefined;

            const xmlFile = program.setFile<BrsFile>('components/comp.xml', '');
            expect(xmlFile.typedefKey).to.be.undefined;
        });
    });

    describe('type definitions', () => {
        it('only exposes defined functions even if source has more', () => {
            //parse the .brs file first so it doesn't know about the typedef
            program.setFile<BrsFile>('source/main.brs', `
                sub main()
                end sub
                sub speak()
                end sub
            `);

            program.setFile('source/main.d.bs', `
                sub main()
                end sub
            `);

            const sourceScope = program.getScopeByName('source');
            const functionNames = sourceScope.getAllCallables().map(x => x.callable.name);
            expect(functionNames).to.include('main');
            expect(functionNames).not.to.include('speak');
        });

        it('reacts to typedef file changes', () => {
            let file = program.setFile<BrsFile>('source/main.brs', `
                sub main()
                end sub
                sub speak()
                end sub
            `);
            expect(file.hasTypedef).to.be.false;
            expect(file.typedefFile).not.to.exist;

            program.setFile('source/main.d.bs', `
                sub main()
                end sub
            `);
            expect(file.hasTypedef).to.be.true;
            expect(file.typedefFile).to.exist;

            //add replace file, does it still find the typedef
            file = program.setFile<BrsFile>('source/main.brs', `
                sub main()
                end sub
                sub speak()
                end sub
            `);
            expect(file.hasTypedef).to.be.true;
            expect(file.typedefFile).to.exist;

            program.removeFile(s`${rootDir}/source/main.d.bs`);

            expect(file.hasTypedef).to.be.false;
            expect(file.typedefFile).not.to.exist;
        });
    });

    describe('typedef', () => {
        it('includes enum and interface types', async () => {
            await testGetTypedef(`
                interface Foo
                    field as string
                end interface

                enum Bar
                    value
                end enum

                function baz(parameter as Foo) as Bar
                    return Bar.value
                end function
            `, `
                interface Foo
                    field as string
                end interface

                enum Bar
                    value
                end enum
                function baz(parameter as Foo) as Bar
                end function
            `);
        });

        it('sets typedef path properly', () => {
            expect((program.setFile<BrsFile>('source/main1.brs', '')).typedefKey).to.equal(s`${rootDir}/source/main1.d.bs`.toLowerCase());
            expect((program.setFile<BrsFile>('source/main2.d.bs', '')).typedefKey).to.equal(undefined);
            expect((program.setFile<BrsFile>('source/main3.bs', '')).typedefKey).to.equal(undefined);
            //works for dest with `.brs` extension
            expect((program.setFile<BrsFile>({ src: 'source/main4.bs', dest: 'source/main4.brs' }, '')).typedefKey).to.equal(undefined);
        });

        it('does not link when missing from program', () => {
            const file = program.setFile<BrsFile>('source/main.brs', ``);
            expect(file.typedefFile).not.to.exist;
        });

        it('links typedef when added BEFORE .brs file', () => {
            const typedef = program.setFile<BrsFile>('source/main.d.bs', ``);
            const file = program.setFile<BrsFile>('source/main.brs', ``);
            expect(file.typedefFile).to.equal(typedef);
        });

        it('links typedef when added AFTER .brs file', () => {
            const file = program.setFile<BrsFile>('source/main.brs', ``);
            const typedef = program.setFile<BrsFile>('source/main.d.bs', ``);
            expect(file.typedefFile).to.eql(typedef);
        });

        it('removes typedef link when typedef is removed', () => {
            const typedef = program.setFile<BrsFile>('source/main.d.bs', ``);
            const file = program.setFile<BrsFile>('source/main.brs', ``);
            program.removeFile(typedef.srcPath);
            expect(file.typedefFile).to.be.undefined;
        });
    });

    describe('getTypedef', () => {
        function testTypedef(original: string, expected: string, mode: ParseMode = ParseMode.BrighterScript) {
            const ext = mode === ParseMode.BrighterScript ? 'bs' : 'brs';
            let file = program.setFile<BrsFile>(`source/main.${ext}`, original);
            program.validate();
            expectZeroDiagnostics(program);
            expect(file.getTypedef().trimEnd()).to.eql(expected);
        }

        it('does not register an inline index signature key name as a local of the enclosing function', () => {
            const file = program.setFile<BrsFile>('source/main.bs', `
                sub test(data as { [key as string] as integer })
                    print data
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
            const functionExpression = file.ast.findChild<FunctionExpression>(isFunctionExpression);
            const symbolTable = functionExpression.body.getSymbolTable();
            expect(symbolTable.hasSymbol('key', SymbolTypeFlag.runtime)).to.be.false;
            expect(symbolTable.hasSymbol('data', SymbolTypeFlag.runtime)).to.be.true;
        });

        it('includes index signatures in interfaces', () => {
            testTypedef(`
                interface MovieList
                    [movieId as string] as string or boolean
                    title as string
                end interface
            `, trim`
                interface MovieList
                    [movieId as string] as string or boolean
                    title as string
                end interface
            `);
        });

        it('includes namespace on extend class names', () => {
            testTypedef(`
                namespace AnimalKingdom
                    class Bird
                    end class
                    class Duck extends Bird
                    end class
                end namespace
            `, trim`
                namespace AnimalKingdom
                    class Bird
                        sub new()
                        end sub
                    end class
                    class Duck extends AnimalKingdom.Bird
                        sub new()
                        end sub
                    end class
                end namespace
            `);
        });

        it('uses namespace-qualified type names for function params/returns referencing a same-namespace class', () => {
            testTypedef(`
                namespace Shapes
                    class Circle
                    end class
                    sub defineCircle(newCircle as Circle)
                    end sub
                    function getCircle() as Circle
                    end function
                end namespace
            `, trim`
                namespace Shapes
                    class Circle
                        sub new()
                        end sub
                    end class
                    sub defineCircle(newCircle as Shapes.Circle)
                    end sub
                    function getCircle() as Shapes.Circle
                    end function
                end namespace
            `);
        });

        it('uses namespace-qualified type names for function params/returns referencing a fully-qualified class', () => {
            testTypedef(`
                namespace Shapes
                    class Circle
                    end class
                    sub defineCircle(newCircle as Shapes.Circle)
                    end sub
                    function getCircle() as Shapes.Circle
                    end function
                end namespace
            `, trim`
                namespace Shapes
                    class Circle
                        sub new()
                        end sub
                    end class
                    sub defineCircle(newCircle as Shapes.Circle)
                    end sub
                    function getCircle() as Shapes.Circle
                    end function
                end namespace
            `);
        });

        it('includes type alias statements', () => {
            testTypedef(`
                type fooFunc = function(a as string, b as integer) as boolean
                function doFunc(f as fooFunc) as boolean
                end function
            `, trim`
                type fooFunc = function (a as string, b as integer) as boolean
                function doFunc(f as fooFunc) as boolean
                end function
            `);
        });

        it('includes namespaced type alias statements', () => {
            testTypedef(`
                namespace Shapes
                    type fooFunc = function() as integer
                    function doFunc(f as fooFunc) as integer
                    end function
                end namespace
            `, trim`
                namespace Shapes
                    type fooFunc = function () as integer
                    function doFunc(f as fooFunc) as integer
                    end function
                end namespace
            `);
        });

        it('uses namespace-qualified type names for classes referenced by a type alias', () => {
            testTypedef(`
                namespace Shapes
                    class Circle
                    end class
                    type circleMaker = function() as Circle
                end namespace
            `, trim`
                namespace Shapes
                    class Circle
                        sub new()
                        end sub
                    end class
                    type circleMaker = function () as Shapes.Circle
                end namespace
            `);
        });

        it('strips function body', () => {
            testTypedef(`
                sub main(param1 as string)
                    print "main"
                end sub
            `, trim`
                sub main(param1 as string)
                end sub
            `);
        });

        it('includes annotations', () => {
            program.addAnnotationSymbol('an', new TypedFunctionType(VoidType.instance));
            program.addAnnotationSymbol('anfunc', new TypedFunctionType(VoidType.instance).addParameter('name', StringType.instance, true));
            program.addAnnotationSymbol('anmember', new TypedFunctionType(VoidType.instance).addParameter('name', StringType.instance, true));

            testTypedef(`
                namespace test
                    @an
                    @anFunc("value")
                    function getDuck()
                    end function
                    class Duck
                        @anMember
                        @anMember("field")
                        private thing

                        @anMember
                        @anMember("func")
                        private function foo()
                        end function
                    end class
                end namespace
            `, trim`
                namespace test
                    @an
                    @anFunc("value")
                    function getDuck()
                    end function
                    class Duck
                        sub new()
                        end sub
                        @anMember
                        @anMember("field")
                        private thing as dynamic
                        @anMember
                        @anMember("func")
                        private function foo()
                        end function
                    end class
                end namespace
            `);
        });

        it('includes import statements', () => {
            program.setFile('source/lib.brs', ``);
            testTypedef(`
               import "pkg:/source/lib.brs"
            `, trim`
                import "pkg:/source/lib.brs"
            `);
        });

        it('rewrites imports of .bs files to .brs', () => {
            program.setFile('source/lib.bs', ``);
            testTypedef(`
               import "pkg:/source/lib.bs"
            `, trim`
                import "pkg:/source/lib.brs"
            `);
        });

        it('keeps the .d.bs extension on imports of typedef files', () => {
            program.setFile('source/lib.brs', `
                function libAdd(a, b)
                    return a + b
                end function
            `);
            program.setFile('source/lib.d.bs', `
                function libAdd(a as integer, b as integer) as integer
                end function
            `);
            testTypedef(`
               import "lib.d.bs"
            `, trim`
                import "lib.d.bs"
            `);
        });

        it('includes namespace statements', () => {
            testTypedef(`
                namespace Name
                    sub logInfo()
                    end sub
                end namespace
                namespace NameA.NameB
                    sub logInfo()
                    end sub
                end namespace
            `, trim`
                namespace Name
                    sub logInfo()
                    end sub
                end namespace
                namespace NameA.NameB
                    sub logInfo()
                    end sub
                end namespace
            `);
        });

        it('includes classes', () => {
            testTypedef(`
                class Person
                    public name as string
                    public age = 12
                    public sub getAge() as integer
                        return m.age
                    end sub
                end class
                namespace NameA.NameB
                    class Person
                        public name as string
                        public age = 12
                        public sub getAge() as integer
                            return m.age
                        end sub
                    end class
                end namespace
            `, trim`
                class Person
                    sub new()
                    end sub
                    public name as string
                    public age as integer
                    public sub getAge() as integer
                    end sub
                end class
                namespace NameA.NameB
                    class Person
                        sub new()
                        end sub
                        public name as string
                        public age as integer
                        public sub getAge() as integer
                        end sub
                    end class
                end namespace
            `);
        });

        it('creates constructor properly', () => {
            testTypedef(`
                class Parent
                end class
            `, trim`
                class Parent
                    sub new()
                    end sub
                end class
            `);
        });

        it('sets properties to dynamic when initialized to invalid', () => {
            testTypedef(`
                class Human
                    public firstName = invalid
                    public lastName as string = invalid
                end class
            `, trim`
                class Human
                    sub new()
                    end sub
                    public firstName as dynamic
                    public lastName as string
                end class
            `);
        });

        it('includes class inheritance', () => {
            testTypedef(`
                class Human
                    name
                    sub new(name as string)
                        m.name = name
                    end sub
                end class
                class Person extends Human
                    sub new(name as string)
                        super(name)
                    end sub
                end class
            `, trim`
                class Human
                    public name as dynamic
                    sub new(name as string)
                    end sub
                end class
                class Person extends Human
                    sub new(name as string)
                    end sub
                end class
            `);
        });

        it('includes access modifier keyword', () => {
            testTypedef(`
                class Human
                    public firstName as string
                    protected middleName as string
                    private lastName as string
                    public function getFirstName()
                        return m.firstName
                    end function
                    protected function getMiddleName()
                        return m.middleName
                    end function
                    private function getLastName()
                        return m.lastName
                    end function
                end class
            `, trim`
                class Human
                    sub new()
                    end sub
                    public firstName as string
                    protected middleName as string
                    private lastName as string
                    public function getFirstName()
                    end function
                    protected function getMiddleName()
                    end function
                    private function getLastName()
                    end function
                end class
            `);
        });

        it('includes overrides keyword if present in source', () => {
            testTypedef(`
                class Animal
                    public sub speak()
                        print "Hello Animal"
                    end sub
                end class
                class Dog extends Animal
                    public override sub speak()
                        print "Hello Dog"
                    end sub
                end class
            `, trim`
                class Animal
                    sub new()
                    end sub
                    public sub speak()
                    end sub
                end class
                class Dog extends Animal
                    sub new()
                    end sub
                    public override sub speak()
                    end sub
                end class
            `);
        });

        it('includes class inheritance cross-namespace', () => {
            testTypedef(`
                namespace NameA
                    class Human
                        name
                        sub new(name as string)
                            m.name = name
                        end sub
                    end class
                end namespace
                namespace NameB
                    class Person extends NameA.Human
                        sub new(name as string)
                            super(name)
                        end sub
                    end class
                end namespace
            `, trim`
                namespace NameA
                    class Human
                        public name as dynamic
                        sub new(name as string)
                        end sub
                    end class
                end namespace
                namespace NameB
                    class Person extends NameA.Human
                        sub new(name as string)
                        end sub
                    end class
                end namespace
            `);
        });
    });

    describe('parser getter', () => {
        it('recreates the parser when missing', () => {
            const file = program.setFile<BrsFile>('source/main.brs', `
                sub main()
                end sub
            `);
            const parser = file['_parser'];
            //clear the private _parser instance
            file['_parser'] = undefined as any;

            //force the file to get a new instance of parser
            const newParser = file.parser;

            expect(newParser).to.exist.and.to.not.equal(parser);

            //reference shouldn't change in subsequent accesses
            expect(file.parser).to.equal(newParser);
        });

        it('call parse when previously skipped', () => {
            program.setFile<BrsFile>('source/main.d.bs', `'typedef
                sub main()
                end sub
            `);
            const file = program.setFile<BrsFile>('source/main.brs', `'source
                sub main()
                end sub
            `);
            //no functions should be found since the parser was skipped
            expect(file['_parser']).to.not.exist;

            const stub = sinon.stub(file, 'parse').callThrough();

            //`file.parser` is a getter, so that should force the parse to occur
            expect(file.parser.ast).to.exist;
            expect(stub.called).to.be.true;
            //parse should have been called
        });
    });

    describe('Plugins', () => {
        let pluginFileName: string;
        let idx = 1;
        beforeEach(() => {
            pluginFileName = `plugin-${idx++}.js`;
            fsExtra.outputFileSync(s`${tempDir}/plugins/${pluginFileName}`, `
                function plugin() {
                    return {
                        name: 'lower-file-name',
                        afterProvideFile: (evt) => {
                            evt.files[0]._customProp = true;
                        }
                    };
                }
                exports.default = plugin;
            `);
        });

        it('can load an absolute plugin which receives callbacks', () => {
            for (const entry of util.loadPlugins(tempDir, [s`${tempDir}/plugins/${pluginFileName}`])) {
                program.plugins.add(entry.plugin);
            }
            const file = program.setFile<any>('source/MAIN.brs', '');
            expect(file._customProp).to.exist;
        });

        it('can load a relative plugin which receives callbacks', () => {
            for (const entry of util.loadPlugins(tempDir, [`./plugins/${pluginFileName}`])) {
                program.plugins.add(entry.plugin);
            }
            const file = program.setFile<any>('source/MAIN.brs', '');
            expect(file._customProp).to.exist;
        });
    });

    describe('getDefinition', () => {
        it('returns const locations', () => {
            const file = program.setFile<BrsFile>('source/main.bs', `
                sub main()
                    print alpha.beta.charlie
                end sub
                namespace alpha.beta
                    const CHARLIE = true
                end namespace
            `);
            program.validate();
            //print alpha.beta.char|lie
            expect(program.getDefinition(file.srcPath, Position.create(2, 41))).to.eql([{
                uri: util.pathToUri(file.srcPath),
                range: util.createRange(5, 26, 5, 33)
            }]);
        });

        it('returns enum locations', () => {
            const file = program.setFile<BrsFile>('source/main.bs', `
                sub main()
                    print alpha.beta.people.charlie
                end sub
                namespace alpha.beta
                    enum people
                        charlie = "charles"
                    end enum
                end namespace
            `);
            program.validate();
            //print alpha.beta.char|lie
            expect(program.getDefinition(file.srcPath, Position.create(2, 40))).to.eql([{
                uri: util.pathToUri(file.srcPath),
                range: util.createRange(5, 25, 5, 31)
            }]);
        });

        it('returns interface location', () => {
            const file = program.setFile<BrsFile>('source/main.bs', `
                sub test(selectedMovie as Movie)
                    print selectedMovie
                end sub
                interface Movie
                    url as string
                end interface
            `);
            program.validate();
            // sub test(selectedMovie as Mo|vie)
            expect(program.getDefinition(file.srcPath, Position.create(1, 44))).to.eql([{
                uri: util.pathToUri(file.srcPath),
                range: util.createRange(4, 26, 4, 31)
            }]);
        });

        it('returns namespaced interface location', () => {
            const file = program.setFile<BrsFile>('source/main.bs', `
                sub test(selectedMovie as interfaces.Movie)
                    print selectedMovie
                end sub
                namespace interfaces
                    interface Movie
                        url as string
                    end interface
                end namespace
            `);
            program.validate();
            //sub test(selectedMovie as interfaces.Mo|vie)
            expect(program.getDefinition(file.srcPath, Position.create(1, 55))).to.eql([{
                uri: util.pathToUri(file.srcPath),
                range: util.createRange(5, 30, 5, 35)
            }]);
        });

        it('returns class location', () => {
            const file = program.setFile<BrsFile>('source/main.bs', `
                sub test(selectedMovie as Movie)
                    print selectedMovie
                end sub
                class Movie
                    url as string
                end class
            `);
            program.validate();
            //sub test(selectedMovie as Mo|vie)
            expect(program.getDefinition(file.srcPath, Position.create(1, 44))).to.eql([{
                uri: util.pathToUri(file.srcPath),
                range: util.createRange(4, 22, 4, 27)
            }]);
        });

        it('returns namespaced class location', () => {
            const file = program.setFile<BrsFile>('source/main.bs', `
                sub test(selectedMovie as classes.Movie)
                    print selectedMovie
                end sub
                namespace classes
                    class Movie
                        url as string
                    end class
                end namespace
            `);
            program.validate();
            //sub test(selectedMovie as classes.Mo|vie)
            expect(program.getDefinition(file.srcPath, Position.create(1, 52))).to.eql([{
                uri: util.pathToUri(file.srcPath),
                range: util.createRange(5, 26, 5, 31)
            }]);
        });

        it('does not crash on nulls', () => {
            const file = program.setFile<BrsFile>('source/main.bs', `
                sub main()
                    print alpha.beta
                end sub
            `);
            program.validate();
            sinon.stub(util, 'getAllDottedGetParts').returns(null as any);
            // print alpha.be|ta
            expect(program.getDefinition(file.srcPath, Position.create(2, 34))).to.eql([]);
        });

        it('returns enum member locations', () => {
            const file = program.setFile<BrsFile>('source/main.bs', `
                sub main()
                    print alpha.beta.people.charlie
                end sub
                namespace alpha.beta
                    enum people
                        charlie = "charles"
                    end enum
                end namespace
            `);
            program.validate();
            //print alpha.beta.char|lie
            expect(program.getDefinition(file.srcPath, Position.create(2, 48))).to.eql([{
                uri: util.pathToUri(file.srcPath),
                range: util.createRange(6, 24, 6, 31)
            }]);
        });
    });

    it('catches mismatched `end` keywords for functions', () => {
        const file = program.setFile('source/main.brs', `
            function speak()
            end sub
            sub walk()
            end function
        `);
        program.validate();
        expectDiagnostics(program, [{
            ...DiagnosticMessages.closingKeywordMismatch('function', 'sub'),
            location: util.createLocationFromFileRange(file, util.createRange(2, 12, 2, 19))
        }, {
            ...DiagnosticMessages.closingKeywordMismatch('sub', 'function'),
            location: util.createLocationFromFileRange(file, util.createRange(4, 12, 4, 24))
        }]);
    });

    describe('requiredSymbols', () => {
        it('should be empty for a simple file', () => {
            const mainFile: BrsFile = program.setFile('source/main.bs', `
                function someFunc() as integer
                    return 1
                end function
            `);
            const validateFileEvent = {
                program: program,
                file: mainFile
            };
            program.plugins.emit('validateFile', validateFileEvent);

            expect(mainFile.requiredSymbols.length).to.eq(0);
        });

        it('should be empty if the file needs no external symbols', () => {
            const mainFile: BrsFile = program.setFile('source/main.bs', `
                function someFunc() as integer
                    return 1
                end function

                sub useKlass()
                    k = new Klass()
                    k.addTwo()
                end sub

                class Klass
                    sub addTwo()
                        print someFunc() + someFunc()
                    end sub
                end class
            `);
            const validateFileEvent = {
                program: program,
                file: mainFile
            };
            program.plugins.emit('validateFile', validateFileEvent);

            expect(mainFile.requiredSymbols.length).to.eq(0);
        });

        it('should not include global callables or types', () => {
            const mainFile: BrsFile = program.setFile('source/main.bs', `
                function printLower(s as string) as integer
                    print lcase(s.trim())
                end function

                sub setLabelText( label as roSGNodeLabel, text as string)
                label.text = text
                end sub
            `);
            const validateFileEvent = {
                program: program,
                file: mainFile
            };
            program.plugins.emit('validateFile', validateFileEvent);

            expect(mainFile.requiredSymbols.length).to.eq(0);
        });

        it('transpiles multi-dimension typed arrays to dynamic', async () => {
            await testTranspile(`
                sub main(param1 as float[][][])
                end sub
            `, `
                sub main(param1 as dynamic)
                end sub
            `);
        });

        it('removes typecasts in transpiled code', async () => {
            await testTranspile(`
                sub main(myNode, myString)
                    print (myNode as roSGNode).id
                    print (myNode as roSGNode).getParent().id
                    myNode2 = myNode as roSgNode
                    print (myString as string).len()
                    print (myString as string).right(3)
                    myString2 = myString as string
                end sub
            `, `
                sub main(myNode, myString)
                    print myNode.id
                    print myNode.getParent().id
                    myNode2 = myNode
                    print myString.len()
                    print myString.right(3)
                    myString2 = myString
                end sub
            `);
        });

        it('allows and removes multiple typecasts in transpiled code', async () => {
            await testTranspile(`
                sub main(myNode)
                    print ((myNode as roSGNode as roSGNodeLabel).text as string as ifStringOps).len()
                end sub
            `, `
                sub main(myNode)
                    print myNode.text.len()
                end sub
            `);
        });

        it('allows built in objects as type names', async () => {
            //v1 transpiles unknown / built-in roku types to `dynamic` instead of `object`
            //so the typed-assignment story stays consistent (see "allows types on lhs of
            //assignments" earlier in this file). Master used `object` here, but v1's design
            //is `dynamic`.
            await testTranspile(`
                sub main(x as roSGNode, y as roSGNodeEvent, z as ifArray)
                end sub
            `, `
                sub main(x as dynamic, y as dynamic, z as dynamic)
                end sub
            `);
        });

        it('allows component names as types names', async () => {
            await testTranspile(`
                sub main(x as roSGNodeGroup, y as roSGNodeRowList, z as roSGNodeCustomComponent)
                end sub
            `, `
                sub main(x as dynamic, y as dynamic, z as dynamic)
                end sub
            `);
        });

        it('allows union types for primitives', async () => {
            await testTranspile(`
                sub main(x as string or float, y as object or float or string)
                end sub
            `, `
                sub main(x as dynamic, y as dynamic)
                end sub
            `);
        });

        it('allows union types for classes, interfaces', async () => {
            await testTranspile(`
                interface IFaceA
                    name as string
                    data as integer
                end interface

                interface IFaceB
                    name as string
                    value as float
                end interface

                sub main(x as IFaceA or IFaceB)
                end sub
            `, `
                sub main(x as dynamic)
                end sub
            `);
        });

        it('allows union types for classes, interfaces', async () => {
            await testTranspile(`
                namespace alpha.beta
                    interface IFaceA
                        name as string
                        data as integer
                    end interface

                    interface IFaceB
                        name as string
                        value as float
                    end interface
                end namespace

                sub main(x as alpha.beta.IFaceA or alpha.beta.IFaceB)
                end sub
            `, `
                sub main(x as dynamic)
                end sub
            `);
        });

        it('allows union types of arrays', async () => {
            await testTranspile(`
                namespace alpha.beta
                    interface IFaceA
                        name as string
                        data as integer
                    end interface

                    interface IFaceB
                        name as string
                        value as float
                    end interface
                end namespace

                sub main(x as alpha.beta.IFaceA[][] or alpha.beta.IFaceB[] or ifStringOps)
                end sub
            `, `
                sub main(x as dynamic)
                end sub
            `);
        });


        it('allows intersection types for primitives', async () => {
            await testTranspile(`
                sub main(x as string and float, y as object and float or string)
                end sub
            `, `
                sub main(x as dynamic, y as dynamic)
                end sub
            `);
        });

        it('allows intersection types for classes, interfaces', async () => {
            await testTranspile(`
                interface IFaceA
                    name as string
                    data as integer
                end interface

                interface IFaceB
                    name as string
                    value as float
                end interface

                sub main(x as IFaceA and IFaceB)
                end sub
            `, `
                sub main(x as dynamic)
                end sub
            `);
        });

        it('allows intersection types for classes, interfaces', async () => {
            await testTranspile(`
                namespace alpha.beta
                    interface IFaceA
                        name as string
                        data as integer
                    end interface

                    interface IFaceB
                        name as string
                        value as float
                    end interface
                end namespace

                sub main(x as alpha.beta.IFaceA and alpha.beta.IFaceB)
                end sub
            `, `
                sub main(x as dynamic)
                end sub
            `);
        });

        it('allows intersection types of arrays', async () => {
            await testTranspile(`
                namespace alpha.beta
                    interface IFaceA
                        name as string
                        data as integer
                    end interface

                    interface IFaceB
                        name as string
                        value as float
                    end interface
                end namespace

                sub main(x as alpha.beta.IFaceA[][] and alpha.beta.IFaceB[] and ifStringOps)
                end sub
            `, `
                sub main(x as dynamic)
                end sub
            `);
        });

        it('allows grouped expression in types types', async () => {
            await testTranspile(`
                namespace alpha.beta
                    interface IFaceA
                        name as string
                        data as integer
                    end interface

                    interface IFaceB
                        name as string
                        value as float
                    end interface
                end namespace

                sub main(x as (alpha.beta.IFaceA and alpha.beta.IFaceB)[] or ifStringOps)
                end sub
            `, `
                sub main(x as dynamic)
                end sub
            `);
        });

        it('allows built-in types for return values', async () => {
            //v1 transpiles unknown / built-in roku types to `dynamic` instead of `object`
            //(see "allows built in objects as type names" earlier in this file)
            await testTranspile(`
                function makeLabel(text as string) as roSGNodeLabel
                   label = createObject("roSGNode", "Label")
                   label.text = text
                end function
            `, `
                function makeLabel(text as string) as dynamic
                    label = createObject("roSGNode", "Label")
                    label.text = text
                end function
            `);
            const mainFile = program.getFile<BrsFile>('source/main.bs');
            const validateFileEvent = {
                program: program,
                file: mainFile
            };
            program.plugins.emit('validateFile', validateFileEvent);

            expect(mainFile.requiredSymbols.length).to.eq(0);
        });

        it('should include unknown param and return types', () => {
            const mainFile: BrsFile = program.setFile('source/main.bs', `
                function someFunc(arg as OneType) as TwoType
                    return arg.getTwo()
                end function
            `);
            validateFile(mainFile);

            expect(mainFile.requiredSymbols.length).to.eq(2);
            expect(mainFile.requiredSymbols.map(x => x.typeChain[0].name)).to.have.same.members([
                'TwoType', 'OneType']);
        });

        it('allows built-in types for interface members', () => {
            program.setFile<BrsFile>('source/main.bs', `
                interface MyBase
                    regex as roRegex
                    node as roSGNodeLabel
                    sub outputMatches(textInput as string)
                    function getLabelParent() as roSGNode
                end interface
                `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('allows extends on interfaces', async () => {
            await testTranspile(`
                interface MyBase
                    url as string
                end interface

                interface MyExtends extends MyBase
                    method as string
                end interface
            `, `
            `);
        });

        it('should include unknown param and return types on class methods', () => {
            const mainFile: BrsFile = program.setFile('source/main.bs', `
                class Klass
                    function someFunc(arg as OneType) as TwoType
                        return arg.getTwo()
                    end function
                end class
            `);
            validateFile(mainFile);

            expect(mainFile.requiredSymbols.length).to.eq(2);
            expect(mainFile.requiredSymbols.map(x => x.typeChain[0].name)).to.have.same.members([
                'TwoType', 'OneType']);
        });

        it('should not include assigned symbols', () => {
            const mainFile: BrsFile = program.setFile('source/main.bs', `
                sub someFunc(arg as SomeOtherType)
                    x = arg.member
                    print x+1
                end sub
            `);
            validateFile(mainFile);

            expect(mainFile.requiredSymbols.length).to.eq(1);
            // x and arg are assigned.. they are not included in the required symbols
            expect(mainFile.requiredSymbols[0].typeChain[0].name).to.equal('SomeOtherType');
        });

        it('should include functions called that are not in the file', () => {
            const mainFile: BrsFile = program.setFile('source/main.bs', `
                sub someFunc()
                    x = otherFileFunc1()
                    print x+1
                end sub

                function deepFunctionCall(i as integer)
                    x = 2*i and otherFileFunc2()
                    y = sin(x+fix(78.2)*log(otherFileFunc3()))
                    ' this is a comment otherFileFunc5()
                    return y-otherFileFunc4()
                end function
            `);
            validateFile(mainFile);

            expect(mainFile.requiredSymbols.length).to.eq(4);
            expect(mainFile.requiredSymbols.map(x => x.typeChain[0].name)).to.have.same.members([
                'otherFileFunc1', 'otherFileFunc2', 'otherFileFunc3', 'otherFileFunc4'
            ]);
        });

        it('should include classes called that are not in the file', () => {
            const mainFile: BrsFile = program.setFile('source/main.bs', `
                function someFunc(other as OtherKlass) as NS1.Thing
                    x = new AnotherClass()
                    return other.getThing(x)
                end function
            `);
            validateFile(mainFile);

            expect(mainFile.requiredSymbols.length).to.eq(3);
            const requiredTypeChains = mainFile.requiredSymbols.map(x => x.typeChain.map(tc => tc.name).join('.'));
            expect(requiredTypeChains).to.have.same.members([
                'OtherKlass', 'NS1.Thing', 'AnotherClass'
            ]);
            const requiredSymbolsFlags = mainFile.requiredSymbols.map(x => x.flags);
            expect(requiredSymbolsFlags).to.have.same.members([
                SymbolTypeFlag.typetime, SymbolTypeFlag.typetime, SymbolTypeFlag.runtime
            ]);
        });

        it('should include enums and consts that are not in the file', () => {
            const mainFile: BrsFile = program.setFile('source/main.bs', `
                sub someFunc(myEnum as SomeEnum)
                    if myEnum = SomeEnum.value1
                        print 1
                    else if myEnum = SomeEnum.value2
                        print 2
                    else if myEnum = SomeConstValue
                        print 3
                    end if
                end sub
            `);
            validateFile(mainFile);

            expect(mainFile.requiredSymbols.length).to.eq(4);
            const requiredTypeChains = mainFile.requiredSymbols.map(x => x.typeChain.map(tc => tc.name).join('.'));
            expect(requiredTypeChains).to.have.same.members([
                'SomeEnum', 'SomeEnum.value1', 'SomeEnum.value2', 'SomeConstValue'
            ]);
            const requiredSymbolsFlags = mainFile.requiredSymbols.map(x => x.flags);
            expect(requiredSymbolsFlags).to.have.same.members([
                SymbolTypeFlag.typetime, SymbolTypeFlag.runtime, SymbolTypeFlag.runtime, SymbolTypeFlag.runtime
            ]);
        });

        it('should include types not defined in the file', () => {
            const mainFile: BrsFile = program.setFile('source/main.bs', `
                interface Data
                    kind as DataKind
                    getObj as DataObject
                    subData as SubData
                end interface

                class DataObject extends BaseData
                    kind as DataKind
                    function process(dataProcess as DataProcessor) as ProcessedData
                        return dataProcess.work(m)
                    end function
                end class
            `);
            validateFile(mainFile);
            // 'DataKind' is there twice:
            // - when used as a type
            // - when DataObject.kind is used
            expect(mainFile.requiredSymbols.length).to.eq(6);
            const requiredTypeChains = mainFile.requiredSymbols.map(x => x.typeChain.map(tc => tc.name).join('.'));
            expect(Array.from(requiredTypeChains)).to.have.same.members([
                'DataKind', 'DataKind', 'SubData', 'BaseData', 'DataProcessor', 'ProcessedData'
            ]);
            const requiredSymbolsFlags = mainFile.requiredSymbols.map(x => x.flags);
            expect(requiredSymbolsFlags).to.have.same.members([
                SymbolTypeFlag.typetime, SymbolTypeFlag.typetime, SymbolTypeFlag.typetime, SymbolTypeFlag.typetime, SymbolTypeFlag.typetime, SymbolTypeFlag.typetime
            ]);

            const requiredSymbolsEndFlags = mainFile.requiredSymbols.map(x => x.endChainFlags);
            expect(requiredSymbolsEndFlags).to.have.same.members([
                SymbolTypeFlag.typetime, SymbolTypeFlag.runtime, SymbolTypeFlag.typetime, SymbolTypeFlag.typetime, SymbolTypeFlag.typetime, SymbolTypeFlag.typetime
            ]);
        });

        it('includes namespace details', () => {
            const mainFile: BrsFile = program.setFile('source/main.bs', `
                namespace Alpha.Beta
                    sub printConstVal()
                        print CONST_VALUE
                    end sub
                end namespace

                namespace Delta
                    namespace Gamma
                        namespace Eta
                            sub doStuff(x as OtherType)
                                x.something()
                            end sub
                        end namespace
                    end namespace
                end namespace
            `);
            validateFile(mainFile);

            expect(mainFile.requiredSymbols.length).to.eq(2);
            const requiredTypeChains = mainFile.requiredSymbols.map(x => x.typeChain.map(tc => tc.name).join('.'));
            expect(requiredTypeChains).to.have.same.members([
                'CONST_VALUE', 'OtherType'
            ]);
            expect(mainFile.requiredSymbols[0].containingNamespaces).to.have.same.members(['Alpha', 'Beta']);
            expect(mainFile.requiredSymbols[1].containingNamespaces).to.have.same.members(['Delta', 'Gamma', 'Eta']);
        });
        it('does not include namespaces that are defined in the file', () => {
            const mainFile: BrsFile = program.setFile('source/main.bs', `
                namespace name1
                    const PI = 3.14

                    namespace name2
                        function getPi() as float
                            return name1.PI
                        end function
                    end namespace
                end namespace
            `);
            validateFile(mainFile);
            expect(mainFile.requiredSymbols.length).to.eq(0);
        });


        it('should put types from typecasts as typetime required', () => {
            const mainFile: BrsFile = program.setFile('source/main.bs', `
                function takesIface(z) as string
                    return (z as MyInterface).name
                end function
            `);
            validateFile(mainFile);
            expect(mainFile.requiredSymbols.length).to.eq(1);
            expect(mainFile.requiredSymbols[0].flags).to.eq(SymbolTypeFlag.typetime);
        });

        it('should not include symbols in same namespace', () => {
            const mainFile: BrsFile = program.setFile('source/main.bs', `
                namespace alpha
                    const PI = 3.14
                    function area(r as float) as float
                        return alpha.PI * r * r
                    end function
                end namespace
            `);
            validateFile(mainFile);
            expect(mainFile.requiredSymbols.length).to.eq(0);
        });

        it('should not include symbols in same namespace, but different statements', () => {
            const mainFile: BrsFile = program.setFile('source/main.bs', `
                namespace alpha
                    function area(r as float) as float
                        return alpha.PI * r * r
                    end function
                end namespace

                namespace alpha
                    const PI = 3.14
                end namespace
            `);
            validateFile(mainFile);
            expect(mainFile.requiredSymbols.length).to.eq(0);
        });

        it('should include symbols in imported file', () => {
            const otherFile: BrsFile = program.setFile('source/other.bs', `
                namespace alpha
                    const PI = 3.14
                end namespace
            `);
            const mainFile: BrsFile = program.setFile('source/main.bs', `
                import "pkg:/source/other.bs"
                namespace alpha
                    function area(r as float) as float
                        return alpha.PI * r * r
                    end function
                end namespace
            `);
            validateFile(otherFile, mainFile);
            expect(mainFile.requiredSymbols.length).to.eq(1);
        });

        it('should  include symbols in imported file of imported file', () => {
            const deepFile: BrsFile = program.setFile('source/deep.bs', `
                namespace alpha
                    const SOME_VALUE = 2
                end namespace
            `);
            const otherFile: BrsFile = program.setFile('source/other.bs', `
                import "pkg:/source/deep.bs"
                namespace alpha
                    const PI = 3.14
                end namespace
            `);
            const mainFile: BrsFile = program.setFile('source/main.bs', `
                import "pkg:/source/other.bs"
                namespace alpha
                    function area(r as float) as float
                        return alpha.PI * r * r * alpha.SOME_VALUE
                    end function
                end namespace
            `);
            validateFile(otherFile, mainFile, deepFile);
            expect(mainFile.requiredSymbols.length).to.eq(2);
        });

        it('should ignore imports even with circular references', () => {
            const deepFile: BrsFile = program.setFile('source/deep.bs', `
                import "pkg:/source/main.bs"
                namespace alpha
                    function getMyValue()
                        return alpha.MY_VALUE
                    end function
                end namespace
            `);
            const otherFile: BrsFile = program.setFile('source/other.bs', `
                import "pkg:/source/deep.bs"
                namespace alpha
                    const PI = 3.14
                end namespace
            `);
            const mainFile: BrsFile = program.setFile('source/main.bs', `
                import "pkg:/source/other.bs"
                namespace alpha
                    function area(r as float) as float
                        return alpha.PI * r * r * alpha.getMyValue()
                    end function
                    const MY_VALUE = 2
                end namespace
            `);
            validateFile(otherFile, mainFile, deepFile);
            expect(mainFile.requiredSymbols.length).to.eq(2);
        });
    });

    describe('providedSymbols', () => {

        it('includes functions defined in the file', () => {
            const mainFile: BrsFile = program.setFile('source/main.bs', `
                function someFunc() as integer
                    return 1
                end function

                function someFunc2() as float
                    return 2.3
                end function
            `);
            validateFile(mainFile);
            const runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
            expect(runtimeSymbols.size).to.eq(2);
            const someFuncType = runtimeSymbols.get('somefunc').symbol.type;
            expectTypeToBe(someFuncType, TypedFunctionType);
            const someFunc2Type = runtimeSymbols.get('somefunc2').symbol.type;
            expectTypeToBe(someFunc2Type, TypedFunctionType);
        });

        it('includes functions with unresolved params/return types', () => {
            const mainFile: BrsFile = program.setFile('source/main.bs', `
                function someFunc() as OtherFileType
                    return new OtherFileType()
                end function
            `);
            validateFile(mainFile);

            const runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
            expect(runtimeSymbols.size).to.eq(1);
            const someFuncType = runtimeSymbols.get('somefunc').symbol.type;
            expectTypeToBe(someFuncType, TypedFunctionType);
            const requiredSymbols = mainFile.requiredSymbols.map(x => x.typeChain[0].name);
            expect(requiredSymbols).to.have.same.members(['OtherFileType', 'OtherFileType']);
            const requiredSymbolTypes = mainFile.requiredSymbols.map(x => x.flags);
            expect(requiredSymbolTypes).to.have.same.members([SymbolTypeFlag.runtime, SymbolTypeFlag.typetime]);
        });

        it('includes classes defined in the file', () => {
            const mainFile: BrsFile = program.setFile('source/main.bs', `
                class Klass
                    name as string
                end class

                class Klass2 extends Klass
                    age as integer

                    function getId() as string
                        return m.name + " " + m.age.toStr()
                    end function
                end class

                class Klass3
                    propClass = new Klass2()
                end class
            `);
            validateFile(mainFile);

            const runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
            expect(runtimeSymbols.size).to.eq(3);
            expectTypeToBe(runtimeSymbols.get('klass').symbol.type, ClassType);
            expectTypeToBe(runtimeSymbols.get('klass2').symbol.type, ClassType);
            expectTypeToBe(runtimeSymbols.get('klass3').symbol.type, ClassType);
            const typetimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.typetime);
            expect(typetimeSymbols.size).to.eq(3);
            expectTypeToBe(runtimeSymbols.get('klass').symbol.type, ClassType);
            expectTypeToBe(runtimeSymbols.get('klass2').symbol.type, ClassType);
            expectTypeToBe(runtimeSymbols.get('klass3').symbol.type, ClassType);
        });

        it('includes other types defined in the file', () => {
            const mainFile: BrsFile = program.setFile('source/main.bs', `
                interface MyInterface
                    name as string
                end interface

                enum MyEnum
                    val1
                    val2
                end enum

                namespace MyNamespace
                    const MyConst = 3.14
                end namespace
            `);
            validateFile(mainFile);
            const runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
            expect(runtimeSymbols.size).to.eq(2);
            expectTypeToBe(runtimeSymbols.get('myenum').symbol.type, EnumType);
            expectTypeToBe(runtimeSymbols.get('mynamespace.myconst').symbol.type, FloatType);
            const typetimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.typetime);
            expect(typetimeSymbols.size).to.eq(2);
            expectTypeToBe(typetimeSymbols.get('myinterface').symbol.type, InterfaceType);
            expectTypeToBe(runtimeSymbols.get('myenum').symbol.type, EnumType);
        });

        describe('changes', () => {

            it('new symbols are added to the changes set', () => {
                let mainFile: BrsFile = program.setFile('source/main.bs', `
                    sub someFunc()
                        print 1
                    end sub
                `);
                validateFile(mainFile);
                let runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
                expect(runtimeSymbols.size).to.eq(1);

                mainFile = program.setFile('source/main.bs', `
                    sub someFunc()
                        print 1
                    end sub

                    sub someFunc2()
                        print 2
                    end sub
                `);
                validateFile(mainFile);
                runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
                expect(runtimeSymbols.size).to.eq(2);
                let runtimeChanges = mainFile.providedSymbols.changes.get(SymbolTypeFlag.runtime);
                expect(runtimeChanges.size).to.eq(1);
                expect(runtimeChanges.has('somefunc2')).to.be.true;
            });

            it('removed symbols are added to the changes set', () => {
                let mainFile: BrsFile = program.setFile('source/main.bs', `
                    sub someFunc()
                        print 1
                    end sub

                    sub someFunc2()
                        print 2
                    end sub
                `);
                validateFile(mainFile);
                let runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
                expect(runtimeSymbols.size).to.eq(2);

                mainFile = program.setFile('source/main.bs', `
                    sub someFunc()
                        print 1
                    end sub
                `);
                validateFile(mainFile);
                runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
                expect(runtimeSymbols.size).to.eq(1);
                let runtimeChanges = mainFile.providedSymbols.changes.get(SymbolTypeFlag.runtime);
                expect(runtimeChanges.size).to.eq(1);
                expect(runtimeChanges.has('somefunc2')).to.be.true;
            });

            it('new symbols in a namespace are added to the changes set', () => {
                let mainFile: BrsFile = program.setFile('source/main.bs', `
                    namespace Alpha
                    end namespace
                `);
                validateFile(mainFile);
                let runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
                expect(runtimeSymbols.size).to.eq(0);

                mainFile = program.setFile('source/main.bs', `
                    namespace Alpha
                        const ABC = "abc"
                    end namespace
                `);
                validateFile(mainFile);
                runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
                expect(runtimeSymbols.size).to.eq(1);
                let runtimeChanges = mainFile.providedSymbols.changes.get(SymbolTypeFlag.runtime);
                expect(runtimeChanges.size).to.eq(1);
                expect(runtimeChanges.has('alpha.abc')).to.be.true;
            });

            it('should be empty if no changes in actual provided symbols', () => {
                let mainFile: BrsFile = program.setFile('source/main.bs', `
                    sub printSomething()
                        print "Something"
                    end sub

                    namespace alpha.beta
                        const PI = 3.14
                    end namespace
                `);

                validateFile(mainFile);
                let runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
                expect(runtimeSymbols.size).to.eq(2);

                mainFile = program.setFile('source/main.bs', `
                    sub printSomething()
                        print "Something Else"
                    end sub

                    namespace alpha.beta
                        const PI = 3.14159
                    end namespace
                `);
                validateFile(mainFile);
                runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
                expect(runtimeSymbols.size).to.eq(2);
                let runtimeChanges = mainFile.providedSymbols.changes.get(SymbolTypeFlag.runtime);
                expect(runtimeChanges.size).to.eq(0);
            });

            it('should include changes in function signatures', () => {
                let mainFile: BrsFile = program.setFile('source/main.bs', `
                    function someFunc(x)
                        return x
                    end function
                `);
                validateFile(mainFile);
                let runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
                expect(runtimeSymbols.size).to.eq(1);

                mainFile = program.setFile('source/main.bs', `
                    function someFunc(x, y)
                        return x+y
                    end function
                `);
                validateFile(mainFile);
                runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
                expect(runtimeSymbols.size).to.eq(1);
                let runtimeChanges = mainFile.providedSymbols.changes.get(SymbolTypeFlag.runtime);
                expect(runtimeChanges.size).to.eq(1);
                expect(runtimeChanges.has('somefunc'));
            });

            it('should include changes in classes', () => {
                let mainFile: BrsFile = program.setFile('source/main.bs', `
                    class MyKlass
                        name as string
                        function getValue() as float
                            return 3.14
                        end function
                    end class
                `);
                validateFile(mainFile);
                let runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
                expect(runtimeSymbols.size).to.eq(1);

                mainFile = program.setFile('source/main.bs', `
                    class MyKlass
                        name as string
                        function getValue() as string
                            return "hello"
                        end function
                    end class
                `);
                validateFile(mainFile);
                runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
                expect(runtimeSymbols.size).to.eq(1);
                let runtimeChanges = mainFile.providedSymbols.changes.get(SymbolTypeFlag.runtime);
                expect(runtimeChanges.size).to.eq(1);
                expect(runtimeChanges.has('myklass'));
                let typeTimeChanges = mainFile.providedSymbols.changes.get(SymbolTypeFlag.typetime);
                expect(typeTimeChanges.size).to.eq(1);
                expect(typeTimeChanges.has('myklass'));
            });


            it('should include changes in interfaces', () => {
                let mainFile: BrsFile = program.setFile('source/main.bs', `
                    interface Iface1
                        name as string
                        function doStuff() as float
                    end interface
                `);
                validateFile(mainFile);
                let typetimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.typetime);
                expect(typetimeSymbols.size).to.eq(1);
                let runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
                expect(runtimeSymbols.size).to.eq(0);

                mainFile = program.setFile('source/main.bs', `
                    interface Iface1
                        name as string
                        age as integer
                        function doStuff() as float
                    end interface
                `);
                validateFile(mainFile);
                typetimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.typetime);
                expect(typetimeSymbols.size).to.eq(1);
                let typeTimeChanges = mainFile.providedSymbols.changes.get(SymbolTypeFlag.typetime);
                expect(typeTimeChanges.size).to.eq(1);
                expect(typeTimeChanges.has('iface1'));
                let runtimeChanges = mainFile.providedSymbols.changes.get(SymbolTypeFlag.runtime);
                expect(runtimeChanges.size).to.eq(0);
            });

            it('should not include changes in enum values, if inner type is the same', () => {
                let mainFile: BrsFile = program.setFile('source/main.bs', `
                    enum MyEnum
                        north = 4
                        east = 3
                        south = 2
                        west = 1
                    end enum
                `);
                validateFile(mainFile);
                let runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
                expect(runtimeSymbols.size).to.eq(1);

                mainFile = program.setFile('source/main.bs', `
                    enum MyEnum
                        north = 1
                        east = 2
                        south = 3
                        west = 4
                    end enum
                `);
                validateFile(mainFile);
                runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
                expect(runtimeSymbols.size).to.eq(1);
                let runtimeChanges = mainFile.providedSymbols.changes.get(SymbolTypeFlag.runtime);
                expect(runtimeChanges.size).to.eq(0);

                let typetimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.typetime);
                expect(typetimeSymbols.size).to.eq(1);
                let typetimeChanges = mainFile.providedSymbols.changes.get(SymbolTypeFlag.typetime);
                expect(typetimeChanges.size).to.eq(0);
            });

            it('should include changes in enum, if different number of members', () => {
                let mainFile: BrsFile = program.setFile('source/main.bs', `
                    enum Direction
                        north = 1
                        east = 2
                        south = 3
                        west = 4
                    end enum

                    enum Weather
                        rainy
                        sunny
                    end enum

                    enum Colors
                        blue
                        red
                        green
                        purple
                    end enum
                `);
                validateFile(mainFile);
                let runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
                expect(runtimeSymbols.size).to.eq(3);

                mainFile = program.setFile('source/main.bs', `
                    enum Direction ' same
                        north = 1
                        east = 2
                        south = 3
                        west = 4
                    end enum

                    enum Weather 'added member
                        rainy
                        sunny
                        snowy
                    end enum

                    enum Colors 'removed member
                        blue
                        red
                        green
                    end enum
                `);
                validateFile(mainFile);
                runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
                expect(runtimeSymbols.size).to.eq(3);
                let runtimeChanges = mainFile.providedSymbols.changes.get(SymbolTypeFlag.runtime);
                expect(runtimeChanges.size).to.eq(2);
                expect(runtimeChanges.has('weather'));
                expect(runtimeChanges.has('colors'));

            });

            it('should include changes in enum, if different underlying type', () => {
                let mainFile: BrsFile = program.setFile('source/main.bs', `
                    enum Direction
                        north = 1
                        east = 2
                        south = 3
                        west = 4
                    end enum
                `);
                validateFile(mainFile);
                let runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
                expect(runtimeSymbols.size).to.eq(1);

                mainFile = program.setFile('source/main.bs', `
                    enum Direction ' now is a string
                        north = "N"
                        east = "E"
                        south = "S"
                        west = "W"
                    end enum
                `);
                validateFile(mainFile);
                runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
                expect(runtimeSymbols.size).to.eq(1);
                let runtimeChanges = mainFile.providedSymbols.changes.get(SymbolTypeFlag.runtime);
                expect(runtimeChanges.size).to.eq(1);
                expect(runtimeChanges.has('direction'));
            });

            it('should include changes in const, if different underlying type', () => {
                let mainFile: BrsFile = program.setFile('source/main.bs', `
                    namespace alpha.beta
                        const PI = 3.14
                    end namespace
                `);
                validateFile(mainFile);
                let runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
                expect(runtimeSymbols.size).to.eq(1);

                mainFile = program.setFile('source/main.bs', `
                    namespace alpha.beta
                        const PI = "lemon chiffon"
                    end namespace
                `);
                validateFile(mainFile);
                runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
                expect(runtimeSymbols.size).to.eq(1);
                let runtimeChanges = mainFile.providedSymbols.changes.get(SymbolTypeFlag.runtime);
                expect(runtimeChanges.size).to.eq(1);
                expect(runtimeChanges.has('alpha.beta.pi'));
            });

            it('should not include changes inside a function if the param types are known', () => {
                let mainFile: BrsFile = program.setFile('source/main.bs', `
                    function func1(p as string) as integer
                        return len(p)
                    end function

                    sub displayModelTypeInLabel(myLabel as roSgNodeLabel)
                        print myLabel.text
                        di = createObject("roDeviceInfo")' as roDeviceInfo
                        myLabel.text = di.GetFriendlyName()
                        print myLabel.getChildren(0, -1)
                    end sub
                `);
                validateFile(mainFile);
                let runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
                expect(runtimeSymbols.size).to.eq(2);

                mainFile = program.setFile('source/main.bs', `
                    function func1(p as string) as integer
                        return len(p) + 1
                    end function

                    sub displayModelTypeInLabel(myLabel as roSgNodeLabel)
                        print myLabel.text
                        di = createObject("roDeviceInfo") as roDeviceInfo
                        myLabel.text = di.GetFriendlyName()
                        print myLabel.getChildren(0, -1)
                    end sub
                `);
                validateFile(mainFile);
                runtimeSymbols = mainFile.providedSymbols.symbolMap.get(SymbolTypeFlag.runtime);
                expect(runtimeSymbols.size).to.eq(2);
                let runtimeChanges = mainFile.providedSymbols.changes.get(SymbolTypeFlag.runtime);
                expect(runtimeChanges.size).to.eq(0);
            });

            it('classes that override AA built-in methods show change properly', () => {
                const classFileContent = `
                    class AAOverRide
                        sub count(num as integer) as void
                            print num
                        end sub
                    end class
                `;

                let mainFile: BrsFile = program.setFile<BrsFile>('source/class.bs', classFileContent);
                validateFile(mainFile);
                // No changes!
                mainFile = program.setFile<BrsFile>('source/class.bs', classFileContent);
                validateFile(mainFile);
                let runtimeChanges = mainFile.providedSymbols.changes.get(SymbolTypeFlag.runtime);
                expect(runtimeChanges.size).to.eq(0);
            });


            it('functions in a namespace that return classes show change properly', () => {
                const fileContent = `
                    namespace Alpha.Beta

                        class SomeKlass
                            name as string
                            function combineName(klass as SomeKlass)
                                m.name = m.name+klass.name
                            end function
                        end class

                        function getSomeKlass(name as string) as SomeKlass
                            k = new SomeKlass()
                            k.name = name
                            return k
                        end function
                    end namespace
                `;

                let mainFile: BrsFile = program.setFile<BrsFile>('source/class.bs', fileContent);
                validateFile(mainFile);
                // No changes!
                mainFile = program.setFile<BrsFile>('source/class.bs', fileContent);
                validateFile(mainFile);
                let runtimeChanges = mainFile.providedSymbols.changes.get(SymbolTypeFlag.runtime);
                expect(runtimeChanges.size).to.eq(0);
            });

            it('functions in a namespace that have class params show change properly', () => {
                const fileContent = `
                    namespace Alpha.Beta
                        class SomeKlass
                            name as string
                            function combineName(klass as SomeKlass)
                                m.name = m.name + klass.name
                            end function
                        end class

                        function combineKlass(klass1 as SomeKlass, klass2 as SomeKlass) as SomeKlass
                            klass1.combineName(klass2)
                            return klass1
                        end function
                    end namespace
                `;
                let mainFile: BrsFile = program.setFile<BrsFile>('source/class.bs', fileContent);
                validateFile(mainFile);
                // No changes!
                mainFile = program.setFile<BrsFile>('source/class.bs', fileContent);
                validateFile(mainFile);
                let runtimeChanges = mainFile.providedSymbols.changes.get(SymbolTypeFlag.runtime);
                expect(runtimeChanges.size).to.eq(0);
            });

            it('should not include namespaces in changes if no symbols in namespace changed', () => {
                const fileContent = `
                    namespace Alpha.Beta
                        const PI = 3.14
                    end namespace
                `;
                const fileContentWithComment = `
                    namespace Alpha.Beta
                        const PI = 3.14 ' comment
                    end namespace
                `;
                let mainFile: BrsFile = program.setFile<BrsFile>('source/namespace.bs', fileContent);
                validateFile(mainFile);
                // Just added a comment!
                mainFile = program.setFile<BrsFile>('source/namespace.bs', fileContentWithComment);
                validateFile(mainFile);
                let runtimeChanges = mainFile.providedSymbols.changes.get(SymbolTypeFlag.runtime);
                expect(runtimeChanges.size).to.eq(0);
            });
        });
    });

    describe('propertyHints', () => {

        it('extracts property names for completion', () => {
            const file = program.setFile<BrsFile>('source/main.brs', `
                function main(arg as string)
                    aa1 = {
                        "sprop1": 0,
                        prop1: 1
                                prop2: {
                            prop3: 2
                        }
                    }
                    aa2 = {
                        prop4: {
                            prop5: 5,
                            "sprop2": 0,
                            prop6: 6
                        },
                        prop7: 7
                    }
                    calling({
                        prop8: 8,
                        prop9: 9
                    })
                    aa1.field1 = 1
                    aa1.field2.field3 = 2
                    calling(aa2.field4, 3 + aa2.field5.field6)
                end function
            `);

            const expected = [
                'field1', 'field2', 'field3', 'field4', 'field5', 'field6',
                'prop1', 'prop2', 'prop3', 'prop4', 'prop5', 'prop6', 'prop7', 'prop8', 'prop9'
            ];

            const { propertyHints } = file['_cachedLookups'];
            expect(Object.keys(propertyHints).sort()).to.deep.equal(expected, 'Initial hints');
        });

        it('extracts property names matching JavaScript reserved names', () => {
            const file = program.setFile<BrsFile>('source/main.brs', `
                function main(arg as string)
                    aa1 = {
                        "constructor": 0,
                        constructor: 1
                                valueOf: {
                            toString: 2
                        }
                    }
                    aa1.constructor = 1
                    aa1.valueOf.toString = 2
                end function
            `);

            const expected = [
                'constructor', 'tostring', 'valueof'
            ];

            const { propertyHints } = file['_cachedLookups'];
            expect(Object.keys(propertyHints).sort()).to.deep.equal(expected, 'Initial hints');
        });

        it('allows built-in types for class members', () => {
            program.setFile<BrsFile>('source/main.bs', `
                class MyBase
                    regex as roRegex
                    node as roSGNodeLabel

                    sub outputMatches(textInput as string)
                        matches = m.regex.match(textInput)
                        if matches.count() > 1
                            m.node.text = matches[1]
                        else
                            m.node.text = "no match"
                        end if
                    end sub

                    function getLabelParent() as roSGNode
                        return m.node.getParent()
                    end function
                end class
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('allows types on lhs of assignments', async () => {
            await testTranspile(`
                sub foo(node as roSGNode)
                    nodeParent as roSGNode = node.getParent()
                    text as string = nodeParent.id
                    print text
                end sub
            `, `
                sub foo(node as dynamic)
                    nodeParent = node.getParent()
                    text = nodeParent.id
                    print text
                end sub
            `);
        });

        //fails at the specific length of statement including leading tabs and spaces
        it('allows long statements', () => {
            program.setFile('source/main.bs', `function request()\r\nhzzzzandleInterceptedScreenDataaaaaaaaaaainterceptedScreenData() 'bs:disable-line \r\nend function`);
            program.validate();
            expectZeroDiagnostics(program);

            program.setFile('source/main.bs', `function request()\r\n\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\thandleInterceptedScreenDataaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa(m._aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaainterceptedScreenData) 'bs:disable-line \r\nend function`);
            program.validate();
            expectZeroDiagnostics(program);

            program.setFile('source/main.bs', `function request()\r\n\t\t\t\thandleInterceptedScreenData(m._aaaaaaainterceptedScreenData) 'bs:disable-line 1140\r\nend function`);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('allows typecast statements', async () => {
            await testTranspile(`
                typecast m as whatever

                sub foo(node as object)
                    print node[m.keyProp]
                end sub

                interface whatever
                    keyProp as string
                end interface
            `, `
                'typecast m as whatever

                sub foo(node as object)
                    print node[m.keyProp]
                end sub
            `);
        });

        describe('inline interfaces', () => {
            it('transpiles to "dynamic"', async () => {
                await testTranspile(`
                    function foo(input as {name as string}) as {id as string}
                        output as {id as string} = {id: input.name}
                        return output
                    end function
                    `, `
                    function foo(input as dynamic) as dynamic
                        output = {
                            id: input.name
                        }
                        return output
                    end function
                `);
            });
        });

        describe('type statements interfaces', () => {
            it('transpiles statement to nothing', async () => {
                await testTranspile(`
                     type number = integer or float

                    sub foo()
                        print "hello"
                    end sub
                `, `
                    sub foo()
                        print "hello"
                    end sub
                `);
            });

            it('transpiles type statement to dynamic', async () => {
                //v1 transpiles unknown / composite types to `dynamic` (master used `object`)
                //(see "allows union types for primitives" earlier in this file)
                await testTranspile(`
                     type number = integer or float

                    sub foo(node as number)
                        print node[m.keyProp]
                    end sub
                `, `
                    sub foo(node as dynamic)
                        print node[m.keyProp]
                    end sub
                `);
            });
        });

        describe('for each loop with types', () => {
            it('transpiles to untyped for each', async () => {
                await testTranspile(`
                    sub foo(items as string[])
                        for each item as string in items
                            print item
                        end for
                    end sub
                `, `
                    sub foo(items as dynamic)
                        for each item in items
                            print item
                        end for
                    end sub
                `);
            });
        });

        describe('typed functions in type expressions', () => {
            it('transpiles to function', async () => {
                await testTranspile(`
                    function test(func as function(name as string, num as integer) as integer) as integer
                        return func("hello", 123)
                    end function
                `, `
                    function test(func as Function) as integer
                        return func("hello", 123)
                    end function
                `);
            });
        });
    });

    it('allows up to 63 function params', () => {
        program.setFile('source/main.bs', `
            function test(p1 = 1, p2 = 2, p3 = 3, p4 = 4, p5 = 5, p6 = 6, p7 = 7, p8 = 8, p9 = 9, p10 = 10, p11 = 11, p12 = 12, p13 = 13, p14 = 14, p15 = 15, p16 = 16, p17 = 17, p18 = 18, p19 = 19, p20 = 20, p21 = 21, p22 = 22, p23 = 23, p24 = 24, p25 = 25, p26 = 26, p27 = 27, p28 = 28, p29 = 29, p30 = 30, p31 = 31, p32 = 32, p33 = 33, p34 = 34, p35 = 35, p36 = 36, p37 = 37, p38 = 38, p39 = 39, p40 = 40, p41 = 41, p42 = 42, p43 = 43, p44 = 44, p45 = 45, p46 = 46, p47 = 47, p48 = 48, p49 = 49, p50 = 50, p51 = 51, p52 = 52, p53 = 53, p54 = 54, p55 = 55, p56 = 56, p57 = 57, p58 = 58, p59 = 59, p60 = 60, p61 = 61, p62 = 62, p63 = 63)
            end function
        `);
        program.validate();
        expectZeroDiagnostics(program);
    });

    it('flags functions having 64 parameters', () => {
        program.setFile('source/main.bs', `
            function test(p1 = 1, p2 = 2, p3 = 3, p4 = 4, p5 = 5, p6 = 6, p7 = 7, p8 = 8, p9 = 9, p10 = 10, p11 = 11, p12 = 12, p13 = 13, p14 = 14, p15 = 15, p16 = 16, p17 = 17, p18 = 18, p19 = 19, p20 = 20, p21 = 21, p22 = 22, p23 = 23, p24 = 24, p25 = 25, p26 = 26, p27 = 27, p28 = 28, p29 = 29, p30 = 30, p31 = 31, p32 = 32, p33 = 33, p34 = 34, p35 = 35, p36 = 36, p37 = 37, p38 = 38, p39 = 39, p40 = 40, p41 = 41, p42 = 42, p43 = 43, p44 = 44, p45 = 45, p46 = 46, p47 = 47, p48 = 48, p49 = 49, p50 = 50, p51 = 51, p52 = 52, p53 = 53, p54 = 54, p55 = 55, p56 = 56, p57 = 57, p58 = 58, p59 = 59, p60 = 60, p61 = 61, p62 = 62, p63 = 63, p64 = 64)
            end function
        `);
        program.validate();
        expectDiagnostics(program, [{
            ...DiagnosticMessages.tooManyCallableParameters(64, 63),
            location: { range: util.createRange(1, 638, 1, 641) }
        }]);
    });

    it('flags functions having 65 parameters', () => {
        program.setFile('source/main.bs', `
            function test(p1 = 1, p2 = 2, p3 = 3, p4 = 4, p5 = 5, p6 = 6, p7 = 7, p8 = 8, p9 = 9, p10 = 10, p11 = 11, p12 = 12, p13 = 13, p14 = 14, p15 = 15, p16 = 16, p17 = 17, p18 = 18, p19 = 19, p20 = 20, p21 = 21, p22 = 22, p23 = 23, p24 = 24, p25 = 25, p26 = 26, p27 = 27, p28 = 28, p29 = 29, p30 = 30, p31 = 31, p32 = 32, p33 = 33, p34 = 34, p35 = 35, p36 = 36, p37 = 37, p38 = 38, p39 = 39, p40 = 40, p41 = 41, p42 = 42, p43 = 43, p44 = 44, p45 = 45, p46 = 46, p47 = 47, p48 = 48, p49 = 49, p50 = 50, p51 = 51, p52 = 52, p53 = 53, p54 = 54, p55 = 55, p56 = 56, p57 = 57, p58 = 58, p59 = 59, p60 = 60, p61 = 61, p62 = 62, p63 = 63, p64 = 64, p65 = 65)
            end function
        `);
        program.validate();
        expectDiagnostics(program, [{
            ...DiagnosticMessages.tooManyCallableParameters(65, 63),
            location: { range: util.createRange(1, 638, 1, 641) }
        }, {
            ...DiagnosticMessages.tooManyCallableParameters(65, 63),
            location: { range: util.createRange(1, 648, 1, 651) }
        }]);
    });

    describe('function variable limit', () => {
        function buildLocals(prefix: string, count: number, indent = '') {
            const lines = [] as string[];
            for (let index = 0; index < count; index++) {
                lines.push(`${indent}${prefix}${index} = ${index}`);
            }
            return lines;
        }

        function buildParameters(count: number) {
            const names = [] as string[];
            for (let index = 0; index < count; index++) {
                names.push(`p${index}`);
            }
            return names.join(', ');
        }

        function buildFunction(options: { parameterCount?: number; localCount: number; extraLines?: string[]; name?: string }) {
            return [
                `function ${options.name ?? 'main'}(${buildParameters(options.parameterCount ?? 0)})`,
                ...buildLocals('v', options.localCount),
                ...options.extraLines ?? [],
                'end function'
            ].join('\n');
        }

        function validateSource(source: string, fileName = 'source/main.brs') {
            program.setFile(fileName, source);
            program.validate();
        }

        it('allows 253 local variables', () => {
            validateSource(buildFunction({ localCount: 253 }));
            expectZeroDiagnostics(program);
        });

        it('flags 254 local variables', () => {
            validateSource(buildFunction({ localCount: 254 }));
            expectDiagnostics(program, [
                DiagnosticMessages.tooManyFunctionVariables(254, FunctionExpression.MaximumVariables)
            ]);
        });

        it('counts parameters toward the limit', () => {
            validateSource(buildFunction({ parameterCount: 63, localCount: 190 }));
            expectZeroDiagnostics(program);
        });

        it('flags parameters plus locals over the limit', () => {
            validateSource(buildFunction({ parameterCount: 63, localCount: 191 }));
            expectDiagnostics(program, [
                DiagnosticMessages.tooManyFunctionVariables(254, FunctionExpression.MaximumVariables)
            ]);
        });

        it('counts case-insensitive duplicates and reassignments once', () => {
            validateSource(buildFunction({
                localCount: 253,
                extraLines: ['V0 = 1', 'v0 = 2', 'v1 = v1 + 1', 'v2 += 1']
            }));
            expectZeroDiagnostics(program);
        });

        it('does not count member assignments', () => {
            validateSource(buildFunction({
                localCount: 253,
                extraLines: ['m.foo = 1', 'm["bar"] = 2', 'm.baz.qux = 3']
            }));
            expectZeroDiagnostics(program);
        });

        it('counts for and for each loop variables', () => {
            const loopLines = ['for i = 0 to 1', 'end for', 'for each item in []', 'end for'];
            validateSource(buildFunction({ localCount: 251, extraLines: loopLines }));
            expectZeroDiagnostics(program);
        });

        it('flags when for and for each loop variables push the count over', () => {
            const loopLines = ['for i = 0 to 1', 'end for', 'for each item in []', 'end for'];
            validateSource(buildFunction({ localCount: 252, extraLines: loopLines }));
            expectDiagnostics(program, [
                DiagnosticMessages.tooManyFunctionVariables(254, FunctionExpression.MaximumVariables)
            ]);
        });

        it('counts catch variables', () => {
            const tryLines = ['try', 'v0 = 1', 'catch e', 'end try'];
            validateSource(buildFunction({ localCount: 252, extraLines: tryLines }));
            expectZeroDiagnostics(program);
        });

        it('flags when a catch variable pushes the count over', () => {
            const tryLines = ['try', 'v0 = 1', 'catch e', 'end try'];
            validateSource(buildFunction({ localCount: 253, extraLines: tryLines }));
            expectDiagnostics(program, [
                DiagnosticMessages.tooManyFunctionVariables(254, FunctionExpression.MaximumVariables)
            ]);
        });

        it('gives each anonymous function its own limit', () => {
            validateSource([
                'function main()',
                ...buildLocals('v', 252),
                'f = function()',
                ...buildLocals('a', 253),
                'end function',
                'end function'
            ].join('\n'));
            expectZeroDiagnostics(program);
        });

        it('flags an anonymous function over the limit inside the anonymous function', () => {
            validateSource([
                'function main()',
                'f = function()',
                ...buildLocals('a', 254),
                'end function',
                'end function'
            ].join('\n'));
            //line 0 is `function main()`, line 1 is `f = function()`, `a253` is the 254th local on line 255
            expectDiagnostics(program, [{
                ...DiagnosticMessages.tooManyFunctionVariables(254, FunctionExpression.MaximumVariables),
                location: { range: util.createRange(255, 0, 255, 4) }
            }]);
        });

        it('counts the variable an anonymous function is assigned to in the parent', () => {
            validateSource([
                'function main()',
                ...buildLocals('v', 253),
                'f = function()',
                'end function',
                'end function'
            ].join('\n'));
            expectDiagnostics(program, [{
                ...DiagnosticMessages.tooManyFunctionVariables(254, FunctionExpression.MaximumVariables),
                location: { range: util.createRange(254, 0, 254, 1) }
            }]);
        });

        it('does not add nested function variables to the parent', () => {
            validateSource([
                'function main()',
                ...buildLocals('v', 252),
                'f = function()',
                ...buildLocals('a', 254),
                'end function',
                'end function'
            ].join('\n'));
            //only the nested function is over the limit, and `a253` is on line 507
            expectDiagnostics(program, [{
                ...DiagnosticMessages.tooManyFunctionVariables(254, FunctionExpression.MaximumVariables),
                location: { range: util.createRange(507, 0, 507, 4) }
            }]);
        });

        it('allows many functions that are each at the limit', () => {
            const functions = [] as string[];
            for (let index = 0; index < 5; index++) {
                functions.push(buildFunction({ name: `func${index}`, localCount: 253 }));
            }
            validateSource(functions.join('\n'));
            expectZeroDiagnostics(program);
        });

        it('reports the range of the first variable over the limit', () => {
            validateSource([
                'function main()',
                ...buildLocals('v', 253),
                'overLimitFirst = 1',
                'overLimitSecond = 2',
                'end function'
            ].join('\n'));
            //`overLimitFirst` is the 254th variable, which sits on line 254
            expectDiagnostics(program, [{
                ...DiagnosticMessages.tooManyFunctionVariables(255, FunctionExpression.MaximumVariables),
                location: { range: util.createRange(254, 0, 254, 14) }
            }]);
        });

        it('counts a new dim variable', () => {
            validateSource(buildFunction({ localCount: 252, extraLines: ['dim arr[5]'] }));
            expectZeroDiagnostics(program);
        });

        it('flags a new dim variable over the limit', () => {
            validateSource(buildFunction({ localCount: 253, extraLines: ['dim arr[5]'] }));
            expectDiagnostics(program, [DiagnosticMessages.tooManyFunctionVariables(254, FunctionExpression.MaximumVariables)]);
        });

        it('does not count dim of an existing variable', () => {
            validateSource(buildFunction({ localCount: 253, extraLines: ['dim v1[3]'] }));
            expectZeroDiagnostics(program);
        });

        it('flags a new incremented variable over the limit', () => {
            validateSource(buildFunction({ localCount: 253, extraLines: ['newName++'] }));
            expectDiagnosticsIncludes(program, [DiagnosticMessages.tooManyFunctionVariables(254, FunctionExpression.MaximumVariables)]);
        });

        it('does not count incrementing an existing variable', () => {
            validateSource(buildFunction({ localCount: 253, extraLines: ['v1++'] }));
            expectZeroDiagnostics(program);
        });

        it('flags a new augmented assignment variable over the limit', () => {
            validateSource(buildFunction({ localCount: 253, extraLines: ['newName += 1'] }));
            expectDiagnosticsIncludes(program, [DiagnosticMessages.tooManyFunctionVariables(254, FunctionExpression.MaximumVariables)]);
        });

        it('counts a typecast catch variable', () => {
            const tryLines = ['try', 'v0 = 1', 'catch e as roException', 'end try'];
            validateSource(buildFunction({ localCount: 253, extraLines: tryLines }), 'source/main.bs');
            expectDiagnostics(program, [DiagnosticMessages.tooManyFunctionVariables(254, FunctionExpression.MaximumVariables)]);
        });

        it('checks class methods', () => {
            validateSource([
                'class Widget',
                'sub run()',
                ...buildLocals('v', 254),
                'end sub',
                'end class'
            ].join('\n'), 'source/main.bs');
            expectDiagnostics(program, [DiagnosticMessages.tooManyFunctionVariables(254, FunctionExpression.MaximumVariables)]);
        });

        it('checks functions inside namespaces', () => {
            validateSource([
                'namespace alpha',
                buildFunction({ localCount: 254 }),
                'end namespace'
            ].join('\n'), 'source/main.bs');
            expectDiagnostics(program, [DiagnosticMessages.tooManyFunctionVariables(254, FunctionExpression.MaximumVariables)]);
        });

        it('does not count variables assigned only in a false conditional compile branch', () => {
            validateSource(buildFunction({
                localCount: 253,
                extraLines: ['#if false', 'hiddenName = 1', '#end if']
            }), 'source/main.bs');
            //no variable limit error, just the hint that fades the branch
            expectDiagnostics(program, [
                DiagnosticMessages.inactiveConditionalCompileBranch()
            ]);
        });

        it('reports the limit for a .bs file', () => {
            validateSource(buildFunction({ localCount: 254 }), 'source/main.bs');
            expectDiagnostics(program, [
                DiagnosticMessages.tooManyFunctionVariables(254, FunctionExpression.MaximumVariables)
            ]);
        });
    });

    describe('function goto label limit', () => {
        function buildLabels(count: number, prefix = 'label') {
            const lines = [] as string[];
            for (let index = 0; index < count; index++) {
                lines.push(`${prefix}${index}:`);
            }
            return lines;
        }

        function buildGotos(count: number, prefix = 'label') {
            const lines = [] as string[];
            for (let index = 0; index < count; index++) {
                lines.push(`if flag then goto ${prefix}${index}`);
            }
            return lines;
        }

        function buildFunction(options: { labelCount: number; targetedCount: number; name?: string; extraLines?: string[] }) {
            return [
                `function ${options.name ?? 'main'}(flag)`,
                ...buildGotos(options.targetedCount),
                ...buildLabels(options.labelCount),
                ...options.extraLines ?? [],
                'end function'
            ].join('\n');
        }

        function validateSource(source: string, fileName = 'source/main.brs') {
            program.setFile(fileName, source);
            program.validate();
        }

        it('allows 256 targeted labels', () => {
            validateSource(buildFunction({ labelCount: 256, targetedCount: 256 }));
            expectZeroDiagnostics(program);
        });

        it('flags 257 targeted labels', () => {
            validateSource(buildFunction({ labelCount: 257, targetedCount: 257 }));
            expectDiagnostics(program, [
                DiagnosticMessages.tooManyGotoLabels(257, FunctionExpression.MaximumGotoLabels)
            ]);
        });

        it('does not count labels that are never targeted', () => {
            validateSource([
                'function main(flag)',
                'if flag then goto label0',
                'if flag then goto label1',
                ...buildLabels(1000),
                'end function'
            ].join('\n'));
            expectZeroDiagnostics(program);
        });

        it('allows many gotos to the same label', () => {
            const gotoLines = [] as string[];
            for (let index = 0; index < 2000; index++) {
                gotoLines.push('if flag then goto target');
            }
            validateSource([
                'function main(flag)',
                ...gotoLines,
                'target:',
                'end function'
            ].join('\n'));
            expectZeroDiagnostics(program);
        });

        it('counts label name case variants once', () => {
            validateSource([
                'function main(flag)',
                ...buildGotos(255),
                'if flag then goto Label255',
                'if flag then goto LABEL255',
                'if flag then goto label255',
                ...buildLabels(256),
                'end function'
            ].join('\n'));
            expectZeroDiagnostics(program);
        });

        it('counts the goto in an if block', () => {
            validateSource([
                'function main(flag)',
                ...buildGotos(256),
                'if flag then',
                'goto label256',
                'end if',
                ...buildLabels(257),
                'end function'
            ].join('\n'));
            expectDiagnostics(program, [
                DiagnosticMessages.tooManyGotoLabels(257, FunctionExpression.MaximumGotoLabels)
            ]);
        });

        it('counts a label for each loop whose continue is transpiled into a goto', () => {
            program.options.minFirmwareVersion = '11.0.0';
            validateSource([
                'function main(flag)',
                ...buildGotos(255),
                'for i = 0 to 1',
                'continue for',
                'end for',
                'for j = 0 to 1',
                'continue for',
                'end for',
                ...buildLabels(255),
                'end function'
            ].join('\n'), 'source/main.bs');
            expectDiagnostics(program, [
                DiagnosticMessages.tooManyGotoLabels(257, FunctionExpression.MaximumGotoLabels)
            ]);
        });

        it('counts one label for a loop with several continues', () => {
            program.options.minFirmwareVersion = '11.0.0';
            validateSource([
                'function main(flag)',
                ...buildGotos(255),
                'for i = 0 to 1',
                'if flag then continue for',
                'if flag then continue for',
                'end for',
                ...buildLabels(255),
                'end function'
            ].join('\n'), 'source/main.bs');
            expectZeroDiagnostics(program);
        });

        it('does not count continue when the firmware supports it natively', () => {
            program.options.minFirmwareVersion = '12.0.0';
            validateSource([
                'function main(flag)',
                ...buildGotos(256),
                'for i = 0 to 1',
                'continue for',
                'end for',
                ...buildLabels(256),
                'end function'
            ].join('\n'), 'source/main.bs');
            expectZeroDiagnostics(program);
        });

        it('counts nested anonymous functions separately', () => {
            validateSource([
                'function main(flag)',
                ...buildGotos(256),
                ...buildLabels(256),
                'inner = function(flag)',
                ...buildGotos(256, 'inner'),
                ...buildLabels(256, 'inner'),
                'end function',
                'end function'
            ].join('\n'));
            expectZeroDiagnostics(program);
        });

        it('flags only the anonymous function that is over the limit', () => {
            validateSource([
                'function main(flag)',
                'if flag then goto outerLabel',
                'outerLabel:',
                'inner = function(flag)',
                ...buildGotos(257, 'inner'),
                ...buildLabels(257, 'inner'),
                'end function',
                'end function'
            ].join('\n'));
            expectDiagnostics(program, [
                DiagnosticMessages.tooManyGotoLabels(257, FunctionExpression.MaximumGotoLabels)
            ]);
        });

        it('does not count gotos in a false conditional compile block', () => {
            validateSource(buildFunction({
                labelCount: 257,
                targetedCount: 256,
                extraLines: ['#if false', 'if flag then goto label256', '#end if']
            }), 'source/main.bs');
            expectDiagnostics(program, [
                DiagnosticMessages.inactiveConditionalCompileBranch()
            ]);
        });

        it('reports the limit for a .bs file', () => {
            validateSource(buildFunction({ labelCount: 257, targetedCount: 257 }), 'source/main.bs');
            expectDiagnostics(program, [
                DiagnosticMessages.tooManyGotoLabels(257, FunctionExpression.MaximumGotoLabels)
            ]);
        });

        it('reports the label token of the first goto to the 257th distinct label', () => {
            validateSource([
                'function main(flag)',
                ...buildGotos(256),
                'if flag then goto label5',
                'if flag then goto label256',
                'if flag then goto label256',
                ...buildLabels(257),
                'end function'
            ].join('\n'));
            // line 0 is the function, gotos 0-255 are lines 1-256, label5 is line 257, first label256 is line 258
            expectDiagnostics(program, [{
                ...DiagnosticMessages.tooManyGotoLabels(257, FunctionExpression.MaximumGotoLabels),
                location: { range: util.createRange(258, 18, 258, 26) }
            }]);
        });

        it('reports a total other than 257', () => {
            validateSource(buildFunction({ labelCount: 300, targetedCount: 300 }));
            expectDiagnostics(program, [
                DiagnosticMessages.tooManyGotoLabels(300, FunctionExpression.MaximumGotoLabels)
            ]);
        });
    });

    describe('file literal limit', function() {
        this.timeout(10000);
        const limit = maximumLiteralsPerType;

        function buildAssignments(count: number, buildValue: (index: number) => string, startIndex = 0) {
            const lines = [] as string[];
            for (let index = startIndex; index < startIndex + count; index++) {
                lines.push(`v = ${buildValue(index)}`);
            }
            return lines;
        }

        function wrapInFunction(lines: string[], functionName = 'main') {
            return [`function ${functionName}()`, ...lines, 'end function'].join('\n');
        }

        function validateSource(source: string, fileName = 'source/main.brs') {
            program.setFile(fileName, source);
            program.validate();
        }

        it('allows 65535 distinct integers', () => {
            validateSource(wrapInFunction(buildAssignments(limit, index => `${index}`)));
            expectZeroDiagnostics(program);
        });

        it('flags 65536 distinct integers', () => {
            validateSource(wrapInFunction(buildAssignments(limit + 1, index => `${index}`)));
            expectDiagnostics(program, [
                DiagnosticMessages.tooManyLiterals(65536, 'integer', limit)
            ]);
        });

        it('counts repeated values once', () => {
            validateSource(wrapInFunction([
                ...buildAssignments(limit, index => `${index}`),
                ...buildAssignments(100, index => `${index}`)
            ]));
            expectZeroDiagnostics(program);
        });

        it('treats decimal and hex spellings of the same integer as one value', () => {
            validateSource(wrapInFunction([
                ...buildAssignments(limit, index => `${index}`),
                'v = &h1',
                'v = &hFFFE',
                'v = 1%'
            ]));
            expectZeroDiagnostics(program);
        });

        it('keeps the pools for different types separate', () => {
            validateSource(wrapInFunction([
                ...buildAssignments(limit, index => `${index}`),
                'v = "text"',
                'v = 1.5',
                'v = 1.5#',
                'v = 1&'
            ]));
            expectZeroDiagnostics(program);
        });

        it('flags the string pool over its limit', () => {
            validateSource(wrapInFunction(buildAssignments(limit + 1, index => `"s${index}"`)));
            expectDiagnostics(program, [
                DiagnosticMessages.tooManyLiterals(65536, 'string', limit)
            ]);
        });

        it('allows the string pool at its limit', () => {
            validateSource(wrapInFunction(buildAssignments(limit, index => `"s${index}"`)));
            expectZeroDiagnostics(program);
        });

        it('treats strings that differ only by case as distinct', () => {
            validateSource(wrapInFunction([
                ...buildAssignments(limit - 1, index => `"s${index}"`),
                'v = "a"',
                'v = "A"'
            ]));
            expectDiagnostics(program, [
                DiagnosticMessages.tooManyLiterals(65536, 'string', limit)
            ]);
        });

        it('allows the float pool at its limit and flags one more', () => {
            validateSource(wrapInFunction(buildAssignments(limit, index => `${index}.5`)));
            expectZeroDiagnostics(program);

            program.setFile('source/main.brs', wrapInFunction(buildAssignments(limit + 1, index => `${index}.5`)));
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.tooManyLiterals(65536, 'float', limit)
            ]);
        });

        it('flags the double pool over its limit', () => {
            validateSource(wrapInFunction(buildAssignments(limit + 1, index => `${index}.5#`)));
            expectDiagnostics(program, [
                DiagnosticMessages.tooManyLiterals(65536, 'double', limit)
            ]);
        });

        it('flags the longinteger pool over its limit', () => {
            validateSource(wrapInFunction(buildAssignments(limit + 1, index => `${index}&`)));
            expectDiagnostics(program, [
                DiagnosticMessages.tooManyLiterals(65536, 'longinteger', limit)
            ]);
        });

        it('does not count true, false, or invalid', () => {
            validateSource(wrapInFunction([
                ...buildAssignments(limit, index => `${index}`),
                'v = true',
                'v = false',
                'v = invalid'
            ]));
            expectZeroDiagnostics(program);
        });

        it('shares the pool between functions in a file', () => {
            validateSource([
                wrapInFunction(buildAssignments(32767, index => `${index}`), 'first'),
                wrapInFunction(buildAssignments(32768, index => `${index}`, 32767), 'second')
            ].join('\n'));
            expectZeroDiagnostics(program);
        });

        it('flags functions whose distinct values sum past the limit', () => {
            validateSource([
                wrapInFunction(buildAssignments(32768, index => `${index}`), 'first'),
                wrapInFunction(buildAssignments(32768, index => `${index}`, 32768), 'second')
            ].join('\n'));
            expectDiagnostics(program, [
                DiagnosticMessages.tooManyLiterals(65536, 'integer', limit)
            ]);
        });

        it('counts the same values in two functions once', () => {
            validateSource([
                wrapInFunction(buildAssignments(limit, index => `${index}`), 'first'),
                wrapInFunction(buildAssignments(limit, index => `${index}`), 'second')
            ].join('\n'));
            expectZeroDiagnostics(program);
        });

        it('shares the pool with anonymous functions', () => {
            validateSource(wrapInFunction([
                ...buildAssignments(limit, index => `${index}`),
                'f = function()',
                'v = 70000',
                'end function'
            ]));
            expectDiagnostics(program, [
                DiagnosticMessages.tooManyLiterals(65536, 'integer', limit)
            ]);
        });

        it('keeps separate files independent', () => {
            program.setFile('source/first.brs', wrapInFunction(buildAssignments(limit, index => `${index}`), 'first'));
            program.setFile('source/second.brs', wrapInFunction(buildAssignments(limit, index => `${index}`), 'second'));
            program.validate();
            expectZeroDiagnostics(program);
        });

        describe('default parameter values', () => {
            const tooManyIntegers = () => [DiagnosticMessages.tooManyLiterals(65536, 'integer', limit)];
            const tooManyStrings = () => [DiagnosticMessages.tooManyLiterals(65536, 'string', limit)];

            it('counts a new integer default', () => {
                validateSource([
                    wrapInFunction(buildAssignments(limit, index => `${index}`, 1000)),
                    'function b(p = 70000)',
                    'end function'
                ].join('\n'));
                expectDiagnostics(program, tooManyIntegers());
            });

            it('does not count an integer default already in the pool', () => {
                validateSource([
                    wrapInFunction(buildAssignments(limit, index => `${index}`, 1000)),
                    'function b(p = 1000)',
                    'end function'
                ].join('\n'));
                expectZeroDiagnostics(program);
            });

            it('counts a new string default', () => {
                validateSource([
                    wrapInFunction(buildAssignments(limit, index => `"s${index}"`)),
                    'function c(s = "brandNewDefault")',
                    'end function'
                ].join('\n'));
                expectDiagnostics(program, tooManyStrings());
            });

            it('counts the default of an anonymous function', () => {
                validateSource(wrapInFunction([
                    ...buildAssignments(limit, index => `${index}`),
                    'f = function(p = 70001)',
                    'end function'
                ]));
                expectDiagnostics(program, tooManyIntegers());
            });

            it('counts the literals of an expression default', () => {
                validateSource([
                    wrapInFunction(buildAssignments(limit - 1, index => `${index}`, 1000)),
                    'function d(p = 70002 + 1)',
                    'end function'
                ].join('\n'));
                expectDiagnostics(program, tooManyIntegers());
            });

            it('counts a nested function default once', () => {
                validateSource(wrapInFunction([
                    ...buildAssignments(limit - 1, index => `${index}`),
                    'f = function(a = 70000)',
                    'end function'
                ]));
                expectZeroDiagnostics(program);
            });
        });

        it('counts equal float values written differently once', () => {
            validateSource(wrapInFunction([
                'v = 1.5',
                'v = 1.50',
                'v = 15e-1',
                ...buildAssignments(limit - 1, index => `${index + 2}.5`)
            ]));
            expectZeroDiagnostics(program);
        });

        it('does not count literals in a false conditional compile branch', () => {
            validateSource(wrapInFunction([
                ...buildAssignments(limit, index => `${index}`),
                '#if false',
                'v = 70000',
                '#end if'
            ]), 'source/main.bs');
            expectDiagnostics(program, [
                DiagnosticMessages.inactiveConditionalCompileBranch()
            ]);
        });

        describe('brighterscript source literals', () => {
            const tooManyIntegers = () => [DiagnosticMessages.tooManyLiterals(65536, 'integer', limit)];
            const tooManyStrings = (distinctCount = 65536) => [DiagnosticMessages.tooManyLiterals(distinctCount, 'string', limit)];

            it('counts SOURCE_LINE_NUM as a new integer', () => {
                validateSource(wrapInFunction([
                    ...buildAssignments(limit, index => `${index}`),
                    'v = SOURCE_LINE_NUM'
                ]), 'source/main.bs');
                expectDiagnostics(program, tooManyIntegers());
            });

            it('does not count SOURCE_LINE_NUM when its line number is already in the pool', () => {
                validateSource(wrapInFunction([
                    'v = SOURCE_LINE_NUM',
                    ...buildAssignments(limit, index => `${index}`)
                ]), 'source/main.bs');
                expectZeroDiagnostics(program);
            });

            it('counts two SOURCE_LINE_NUM on the same line once', () => {
                validateSource(wrapInFunction([
                    ...buildAssignments(limit - 1, index => `${index}`),
                    'v = [SOURCE_LINE_NUM, SOURCE_LINE_NUM]'
                ]), 'source/main.bs');
                expectZeroDiagnostics(program);
            });

            it('counts SOURCE_LINE_NUM on different lines separately', () => {
                validateSource(wrapInFunction([
                    ...buildAssignments(limit - 1, index => `${index}`),
                    'v = SOURCE_LINE_NUM',
                    'v = SOURCE_LINE_NUM'
                ]), 'source/main.bs');
                expectDiagnostics(program, tooManyIntegers());
            });

            it('counts SOURCE_FILE_PATH as new strings', () => {
                validateSource(wrapInFunction([
                    ...buildAssignments(limit, index => `"s${index}"`),
                    'v = SOURCE_FILE_PATH'
                ]), 'source/main.bs');
                expectDiagnostics(program, tooManyStrings(65537));
            });

            it('counts PKG_PATH as a new string', () => {
                validateSource(wrapInFunction([
                    ...buildAssignments(limit, index => `"s${index}"`),
                    'v = PKG_PATH'
                ]), 'source/main.bs');
                expectDiagnostics(program, tooManyStrings());
            });

            it('does not count PKG_PATH when its value is already in the pool', () => {
                validateSource(wrapInFunction([
                    'v = "pkg:/source/main.brs"',
                    ...buildAssignments(limit - 1, index => `"s${index}"`),
                    'v = PKG_PATH'
                ]), 'source/main.bs');
                expectZeroDiagnostics(program);
            });

            it('counts the string part of PKG_LOCATION', () => {
                validateSource(wrapInFunction([
                    ...buildAssignments(limit, index => `"s${index}"`),
                    'v = PKG_LOCATION'
                ]), 'source/main.bs');
                expectDiagnostics(program, tooManyStrings());
            });

            it('counts SOURCE_LOCATION as new strings', () => {
                validateSource(wrapInFunction([
                    ...buildAssignments(limit, index => `"s${index}"`),
                    'v = SOURCE_LOCATION'
                ]), 'source/main.bs');
                expectDiagnostics(program, tooManyStrings(65537));
            });

            it('counts FUNCTION_NAME and SOURCE_FUNCTION_NAME as strings', () => {
                validateSource(wrapInFunction([
                    ...buildAssignments(limit, index => `"s${index}"`),
                    'v = FUNCTION_NAME'
                ]), 'source/main.bs');
                expectDiagnostics(program, tooManyStrings());

                validateSource(wrapInFunction([
                    ...buildAssignments(limit, index => `"s${index}"`),
                    'v = SOURCE_FUNCTION_NAME'
                ]), 'source/main.bs');
                expectDiagnostics(program, tooManyStrings());
            });

            it('does not count FUNCTION_NAME when the function name is already in the pool', () => {
                validateSource(wrapInFunction([
                    'v = "main"',
                    ...buildAssignments(limit - 1, index => `"s${index}"`),
                    'v = FUNCTION_NAME'
                ]), 'source/main.bs');
                expectZeroDiagnostics(program);
            });

            it('does not count source literals in a false conditional compile branch', () => {
                validateSource(wrapInFunction([
                    ...buildAssignments(limit, index => `${index}`),
                    '#if false',
                    'v = SOURCE_LINE_NUM',
                    '#end if'
                ]), 'source/main.bs');
                expectDiagnostics(program, [
                    DiagnosticMessages.inactiveConditionalCompileBranch()
                ]);
            });

            it('counts a source literal in an anonymous function once, in the shared pool', () => {
                validateSource(wrapInFunction([
                    ...buildAssignments(limit, index => `${index}`),
                    'f = function()',
                    'v = SOURCE_LINE_NUM',
                    'end function'
                ]), 'source/main.bs');
                expectDiagnostics(program, tooManyIntegers());
            });

            it('counts LINE_NUM as a new integer in a .bs file', () => {
                validateSource(wrapInFunction([
                    'v = LINE_NUM',
                    ...buildAssignments(limit, index => `${index}`, 1000)
                ]), 'source/main.bs');
                expectDiagnostics(program, tooManyIntegers());
            });

            it('counts the line number of PKG_LOCATION as an integer', () => {
                validateSource(wrapInFunction([
                    'v = PKG_LOCATION',
                    ...buildAssignments(limit, index => `${index}`, 1000)
                ]), 'source/main.bs');
                expectDiagnostics(program, tooManyIntegers());
            });

            it('does not count PKG_LOCATION again when its line number is already in the pool', () => {
                validateSource(wrapInFunction([
                    'v = PKG_LOCATION',
                    ...buildAssignments(limit, index => `${index}`, 2)
                ]), 'source/main.bs');
                expectZeroDiagnostics(program);
            });

            describe('LINE_NUM in a .brs file', () => {
                it('counts LINE_NUM as a new integer', () => {
                    validateSource(wrapInFunction([
                        'x = LINE_NUM',
                        ...buildAssignments(limit, index => `${index}`, 1000)
                    ]));
                    expectDiagnostics(program, tooManyIntegers());
                });

                it('counts two LINE_NUM on the same line once', () => {
                    validateSource(wrapInFunction([
                        'x = [LINE_NUM, LINE_NUM]',
                        ...buildAssignments(limit - 1, index => `${index}`, 1000)
                    ]));
                    expectZeroDiagnostics(program);
                });

                it('counts LINE_NUM on different lines separately', () => {
                    validateSource(wrapInFunction([
                        'x = LINE_NUM',
                        'x = LINE_NUM',
                        ...buildAssignments(limit - 1, index => `${index}`, 1000)
                    ]));
                    expectDiagnostics(program, tooManyIntegers());
                });

                it('does not count LINE_NUM when its line number is already in the pool', () => {
                    validateSource(wrapInFunction([
                        'x = LINE_NUM',
                        ...buildAssignments(limit, index => `${index}`, 2)
                    ]));
                    expectZeroDiagnostics(program);
                });

                it('stores the line number modulo 65536', () => {
                    //the last fill value sits on line 65536, so LINE_NUM on line 65537 stores 1, which is already in the pool
                    validateSource(wrapInFunction([
                        ...buildAssignments(limit, index => `${index}`, 1),
                        'x = LINE_NUM'
                    ]));
                    expectZeroDiagnostics(program);
                });

                it('stores 0 for LINE_NUM on line 65536', () => {
                    validateSource(wrapInFunction([
                        ...buildAssignments(limit - 1, index => `${index}`, 1),
                        'x = LINE_NUM'
                    ]));
                    expectZeroDiagnostics(program);

                    validateSource(wrapInFunction([
                        ...buildAssignments(limit - 1, index => `${index}`, 1),
                        'x = LINE_NUM : y = 70000'
                    ]));
                    expectDiagnostics(program, tooManyIntegers());
                });
            });

            it('does not count source literals in a .brs file, where they are not replaced', () => {
                validateSource(wrapInFunction([
                    ...buildAssignments(limit, index => `${index}`),
                    'v = SOURCE_LINE_NUM'
                ]), 'source/main.brs');
                expectDiagnostics(program, [
                    DiagnosticMessages.cannotFindName('SOURCE_LINE_NUM')
                ]);
            });

            it('counts the same literals that transpile emits', () => {
                const sourceLiteralLines = [
                    'v = SOURCE_FILE_PATH',
                    'v = SOURCE_LINE_NUM',
                    'v = FUNCTION_NAME',
                    'v = SOURCE_FUNCTION_NAME',
                    'v = SOURCE_NAMESPACE_NAME',
                    'v = SOURCE_NAMESPACE_ROOT_NAME',
                    'v = SOURCE_LOCATION',
                    'v = PKG_PATH',
                    'v = PKG_LOCATION',
                    'v = LINE_NUM'
                ];
                const file = program.setFile<BrsFile>('source/main.bs', [
                    'function main()',
                    ...sourceLiteralLines,
                    '    f = function()',
                    ...sourceLiteralLines,
                    '        g = function()',
                    ...sourceLiteralLines,
                    '        end function',
                    '    end function',
                    'end function',
                    'namespace alpha.beta',
                    '    function inNamespace()',
                    ...sourceLiteralLines,
                    '        f = function()',
                    ...sourceLiteralLines,
                    '        end function',
                    '    end function',
                    '    class Widget',
                    '        sub method()',
                    ...sourceLiteralLines,
                    '        end sub',
                    '    end class',
                    'end namespace'
                ].join('\n'));
                program.validate();

                const sourceLiterals = file.ast.findChildren<SourceLiteralExpression>(isSourceLiteralExpression, { walkMode: WalkMode.visitAllRecursive });
                expect(sourceLiterals).to.have.lengthOf(sourceLiteralLines.length * 6);
                //make sure every source literal kind is covered, so a new one can't silently skip this check
                expect(
                    [...new Set(sourceLiterals.map(x => x.tokens.value.kind))].sort()
                ).to.eql(
                    [...BrighterScriptSourceLiterals, TokenKind.LineNumLiteral].sort()
                );

                const validator = new BrsFileValidator({ program: program, file: file });
                for (const sourceLiteral of sourceLiterals) {
                    const transpiled = sourceLiteral.transpile(new BrsTranspileState(file)).map(x => x.toString()).join('');
                    const parts = validator['getSourceLiteralReplacements'](sourceLiteral, file);
                    let expected = parts.length > 0
                        ? parts.map(part => (part.type === 'string' ? `"${part.value}"` : `${part.value}`)).join(' + ')
                        : sourceLiteral.tokens.value.text;
                    if (sourceLiteral.tokens.value.kind === TokenKind.PkgLocationLiteral) {
                        expected += ' + str(LINE_NUM)';
                    }
                    expect(expected, `${sourceLiteral.tokens.value.text} on line ${sourceLiteral.location.range.start.line + 1}`).to.eql(transpiled);
                }
            });
        });

        describe('string keys and indexes', () => {
            function fillStringPool() {
                return buildAssignments(limit, index => `"s${index}"`);
            }

            it('counts a quoted associative array key with a new string', () => {
                validateSource(wrapInFunction([...fillStringPool(), 'v = { "newQuotedKey": 1 }']));
                expectDiagnostics(program, [
                    DiagnosticMessages.tooManyLiterals(65536, 'string', limit)
                ]);
            });

            it('does not count an unquoted associative array key', () => {
                validateSource(wrapInFunction([...fillStringPool(), 'v = { newKeyName: 1 }']));
                expectZeroDiagnostics(program);
            });

            it('does not count a quoted associative array key that reuses an existing string', () => {
                validateSource(wrapInFunction([...fillStringPool(), 'v = { "s5": 1 }']));
                expectZeroDiagnostics(program);
            });

            it('dedupes a quoted key against a string literal', () => {
                validateSource(wrapInFunction([...fillStringPool(), 'v = { "s5": "s6" }', 'v = "s7"']));
                expectZeroDiagnostics(program);
            });

            it('counts a string used as an index in a get', () => {
                validateSource(wrapInFunction([...fillStringPool(), 'v = m["brandNewKey"]']));
                expectDiagnostics(program, [
                    DiagnosticMessages.tooManyLiterals(65536, 'string', limit)
                ]);
            });

            it('counts a string used as an index in a set', () => {
                validateSource(wrapInFunction([...fillStringPool(), 'm["brandNewKey2"] = true']));
                expectDiagnostics(program, [
                    DiagnosticMessages.tooManyLiterals(65536, 'string', limit)
                ]);
            });

            it('does not count a dotted property name', () => {
                validateSource(wrapInFunction([...fillStringPool(), 'o = {}', 'o.someNewProp = 1']));
                expectZeroDiagnostics(program);
            });

            it('does not count quoted keys in a false conditional compile branch', () => {
                validateSource(wrapInFunction([
                    ...fillStringPool(),
                    '#if false',
                    'v = { "newQuotedKey": 1 }',
                    '#end if'
                ]), 'source/main.bs');
                expectDiagnostics(program, [
                    DiagnosticMessages.inactiveConditionalCompileBranch()
                ]);
            });
        });

        it('counts template string text parts in a .bs file', () => {
            validateSource(wrapInFunction([
                ...buildAssignments(limit, index => `"s${index}"`),
                'v = `template`'
            ]), 'source/main.bs');
            expectDiagnostics(program, [
                DiagnosticMessages.tooManyLiterals(65536, 'string', limit)
            ]);
        });

        /* eslint-disable no-template-curly-in-string */
        describe('template strings and tagged templates', () => {
            const tooManyIntegers = (distinctCount = 65536) => [DiagnosticMessages.tooManyLiterals(distinctCount, 'integer', limit)];
            const tooManyStrings = (distinctCount = 65536) => [DiagnosticMessages.tooManyLiterals(distinctCount, 'string', limit)];
            //integers 1000 and up, so the char codes of the escapes below are not already in the pool
            const fillIntegers = () => buildAssignments(limit, index => `${index}`, 1000);
            const fillStrings = (count = limit) => buildAssignments(count, index => `"s${index}"`);
            const validateWithTag = (lines: string[]) => {
                validateSource(wrapInFunction(lines) + '\nfunction tag(strings, values)\nend function', 'source/main.bs');
            };

            it('does not count the empty text around an expression in a template string', () => {
                //`${x}` transpiles to `(bslib_toString(x))`, with no empty strings
                validateSource(wrapInFunction([
                    ...fillStrings(),
                    'x = 1',
                    'v = `${x}`'
                ]), 'source/main.bs');
                expectZeroDiagnostics(program);
            });

            it('counts the text on both sides of an expression in a template string', () => {
                validateSource(wrapInFunction([
                    ...fillStrings(limit - 1),
                    'x = 1',
                    'v = `before${x}after`'
                ]), 'source/main.bs');
                expectDiagnostics(program, tooManyStrings());
            });

            it('counts a string literal inside a template string expression', () => {
                validateSource(wrapInFunction([
                    ...fillStrings(),
                    'v = `${"inner"}`'
                ]), 'source/main.bs');
                expectDiagnostics(program, tooManyStrings());
            });

            it('counts an escape in a template string as its char code integer', () => {
                //`\n` transpiles to `chr(10)`
                validateSource(wrapInFunction([
                    ...fillIntegers(),
                    'v = `a\\nb`'
                ]), 'source/main.bs');
                expectDiagnostics(program, tooManyIntegers());
            });

            it('does not count an escape whose char code is already in the pool', () => {
                validateSource(wrapInFunction([
                    ...buildAssignments(limit, index => `${index}`),
                    'v = `a\\nb`'
                ]), 'source/main.bs');
                expectZeroDiagnostics(program);
            });

            it('counts the same escape twice once', () => {
                validateSource(wrapInFunction([
                    ...buildAssignments(limit - 1, index => `${index}`, 1000),
                    'v = `a\\nb\\nc`'
                ]), 'source/main.bs');
                expectZeroDiagnostics(program);
            });

            it('counts a quote in a template string as chr(34)', () => {
                validateSource(wrapInFunction([
                    ...fillIntegers(),
                    'v = `say "hi"`'
                ]), 'source/main.bs');
                expectDiagnostics(program, tooManyIntegers());
            });

            it('counts a newline in a multiline template string as chr(10)', () => {
                validateSource(wrapInFunction([
                    ...fillIntegers(),
                    'v = `one',
                    'two`'
                ]), 'source/main.bs');
                expectDiagnostics(program, tooManyIntegers());
            });

            it('counts the text of a tagged template', () => {
                validateWithTag([
                    ...fillStrings(),
                    'v = tag`tagged text`'
                ]);
                expectDiagnostics(program, tooManyStrings());
            });

            it('counts the empty strings a tagged template keeps', () => {
                //tag`${x}` transpiles to `tag(["", ""], [x])`
                validateWithTag([
                    ...fillStrings(),
                    'x = 1',
                    'v = tag`${x}`'
                ]);
                expectDiagnostics(program, tooManyStrings());
            });

            it('does not count the empty strings of a tagged template when "" is already in the pool', () => {
                validateWithTag([
                    'v = ""',
                    ...fillStrings(limit - 1),
                    'x = 1',
                    'v = tag`${x}`'
                ]);
                expectZeroDiagnostics(program);
            });

            it('counts an escape in a tagged template as its char code integer', () => {
                validateWithTag([
                    ...fillIntegers(),
                    'v = tag`a\\nb`'
                ]);
                expectDiagnostics(program, tooManyIntegers());
            });
        });

        /* eslint-enable no-template-curly-in-string */

        describe('regex literals', () => {
            it('counts roRegex, the pattern, and the flags as strings', () => {
                //`/abc/i` transpiles to `CreateObject("roRegex", "abc", "i")`
                validateSource(wrapInFunction([
                    ...buildAssignments(limit, index => `"s${index}"`),
                    'v = /abc/i'
                ]), 'source/main.bs');
                expectDiagnostics(program, [DiagnosticMessages.tooManyLiterals(65538, 'string', limit)]);
            });

            it('counts the empty flags string of a regex without flags', () => {
                validateSource(wrapInFunction([
                    'v = "roRegex"',
                    'v = "abc"',
                    ...buildAssignments(limit - 2, index => `"s${index}"`),
                    'v = /abc/'
                ]), 'source/main.bs');
                expectDiagnostics(program, [DiagnosticMessages.tooManyLiterals(65536, 'string', limit)]);
            });

            it('counts a quote in a regex pattern as chr(34)', () => {
                validateSource(wrapInFunction([
                    ...buildAssignments(limit, index => `${index}`, 1000),
                    'v = /a"b/'
                ]), 'source/main.bs');
                expectDiagnostics(program, [DiagnosticMessages.tooManyLiterals(65536, 'integer', limit)]);
            });
        });

        describe('callfunc', () => {
            it('counts the callfunc method name as a string', () => {
                //`m.node@.doThing()` transpiles to `m.node.callfunc("doThing")`
                validateSource(wrapInFunction([
                    ...buildAssignments(limit, index => `"s${index}"`),
                    'm.node@.doThing()'
                ]), 'source/main.bs');
                expectDiagnostics(program, [DiagnosticMessages.tooManyLiterals(65536, 'string', limit)]);
            });

            it('does not count the method name when it is already in the pool', () => {
                validateSource(wrapInFunction([
                    'v = "doThing"',
                    ...buildAssignments(limit - 1, index => `"s${index}"`),
                    'm.node@.doThing()'
                ]), 'source/main.bs');
                expectZeroDiagnostics(program);
            });
        });

        it('counts the same literals in a .bs file as the device sees in its transpiled output', async () => {
            //the device compiles the transpiled .brs, so the .bs pools must match the pools of that output
            const getPools = (targetProgram: Program, file: BrsFile) => {
                const validator = new BrsFileValidator({ program: targetProgram, file: file });
                validator.process();
                const pools = validator['literalPools'];
                return Object.keys(pools).sort().map(poolName => {
                    return { poolName: poolName, values: [...pools[poolName].values].sort() };
                });
            };
            const bsFile = program.setFile<BrsFile>('source/main.bs', `
                function main()
                    x = 1
                    v = \`plain text\`
                    v = \`a\${x}b\`
                    v = \`\${x}\`
                    v = \`line1\\nline2\`
                    v = \`say "hi"\`
                    v = \`one
                    two\`
                    v = tag\`a\${x}b\`
                    v = tag\`\\n\${x}\`
                    v = tag\`\`
                    v = /abc/ix
                    v = /a"b/
                    v = /"start and end"/m
                    m.node@.doThing(1)
                    m.node@.doOther()
                    v = x = 1 ? "yes" : "no"
                    v = x ?? "fallback"
                    v = m?.a?["key"]
                end function
                function tag(strings, values)
                end function
            `);
            program.validate();
            expectZeroDiagnostics(program);

            const transpiledProgram = new Program({ rootDir: rootDir });
            try {
                const brsFile = transpiledProgram.setFile<BrsFile>('source/main.brs', (await program.getTranspiledFileContents(bsFile.srcPath)).code);
                transpiledProgram.validate();
                expect(getPools(program, bsFile)).to.eql(getPools(transpiledProgram, brsFile));
            } finally {
                transpiledProgram.dispose();
            }
        });

        it('reports the limit for a .bs file', () => {
            validateSource(wrapInFunction(buildAssignments(limit + 1, index => `${index}`)), 'source/main.bs');
            expectDiagnostics(program, [
                DiagnosticMessages.tooManyLiterals(65536, 'integer', limit)
            ]);
        });

        it('reports the range of the first literal over the limit', () => {
            validateSource(wrapInFunction(buildAssignments(limit + 2, index => `${index}`)));
            //line 0 is the function line, so the 65536th distinct value (index 65535) sits on line 65536
            expectDiagnostics(program, [{
                ...DiagnosticMessages.tooManyLiterals(65537, 'integer', limit),
                location: { range: util.createRange(limit + 1, 4, limit + 1, 4 + `${limit}`.length) }
            }]);
        });

        it('reports one diagnostic per type that is over', () => {
            validateSource(wrapInFunction([
                ...buildAssignments(limit + 1, index => `${index}`),
                ...buildAssignments(limit + 1, index => `"s${index}"`)
            ]));
            expectDiagnostics(program, [
                DiagnosticMessages.tooManyLiterals(65536, 'integer', limit),
                DiagnosticMessages.tooManyLiterals(65536, 'string', limit)
            ]);
        });
    });

    it('handles deprecated .setPort() on rourltransfer', () => {
        program.setFile('source/main.bs', `
            function main()
                url = createObject("roUrlTransfer") as roUrlTransfer
                url.setPort(80)
            end function
        `);
        program.validate();
        expectDiagnostics(program, [
            {
                ...DiagnosticMessages.itemIsDeprecated(),
                // url.|setPort|(80)
                location: { range: util.createRange(3, 20, 3, 27) }
            }
        ]);
    });

    describe('getClosestExpression', () => {
        it('returns undefined for missing Position', () => {
            const file = program.setFile<BrsFile>('source/main.bs', `
                sub Main()
                    if true THEN
                        print "works"
                    end if
                end sub
            `);
            expect(file.getClosestExpression(undefined)).to.be.undefined;
        });

        it('returns the closest expression at Position', () => {
            const file = program.setFile<BrsFile>('source/main.bs', `
                sub Main()
                    if true THEN
                        print "works"
                    end if
                end sub
            `);
            expect(file.getClosestExpression({ line: 3, character: 34 })).to.be.instanceOf(LiteralExpression);
        });
    });

    describe('token lookups', () => {
        function getFile(newline: string) {
            return program.setFile<BrsFile>('source/main.brs', [
                'sub main()',
                '    abc = 1',
                '',
                '    xyz = 2',
                'end sub'
            ].join(newline));
        }

        for (const [name, newline] of [['LF', '\n'], ['CRLF', '\r\n']]) {
            describe(name, () => {
                it('getTokenAt finds the token at, or touching, the position', () => {
                    const file = getFile(newline);
                    expect(file.getTokenAt(util.createPosition(1, 4)).text).to.eql('abc');
                    //the end of a token is inclusive
                    expect(file.getTokenAt(util.createPosition(1, 7)).text).to.eql('abc');
                    //the first token on a line, not the previous line's newline
                    expect(file.getTokenAt(util.createPosition(3, 4)).text).to.eql('xyz');
                    expect(file.getTokenAt(util.createPosition(4, 0)).kind).to.eql(TokenKind.EndSub);
                    //an empty line has only its newline
                    expect(file.getTokenAt(util.createPosition(2, 0)).kind).to.eql(TokenKind.Newline);
                    //past the end of the file
                    expect(file.getTokenAt(util.createPosition(99, 0))).to.be.undefined;
                });

                it('getCurrentOrNextTokenAt finds the next token after the position', () => {
                    const file = getFile(newline);
                    expect(file.getCurrentOrNextTokenAt(util.createPosition(1, 0)).text).to.eql('abc');
                    expect(file.getCurrentOrNextTokenAt(util.createPosition(1, 4)).text).to.eql('=');
                });

                it('getClosestToken finds the token at the position, or the one before it', () => {
                    const file = getFile(newline);
                    expect(file.getClosestToken(util.createPosition(1, 5)).text).to.eql('abc');
                    //in the leading whitespace of a line, so the previous token is the newline before it
                    expect(file.getClosestToken(util.createPosition(3, 1)).kind).to.eql(TokenKind.Newline);
                    //past the end of the file
                    expect(file.getClosestToken(util.createPosition(99, 0)).kind).to.eql(TokenKind.Eof);
                });
            });
        }
    });

});
