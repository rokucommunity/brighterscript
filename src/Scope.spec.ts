import { expect } from './chai-config.spec';
import * as sinonImport from 'sinon';
import { Position, Range } from 'vscode-languageserver';
import util, { standardizePath as s } from './util';
import { DiagnosticMessages } from './DiagnosticMessages';
import { Program } from './Program';
import { ParseMode } from './parser/Parser';
import PluginInterface from './PluginInterface';
import { expectDiagnostics, expectZeroDiagnostics, trim } from './testHelpers.spec';
import type { BrsFile } from './files/BrsFile';
import type { NamespaceStatement } from './parser/Statement';
import type { OnScopeValidateEvent } from './interfaces';

describe('Scope', () => {
    let sinon = sinonImport.createSandbox();
    let rootDir = process.cwd();
    let program: Program;
    beforeEach(() => {
        program = new Program({
            rootDir: rootDir
        });
        program.createSourceScope();
    });
    afterEach(() => {
        sinon.restore();
        program.dispose();
    });

    it('getEnumMemberFileLink does not crash on undefined name', () => {
        program.setFile('source/main.bs', ``);
        const scope = program.getScopesForFile('source/main.bs')[0];
        scope.getEnumMemberFileLink(null as any);
        //test passes if this doesn't explode
    });

    it('does not mark namespace functions as collisions with stdlib', () => {
        program.setFile(`source/main.bs`, `
            namespace a
                function constructor()
                end function
            end namespace
        `);

        program.validate();
        expectZeroDiagnostics(program);
    });

    it('builds symbol table with namespace-relative entries', () => {
        const file = program.setFile<BrsFile>('source/alpha.bs', `
            namespace alpha
                class Beta
                end class
            end namespace
            namespace alpha
                class Charlie extends Beta
                end class
                function createBeta()
                    return new Beta()
                end function
            end namespace
        `);
        program.setFile('source/main.bs', `
            function main()
                alpha.createBeta()
                thing = new alpha.Beta()
            end function
        `);
        program.validate();
        const scope = program.getScopesForFile('source/alpha.bs')[0];
        scope.linkSymbolTable();
        const symbolTable = file.parser.references.namespaceStatements[1].body.getSymbolTable();
        //the symbol table should contain the relative names for all items in this namespace across the entire scope
        expect(
            symbolTable.hasSymbol('Beta')
        ).to.be.true;
        expect(
            symbolTable.hasSymbol('Charlie')
        ).to.be.true;
        expect(
            symbolTable.hasSymbol('createBeta')
        ).to.be.true;

        expectZeroDiagnostics(program);
    });

    it('handles variables with javascript prototype names', () => {
        program.setFile('source/main.brs', `
            sub main()
                constructor = true
            end sub
        `);
        program.validate();
        expectZeroDiagnostics(program);
    });

    it('flags parameter with same name as namespace', () => {
        program.setFile('source/main.bs', `
            namespace NameA.NameB
            end namespace
            sub main(nameA)
            end sub
        `);
        program.validate();
        expectDiagnostics(program, [
            DiagnosticMessages.parameterMayNotHaveSameNameAsNamespace('nameA')
        ]);
    });

    it('flags parameter with same name as a sub namespace part', () => {
        program.setFile('source/main.bs', `
            namespace alpha
                sub test(lineHeight as integer)
                end sub
            end namespace

            namespace alpha.lineHeight
            end namespace
        `);
        program.validate();
        expectDiagnostics(program, [{
            //sub test(|lineHeight| as integer)
            message: DiagnosticMessages.parameterMayNotHaveSameNameAsNamespace('lineHeight').message,
            range: util.createRange(2, 25, 2, 35)
        }]);
    });

    it('flags assignments with same name as namespace', () => {
        program.setFile('source/main.bs', `
            namespace NameA.NameB
            end namespace
            sub main()
                namea = 2
                NAMEA += 1
            end sub
        `);
        program.validate();
        expectDiagnostics(program, [
            {
                ...DiagnosticMessages.variableMayNotHaveSameNameAsNamespace('namea'),
                range: util.createRange(4, 16, 4, 21)
            },
            {
                ...DiagnosticMessages.variableMayNotHaveSameNameAsNamespace('NAMEA'),
                range: util.createRange(5, 16, 5, 21)
            },
            {
                ...DiagnosticMessages.itemCannotBeUsedAsVariable('namespace'),
                range: util.createRange(5, 16, 5, 21)
            }
        ]);
    });

    it('allows adding diagnostics', () => {
        const source = program.getScopeByName('source');
        const expected = [{
            message: 'message',
            file: undefined,
            range: undefined
        }];
        source.addDiagnostics(expected);
        expectDiagnostics(source, expected);
    });

    it('allows getting all scopes', () => {
        const scopes = program.getScopes();
        expect(scopes.length).to.equal(2);
    });

    describe('addFile', () => {
        it('detects callables from all loaded files', () => {
            const sourceScope = program.getScopeByName('source');

            program.setFile(`source/main.brs`, `
                sub Main()

                end sub

                sub ActionA()
                end sub
            `);
            program.setFile(`source/lib.brs`, `
                sub ActionB()
                end sub
            `);

            program.validate();

            expect(sourceScope.getOwnFiles().map(x => x.srcPath).sort()).eql([
                s`${rootDir}/source/lib.brs`,
                s`${rootDir}/source/main.brs`
            ]);
            expectZeroDiagnostics(program);
            expect(sourceScope.getOwnCallables()).is.lengthOf(3);
            expect(sourceScope.getAllCallables()).is.length.greaterThan(3);
        });

        it('picks up new callables', () => {
            program.setFile('source/file.brs', '');
            //we have global callables, so get that initial number
            let originalLength = program.getScopeByName('source').getAllCallables().length;

            program.setFile('source/file.brs', `
                function DoA()
                    print "A"
                end function

                function DoA()
                    print "A"
                end function
            `);
            expect(program.getScopeByName('source').getAllCallables().length).to.equal(originalLength + 2);
        });
    });

    describe('removeFile', () => {
        it('removes callables from list', () => {
            //add the file
            let file = program.setFile(`source/file.brs`, `
                function DoA()
                    print "A"
                end function
            `);
            let initCallableCount = program.getScopeByName('source').getAllCallables().length;

            //remove the file
            program.removeFile(file.srcPath);
            expect(program.getScopeByName('source').getAllCallables().length).to.equal(initCallableCount - 1);
        });
    });

    describe('validate', () => {
        it('Validates not too many callfunc argument count', () => {
            program.options.autoImportComponentScript = true;
            program.setFile(`components/myComponent.bs`, `
                function myFunc(a, b, c, d, e)
                    return true
                end function
            `);
            program.setFile(`components/myComponent.xml`, `
                <component name="MyComponent" extends="Group">
                    <interface>
                        <function name="myFunc" />
                    </interface>
                </component>
            `);
            program.setFile(`components/main.bs`, `
                sub init()
                    m.mc@.callFunc(1,2,3,4,5)
                end sub
            `);
            program.setFile(`components/main.xml`, `
                <component name="MainScene" extends="Scene">
                    <children>
                        <MyComponent id="mc" />
                    </children>
                </component>
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('Validates too many callfunc argument count', () => {
            program.options.autoImportComponentScript = true;
            program.setFile(`components/myComponent.bs`, `
                function myFunc(a, b, c, d, e, f)
                    return true
                end function
            `);
            program.setFile(`components/myComponent.xml`, `
                <component name="MyComponent" extends="Group">
                    <interface>
                        <function name="myFunc" />
                    </interface>
                </component>
            `);
            program.setFile(`components/main.bs`, `
                sub init()
                    m.mc@.callFunc(1,2,3,4,5,6)
                end sub
            `);
            program.setFile(`components/main.xml`, `
                <component name="MainScene" extends="Scene">
                    <children>
                        <MyComponent id="mc" />
                    </children>
                </component>
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.callfuncHasToManyArgs(6)
            ]);
        });

        it('diagnostics are assigned to correct child scope', () => {
            program.options.autoImportComponentScript = true;
            program.setFile('components/constants.bs', `
                namespace constants.alpha.beta
                    const charlie = "charlie"
                end namespace
            `);

            program.setFile('components/ButtonBase.xml', `<component name="ButtonBase" extends="Scene" />`);

            const buttonPrimary = program.setFile('components/ButtonPrimary.bs', `
                import "constants.bs"
                sub init()
                    print constants.alpha.delta.charlie
                end sub
            `);
            program.setFile('components/ButtonPrimary.xml', `<component name="ButtonPrimary" extends="ButtonBase" />`);

            const buttonSecondary = program.setFile('components/ButtonSecondary.bs', `
                import "constants.bs"
                sub init()
                    print constants.alpha.delta.charlie
                end sub
            `);
            program.setFile('components/ButtonSecondary.xml', `<component name="ButtonSecondary" extends="ButtonBase" />`);

            program.validate();
            expectDiagnostics(program, [
                {
                    message: DiagnosticMessages.cannotFindName('delta').message,
                    file: {
                        srcPath: buttonPrimary.srcPath
                    },
                    relatedInformation: [{
                        message: `Not defined in scope '${s('components/ButtonPrimary.xml')}'`
                    }]
                }, {
                    message: DiagnosticMessages.cannotFindName('delta').message,
                    file: {
                        srcPath: buttonSecondary.srcPath
                    },
                    relatedInformation: [{
                        message: `Not defined in scope '${s('components/ButtonSecondary.xml')}'`
                    }]
                }
            ]);
        });

        it('recognizes dimmed vars', () => {
            program.setFile(`source/file.brs`, `
                function buildArray(numItems)
                    dim result[3]
                    for i = 0 to numItems
                        result.push(i)
                    end for
                    return result
                end function
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('detects unknown namespace names', () => {
            program.setFile('source/main.bs', `
                sub main()
                    Name1.thing()
                    Name2.thing()
                end sub
                namespace Name1
                    sub thing()
                    end sub
                end namespace
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.cannotFindName('Name2')
            ]);
        });

        it('detects namespace-relative namespace name used like a variable', () => {
            program.setFile('source/main.bs', `
                namespace Alpha.Beta
                    namespace Charlie
                    end namespace

                    sub test()
                        thing = Charlie
                        thing = Alpha.Beta.Charlie
                    end sub
                end namespace
            `);
            program.validate();
            expectDiagnostics(program, [{
                ...DiagnosticMessages.itemCannotBeUsedAsVariable('namespace'),
                range: util.createRange(6, 32, 6, 39)
            }, {
                ...DiagnosticMessages.itemCannotBeUsedAsVariable('namespace'),
                range: util.createRange(7, 32, 7, 50)
            }]);
        });

        it('flags assignment with same name as a sub namespace part', () => {
            program.setFile('source/main.bs', `
                namespace alpha
                    sub test()
                        lineHeight = 1
                    end sub
                end namespace

                namespace alpha.lineHeight
                end namespace
            `);
            program.validate();
            expectDiagnostics(program, [{
                //|lineHeight| = 1
                message: DiagnosticMessages.variableMayNotHaveSameNameAsNamespace('lineHeight').message,
                range: util.createRange(3, 24, 3, 34)
            }]);
        });

        it('flags local vars with same name as a sub namespace part', () => {
            program.setFile('source/main.bs', `
                namespace alpha
                    sub test()
                        print lineHeight
                    end sub
                end namespace

                namespace alpha.lineHeight
                    const lg = 1.75
                    const md = 1.5
                    const sm = 1.25
                    const xs = 1.0
                end namespace
            `);
            program.validate();
            expectDiagnostics(program, [{
                //print |lineHeight|
                message: DiagnosticMessages.itemCannotBeUsedAsVariable('namespace').message,
                range: util.createRange(3, 30, 3, 40)
            }]);
        });

        it('accepts namespace names in their transpiled form in .brs files', () => {
            program.setFile('source/ns.bs', `
                namespace MyNamespace
                    sub foo()
                    end sub
                end namespace

                namespace A.B.C
                    sub ga()
                    end sub
                end namespace
            `);
            program.setFile('source/main.brs', `
                sub main()
                    MyNamespace_foo()
                    A_B_C_ga()
                end sub
            `);
            program.setFile('source/main.xml', `
                <?xml version="1.0" encoding="UTF-8"?>
                    <component name="MyComponent" extends="Group">
                    <script type="text/brightscript" uri="main.brs"/>
                    <script type="text/brightscript" uri="ns.bs"/>
                </component>
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('Validates NOT too deep nested files', () => {
            program.setFile('source/folder2/folder3/folder4/folder5/folder6/folder7/main.brs', ``);
            program.setFile('source/folder2/folder3/folder4/folder5/folder6/folder7/main2.bs', ``);
            program.setFile('components/folder2/folder3/folder4/folder5/folder6/folder7/ButtonSecondary.xml', `<component name="ButtonSecondary" extends="ButtonBase" />`);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('Validates too deep nested files', () => {
            program.setFile('source/folder2/folder3/folder4/folder5/folder6/folder7/folder8/main.brs', ``);
            program.setFile('source/folder2/folder3/folder4/folder5/folder6/folder7/folder8/main2.bs', ``);
            program.setFile('components/folder2/folder3/folder4/folder5/folder6/folder7/folder8/ButtonSecondary.xml', `<component name="ButtonSecondary" extends="ButtonBase" />`);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.detectedTooDeepFileSource(8),
                DiagnosticMessages.detectedTooDeepFileSource(8),
                DiagnosticMessages.detectedTooDeepFileSource(8)
            ]);
        });

        it('detects unknown namespace sub-names', () => {
            program.setFile('source/main.bs', `
                sub main()
                    Name1.subname.thing()
                end sub
                namespace Name1
                    sub thing()
                    end sub
                end namespace
            `);
            program.validate();
            expectDiagnostics(program, [{
                ...DiagnosticMessages.cannotFindName('subname', 'Name1.subname'),
                range: util.createRange(2, 26, 2, 33)
            }]);
        });

        it('detects unknown enum names', () => {
            program.setFile('source/main.bs', `
                sub main()
                    print Direction.up
                    print up.Direction
                end sub
                enum Direction
                    up
                end enum
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.cannotFindName('up')
            ]);
        });

        it('detects unknown function names', () => {
            program.setFile('source/main.bs', `
                sub main()
                    print go.toStr()
                    print go2.toStr()
                end sub

                function go()
                end function
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.cannotFindName('go2')
            ]);
        });

        it('detects unknown const in assignment operator', () => {
            program.setFile('source/main.bs', `
                sub main()
                    value = ""
                    value += constants.API_KEY
                    value += API_URL
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.cannotFindName('constants'),
                DiagnosticMessages.cannotFindName('API_URL')
            ]);
        });

        it('detects unknown local var names', () => {
            program.setFile('source/lib.bs', `
                sub libFunc(param1)
                    print param1
                    print param2
                    name1 = "bob"
                    print name1
                    print name2
                    for each item1 in param1
                        print item1
                        print item2
                    end for
                    for idx1 = 0 to 10
                        print idx1
                        print idx2
                    end for
                    try
                        print 1
                    catch ex1
                        print ex1
                        print ex2
                    end try
                end sub

                function go()
                end function
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.cannotFindName('param2'),
                DiagnosticMessages.cannotFindName('name2'),
                DiagnosticMessages.cannotFindName('item2'),
                DiagnosticMessages.cannotFindName('idx2'),
                DiagnosticMessages.cannotFindName('ex2')
            ]);
        });

        describe('createObject', () => {
            it('recognizes various scenegraph nodes', () => {
                program.setFile(`source/file.brs`, `
                    sub main()
                        scene = CreateObject("roSGScreen")
                        button = CreateObject("roSGNode", "Button")
                        list = CreateObject("roSGNode", "MarkupList")
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('recognizes valid custom components', () => {
                program.setFile('components/comp1.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Comp1" extends="Scene">
                    </component>
                `);
                program.setFile('components/comp2.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Comp2" extends="Scene">
                    </component>
                `);
                program.setFile(`source/file.brs`, `
                    sub main()
                        comp1 = CreateObject("roSGNode", "Comp1")
                        comp2 = CreateObject("roSGNode", "Comp2")
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('catches unknown roSGNodes', () => {
                program.setFile(`source/file.brs`, `
                    sub main()
                        scene = CreateObject("roSGNode", "notReal")
                        button = CreateObject("roSGNode", "alsoNotReal")
                        list = CreateObject("roSGNode", "definitelyNotReal")
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.unknownRoSGNode('notReal'),
                    DiagnosticMessages.unknownRoSGNode('alsoNotReal'),
                    DiagnosticMessages.unknownRoSGNode('definitelyNotReal')
                ]);
            });

            it('only adds a single diagnostic when the file is used in multiple scopes', () => {
                program.setFile('components/Comp1.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Comp1" extends="Scene">
                        <script type="text/brightscript" uri="lib.brs" />
                    </component>
                `);
                program.setFile('components/Comp2.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Comp2" extends="Scene">
                        <script type="text/brightscript" uri="lib.brs" />
                    </component>
                `);
                program.setFile('components/lib.brs', `
                    sub init()

                        'unknown BrightScript component
                        createObject("roDateTime_FAKE")

                        'Wrong number of params
                        createObject("roDateTime", "this param should not be here")

                        'unknown roSGNode
                        createObject("roSGNode", "Rectangle_FAKE")

                        'deprecated
                        fontMetrics = CreateObject("roFontMetrics", "someFontName")
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.unknownBrightScriptComponent('roDateTime_FAKE'),
                    DiagnosticMessages.mismatchCreateObjectArgumentCount('roDateTime', [1, 1], 2),
                    DiagnosticMessages.unknownRoSGNode('Rectangle_FAKE'),
                    DiagnosticMessages.unknownBrightScriptComponent('roFontMetrics')
                ]);
            });

            it('disregards component library components', () => {
                program.setFile(`source/file.brs`, `
                    sub main()
                        scene = CreateObject("roSGNode", "Complib1:MainScene")
                        button = CreateObject("roSGNode", "buttonlib:Button")
                        list = CreateObject("roSGNode", "listlib:List")
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('disregards non-literal args', () => {
                program.setFile(`source/file.brs`, `
                    sub main()
                        sgNodeName =  "roSGNode"
                        compNameAsVar =  "Button"
                        button = CreateObject(sgNodeName, compNameAsVar)
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('recognizes valid BrightScript components', () => {
                program.setFile(`source/file.brs`, `
                    sub main()
                        timeSpan = CreateObject("roTimespan")
                        bitmap = CreateObject("roBitmap", {width:10, height:10, AlphaEnable:false, name:"MyBitmapName"})
                        path = CreateObject("roPath", "ext1:/vid")
                        region = CreateObject("roRegion", bitmap, 20, 30, 100, 200)
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('recognizes roIntrinsicDouble', () => {
                program.setFile(`source/file.brs`, `
                    sub main()
                        intrinsicDouble = CreateObject("roIntrinsicDouble")
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('catches invalid BrightScript components', () => {
                program.setFile(`source/file.brs`, `
                    sub main()
                        timeSpan = CreateObject("Thing")
                        bitmap = CreateObject("OtherThing", {width:10, height:10, AlphaEnable:false, name:"MyBitmapName"})
                        path = CreateObject("SomethingElse", "ext1:/vid")
                        region = CreateObject("Button", bitmap, 20, 30, 100, 200)
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.unknownBrightScriptComponent('Thing'),
                    DiagnosticMessages.unknownBrightScriptComponent('OtherThing'),
                    DiagnosticMessages.unknownBrightScriptComponent('SomethingElse'),
                    DiagnosticMessages.unknownBrightScriptComponent('Button')
                ]);
            });

            it('catches wrong number of arguments', () => {
                program.setFile(`source/file.brs`, `
                    sub main()
                        button = CreateObject("roSGNode", "Button", "extraArg")
                        bitmap = CreateObject("roBitmap") ' no 2nd arg
                        timeSpan = CreateObject("roTimespan", 1, 2, 3)
                        region = CreateObject("roRegion", bitmap, 20, 30, 100) ' missing last arg
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.mismatchCreateObjectArgumentCount('roSGNode', [2], 3),
                    DiagnosticMessages.mismatchCreateObjectArgumentCount('roBitmap', [2], 1),
                    DiagnosticMessages.mismatchCreateObjectArgumentCount('roTimespan', [1], 4),
                    DiagnosticMessages.mismatchCreateObjectArgumentCount('roRegion', [6], 5)
                ]);
            });

            it('catches deprecated components', () => {
                program.setFile(`source/file.brs`, `
                    sub main()
                        fontMetrics = CreateObject("roFontMetrics", "someFontName")
                    end sub
                `);
                program.validate();
                // only care about code and `roFontMetrics` match
                expectDiagnostics(program, [
                    DiagnosticMessages.unknownBrightScriptComponent('roFontMetrics')
                ]);
            });
        });

        it('marks the scope as validated after validation has occurred', () => {
            program.setFile(`source/main.bs`, `
               sub main()
               end sub
            `);
            let lib = program.setFile(`source/lib.bs`, `
               sub libFunc()
               end sub
            `);
            expect(program.getScopesForFile(lib)[0].isValidated).to.be.false;
            program.validate();
            expect(program.getScopesForFile(lib)[0].isValidated).to.be.true;
            lib = program.setFile(`source/lib.bs`, `
                sub libFunc()
                end sub
            `);

            //scope gets marked as invalidated
            expect(program.getScopesForFile(lib)[0].isValidated).to.be.false;

        });

        it('does not mark same-named-functions in different namespaces as an error', () => {
            program.setFile(`source/main.bs`, `
                namespace NameA
                    sub alert()
                    end sub
                end namespace
                namespace NameB
                    sub alert()
                    end sub
                end namespace
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('resolves local-variable function calls', () => {
            program.setFile(`source/main.brs`, `
                sub DoSomething()
                    sayMyName = function(name as string)
                    end function

                    sayMyName()
                end sub`
            );
            program.validate();
            expectZeroDiagnostics(program);
        });

        describe('function shadowing', () => {
            it('warns when local var function has same name as stdlib function', () => {
                program.setFile(`source/main.brs`, `
                    sub main()
                        str = function(p)
                            return "override"
                        end function
                        print str(12345) 'prints "12345" (i.e. our local function is never used)
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.localVarFunctionShadowsParentFunction('stdlib'),
                    range: Range.create(2, 24, 2, 27)
                }]);
            });

            it('warns when local var has same name as built-in function', () => {
                program.setFile(`source/main.brs`, `
                    sub main()
                        str = 12345
                        print str ' prints "12345" (i.e. our local variable is allowed to shadow the built-in function name)
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('warns when local var has same name as built-in function', () => {
                program.setFile(`source/main.brs`, `
                    sub main()
                        str = 6789
                        print str(12345) ' prints "12345" (i.e. our local variable did not override the callable global function)
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('detects local function with same name as scope function', () => {
                program.setFile(`source/main.brs`, `
                    sub main()
                        getHello = function()
                            return "override"
                        end function
                        print getHello() 'prints "hello" (i.e. our local variable is never called)
                    end sub

                    function getHello()
                        return "hello"
                    end function
                `);
                program.validate();
                expectDiagnostics(program, [{
                    message: DiagnosticMessages.localVarFunctionShadowsParentFunction('scope').message,
                    range: Range.create(2, 24, 2, 32)
                }]);
            });

            it('detects local function with same name as scope function', () => {
                program.setFile(`source/main.brs`, `
                    sub main()
                        getHello = "override"
                        print getHello ' prints <Function: gethello> (i.e. local variable override does NOT work for same-scope-defined methods)
                    end sub
                    function getHello()
                        return "hello"
                    end function
                `);
                program.validate();
                expectDiagnostics(program, [{
                    message: DiagnosticMessages.localVarShadowedByScopedFunction().message,
                    range: Range.create(2, 24, 2, 32)
                }]);
            });

            it('flags top-level function named runService (any case)', () => {
                program.setFile('source/main.brs', `
                    sub main()
                    end sub
                    sub RunService()
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.reservedFunctionName('RunService'),
                    range: Range.create(3, 24, 3, 34)
                }]);
            });

            it('does not flag runService inside a namespace or as a class method', () => {
                program.setFile('source/main.bs', `
                    namespace alpha
                        sub runService()
                        end sub
                    end namespace
                    class Beta
                        sub runService()
                        end sub
                    end class
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('flags scope function with same name (but different case) as built-in function', () => {
                program.setFile('source/main.brs', `
                    sub main()
                        print str(12345) ' prints 12345 (i.e. our str() function below is ignored)
                    end sub
                    function STR(num)
                        return "override"
                    end function
                `);
                program.validate();
                expectDiagnostics(program, [{
                    message: DiagnosticMessages.scopeFunctionShadowedByBuiltInFunction().message,
                    range: Range.create(4, 29, 4, 32)
                }]);
            });
        });

        it('detects duplicate callables', () => {
            program.setFile('source/file.brs', `
                function DoA()
                    print "A"
                end function

                 function DoA()
                     print "A"
                 end function
            `);
            expectZeroDiagnostics(program);
            //validate the scope
            program.validate();
            //we should have the "DoA declared more than once" error twice (one for each function named "DoA")
            expectDiagnostics(program, [
                DiagnosticMessages.duplicateFunctionImplementation('DoA', 'source'),
                DiagnosticMessages.duplicateFunctionImplementation('DoA', 'source')
            ]);
        });

        it('detects calls to unknown callables', () => {
            program.setFile('source/file.brs', `
                function DoA()
                    DoB()
                end function
            `);
            expectZeroDiagnostics(program);
            //validate the scope
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.cannotFindFunction('DoB')
            ]);
        });

        it('recognizes known callables', () => {
            program.setFile('source/file.brs', `
                function DoA()
                    DoB()
                end function
                function DoB()
                    DoC()
                end function
            `);
            //validate the scope
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.cannotFindFunction('DoC')
            ]);
        });

        it('does not error with calls to callables in same namespace', () => {
            program.setFile('source/file.bs', `
                namespace Name.Space
                    sub a(param as string)
                        print param
                    end sub

                    sub b()
                        a("hello")
                    end sub
                end namespace
            `);
            //validate the scope
            program.validate();
            expectZeroDiagnostics(program);
        });

        //We don't currently support someObj.callSomething() format, so don't throw errors on those
        it('does not fail on object callables', () => {
            expectZeroDiagnostics(program);
            program.setFile('source/file.brs', `
               function DoB()
                    m.doSomething()
                end function
            `);
            //validate the scope
            program.validate();
            //shouldn't have any errors
            expectZeroDiagnostics(program);
        });

        it('detects calling functions with too many parameters', () => {
            program.setFile('source/file.brs', `
                sub a()
                end sub
                sub b()
                    a(1)
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.mismatchArgumentCount(0, 1).message
            ]);
        });

        it('detects calling class constructors with too many parameters', () => {
            program.setFile('source/main.bs', `
                function noop0()
                end function

                function noop1(p1)
                end function

                sub main()
                   noop0(1)
                   noop1(1,2)
                   noop1()
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.mismatchArgumentCount(0, 1),
                DiagnosticMessages.mismatchArgumentCount(1, 2),
                DiagnosticMessages.mismatchArgumentCount(1, 0)
            ]);
        });

        it('detects calling functions with too many parameters', () => {
            program.setFile('source/file.brs', `
                sub a(name)
                end sub
                sub b()
                    a()
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.mismatchArgumentCount(1, 0)
            ]);
        });

        it('allows skipping optional parameter', () => {
            program.setFile('source/file.brs', `
                sub a(name="Bob")
                end sub
                sub b()
                    a()
                end sub
            `);
            program.validate();
            //should have an error
            expectZeroDiagnostics(program);
        });

        it('shows expected parameter range in error message', () => {
            program.setFile('source/file.brs', `
                sub a(age, name="Bob")
                end sub
                sub b()
                    a()
                end sub
            `);
            program.validate();
            //should have an error
            expectDiagnostics(program, [
                DiagnosticMessages.mismatchArgumentCount('1-2', 0)
            ]);
        });

        it('handles expressions as arguments to a function', () => {
            program.setFile('source/file.brs', `
                sub a(age, name="Bob")
                end sub
                sub b()
                    a("cat" + "dog" + "mouse")
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('Catches extra arguments for expressions as arguments to a function', () => {
            program.setFile('source/file.brs', `
                sub a(age)
                end sub
                sub b()
                    a(m.lib.movies[0], 1)
                end sub
            `);
            program.validate();
            //should have an error
            expectDiagnostics(program, [
                DiagnosticMessages.mismatchArgumentCount(1, 2)
            ]);
        });

        it('handles JavaScript reserved names', () => {
            program.setFile('source/file.brs', `
                sub constructor()
                end sub
                sub toString()
                end sub
                sub valueOf()
                end sub
                sub getPrototypeOf()
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('Emits validation events', () => {
            program.setFile('source/file.brs', ``);
            program.setFile('components/comp.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="comp" extends="Scene">
                    <script uri="comp.brs"/>
                </component>
            `);
            program.setFile(s`components/comp.brs`, ``);
            const sourceScope = program.getScopeByName('source');
            const compScope = program.getScopeByName('components/comp.xml');
            program.plugins = new PluginInterface();
            const plugin = program.plugins.add({
                name: 'Emits validation events',
                beforeScopeValidate: sinon.spy(),
                onScopeValidate: sinon.spy(),
                afterScopeValidate: sinon.spy()
            });
            program.validate();
            const scopeNames = program.getScopes().map(x => x.name).filter(x => x !== 'global').sort();

            expect(plugin.beforeScopeValidate.callCount).to.equal(2);
            expect(plugin.beforeScopeValidate.calledWith(sourceScope)).to.be.true;
            expect(plugin.beforeScopeValidate.calledWith(compScope)).to.be.true;

            expect(plugin.onScopeValidate.callCount).to.equal(2);
            expect(plugin.onScopeValidate.getCalls().map(
                x => (x.args[0] as OnScopeValidateEvent).scope.name
            ).sort()).to.eql(scopeNames);

            expect(plugin.afterScopeValidate.callCount).to.equal(2);
            expect(plugin.afterScopeValidate.calledWith(sourceScope)).to.be.true;
            expect(plugin.afterScopeValidate.calledWith(compScope)).to.be.true;
        });

        describe('custom types', () => {
            it('detects an unknown function return type', () => {
                program.setFile(`source/main.bs`, `
                    function a()
                        return invalid
                    end function

                    function b() as integer
                        return 1
                    end function

                    function c() as unknownType 'error
                        return 2
                    end function

                    class myClass
                        function myClassMethod() as unknownType 'error
                            return 2
                        end function
                    end class

                    function d() as myClass
                        return new myClass()
                    end function
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.invalidFunctionReturnType('unknownType').message,
                    DiagnosticMessages.invalidFunctionReturnType('unknownType').message
                ]);
            });

            it('detects an unknown function parameter type', () => {
                program.setFile(`source/main.bs`, `
                    sub a(num as integer)
                    end sub

                    sub b(unknownParam as unknownType) 'error
                    end sub

                    class myClass
                        sub myClassMethod(unknownParam as unknownType) 'error
                        end sub
                    end class

                    sub d(obj as myClass)
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.functionParameterTypeIsInvalid('unknownParam', 'unknownType').message,
                    DiagnosticMessages.functionParameterTypeIsInvalid('unknownParam', 'unknownType').message
                ]);
            });

            it('detects an unknown field parameter type', () => {
                program.setFile(`source/main.bs`, `
                    class myClass
                        foo as unknownType 'error
                    end class

                    class myOtherClass
                        foo as unknownType 'error
                        bar as myClass
                        buz as myOtherClass
                    end class
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.cannotFindType('unknownType').message,
                    DiagnosticMessages.cannotFindType('unknownType').message
                ]);
            });

            it('supports enums and interfaces as types', () => {
                program.setFile(`source/main.bs`, `

                    interface MyInterface
                        title as string
                    end interface
                    enum myEnum
                        title = "t"
                    end enum

                    class myClass
                        foo as myInterface
                        foo2 as myEnum
                    end class
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('finds interface types', () => {
                program.setFile(`source/main.bs`, `
                    namespace MyNamespace
                        interface MyInterface
                          title as string
                        end interface

                        function bar(param as MyNamespace.MyInterface) as MyNamespace.MyInterface
                        end function

                    end namespace

                `);
                program.validate();

                expectZeroDiagnostics(program);
            });

            it('finds non-namespaced interface types', () => {
                program.setFile(`source/main.bs`, `
                    interface MyInterface
                        title as string
                    end interface

                    namespace MyNamespace
                        function bar(param as MyInterface) as MyInterface
                        end function

                    end namespace

                `);
                program.validate();

                expectZeroDiagnostics(program);
            });

            it('finds enum types', () => {
                program.setFile(`source/main.bs`, `
                    namespace MyNamespace
                        enum MyEnum
                          title = "t"
                        end enum

                        function bar(param as MyNamespace.MyEnum) as MyNamespace.MyEnum
                        end function

                    end namespace

                `);
                program.validate();

                expectZeroDiagnostics(program);
            });

            it('finds non-namespaced enum types', () => {
                program.setFile(`source/main.bs`, `
                    enum MyEnum
                        title = "t"
                    end enum

                    namespace MyNamespace
                        function bar(param as MyEnum) as MyEnum
                        end function

                    end namespace

                `);
                program.validate();

                expectZeroDiagnostics(program);
            });

            it('finds custom types inside namespaces', () => {
                program.setFile(`source/main.bs`, `
                    namespace MyNamespace
                        class MyClass
                        end class

                        function foo(param as MyClass) as MyClass
                        end function

                        function bar(param as MyNamespace.MyClass) as MyNamespace.MyClass
                        end function

                    end namespace

                `);
                program.validate();

                expectZeroDiagnostics(program);
            });

            it('finds custom types from other namespaces', () => {
                program.setFile(`source/main.bs`, `
                    namespace MyNamespace
                        class MyClass
                        end class
                    end namespace

                    function foo(param as MyNamespace.MyClass) as MyNamespace.MyClass
                    end function
                `);
                program.validate();

                expectZeroDiagnostics(program);
            });

            it('detects missing custom types from current namespaces', () => {
                program.setFile(`source/main.bs`, `
                    namespace MyNamespace
                        class MyClass
                        end class

                        function foo() as UnknownType
                        end function
                    end namespace
                `);
                program.validate();

                expectDiagnostics(program, [
                    DiagnosticMessages.invalidFunctionReturnType('UnknownType').message
                ]);
            });

            it('finds custom types from other other files', () => {
                program.setFile(`source/main.bs`, `
                    function foo(param as MyClass) as MyClass
                    end function
                `);
                program.setFile(`source/MyClass.bs`, `
                    class MyClass
                    end class
                `);
                program.validate();

                expectZeroDiagnostics(program);
            });

            it('finds custom types from other other files', () => {
                program.setFile(`source/main.bs`, `
                    function foo(param as MyNameSpace.MyClass) as MyNameSpace.MyClass
                    end function
                `);
                program.setFile(`source/MyNameSpace.bs`, `
                    namespace MyNameSpace
                      class MyClass
                      end class
                    end namespace
                `);
                program.validate();

                expectZeroDiagnostics(program);
            });

            it('detects missing custom types from another namespaces', () => {
                program.setFile(`source/main.bs`, `
                    namespace MyNamespace
                        class MyClass
                        end class
                    end namespace

                    function foo() as MyNamespace.UnknownType
                    end function
                `);
                program.validate();

                expectDiagnostics(program, [
                    DiagnosticMessages.invalidFunctionReturnType('MyNamespace.UnknownType')
                ]);
            });

            it('scopes types to correct scope', () => {
                program = new Program({ rootDir: rootDir });

                program.setFile('components/foo.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="foo" extends="Scene">
                        <script uri="foo.bs"/>
                    </component>
                `);
                program.setFile(s`components/foo.bs`, `
                    class MyClass
                    end class
                `);
                program.validate();

                expectZeroDiagnostics(program);

                program.setFile('components/bar.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="bar" extends="Scene">
                        <script uri="bar.bs"/>
                    </component>
                `);
                program.setFile(s`components/bar.bs`, `
                    function getFoo() as MyClass
                    end function
                `);
                program.validate();

                expectDiagnostics(program, [
                    DiagnosticMessages.invalidFunctionReturnType('MyClass').message
                ]);
            });

            it('can reference types from parent component', () => {
                program = new Program({ rootDir: rootDir });

                program.setFile('components/parent.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="parent" extends="Scene">
                        <script uri="parent.bs"/>
                    </component>
                `);
                program.setFile(s`components/parent.bs`, `
                    class MyClass
                    end class
                `);
                program.setFile('components/child.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="child" extends="parent">
                        <script uri="child.bs"/>
                    </component>
                `);
                program.setFile(s`components/child.bs`, `
                    function getFoo() as MyClass
                    end function
                `);

                program.validate();

                expectZeroDiagnostics(program);

            });

            it('finds type statement types', () => {
                program.setFile(`source/main.bs`, `
                    type MyType = integer or string

                    function foo(param as MyType) as MyType
                        return param
                    end function

                `);
                program.validate();

                expectZeroDiagnostics(program);
            });

            it('finds type statement types from other namespaces', () => {
                program.setFile(`source/main.bs`, `
                    namespace MyNamespace
                        type MyType = integer or string
                    end namespace

                    function foo(param as MyNamespace.MyType) as MyNamespace.MyType
                        return param
                    end function
                `);
                program.validate();

                expectZeroDiagnostics(program);
            });

            it('finds type statement types from other namespaces', () => {
                program.setFile(`source/main.bs`, `
                    namespace MyNamespace
                        type MyType = integer or string
                    end namespace

                    function foo(param as MyNamespace.MyType) as MyNamespace.MyType
                        return param
                    end function
                `);
                program.validate();

                expectZeroDiagnostics(program);
            });

            it('allows type statement types as class member properties', () => {
                program.setFile(`source/main.bs`, `
                    namespace MyNamespace
                        type MyType = integer or string
                    end namespace


                    namespace AnotherNamespace
                        class MyClass
                            prop as MyNamespace.MyType
                        end class
                    end namespace
                `);
                program.validate();

                expectZeroDiagnostics(program);
            });

        });
    });

    describe('inheritance', () => {
        it('inherits callables from parent', () => {
            program = new Program({ rootDir: rootDir });

            program.setFile('components/child.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="child" extends="parent">
                    <script uri="child.brs"/>
                </component>
            `);
            program.setFile(s`components/child.brs`, ``);
            program.validate();
            let childScope = program.getComponentScope('child')!;
            expect(childScope.getAllCallables().map(x => x.callable.name)).not.to.include('parentSub');

            program.setFile('components/parent.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="parent" extends="Scene">
                    <script uri="parent.brs"/>
                </component>
            `);
            program.setFile(s`components/parent.brs`, `
                sub parentSub()
                end sub
            `);
            program.validate();

            expect(childScope.getAllCallables().map(x => x.callable.name)).to.include('parentSub');
        });
    });

    describe('detachParent', () => {
        it('does not attach global to itself', () => {
            expect(program.globalScope.getParentScope()).not.to.exist;
        });
    });

    describe('getDefinition', () => {
        it('returns empty list when there are no files', () => {
            let file = program.setFile('source/main.brs', '');
            let scope = program.getScopeByName('source');
            expect(scope.getDefinition(file, Position.create(0, 0))).to.be.lengthOf(0);
        });
    });

    describe('getCallablesAsCompletions', () => {
        it('returns documentation when possible', () => {
            let completions = program.globalScope.getCallablesAsCompletions(ParseMode.BrightScript);
            //it should find the completions for the global scope
            expect(completions).to.be.length.greaterThan(0);
            //it should find documentation for completions
            expect(completions.filter(x => !!x.documentation)).to.have.length.greaterThan(0);
        });
    });

    describe('buildNamespaceLookup', () => {
        it('does not crash when class statement is missing `name` prop', () => {
            program.setFile<BrsFile>('source/main.bs', `
                namespace NameA
                    class
                    end class
                end namespace
            `);
            program['scopes']['source'].buildNamespaceLookup();
        });

        it('does not crash when function statement is missing `name` prop', () => {
            const file = program.setFile<BrsFile>('source/main.bs', `
                namespace NameA
                    function doSomething()
                    end function
                end namespace
            `);
            delete ((file.ast.statements[0] as NamespaceStatement).body.statements[0] as any).name;
            program.validate();
            program['scopes']['source'].buildNamespaceLookup();
        });

        it('skips allocating statement collections and symbolTable for pure-intermediate containers', () => {
            //"NameA" is only a dotted prefix here, never a leaf of any namespace declaration
            program.setFile<BrsFile>('source/main.bs', `
                namespace NameA.NameB
                    function doSomething()
                    end function
                end namespace
            `);
            const lookup = program['scopes']['source'].buildNamespaceLookup();
            const intermediate = lookup.get('namea');
            expect(intermediate).to.exist;
            expect(intermediate.statements).to.be.undefined;
            expect(intermediate.classStatements).to.be.undefined;
            expect(intermediate.functionStatements).to.be.undefined;
            expect(intermediate.enumStatements).to.be.undefined;
            expect(intermediate.constStatements).to.be.undefined;
            expect(intermediate.symbolTable).to.be.undefined;
            //namespaces is always allocated so parent-child wiring works
            expect(intermediate.namespaces).to.be.instanceOf(Map);
            expect(intermediate.namespaces.get('nameb')).to.exist;
        });

        it('only allocates the statement collections that the leaf actually populates', () => {
            //a leaf with only constants should leave classStatements/functionStatements/enumStatements undefined
            program.setFile<BrsFile>('source/main.bs', `
                namespace OnlyConsts
                    const PI = 3.14
                end namespace
            `);
            const lookup = program['scopes']['source'].buildNamespaceLookup();
            const leaf = lookup.get('onlyconsts');
            expect(leaf).to.exist;
            expect(leaf.constStatements).to.be.instanceOf(Map);
            expect(leaf.constStatements.has('onlyconsts.pi')).to.be.true;
            expect(leaf.classStatements).to.be.undefined;
            expect(leaf.functionStatements).to.be.undefined;
            expect(leaf.enumStatements).to.be.undefined;
            //leaves always get a symbolTable allocated for sibling-linking during validation
            expect(leaf.symbolTable).to.exist;
        });

        it('shares per-file contribution data across scopes that pull in the same file (fast path)', () => {
            //a single .bs file declares the namespace; both source scope and an xml scope
            //pull it in. The two scopes should produce containers whose heavy fields point
            //at the same NamespaceFileContribution instances (no per-scope re-allocation).
            program.setFile<BrsFile>('source/shared.bs', `
                namespace shared.lib
                    function helper()
                    end function
                end namespace
            `);
            program.setFile('components/Comp.xml', `
                <component name="Comp" extends="Group">
                    <script type="text/brightscript" uri="pkg:/source/shared.bs" />
                </component>
            `);
            program.validate();
            const sourceLookup = program['scopes']['source'].buildNamespaceLookup();
            //XmlScope's key in `program.scopes` is its `xmlFile.pkgPath`, which is path-normalized
            //(backslashes on Windows). Use `s` to match.
            const xmlLookup = program['scopes'][s`components/Comp.xml`].buildNamespaceLookup();
            const fromSource = sourceLookup.get('shared.lib');
            const fromXml = xmlLookup.get('shared.lib');
            expect(fromSource).to.exist;
            expect(fromXml).to.exist;
            //heavy fields share refs (the wrapper objects themselves are per-scope so
            //their `namespaces` field can differ, but the inner data is shared)
            expect(fromSource.functionStatements).to.equal(fromXml.functionStatements);
            expect(fromSource.symbolTable).to.equal(fromXml.symbolTable);
        });

        it('aggregates contributions from multiple in-scope files (slow path)', () => {
            //"shared" namespace is split across two files that both end up in the source scope
            program.setFile<BrsFile>('source/sharedA.bs', `
                namespace shared
                    function fromA()
                    end function
                end namespace
            `);
            program.setFile<BrsFile>('source/sharedB.bs', `
                namespace shared
                    function fromB()
                    end function
                end namespace
            `);
            const lookup = program['scopes']['source'].buildNamespaceLookup();
            const merged = lookup.get('shared');
            expect(merged).to.exist;
            expect(merged.functionStatements).to.exist;
            expect(merged.functionStatements.froma).to.exist;
            expect(merged.functionStatements.fromb).to.exist;
            //the slow-path symbolTable is freshly allocated and contains both files' symbols
            expect(merged.symbolTable).to.exist;
        });

        it('shares slow-path aggregates across scopes with the same in-scope file set', () => {
            //two files contribute to the same namespace
            program.setFile<BrsFile>('source/sharedA.bs', `
                namespace shared.lib
                    function fromA()
                    end function
                end namespace
            `);
            program.setFile<BrsFile>('source/sharedB.bs', `
                namespace shared.lib
                    function fromB()
                    end function
                end namespace
            `);
            //two XML components both pull in both files, so each scope sees the multi-contribution slow path
            program.setFile('components/Comp1.xml', `
                <component name="Comp1" extends="Group">
                    <script type="text/brightscript" uri="pkg:/source/sharedA.bs" />
                    <script type="text/brightscript" uri="pkg:/source/sharedB.bs" />
                </component>
            `);
            program.setFile('components/Comp2.xml', `
                <component name="Comp2" extends="Group">
                    <script type="text/brightscript" uri="pkg:/source/sharedA.bs" />
                    <script type="text/brightscript" uri="pkg:/source/sharedB.bs" />
                </component>
            `);
            program.validate();
            const comp1Lookup = program['scopes'][s`components/Comp1.xml`].buildNamespaceLookup();
            const comp2Lookup = program['scopes'][s`components/Comp2.xml`].buildNamespaceLookup();
            const fromComp1 = comp1Lookup.get('shared.lib');
            const fromComp2 = comp2Lookup.get('shared.lib');
            expect(fromComp1).to.exist;
            expect(fromComp2).to.exist;
            //heavy fields share refs across scopes via the program-level slow-path aggregate
            expect(fromComp1.functionStatements).to.equal(fromComp2.functionStatements);
            expect(fromComp1.symbolTable).to.equal(fromComp2.symbolTable);
            //the merged data still contains both files' contributions
            expect(fromComp1.functionStatements.froma).to.exist;
            expect(fromComp1.functionStatements.fromb).to.exist;
        });

        it('rebuilds the program-level index when a file is replaced', () => {
            program.setFile<BrsFile>('source/main.bs', `
                namespace alpha
                    function originalFn()
                    end function
                end namespace
            `);
            const beforeLookup = program['scopes']['source'].buildNamespaceLookup();
            const before = beforeLookup.get('alpha');
            expect(before.functionStatements?.originalfn).to.exist;
            //replace the file with a different namespace declaration
            program.setFile<BrsFile>('source/main.bs', `
                namespace alpha
                    function replacementFn()
                    end function
                end namespace
            `);
            //the source scope's cache invalidates via the dependency-graph chain, so
            //a fresh lookup reflects the new contributions
            const afterLookup = program['scopes']['source'].buildNamespaceLookup();
            const after = afterLookup.get('alpha');
            expect(after.functionStatements?.replacementfn).to.exist;
            expect(after.functionStatements?.originalfn).to.be.undefined;
        });

        describe('fast path correctness', () => {
            it('populates only classStatements for a class-only namespace', () => {
                program.setFile<BrsFile>('source/main.bs', `
                    namespace shapes
                        class Circle
                        end class
                        class Square
                        end class
                    end namespace
                `);
                const leaf = program['scopes']['source'].buildNamespaceLookup().get('shapes');
                expect(leaf.classStatements).to.exist;
                expect(leaf.classStatements.circle).to.exist;
                expect(leaf.classStatements.square).to.exist;
                expect(leaf.functionStatements).to.be.undefined;
                expect(leaf.enumStatements).to.be.undefined;
                expect(leaf.constStatements).to.be.undefined;
            });

            it('populates only functionStatements for a function-only namespace', () => {
                program.setFile<BrsFile>('source/main.bs', `
                    namespace utils
                        function helper()
                        end function
                    end namespace
                `);
                const leaf = program['scopes']['source'].buildNamespaceLookup().get('utils');
                expect(leaf.functionStatements).to.exist;
                expect(leaf.functionStatements.helper).to.exist;
                expect(leaf.classStatements).to.be.undefined;
                expect(leaf.enumStatements).to.be.undefined;
                expect(leaf.constStatements).to.be.undefined;
            });

            it('populates only enumStatements for an enum-only namespace', () => {
                program.setFile<BrsFile>('source/main.bs', `
                    namespace status
                        enum Active
                            on = "on"
                            off = "off"
                        end enum
                    end namespace
                `);
                const leaf = program['scopes']['source'].buildNamespaceLookup().get('status');
                expect(leaf.enumStatements).to.exist;
                expect(leaf.enumStatements.has('status.active')).to.be.true;
                expect(leaf.classStatements).to.be.undefined;
                expect(leaf.functionStatements).to.be.undefined;
                expect(leaf.constStatements).to.be.undefined;
            });

            it('populates only constStatements for a const-only namespace', () => {
                program.setFile<BrsFile>('source/main.bs', `
                    namespace settings
                        const MAX = 100
                    end namespace
                `);
                const leaf = program['scopes']['source'].buildNamespaceLookup().get('settings');
                expect(leaf.constStatements).to.exist;
                expect(leaf.constStatements.has('settings.max')).to.be.true;
                expect(leaf.classStatements).to.be.undefined;
                expect(leaf.functionStatements).to.be.undefined;
                expect(leaf.enumStatements).to.be.undefined;
            });

            it('populates all four collections when present', () => {
                program.setFile<BrsFile>('source/main.bs', `
                    namespace mixed
                        class Cls
                        end class
                        function fn()
                        end function
                        enum Enm
                            a = "a"
                        end enum
                        const C = 1
                    end namespace
                `);
                const leaf = program['scopes']['source'].buildNamespaceLookup().get('mixed');
                expect(leaf.classStatements?.cls).to.exist;
                expect(leaf.functionStatements?.fn).to.exist;
                expect(leaf.enumStatements?.has('mixed.enm')).to.be.true;
                expect(leaf.constStatements?.has('mixed.c')).to.be.true;
            });

            it('shares classStatements across two scopes pulling in the same single-contributor file', () => {
                program.setFile<BrsFile>('source/utils.bs', `
                    namespace util
                        class Helper
                        end class
                    end namespace
                `);
                program.setFile('components/A.xml', `
                    <component name="A" extends="Group">
                        <script type="text/brightscript" uri="pkg:/source/utils.bs" />
                    </component>
                `);
                program.setFile('components/B.xml', `
                    <component name="B" extends="Group">
                        <script type="text/brightscript" uri="pkg:/source/utils.bs" />
                    </component>
                `);
                program.validate();
                const fromA = program['scopes'][s`components/A.xml`].buildNamespaceLookup().get('util');
                const fromB = program['scopes'][s`components/B.xml`].buildNamespaceLookup().get('util');
                expect(fromA.classStatements).to.equal(fromB.classStatements);
                expect(fromA.symbolTable).to.equal(fromB.symbolTable);
            });

            it('still works with deeply nested namespace declarations', () => {
                program.setFile<BrsFile>('source/main.bs', `
                    namespace a.b.c.d.e
                        function deep()
                        end function
                    end namespace
                `);
                const lookup = program['scopes']['source'].buildNamespaceLookup();
                expect(lookup.get('a').namespaces.has('b')).to.be.true;
                expect(lookup.get('a.b').namespaces.has('c')).to.be.true;
                expect(lookup.get('a.b.c').namespaces.has('d')).to.be.true;
                expect(lookup.get('a.b.c.d').namespaces.has('e')).to.be.true;
                expect(lookup.get('a.b.c.d.e').functionStatements?.deep).to.exist;
            });

            it('treats namespace names case-insensitively', () => {
                program.setFile<BrsFile>('source/main.bs', `
                    namespace MyNamespace
                        function fn()
                        end function
                    end namespace
                `);
                const lookup = program['scopes']['source'].buildNamespaceLookup();
                expect(lookup.get('mynamespace')).to.exist;
                expect(lookup.get('MYNAMESPACE')).to.exist;
                expect(lookup.get('MyNamespace')).to.exist;
                //all three lookups return the same container (cached on first access)
                expect(lookup.get('mynamespace')).to.equal(lookup.get('MYNAMESPACE'));
            });
        });

        describe('slow path correctness', () => {
            it('merges classStatements from two contributors', () => {
                program.setFile<BrsFile>('source/a.bs', `
                    namespace lib
                        class FromA
                        end class
                    end namespace
                `);
                program.setFile<BrsFile>('source/b.bs', `
                    namespace lib
                        class FromB
                        end class
                    end namespace
                `);
                const lib = program['scopes']['source'].buildNamespaceLookup().get('lib');
                expect(lib.classStatements?.froma).to.exist;
                expect(lib.classStatements?.fromb).to.exist;
            });

            it('merges only the field types each contributor populates', () => {
                program.setFile<BrsFile>('source/a.bs', `
                    namespace lib
                        class OnlyClass
                        end class
                    end namespace
                `);
                program.setFile<BrsFile>('source/b.bs', `
                    namespace lib
                        function onlyFunc()
                        end function
                    end namespace
                `);
                const lib = program['scopes']['source'].buildNamespaceLookup().get('lib');
                expect(lib.classStatements?.onlyclass).to.exist;
                expect(lib.functionStatements?.onlyfunc).to.exist;
                //fields not contributed by either file stay undefined
                expect(lib.enumStatements).to.be.undefined;
                expect(lib.constStatements).to.be.undefined;
            });

            it('merges three contributors correctly', () => {
                program.setFile<BrsFile>('source/a.bs', `
                    namespace lib
                        function fa()
                        end function
                    end namespace
                `);
                program.setFile<BrsFile>('source/b.bs', `
                    namespace lib
                        function fb()
                        end function
                    end namespace
                `);
                program.setFile<BrsFile>('source/c.bs', `
                    namespace lib
                        function fc()
                        end function
                    end namespace
                `);
                const lib = program['scopes']['source'].buildNamespaceLookup().get('lib');
                expect(lib.functionStatements?.fa).to.exist;
                expect(lib.functionStatements?.fb).to.exist;
                expect(lib.functionStatements?.fc).to.exist;
            });

            it('aggregate symbolTable contains symbols from every contributor', () => {
                program.setFile<BrsFile>('source/a.bs', `
                    namespace lib
                        function fromA()
                        end function
                    end namespace
                `);
                program.setFile<BrsFile>('source/b.bs', `
                    namespace lib
                        function fromB()
                        end function
                    end namespace
                `);
                //BrsFileValidator populates each body's symbolTable during validate; the
                //namespace contribution's symbolTable is built from those bodies.
                program.validate();
                const lib = program['scopes']['source'].buildNamespaceLookup().get('lib');
                expect(lib.symbolTable).to.exist;
                expect(lib.symbolTable.hasSymbol('fromA')).to.be.true;
                expect(lib.symbolTable.hasSymbol('fromB')).to.be.true;
            });

            it('produces different aggregates for scopes with different contributor sets', () => {
                program.setFile<BrsFile>('source/a.bs', `
                    namespace lib
                        function fromA()
                        end function
                    end namespace
                `);
                program.setFile<BrsFile>('source/b.bs', `
                    namespace lib
                        function fromB()
                        end function
                    end namespace
                `);
                program.setFile<BrsFile>('source/c.bs', `
                    namespace lib
                        function fromC()
                        end function
                    end namespace
                `);
                program.setFile('components/AB.xml', `
                    <component name="AB" extends="Group">
                        <script type="text/brightscript" uri="pkg:/source/a.bs" />
                        <script type="text/brightscript" uri="pkg:/source/b.bs" />
                    </component>
                `);
                program.setFile('components/BC.xml', `
                    <component name="BC" extends="Group">
                        <script type="text/brightscript" uri="pkg:/source/b.bs" />
                        <script type="text/brightscript" uri="pkg:/source/c.bs" />
                    </component>
                `);
                program.validate();
                const ab = program['scopes'][s`components/AB.xml`].buildNamespaceLookup().get('lib');
                const bc = program['scopes'][s`components/BC.xml`].buildNamespaceLookup().get('lib');
                expect(ab.functionStatements?.froma).to.exist;
                expect(ab.functionStatements?.fromb).to.exist;
                expect(ab.functionStatements?.fromc).to.be.undefined;
                expect(bc.functionStatements?.froma).to.be.undefined;
                expect(bc.functionStatements?.fromb).to.exist;
                expect(bc.functionStatements?.fromc).to.exist;
                //different file sets → different cached aggregates → different references
                expect(ab.functionStatements).to.not.equal(bc.functionStatements);
            });

            it('walks pure-intermediate multi-contributor case without crashing', () => {
                //"prefix" is intermediate-only across multiple files (no leaf body anywhere)
                program.setFile<BrsFile>('source/a.bs', `
                    namespace prefix.alpha
                        function fa()
                        end function
                    end namespace
                `);
                program.setFile<BrsFile>('source/b.bs', `
                    namespace prefix.beta
                        function fb()
                        end function
                    end namespace
                `);
                const prefix = program['scopes']['source'].buildNamespaceLookup().get('prefix');
                expect(prefix).to.exist;
                expect(prefix.namespaces.has('alpha')).to.be.true;
                expect(prefix.namespaces.has('beta')).to.be.true;
                expect(prefix.statements).to.be.undefined;
                expect(prefix.classStatements).to.be.undefined;
                expect(prefix.functionStatements).to.be.undefined;
                //pure intermediates have no symbolTable
                expect(prefix.symbolTable).to.be.undefined;
            });
        });

        describe('cache invalidation', () => {
            it('removes a namespace from the lookup when the only contributing file is removed', () => {
                program.setFile<BrsFile>('source/main.bs', `
                    namespace will_be_gone
                        function fn()
                        end function
                    end namespace
                `);
                expect(program['scopes']['source'].buildNamespaceLookup().get('will_be_gone')).to.exist;
                program.removeFile('source/main.bs');
                expect(program['scopes']['source'].buildNamespaceLookup().get('will_be_gone')).to.be.undefined;
            });

            it('updates the slow-path aggregate when one contributor changes its content', () => {
                program.setFile<BrsFile>('source/a.bs', `
                    namespace lib
                        function originalA()
                        end function
                    end namespace
                `);
                program.setFile<BrsFile>('source/b.bs', `
                    namespace lib
                        function fromB()
                        end function
                    end namespace
                `);
                let lib = program['scopes']['source'].buildNamespaceLookup().get('lib');
                expect(lib.functionStatements?.originala).to.exist;
                expect(lib.functionStatements?.fromb).to.exist;
                //replace one contributor
                program.setFile<BrsFile>('source/a.bs', `
                    namespace lib
                        function newA()
                        end function
                    end namespace
                `);
                lib = program['scopes']['source'].buildNamespaceLookup().get('lib');
                expect(lib.functionStatements?.newa).to.exist;
                expect(lib.functionStatements?.originala).to.be.undefined;
                expect(lib.functionStatements?.fromb).to.exist;
            });

            it('handles a namespace gaining a new contributor (single -> multi)', () => {
                program.setFile<BrsFile>('source/a.bs', `
                    namespace lib
                        function fromA()
                        end function
                    end namespace
                `);
                let lib = program['scopes']['source'].buildNamespaceLookup().get('lib');
                expect(lib.functionStatements?.froma).to.exist;
                expect(lib.functionStatements?.fromb).to.be.undefined;
                program.setFile<BrsFile>('source/b.bs', `
                    namespace lib
                        function fromB()
                        end function
                    end namespace
                `);
                lib = program['scopes']['source'].buildNamespaceLookup().get('lib');
                //both contributions now present
                expect(lib.functionStatements?.froma).to.exist;
                expect(lib.functionStatements?.fromb).to.exist;
            });

            it('handles a namespace losing a contributor (multi -> single)', () => {
                program.setFile<BrsFile>('source/a.bs', `
                    namespace lib
                        function fromA()
                        end function
                    end namespace
                `);
                program.setFile<BrsFile>('source/b.bs', `
                    namespace lib
                        function fromB()
                        end function
                    end namespace
                `);
                let lib = program['scopes']['source'].buildNamespaceLookup().get('lib');
                expect(lib.functionStatements?.froma).to.exist;
                expect(lib.functionStatements?.fromb).to.exist;
                program.removeFile('source/b.bs');
                lib = program['scopes']['source'].buildNamespaceLookup().get('lib');
                expect(lib.functionStatements?.froma).to.exist;
                expect(lib.functionStatements?.fromb).to.be.undefined;
            });
        });

        describe('Map interface', () => {
            beforeEach(() => {
                program.setFile<BrsFile>('source/main.bs', `
                    namespace one
                        function f1()
                        end function
                    end namespace
                    namespace two.three
                        function f2()
                        end function
                    end namespace
                `);
            });

            it('responds to .has() for in-scope namespaces', () => {
                const lookup = program['scopes']['source'].buildNamespaceLookup();
                expect(lookup.has('one')).to.be.true;
                expect(lookup.has('two')).to.be.true;
                expect(lookup.has('two.three')).to.be.true;
                expect(lookup.has('not_a_namespace')).to.be.false;
            });

            it('returns undefined for .get() of a missing namespace', () => {
                const lookup = program['scopes']['source'].buildNamespaceLookup();
                expect(lookup.get('not_a_namespace')).to.be.undefined;
            });

            it('reports correct .size', () => {
                const lookup = program['scopes']['source'].buildNamespaceLookup();
                //three name parts: one, two, two.three
                expect(lookup.size).to.equal(3);
            });

            it('iterates entries() and produces all in-scope namespaces', () => {
                const lookup = program['scopes']['source'].buildNamespaceLookup();
                const keys = [...lookup.entries()].map(([key]) => key).sort();
                expect(keys).to.eql(['one', 'two', 'two.three']);
            });

            it('iterates keys() and values()', () => {
                const lookup = program['scopes']['source'].buildNamespaceLookup();
                const keys = [...lookup.keys()].sort();
                expect(keys).to.eql(['one', 'two', 'two.three']);
                const values = [...lookup.values()];
                expect(values.length).to.equal(3);
                expect(values.every(value => value !== undefined && value !== null)).to.be.true;
            });

            it('supports for...of iteration via Symbol.iterator', () => {
                const lookup = program['scopes']['source'].buildNamespaceLookup();
                const seenKeys = [];
                for (const [key] of lookup) {
                    seenKeys.push(key);
                }
                expect(seenKeys.sort()).to.eql(['one', 'two', 'two.three']);
            });

            it('supports forEach', () => {
                const lookup = program['scopes']['source'].buildNamespaceLookup();
                const seenKeys = [];
                lookup.forEach((_, key) => {
                    seenKeys.push(key);
                });
                expect(seenKeys.sort()).to.eql(['one', 'two', 'two.three']);
            });
        });

        describe('scope filtering of children', () => {
            it('only includes children whose contributors are in scope', () => {
                program.setFile<BrsFile>('source/colors.bs', `
                    namespace ds.colors
                        function getRed()
                        end function
                    end namespace
                `);
                program.setFile<BrsFile>('source/icons.bs', `
                    namespace ds.icons
                        function getStar()
                        end function
                    end namespace
                `);
                //a component that only imports colors.bs should see ds.colors but not ds.icons
                program.setFile('components/ColorOnly.xml', `
                    <component name="ColorOnly" extends="Group">
                        <script type="text/brightscript" uri="pkg:/source/colors.bs" />
                    </component>
                `);
                //a component that imports both should see both children
                program.setFile('components/Both.xml', `
                    <component name="Both" extends="Group">
                        <script type="text/brightscript" uri="pkg:/source/colors.bs" />
                        <script type="text/brightscript" uri="pkg:/source/icons.bs" />
                    </component>
                `);
                program.validate();
                const colorOnly = program['scopes'][s`components/ColorOnly.xml`].buildNamespaceLookup().get('ds');
                const both = program['scopes'][s`components/Both.xml`].buildNamespaceLookup().get('ds');
                expect(colorOnly.namespaces.has('colors')).to.be.true;
                expect(colorOnly.namespaces.has('icons')).to.be.false;
                expect(both.namespaces.has('colors')).to.be.true;
                expect(both.namespaces.has('icons')).to.be.true;
            });
        });

        describe('edge cases', () => {
            it('does not crash on an empty namespace body', () => {
                program.setFile<BrsFile>('source/main.bs', `
                    namespace empty
                    end namespace
                `);
                const empty = program['scopes']['source'].buildNamespaceLookup().get('empty');
                expect(empty).to.exist;
                expect(empty.statements).to.be.undefined;
                expect(empty.classStatements).to.be.undefined;
                expect(empty.functionStatements).to.be.undefined;
            });

            it('merges multiple `namespace X` blocks within the same file', () => {
                program.setFile<BrsFile>('source/main.bs', `
                    namespace dual
                        function fromFirstBlock()
                        end function
                    end namespace
                    namespace dual
                        function fromSecondBlock()
                        end function
                    end namespace
                `);
                const dual = program['scopes']['source'].buildNamespaceLookup().get('dual');
                expect(dual.functionStatements?.fromfirstblock).to.exist;
                expect(dual.functionStatements?.fromsecondblock).to.exist;
            });

            it('returns a namespaces Map (not undefined) even for namespaces with no children', () => {
                program.setFile<BrsFile>('source/main.bs', `
                    namespace lonely
                        function fn()
                        end function
                    end namespace
                `);
                const lonely = program['scopes']['source'].buildNamespaceLookup().get('lonely');
                expect(lonely.namespaces).to.be.instanceOf(Map);
                expect(lonely.namespaces.size).to.equal(0);
            });
        });
    });

    describe('buildEnumLookup', () => {
        it('builds enum lookup', () => {
            const sourceScope = program.getScopeByName('source');
            //eslint-disable-next-line @typescript-eslint/no-floating-promises
            program.setFile('source/main.bs', `
                enum foo
                    bar1
                    bar2
                end enum

                namespace test
                    function fooFace2()
                    end function

                    class fooClass2
                    end class

                    enum foo2
                        bar2_1
                        bar2_2
                    end enum
                end namespace

                enum foo3
                    bar3_1
                    bar3_2
                end enum
            `);
            program.validate();

            expect(
                [...sourceScope.getEnumMap().keys()]
            ).to.eql([
                'foo',
                'test.foo2',
                'foo3'
            ]);
        });
    });
});
