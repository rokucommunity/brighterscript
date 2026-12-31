import { expect } from '../../chai-config.spec';
import type { BrsFile } from '../../files/BrsFile';
import type { AALiteralExpression, DottedGetExpression, FunctionExpression } from '../../parser/Expression';
import type { AssignmentStatement, ClassStatement, ConditionalCompileStatement, ForEachStatement, FunctionStatement, NamespaceStatement, PrintStatement } from '../../parser/Statement';
import { DiagnosticCodeMap, DiagnosticMessages } from '../../DiagnosticMessages';
import { expectDiagnostics, expectHasDiagnostics, expectTypeToBe, expectZeroDiagnostics, rootDir, tempDir, trim } from '../../testHelpers.spec';
import { Program } from '../../Program';
import { isAssignmentStatement, isClassStatement, isConditionalCompileStatement, isForEachStatement, isFunctionExpression, isFunctionParameterExpression, isFunctionStatement, isNamespaceStatement, isPrintStatement, isReturnStatement } from '../../astUtils/reflection';
import { util, standardizePath as s } from '../../util';
import { WalkMode, createVisitor } from '../../astUtils/visitors';
import { SymbolTypeFlag } from '../../SymbolTypeFlag';
import { ClassType } from '../../types/ClassType';
import { FloatType } from '../../types/FloatType';
import { IntegerType } from '../../types/IntegerType';
import { InterfaceType } from '../../types/InterfaceType';
import { StringType } from '../../types/StringType';
import { ArrayType } from '../../types/ArrayType';
import { DynamicType } from '../../types/DynamicType';
import { TypedFunctionType } from '../../types/TypedFunctionType';
import { VoidType } from '../../types/VoidType';
import { ParseMode, Parser } from '../../parser/Parser';
import type { BsDiagnostic, ExtraSymbolData } from '../../interfaces';
import { DiagnosticSeverity, DiagnosticTag } from 'vscode-languageserver';
import { AssociativeArrayType } from '../../types/AssociativeArrayType';
import { EnumType } from '../../types';
import { TypeStatementType } from '../../types/TypeStatementType';
import * as fsExtra from 'fs-extra';
import type { Range } from 'vscode-languageserver';
import { bscFactory } from '../../factory/BscFactory';
import { TokenKind } from '../../lexer/TokenKind';

describe('BrsFileValidator', () => {
    let program: Program;
    beforeEach(() => {
        program = new Program({
            rootDir: rootDir
        });
    });

    it('links dotted get expression parents', () => {
        const file = program.setFile<BrsFile>('source/main.bs', `
            sub main()
                print {}.beta.charlie
            end sub
        `);
        program.validate();
        const func = (file.parser.ast.statements[0] as FunctionStatement);
        const print = func.func.body.statements[0] as PrintStatement;
        expect(print.parent).to.equal(func.func.body);

        const charlie = print.expressions[0] as DottedGetExpression;
        expect(charlie.parent).to.equal(print);

        const beta = charlie.obj as DottedGetExpression;
        expect(beta.parent).to.equal(charlie);

        const aaLiteral = beta.obj as AALiteralExpression;
        expect(aaLiteral.parent).to.equal(beta);
    });

    it('links namespace name dotted get parents', () => {
        const { ast } = program.setFile<BrsFile>('source/main.bs', `
            namespace alpha.bravo
                class Delta extends alpha.bravo.Charlie
                end class
                class Charlie
                end class
            end namespace
        `);
        const namespace = ast.findChild<NamespaceStatement>(isNamespaceStatement)!;
        const deltaClass = namespace.findChild<ClassStatement>(isClassStatement)!;
        expect(deltaClass.parent).to.equal(namespace.body);

        const charlie = (deltaClass.parentClassName!.expression as DottedGetExpression);
        expect(charlie.parent).to.equal(deltaClass.parentClassName);

        const bravo = charlie.obj as DottedGetExpression;
        expect(bravo.parent).to.equal(charlie);

        const alpha = bravo.obj as DottedGetExpression;
        expect(alpha.parent).to.equal(bravo);
    });

    describe('namespace validation', () => {
        it('succeeds if namespaces are defined inside other namespaces', () => {
            program.setFile<BrsFile>('source/main.bs', `
                namespace alpha
                    ' random comment
                    namespace bravo
                        ' random comment
                        sub main()
                        end sub
                    end namespace
                end namespace
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });
        it('fails if namespaces are defined inside a function', () => {
            program.setFile<BrsFile>('source/main.bs', `
                function f()
                    namespace alpha
                    end namespace
                end function
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.keywordMustBeDeclaredAtNamespaceLevel('namespace')
            ]);
        });
    });

    it('allows classes in correct locations', () => {
        program.setFile('source/main.bs', `
            class Alpha
            end class
            namespace Beta
                class Charlie
                end class
                namespace Delta
                    class Echo
                    end class
                end namespace
            end namespace
        `);
        program.validate();
        expectZeroDiagnostics(program);
    });

    it('flags classes in wrong locations', () => {
        program.setFile('source/main.bs', `
            function test()
                class Alpha
                end class
                if true then
                    class Beta
                    end class
                end if
            end function
        `);
        program.validate();
        expectDiagnostics(program, [{
            ...DiagnosticMessages.keywordMustBeDeclaredAtNamespaceLevel('class'),
            location: { range: util.createRange(2, 16, 2, 27) }
        }, {
            ...DiagnosticMessages.keywordMustBeDeclaredAtNamespaceLevel('class'),
            location: { range: util.createRange(5, 20, 5, 30) }
        }]);
    });

    it('allows enums in correct locations', () => {
        program.setFile('source/main.bs', `
            enum Alpha
                value1
            end enum
            namespace Beta
                enum Charlie
                    value1
                end enum
                namespace Delta
                    enum Echo
                        value1
                    end enum
                end namespace
            end namespace
        `);
        program.validate();
        expectZeroDiagnostics(program);
    });

    it('flags enums in wrong locations', () => {
        program.setFile('source/main.bs', `
            function test()
                enum Alpha
                    value1
                end enum
                if true then
                    enum Beta
                        value1
                    end enum
                end if
            end function
        `);
        program.validate();
        expectDiagnostics(program, [{
            ...DiagnosticMessages.keywordMustBeDeclaredAtNamespaceLevel('enum'),
            location: { range: util.createRange(2, 16, 2, 26) }
        }, {
            ...DiagnosticMessages.keywordMustBeDeclaredAtNamespaceLevel('enum'),
            location: { range: util.createRange(6, 20, 6, 29) }
        }]);
    });

    it('allows functions in correct locations', () => {
        program.setFile('source/main.bs', `
            function Alpha()
            end function
            namespace Beta
                function Charlie()
                end function
                namespace Delta
                    function Echo()
                    end function
                end namespace
            end namespace
        `);
        program.validate();
        expectZeroDiagnostics(program);
    });

    it('flags functions in wrong locations', () => {
        program.setFile('source/main.bs', `
            function test()
                function Alpha()
                end function
                if true then
                    function Beta()
                    end function
                end if
            end function
        `);
        program.validate();
        expectDiagnostics(program, [{
            ...DiagnosticMessages.keywordMustBeDeclaredAtNamespaceLevel('function'),
            location: { range: util.createRange(2, 16, 2, 30) }
        }, {
            ...DiagnosticMessages.keywordMustBeDeclaredAtNamespaceLevel('function'),
            location: { range: util.createRange(5, 20, 5, 33) }
        }]);
    });

    it('allows namespaces in correct locations', () => {
        program.setFile('source/main.bs', `
            namespace Alpha
            end namespace
            namespace Beta
                namespace Charlie
                end namespace
                namespace Delta
                    namespace Echo
                    end namespace
                end namespace
            end namespace
        `);
        program.validate();
        expectZeroDiagnostics(program);
    });

    it('flags namespaces in wrong locations', () => {
        program.setFile('source/main.bs', `
            function test()
                namespace Alpha
                end namespace
                if true then
                    namespace Beta
                    end namespace
                end if
            end function
        `);
        program.validate();
        expectDiagnostics(program, [{
            ...DiagnosticMessages.keywordMustBeDeclaredAtNamespaceLevel('namespace'),
            location: { range: util.createRange(2, 16, 2, 31) }
        }, {
            ...DiagnosticMessages.keywordMustBeDeclaredAtNamespaceLevel('namespace'),
            location: { range: util.createRange(5, 20, 5, 34) }
        }]);
    });

    it('allows interfaces in correct locations', () => {
        program.setFile('source/main.bs', `
            interface Alpha
                prop as string
            end interface
            namespace Beta
                interface Charlie
                    prop as string
                end interface
                namespace Delta
                    interface Echo
                        prop as string
                    end interface
                end namespace
            end namespace
        `);
        program.validate();
        expectZeroDiagnostics(program);
    });

    it('flags interfaces in wrong locations', () => {
        program.setFile('source/main.bs', `
            function test()
                interface Alpha
                    prop as string
                end interface
                if true then
                    interface Beta
                        prop as string
                    end interface
                end if
            end function
        `);
        program.validate();
        expectDiagnostics(program, [{
            ...DiagnosticMessages.keywordMustBeDeclaredAtNamespaceLevel('interface'),
            location: { range: util.createRange(2, 16, 2, 31) }
        }, {
            ...DiagnosticMessages.keywordMustBeDeclaredAtNamespaceLevel('interface'),
            location: { range: util.createRange(6, 20, 6, 34) }
        }]);
    });

    it('allows consts in correct locations', () => {
        program.setFile('source/main.bs', `
            const Alpha = 1
            namespace Beta
                const Charlie = 2
                namespace Delta
                    const Echo = 3
                end namespace
            end namespace
        `);
        program.validate();
        expectZeroDiagnostics(program);
    });

    it('flags consts in wrong locations', () => {
        program.setFile('source/main.bs', `
            function test()
                const Alpha = 1
                if true then
                    const Beta = 2
                end if
            end function
        `);
        program.validate();
        expectDiagnostics(program, [{
            ...DiagnosticMessages.keywordMustBeDeclaredAtNamespaceLevel('const'),
            location: { range: util.createRange(2, 16, 2, 27) }
        }, {
            ...DiagnosticMessages.keywordMustBeDeclaredAtNamespaceLevel('const'),
            location: { range: util.createRange(4, 20, 4, 30) }
        }]);
    });

    describe('function name length', () => {
        it('allows a function name at exactly the max length', () => {
            const name = 'a'.repeat(89);
            program.setFile('source/main.brs', `
                sub ${name}()
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('flags a function name that exceeds the max length', () => {
            const name = 'a'.repeat(90);
            program.setFile('source/main.brs', `
                sub ${name}()
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [{
                ...DiagnosticMessages.functionNameTooLong(name, 90, 89),
                location: { range: util.createRange(1, 20, 1, 20 + name.length) }
            }]);
        });

        it('flags a namespaced function whose flattened name exceeds the max length', () => {
            const shortName = 'b'.repeat(85);
            program.setFile('source/main.bs', `
                namespace alpha
                    sub ${shortName}()
                    end sub
                end namespace
            `);
            program.validate();
            const flattenedName = `alpha_${shortName}`;
            expectDiagnostics(program, [{
                ...DiagnosticMessages.functionNameTooLong(flattenedName, flattenedName.length, 89),
                location: { range: util.createRange(2, 24, 2, 24 + shortName.length) }
            }]);
        });

        it('allows a class method whose transpiled name is exactly the max length', () => {
            //`__Klass_method_` is 15 chars, so 74 more lands exactly on the 89-char limit
            const methodName = 'c'.repeat(74);
            program.setFile('source/main.bs', `
                class Klass
                    sub ${methodName}()
                    end sub
                end class
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('flags a class method whose transpiled name exceeds the max length', () => {
            const methodName = 'c'.repeat(75);
            program.setFile('source/main.bs', `
                class Klass
                    sub ${methodName}()
                    end sub
                end class
            `);
            program.validate();
            const transpiledName = `__Klass_method_${methodName}`;
            expectDiagnostics(program, [{
                ...DiagnosticMessages.functionNameTooLong(transpiledName, transpiledName.length, 89),
                location: { range: util.createRange(2, 24, 2, 24 + methodName.length) }
            }]);
        });

        it('flags a namespaced class method whose transpiled name exceeds the max length', () => {
            const methodName = 'c'.repeat(70);
            program.setFile('source/main.bs', `
                namespace alpha
                    class Klass
                        sub ${methodName}()
                        end sub
                    end class
                end namespace
            `);
            program.validate();
            const transpiledName = `__alpha_Klass_method_${methodName}`;
            expectDiagnostics(program, [{
                ...DiagnosticMessages.functionNameTooLong(transpiledName, transpiledName.length, 89),
                location: { range: util.createRange(3, 28, 3, 28 + methodName.length) }
            }]);
        });
    });

    describe('for each', () => {
        it('handles getting default type of array of AAs with reference types', () => {
            const mainFile = program.setFile<BrsFile>('source/main.bs', `
                function test()
                    settings = []
                    screensData = [
                        { id: "home", actions: [Actions.TrackUser1, Actions.Next], listMode: ListModes.Avatar },
                        { id: "home", actions: [Actions.TrackUser1, Actions.Next], listMode: ListModes.Small },
                        { id: "test", actions: [Actions.TrackUser2, Actions.Next], listMode: ListModes.Profile },
                        { id: "autoplay", actions: [Actions.TrackUser2, Actions.Next], listMode: ListModes.Large }
                    ]

                    for each screenData in screensData
                        if screenData.id = "test"
                            settings.push(screenData)
                        end if
                    end for
                    return settings
                end function

                enum Actions
                    TrackUser1
                    TrackUser2
                    Next
                end enum

                enum ListModes
                    Avatar
                    Small
                    Profile
                    Large
                end enum
            `);

            program.validate();
            expectZeroDiagnostics(program);
            const forStmt = mainFile.ast.findChild<ForEachStatement>(isForEachStatement);
            const insideFor = forStmt.body.statements[0];
            const screensDataType = insideFor.getSymbolTable().getSymbolType('screensData', { flags: SymbolTypeFlag.runtime });
            expectTypeToBe(screensDataType, ArrayType);
            const screenDataType = insideFor.getSymbolTable().getSymbolType('screenData', { flags: SymbolTypeFlag.runtime });
            expectTypeToBe(screenDataType, AssociativeArrayType);
        });

        it('handles getting default type of array of reference types', () => {
            const mainFile = program.setFile<BrsFile>('source/main.bs', `
                function test()
                    result = []
                    actions = [Actions.TrackUser1, Actions.Next2]

                    for each action in actions
                        if action = Actions.Next2
                            actions.push(action)
                        end if
                    end for
                    return result
                end function

                enum Actions
                    TrackUser1
                    TrackUser2
                    Next2
                end enum
            `);

            program.validate();
            expectZeroDiagnostics(program);
            const forStmt = mainFile.ast.findChild<ForEachStatement>(isForEachStatement);
            const insideFor = forStmt.body.statements[0];
            const actionsType = insideFor.getSymbolTable().getSymbolType('actions', { flags: SymbolTypeFlag.runtime });
            expectTypeToBe(actionsType, ArrayType);
            const actionType = insideFor.getSymbolTable().getSymbolType('action', { flags: SymbolTypeFlag.runtime });
            expectTypeToBe(actionType, DynamicType);
        });
    });


    describe('typecast statement', () => {
        it('allows being at start of file', () => {
            program.setFile('source/main.bs', `
                typecast m as object

                sub noop()
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('has diagnostic if more than one usage per block for the same variable', () => {
            program.setFile('source/main.bs', `
                typecast m as object
                typecast m as integer

                sub noop()
                    typecast m as object
                    typecast m as string
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.unexpectedStatementLocation('typecast', 'at the top of the file or beginning of block or namespace').message,
                DiagnosticMessages.unexpectedStatementLocation('typecast', 'at the top of the file or beginning of block or namespace').message
            ]);
        });

        it('has diagnostic if typecasting variables other than m outside a block', () => {
            program.setFile('source/main.bs', `
                typecast alpha.beta.notM as object ' error
                typecast alsoNotM as object ' error

                const notM = "also not m"

                sub noop(notM)
                    typecast notM as object ' no error
                end sub

                sub foo()
                    typecast M as object ' no error!
                end sub

                namespace alpha.beta
                    const notM = "namespaced not m"
                end namespace
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.invalidTypecastStatementApplication('alpha.beta.notM', false).message,
                DiagnosticMessages.invalidTypecastStatementApplication('alsoNotM', false).message
            ]);
        });

        describe('m.top', () => {
            beforeEach(() => {
                program.setFile('components/Widget.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Widget" extends="Group">
                        <script uri="Widget.bs"/>
                        <interface>
                            <field id="isEnabled" type="boolean" />
                        </interface>
                    </component>
                `);
            });

            function getMTopType(file: BrsFile, varName = 'x') {
                let assign: AssignmentStatement;
                file.ast.walk(createVisitor({
                    AssignmentStatement: (stmt) => {
                        if (stmt.tokens.name.text.toLowerCase() === varName) {
                            assign = stmt;
                        }
                    }
                }), { walkMode: WalkMode.visitAllRecursive });
                return assign.getSymbolTable().getSymbolType(varName, { flags: SymbolTypeFlag.runtime });
            }

            it('allows typecasting m.top at the top of a file', () => {
                const file = program.setFile<BrsFile>('components/Widget.bs', `
                    typecast m.top as roSGNodeWidget

                    sub init()
                        x = m.top
                        m.top.isEnabled = true
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
                expect(getMTopType(file).toString()).to.eq('roSGNodeWidget');
            });

            it('allows typecasting m.top at the top of a function', () => {
                const file = program.setFile<BrsFile>('components/Widget.bs', `
                    sub init()
                        typecast m.top as roSGNodeWidget
                        x = m.top
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
                expect(getMTopType(file).toString()).to.eq('roSGNodeWidget');
            });

            it('validates usages of m.top against the typecast type', () => {
                program.setFile<BrsFile>('components/Widget.bs', `
                    typecast m.top as roSGNodeWidget

                    sub init()
                        m.top.isEnabled = 123
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.assignmentTypeMismatch('integer', 'boolean').message
                ]);
            });

            it('leaves other members of m as dynamic', () => {
                const file = program.setFile<BrsFile>('components/Widget.bs', `
                    typecast m.top as roSGNodeWidget

                    sub init()
                        m.someValue = 1
                        x = m.anythingElse
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
                expectTypeToBe(getMTopType(file), DynamicType);
            });

            it('can be combined with `typecast m` in the same block', () => {
                const file = program.setFile<BrsFile>('components/Widget.bs', `
                    typecast m as WidgetM
                    typecast m.top as roSGNodeWidget

                    interface WidgetM
                        top as roSGNodeGroup
                        label as roSGNodeLabel
                    end interface

                    sub init()
                        x = m.top
                        y = m.label
                        print m.notInInterface
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.cannotFindName('notInInterface', 'm.notInInterface', 'WidgetM').message
                ]);
                expect(getMTopType(file).toString()).to.eq('roSGNodeWidget');
                expect(getMTopType(file, 'y').toString()).to.eq('roSGNodeLabel');
            });

            it('works regardless of the order of `typecast m` and `typecast m.top`', () => {
                const file = program.setFile<BrsFile>('components/Widget.bs', `
                    typecast m.top as roSGNodeWidget
                    typecast m as WidgetM

                    interface WidgetM
                        label as roSGNodeLabel
                    end interface

                    sub init()
                        x = m.top
                        y = m.label
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
                expect(getMTopType(file).toString()).to.eq('roSGNodeWidget');
                expect(getMTopType(file, 'y').toString()).to.eq('roSGNodeLabel');
            });

            it('keeps the members from an outer `typecast m`', () => {
                const file = program.setFile<BrsFile>('components/Widget.bs', `
                    typecast m as WidgetM

                    interface WidgetM
                        label as roSGNodeLabel
                    end interface

                    sub init()
                        typecast m.top as roSGNodeWidget
                        x = m.top
                        y = m.label
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
                expect(getMTopType(file).toString()).to.eq('roSGNodeWidget');
                expect(getMTopType(file, 'y').toString()).to.eq('roSGNodeLabel');
            });

            it('has diagnostic when m.top is typecast twice in the same block', () => {
                program.setFile<BrsFile>('components/Widget.bs', `
                    typecast m.top as roSGNodeWidget
                    typecast m.top as roSGNodeGroup
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.unexpectedStatementLocation('typecast', 'at the top of the file or beginning of block or namespace').message
                ]);
            });

            it('has diagnostic when typecasting other members of m', () => {
                program.setFile<BrsFile>('components/Widget.bs', `
                    typecast m.label as roSGNodeLabel
                    typecast m.top.child as roSGNodeLabel

                    sub init()
                        typecast m.label as roSGNodeLabel
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.invalidTypecastStatementApplication('m.label', false).message,
                    DiagnosticMessages.invalidTypecastStatementApplication('m.top.child', false).message,
                    DiagnosticMessages.invalidTypecastStatementApplication('m.label', true).message
                ]);
            });
        });

        it('has diagnostic if typecasting non-variables inside a block', () => {
            program.setFile('source/main.bs', `
                sub noop(notM)
                    typecast alpha.beta.notM as object ' error
                end sub

                namespace alpha.beta
                    const notM = "namespaced not m"
                end namespace
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.invalidTypecastStatementApplication('alpha.beta.notM', true).message
            ]);
        });

        it('has diagnostic if not first in file', () => {
            program.setFile('source/main.bs', `
                sub noop()
                end sub

                typecast m as object
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.unexpectedStatementLocation('typecast', 'at the top of the file or beginning of block or namespace').message
            ]);
        });

        it('allows being at start of function ', () => {
            program.setFile('source/main.bs', `
                interface Thing
                    value as integer
                end interface

                sub noop()
                    typecast m as Thing
                    print m.value
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('has diagnostic when not at start of block', () => {
            program.setFile('source/main.bs', `
                interface Thing
                    value as integer
                end interface

                sub noop()
                    print m.value
                    typecast m as Thing
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.unexpectedStatementLocation('typecast', 'at the top of the file or beginning of block or namespace').message
            ]);
        });

        it('sets the type of m', () => {
            program.setFile('source/types.bs', `
                interface Thing1
                    value as integer
                end interface

                interface Thing2
                    value as string
                end interface

                interface Thing3
                    value as float
                end interface
            `);
            const file = program.setFile<BrsFile>('source/main.bs', `
                import "types.bs"
                typecast m as Thing1

                sub func1()
                    x = m.value
                    print x
                end sub

                sub func2()
                    typecast m as Thing2
                    x = m.value
                    print x
                end sub

                sub func3()
                    aa = {
                        innerFunc: sub()
                            typecast m as Thing3
                            x = m.value
                            print x
                        end sub
                    }
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
            const assigns = [] as Array<AssignmentStatement>;

            // find places in AST where "x" is assigned
            file.ast.walk(createVisitor({
                AssignmentStatement: (stmt) => {
                    if (stmt.tokens.name.text.toLowerCase() === 'x') {
                        assigns.push(stmt);
                    }
                }
            }), { walkMode: WalkMode.visitAllRecursive });

            // func1 - uses file level typecast
            expectTypeToBe(assigns[0].getSymbolTable().getSymbolType('m', { flags: SymbolTypeFlag.runtime }), InterfaceType);
            expect(assigns[0].getSymbolTable().getSymbolType('m', { flags: SymbolTypeFlag.runtime }).toString()).to.eq('Thing1');
            expectTypeToBe(assigns[0].getSymbolTable().getSymbolType('x', { flags: SymbolTypeFlag.runtime }), IntegerType);

            // func2 - uses func level typecast
            expectTypeToBe(assigns[1].getSymbolTable().getSymbolType('m', { flags: SymbolTypeFlag.runtime }), InterfaceType);
            expect(assigns[1].getSymbolTable().getSymbolType('m', { flags: SymbolTypeFlag.runtime }).toString()).to.eq('Thing2');
            expectTypeToBe(assigns[1].getSymbolTable().getSymbolType('x', { flags: SymbolTypeFlag.runtime }), StringType);

            // func3 - uses innerFunc level typecast
            expectTypeToBe(assigns[2].getSymbolTable().getSymbolType('m', { flags: SymbolTypeFlag.runtime }), InterfaceType);
            expect(assigns[2].getSymbolTable().getSymbolType('m', { flags: SymbolTypeFlag.runtime }).toString()).to.eq('Thing3');
            expectTypeToBe(assigns[2].getSymbolTable().getSymbolType('x', { flags: SymbolTypeFlag.runtime }), FloatType);
        });

        it('should allow classes to override m typecast', () => {
            program.setFile('source/types.bs', `
                interface Thing1
                    value as integer
                end interface
            `);
            const file = program.setFile<BrsFile>('source/main.bs', `
                import "types.bs"
                typecast m as Thing1

                class TestKlass
                    value as string

                    sub method1()
                        x = m.value
                        print x
                    end sub

                    sub method2()
                        typecast m as Thing1
                        x = m.value
                        print x
                    end sub
                end class
            `);
            program.validate();
            expectZeroDiagnostics(program);
            const assigns = [] as Array<AssignmentStatement>;

            // find places in AST where "x" is assigned
            file.ast.walk(createVisitor({
                AssignmentStatement: (stmt) => {
                    if (stmt.tokens.name.text.toLowerCase() === 'x') {
                        assigns.push(stmt);
                    }
                }
            }), { walkMode: WalkMode.visitAllRecursive });

            // method1 - uses class 'm'
            expectTypeToBe(assigns[0].getSymbolTable().getSymbolType('m', { flags: SymbolTypeFlag.runtime }), ClassType);
            expect(assigns[0].getSymbolTable().getSymbolType('m', { flags: SymbolTypeFlag.runtime }).toString()).to.eq('TestKlass');
            expectTypeToBe(assigns[0].getSymbolTable().getSymbolType('x', { flags: SymbolTypeFlag.runtime }), StringType);

            // method2 - uses func level typecast
            expectTypeToBe(assigns[1].getSymbolTable().getSymbolType('m', { flags: SymbolTypeFlag.runtime }), InterfaceType);
            expect(assigns[1].getSymbolTable().getSymbolType('m', { flags: SymbolTypeFlag.runtime }).toString()).to.eq('Thing1');
            expectTypeToBe(assigns[1].getSymbolTable().getSymbolType('x', { flags: SymbolTypeFlag.runtime }), IntegerType);
        });

        it('has diagnostic when used in a class', () => {
            program.setFile('source/main.bs', `
                class TestKlass
                    typecast m as object

                    value as string

                    sub method1()
                        x = m.value
                        print x
                    end sub
                end class
            `);
            program.validate();
            expectHasDiagnostics(program);
        });

        it('is allowed in namespace', () => {
            program.setFile('source/types.bs', `
                interface Thing1
                    value as integer
                end interface
            `);
            const file = program.setFile<BrsFile>('source/main.bs', `
                import "types.bs"

                namespace Alpha.Beta
                    typecast m as Thing1

                    sub method1()
                        x = m.value
                        print x
                    end sub
                end namespace
            `);
            program.validate();
            expectZeroDiagnostics(program);
            // find places in AST where "x" is assigned
            const assigns = [] as Array<AssignmentStatement>;
            file.ast.walk(createVisitor({
                AssignmentStatement: (stmt) => {
                    if (stmt.tokens.name.text.toLowerCase() === 'x') {
                        assigns.push(stmt);
                    }
                }
            }), { walkMode: WalkMode.visitAllRecursive });

            // method1 - uses Thing1 'm'
            expectTypeToBe(assigns[0].getSymbolTable().getSymbolType('m', { flags: SymbolTypeFlag.runtime }), InterfaceType);
            expect(assigns[0].getSymbolTable().getSymbolType('m', { flags: SymbolTypeFlag.runtime }).toString()).to.eq('Thing1');
            expectTypeToBe(assigns[0].getSymbolTable().getSymbolType('x', { flags: SymbolTypeFlag.runtime }), IntegerType);
        });

        it('sets the the type of a variable in an if block', () => {
            program.setFile('source/types.bs', `
                function isInt(x as dynamic) as boolean
                    return x <> invalid and GetInterface(x, "ifInt") <> invalid
                end function
            `);
            const file = program.setFile<BrsFile>('source/main.bs', `
                import "types.bs"

                sub addOne(input)
                    if isInt(input)
                        typecast input as integer
                        inside =  input + 1
                        print inside
                    end if

                    outside = input
                    print outside
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
            const assigns = file.ast.findChildren(isAssignmentStatement);
            // inside IF
            const insideType = assigns[0].getSymbolTable().getSymbolType('inside', { flags: SymbolTypeFlag.runtime });
            const inputType = assigns[0].getSymbolTable().getSymbolType('input', { flags: SymbolTypeFlag.runtime });
            expectTypeToBe(inputType, IntegerType);
            expectTypeToBe(insideType, IntegerType);

            // outside IF - should not be affected by typecast
            const outsideType = assigns[1].getSymbolTable().getSymbolType('outside', { flags: SymbolTypeFlag.runtime });
            expectTypeToBe(outsideType, DynamicType);
        });

        it('dissalows typecasting the same variable more than once in the same block', () => {
            program.setFile('source/main.bs', `
                sub addOne(input)
                    if true
                        typecast input as integer
                        typecast input as string
                    end if
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.unexpectedStatementLocation('typecast', 'at the top of the file or beginning of block or namespace').message
            ]);
        });

        it('disallows typecasting types', () => {
            program.setFile('source/main.bs', `
                sub addOne(input)
                    typecast string as integer
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.invalidTypecastStatementApplication('string', true).message
            ]);
        });
    });


    describe('alias statement', () => {
        it('allows being at start of file', () => {
            program.setFile('source/main.bs', `
                alias x = lcase
                sub noop()
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('no diagnostic if more than one usage per block', () => {
            program.setFile('source/main.bs', `
                alias x = lcase
                alias y = Str
                sub noop()
                   print x(y(1))
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('has diagnostic if used not at top of file', () => {
            program.setFile('source/main.bs', `
                namespace alpha
                    alias x = lcase
                    sub noop()
                        alias y = str
                        print "hello"
                    end sub
                end namespace
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.unexpectedStatementLocation('alias', 'at the top of the file').message,
                DiagnosticMessages.unexpectedStatementLocation('alias', 'at the top of the file').message
            ]);
        });

        it('sets the type of the name', () => {
            program.setFile('source/types.bs', `
                interface Thing1
                    value as string
                end interface
                namespace alpha.beta
                    function piAsStr()
                        return "3.14"
                    end function
                    const eulerAsStr = "2.78"
                end namespace
                function lowercase(text as string) as string
                    return lcase(text)
                end function
            `);
            const file = program.setFile<BrsFile>('source/main.bs', `
                import "types.bs"
                alias t = Thing1
                alias p = alpha.beta.piAsStr
                alias e = alpha.beta.eulerAsStr
                alias l = lowercase
                namespace ns1.ns2
                    function lowercase(x as integer) as integer
                        return x
                    end function
                    sub func1(usedAsType as t)
                        x = usedAsType.value
                        print
                        print l(x)
                        print l(p())
                        print l(e)
                    end sub
                end namespace
            `);
            program.validate();
            expectZeroDiagnostics(program);
            let func: FunctionExpression;

            // find places in AST where "x" is assigned
            file.ast.walk(createVisitor({
                FunctionStatement: (stmt) => {
                    if (stmt.getName(ParseMode.BrighterScript) === 'ns1.ns2.func1') {
                        func = stmt.func;
                    }
                }
            }), { walkMode: WalkMode.visitAllRecursive });

            const symbolTable = func.getSymbolTable();

            expectTypeToBe(symbolTable.getSymbolType('t', { flags: SymbolTypeFlag.typetime }), InterfaceType);
            const tType = symbolTable.getSymbolType('t', { flags: SymbolTypeFlag.typetime }) as InterfaceType;
            expect(tType.name).to.eq('Thing1');
            expectTypeToBe(symbolTable.getSymbolType('p', { flags: SymbolTypeFlag.runtime }), TypedFunctionType);
            expectTypeToBe(symbolTable.getSymbolType('e', { flags: SymbolTypeFlag.runtime }), StringType);
            expectTypeToBe(symbolTable.getSymbolType('l', { flags: SymbolTypeFlag.runtime }), TypedFunctionType);
        });

        it('has diagnostic when rhs not found', () => {
            program.setFile('source/main.bs', `
                alias x = notThere
                sub noop()
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.cannotFindName('notThere').message
            ]);
        });

    });

    describe('type statement', () => {
        it('allows being at top of ast', () => {
            program.setFile('source/main.bs', `
                type x = string
                sub noop(input as x)
                    print input
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('no diagnostic if more than one usage per block', () => {
            program.setFile('source/main.bs', `
                type x = string
                type y = integer
                sub noop(input as x) as y
                   return input.len()
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('has diagnostic if used not at top of file', () => {
            program.setFile('source/main.bs', `
                namespace alpha
                    sub noop()
                        type y = string
                        print "hello"
                    end sub
                end namespace
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.keywordMustBeDeclaredAtNamespaceLevel('type').message
            ]);
        });

        it('sets the type of the name', () => {
            program.setFile('source/types.bs', `
                interface Thing1
                    value as string
                end interface
                namespace alpha.beta
                    enum someEnum
                        up = "up"
                        down = "down"
                    end enum
                end namespace
            `);
            const file = program.setFile<BrsFile>('source/main.bs', `
                import "types.bs"
                type t = Thing1
                type t2 = alpha.beta.someEnum

                namespace ns1.ns2
                    function getDirection(x as t) as t2
                        if x.value = "go up" then
                            return alpha.beta.someEnum.up
                        else
                            return alpha.beta.someEnum.down
                        end if
                    end function
                end namespace
            `);
            program.validate();
            expectZeroDiagnostics(program);
            let func: FunctionExpression;

            // find places in AST where "x" is assigned
            file.ast.walk(createVisitor({
                FunctionStatement: (stmt) => {
                    if (stmt.getName(ParseMode.BrighterScript) === 'ns1.ns2.getDirection') {
                        func = stmt.func;
                    }
                }
            }), { walkMode: WalkMode.visitAllRecursive });

            const symbolTable = func.getSymbolTable();

            expectTypeToBe(symbolTable.getSymbolType('t', { flags: SymbolTypeFlag.typetime }), TypeStatementType);
            const tType = symbolTable.getSymbolType('t', { flags: SymbolTypeFlag.typetime }) as TypeStatementType;
            expect(tType.name).to.eq('t');
            expectTypeToBe(tType.wrappedType, InterfaceType);
            expect((tType.wrappedType as InterfaceType).name).to.eq('Thing1');

            expectTypeToBe(symbolTable.getSymbolType('t2', { flags: SymbolTypeFlag.typetime }), TypeStatementType);
            const t2Type = symbolTable.getSymbolType('t2', { flags: SymbolTypeFlag.typetime }) as TypeStatementType;
            expectTypeToBe(t2Type.wrappedType, EnumType);
            expect((t2Type.wrappedType as EnumType).name).to.eq('alpha.beta.someEnum');
        });

        it('has diagnostic when rhs not found', () => {
            program.setFile('source/main.bs', `
                type x = notThere
                sub noop()
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.cannotFindName('notThere').message
            ]);
        });

    });

    describe('conditional compile', () => {
        it('allows top level definitions inside #if block', () => {
            program.setFile<BrsFile>('source/main.bs', `
                #const debug = true
                #if debug
                function f()
                    return 3.14
                end function
                #end if
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('does not allow top level definitions inside #if block inside a function', () => {
            program.setFile<BrsFile>('source/main.bs', `
                #const debug = true
                function f()
                    #if debug
                    namespace alpha
                    end namespace
                    #end if
                end function
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.keywordMustBeDeclaredAtNamespaceLevel('namespace')
            ]);
        });

        it('shows diagnostic for #error', () => {
            program.setFile<BrsFile>('source/main.bs', `
                #const debug = true
                function f()
                    #if debug
                    #error This is a conditional compile error
                    #end if
                end function
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.hashError('This is a conditional compile error')
            ]);
        });

        it('does not show diagnostic for #error when inside false CC block', () => {
            program.setFile<BrsFile>('source/main.bs', `
                #const debug = false
                function f()
                    #if debug
                    #error This is a conditional compile error
                    #end if
                end function
            `);
            program.validate();
            //no #error, just the hint that fades the branch
            expectDiagnostics(program, [
                { ...DiagnosticMessages.inactiveConditionalCompileBranch(), location: { range: util.createRange(4, 0, 5, 0) } }
            ]);
        });

        describe('evaluation', () => {
            let evaluationProgram: Program;
            afterEach(() => {
                evaluationProgram?.dispose();
                fsExtra.removeSync(`${rootDir}/manifest`);
            });

            /**
             * Load a file into a new program, validate it and return its diagnostics, except the hints that fade inactive branches.
             * These specs are about which branches are evaluated, and the `inactive conditional compile branches` specs below cover the hints
             */
            function validate(source: string, options?: { bsConsts?: Record<string, boolean>; minFirmwareVersion?: string; destPath?: string }) {
                evaluationProgram?.dispose();
                fsExtra.removeSync(`${rootDir}/manifest`);
                if (options?.bsConsts) {
                    const bsConstText = Object.entries(options.bsConsts).map(([name, value]) => `${name}=${value}`).join(';');
                    fsExtra.outputFileSync(`${rootDir}/manifest`, `title=test\nbs_const=${bsConstText}\n`);
                }
                evaluationProgram = new Program({
                    rootDir: rootDir,
                    minFirmwareVersion: options?.minFirmwareVersion
                });
                const file = evaluationProgram.setFile<BrsFile>(options?.destPath ?? 'source/main.brs', source);
                evaluationProgram.validate();
                return {
                    file: file,
                    diagnostics: evaluationProgram.getDiagnostics().filter(diagnostic => diagnostic.code !== DiagnosticCodeMap.inactiveConditionalCompileBranch)
                };
            }

            function collectPrintedText(file: BrsFile) {
                const printed: string[] = [];
                file.ast.walk(createVisitor({
                    PrintStatement: (statement) => {
                        printed.push(statement.expressions.map(expression => (expression as any).tokens?.value?.text).join(''));
                    }
                }), { walkMode: WalkMode.visitAllRecursive });
                return printed;
            }

            it('uses a file-level #const when walking the active branch', () => {
                const { diagnostics } = validate(`
                    #const LOGGING = true
                    sub main()
                    #if LOGGING
                        activeVar = 1
                        print activeVar
                    #else
                        inactiveVar = 2
                        print inactiveVar
                    #end if
                    end sub
                `);
                expectZeroDiagnostics(diagnostics);
            });

            it('lets plugins walk the active branch and not the inactive branch', () => {
                const { file, diagnostics } = validate(`
                    #const LOGGING = true
                    sub main()
                        print "start"
                    #if LOGGING
                        print "active"
                        notAFunctionActive()
                    #else
                        print "inactive"
                        notAFunctionInactive()
                    #end if
                    end sub
                `);
                expectDiagnostics(diagnostics, [
                    { code: 'cannot-find-function', location: { range: util.createRange(6, 24, 6, 42) } }
                ]);
                expect(collectPrintedText(file)).to.eql(['"start"', '"active"']);
            });

            it('treats #if true as true', () => {
                const { diagnostics } = validate(`
                    #if true
                    #error active-true-error
                    #else
                    #error inactive-else-error
                    #end if
                    sub main()
                    end sub
                `);
                expectDiagnostics(diagnostics, [
                    { code: 'hash-error', location: { range: util.createRange(2, 20, 2, 26) } }
                ]);
            });

            it('treats #if not true as false', () => {
                const { diagnostics } = validate(`
                    #if not true
                    #error inactive-error
                    #else
                    #error active-error
                    #end if
                    sub main()
                    end sub
                `);
                expectDiagnostics(diagnostics, [
                    { code: 'hash-error', location: { range: util.createRange(4, 20, 4, 26) } }
                ]);
            });

            it('treats #if false as false and #if not false as true', () => {
                const { diagnostics } = validate(`
                    #if false
                    #error inactive-error
                    #end if
                    #if not false
                    #error active-error
                    #end if
                `);
                expectDiagnostics(diagnostics, [
                    { code: 'hash-error', location: { range: util.createRange(5, 20, 5, 26) } }
                ]);
            });

            it('validates the active branch of a literal #if inside a function', () => {
                const { file, diagnostics } = validate(`
                    sub main()
                    #if true
                        print "active"
                        notAFunctionActive()
                    #else
                        print "inactive"
                        notAFunctionInactive()
                    #end if
                    end sub
                `);
                expectDiagnostics(diagnostics, [
                    { code: 'cannot-find-function', location: { range: util.createRange(4, 24, 4, 42) } }
                ]);
                expect(collectPrintedText(file)).to.eql(['"active"']);
            });

            describe('parse diagnostics', () => {
                it('keeps syntax errors in the active branch of a literal #if', () => {
                    const { diagnostics } = validate(`
                        sub main()
                        #if true
                            x = = 1
                        #end if
                        end sub
                    `);
                    expectDiagnostics(diagnostics, [
                        { code: 'unexpected-token', location: { range: util.createRange(3, 32, 3, 33) } }
                    ]);
                });

                it('drops syntax errors in the inactive else of an active #if DEBUG', () => {
                    const { diagnostics } = validate(`
                        sub main()
                        #if DEBUG
                            print "active"
                        #else
                            y = = 2
                        #end if
                        end sub
                    `, { bsConsts: { DEBUG: true } });
                    expectZeroDiagnostics(diagnostics);
                });

                it('keeps syntax errors in an active #if not DEBUG', () => {
                    const { diagnostics } = validate(`
                        sub main()
                        #if not DEBUG
                            z = = 3
                        #end if
                        end sub
                    `, { bsConsts: { DEBUG: false } });
                    expectDiagnostics(diagnostics, [
                        { code: 'unexpected-token', location: { range: util.createRange(3, 32, 3, 33) } }
                    ]);
                });

                it('keeps syntax errors in a branch enabled by a file-level #const', () => {
                    const { diagnostics } = validate(`
                        #const LOGGING = true
                        sub main()
                        #if LOGGING
                            w = = 4
                        #end if
                        end sub
                    `);
                    expectDiagnostics(diagnostics, [
                        { code: 'unexpected-token', location: { range: util.createRange(4, 32, 4, 33) } }
                    ]);
                });

                it('keeps the syntax error of text after the condition of an inactive #if', () => {
                    const { diagnostics } = validate(`
                        sub main()
                        #if DEBUG +
                            print 1
                        #end if
                        end sub
                    `, { bsConsts: { DEBUG: false } });
                    expectDiagnostics(diagnostics, [
                        { code: 'unexpected-token', location: { range: util.createRange(2, 34, 2, 35) } }
                    ]);
                });

                it('drops syntax errors in an inactive #if not DEBUG', () => {
                    const { diagnostics } = validate(`
                        sub main()
                        #if not DEBUG
                            v = = 5
                        #end if
                        end sub
                    `, { bsConsts: { DEBUG: true } });
                    expectZeroDiagnostics(diagnostics);
                });

                it('drops syntax errors in the inactive tail of an #else if chain', () => {
                    const { diagnostics } = validate(`
                        sub main()
                        #if true
                            print "active"
                        #else if DEBUG
                            a = = 1
                        #else
                            b = = 2
                        #end if
                        end sub
                    `, { bsConsts: { DEBUG: true } });
                    expectZeroDiagnostics(diagnostics);
                });

                it('drops syntax errors in an inactive #if false / #else if DEBUG / #else chain', () => {
                    const { diagnostics } = validate(`
                        sub main()
                        #if false
                            a = = 1
                        #else if DEBUG
                            print "active"
                        #else
                            b = = 2
                        #end if
                        end sub
                    `, { bsConsts: { DEBUG: true } });
                    expectZeroDiagnostics(diagnostics);
                });

                it('keeps syntax errors in the final #else when every earlier condition is false', () => {
                    const { diagnostics } = validate(`
                        sub main()
                        #if false
                            a = = 1
                        #else if DEBUG
                            print "inactive"
                        #else
                            b = = 2
                        #end if
                        end sub
                    `, { bsConsts: { DEBUG: false } });
                    expectDiagnostics(diagnostics, [
                        { code: 'unexpected-token', location: { range: util.createRange(7, 32, 7, 33) } }
                    ]);
                });
            });

            describe('changes after parsing', () => {
                const source = `
                    sub main()
                    #if DEBUG
                        x = = 1
                    #else
                        y = = 2
                    #end if
                    end sub
                `;

                function createHashConst(name: string, value: boolean) {
                    return Parser.parse(`#const ${name} = ${value}\n`).ast.statements[0];
                }

                /**
                 * Validate the source after a plugin has edited the parsed file
                 */
                function validateAfterEdit(edit: (file: BrsFile) => void) {
                    evaluationProgram?.dispose();
                    evaluationProgram = new Program({ rootDir: rootDir, minFirmwareVersion: '16.0.0' });
                    evaluationProgram.plugins.add({
                        name: 'edit-after-parse',
                        beforeValidateFile: (event) => {
                            edit(event.file as BrsFile);
                        }
                    });
                    evaluationProgram.setFile('source/main.brs', source);
                    evaluationProgram.validate();
                    return evaluationProgram.getDiagnostics();
                }

                const inactiveThenBranch = { ...DiagnosticMessages.inactiveConditionalCompileBranch(), location: { range: util.createRange(3, 0, 4, 0) } };
                const inactiveElseBranch = { ...DiagnosticMessages.inactiveConditionalCompileBranch(), location: { range: util.createRange(5, 0, 6, 0) } };

                it('reports the diagnostics of the branch that the parsed constants select', () => {
                    const diagnostics = validateAfterEdit(() => { });
                    expectDiagnostics(diagnostics, [
                        { code: 'unexpected-token', location: { range: util.createRange(5, 28, 5, 29) } },
                        inactiveThenBranch
                    ]);
                });

                it('reports the diagnostics of the branch that a plugin activates by changing the constants', () => {
                    const diagnostics = validateAfterEdit((file) => {
                        file.ast.bsConsts = new Map([['debug', true]]);
                    });
                    expectDiagnostics(diagnostics, [
                        { code: 'unexpected-token', location: { range: util.createRange(3, 28, 3, 29) } },
                        inactiveElseBranch
                    ]);
                });

                it('reports the diagnostics of the branch that a plugin activates by editing the condition', () => {
                    const diagnostics = validateAfterEdit((file) => {
                        const statement = file.ast.findChild<ConditionalCompileStatement>(isConditionalCompileStatement);
                        (statement.tokens as any).condition = bscFactory.ast.brs.createToken(TokenKind.True, 'true', statement.tokens.condition);
                    });
                    expectDiagnostics(diagnostics, [
                        { code: 'unexpected-token', location: { range: util.createRange(3, 28, 3, 29) } },
                        inactiveElseBranch
                    ]);
                });

                it('reports the diagnostics of the else branch when a plugin negates the condition', () => {
                    const diagnostics = validateAfterEdit((file) => {
                        file.ast.bsConsts = new Map([['debug', true]]);
                        const statement = file.ast.findChild<ConditionalCompileStatement>(isConditionalCompileStatement);
                        (statement.tokens as any).not = bscFactory.ast.brs.createToken(TokenKind.Not, 'not');
                    });
                    expectDiagnostics(diagnostics, [
                        { code: 'unexpected-token', location: { range: util.createRange(5, 28, 5, 29) } },
                        inactiveThenBranch
                    ]);
                });

                it('does not validate the code of a branch a plugin deactivates', () => {
                    evaluationProgram?.dispose();
                    evaluationProgram = new Program({ rootDir: rootDir, minFirmwareVersion: '16.0.0' });
                    evaluationProgram.plugins.add({
                        name: 'edit-after-parse',
                        beforeValidateFile: (event) => {
                            (event.file as BrsFile).ast.bsConsts = new Map([['debug', false]]);
                        }
                    });
                    evaluationProgram.setFile('source/main.brs', `
                        #if DEBUG
                        sub main()
                            notAFunction()
                        end sub
                        #end if
                    `);
                    evaluationProgram.validate();
                    //notAFunction() is not validated, and the whole function is faded
                    expectDiagnostics(evaluationProgram, [
                        { ...DiagnosticMessages.inactiveConditionalCompileBranch(), location: { range: util.createRange(2, 0, 5, 0) } }
                    ]);
                });

                it('reflects an injected #const in the parse diagnostics after the next full walk, without validating again', () => {
                    evaluationProgram?.dispose();
                    evaluationProgram = new Program({ rootDir: rootDir });
                    const file = evaluationProgram.setFile<BrsFile>('source/main.brs', `
                        sub main()
                        #if DEBUG
                            x = = 1
                        #end if
                        end sub
                    `);
                    const inactiveBranch = { ...DiagnosticMessages.inactiveConditionalCompileBranch(), location: { range: util.createRange(3, 0, 4, 0) } };
                    file.ast.statements.unshift(createHashConst('DEBUG', false));
                    evaluationProgram.validate();
                    expectDiagnostics(evaluationProgram, [inactiveBranch]);

                    file.ast.statements[0] = createHashConst('DEBUG', true);
                    file.ast.link();
                    //the parse error follows the walk right away. The fading hint comes from validation, so it stays until the file validates again
                    expectDiagnostics(evaluationProgram, [
                        { code: 'unexpected-token', location: { range: util.createRange(3, 32, 3, 33) } },
                        inactiveBranch
                    ]);

                    file.ast.statements[0] = createHashConst('DEBUG', false);
                    file.ast.link();
                    expectDiagnostics(evaluationProgram, [inactiveBranch]);
                });

                it('reflects an injected #const in scope lookups after the file validates again', () => {
                    evaluationProgram?.dispose();
                    evaluationProgram = new Program({ rootDir: rootDir });
                    const file = evaluationProgram.setFile<BrsFile>('source/main.bs', `
                        #if DEBUG
                        class Foo
                            sub debugMethod()
                            end sub
                        end class
                        #else
                        class Foo
                            sub releaseMethod()
                            end sub
                        end class
                        #end if
                    `);
                    evaluationProgram.validate();
                    const scope = evaluationProgram.getScopeByName('source');
                    expect(scope.getClass('Foo').memberMap['releasemethod']).to.exist;
                    file.ast.statements.unshift(createHashConst('DEBUG', true));
                    file.isValidated = false;
                    scope.invalidate();
                    evaluationProgram.validate();
                    expect(scope.getClass('Foo').memberMap['debugmethod']).to.exist;
                    expect(file['_cachedLookups'].classStatementMap.get('foo').memberMap['debugmethod']).to.exist;
                });
            });

            describe('duplicate #const', () => {
                it('flags an active #const that redeclares an active #const', () => {
                    const { diagnostics } = validate(`
                        #const A = true
                        #const A = false
                        sub main()
                        end sub
                    `);
                    expectDiagnostics(diagnostics, [
                        { code: 'duplicate-const-declaration', location: { range: util.createRange(2, 31, 2, 32) } }
                    ]);
                });

                it('flags a #const that redeclares a bs_const', () => {
                    const { diagnostics } = validate(`
                        #const DEBUG = false
                        sub main()
                        end sub
                    `, { bsConsts: { DEBUG: true } });
                    expectDiagnostics(diagnostics, [
                        { code: 'duplicate-const-declaration', location: { range: util.createRange(1, 31, 1, 36) } }
                    ]);
                });

                it('allows a duplicate #const inside an inactive branch', () => {
                    const { diagnostics } = validate(`
                        #const A = true
                        #if false
                        #const A = false
                        #end if
                        sub main()
                        end sub
                    `);
                    expectZeroDiagnostics(diagnostics);
                });

                it('reports only the invalid value when a #const alias reuses a declared name', () => {
                    const { diagnostics } = validate(`
                        #const A = true
                        #const A = B
                    `);
                    expectDiagnostics(diagnostics, [
                        { code: 'invalid-hash-const-value', location: { range: util.createRange(2, 35, 2, 36) } }
                    ]);
                });

                it('reports only the invalid value when an invalid #const reuses a bs_const name', () => {
                    const { diagnostics } = validate(`
                        #const DEBUG = NOPE
                    `, { bsConsts: { DEBUG: true } });
                    expectDiagnostics(diagnostics, [
                        { code: 'invalid-hash-const-value', location: { range: util.createRange(1, 39, 1, 43) } }
                    ]);
                });

                it('does not apply a #const declared in an inactive branch', () => {
                    const { diagnostics } = validate(`
                        #if false
                        #const A = true
                        #end if
                        #if A
                        #error inactive-error
                        #end if
                        #const A = true
                    `, { minFirmwareVersion: '16.0.0' });
                    expectZeroDiagnostics(diagnostics);
                });

                it('applies a #const declared in the active branch in source order', () => {
                    const { diagnostics } = validate(`
                        #const DEBUG = false
                        #if DEBUG
                        #const LOGGING = true
                        #else
                        #const LOGGING = false
                        #end if
                        #if LOGGING
                        #error logging-on
                        #end if
                    `);
                    expectZeroDiagnostics(diagnostics);
                });
            });

            describe('undeclared #const', () => {
                const source = `
                    sub main()
                    #if NOPE
                        print "a"
                    #end if
                    #if LATER
                        print "b"
                    #end if
                    #if INACTIVEONLY
                        print "c"
                    #end if
                    end sub
                    #const LATER = true
                    #if false
                    #const INACTIVEONLY = true
                    #end if
                `;

                it('reports undeclared constants before firmware 16', () => {
                    const { diagnostics } = validate(source, { minFirmwareVersion: '15.3.0' });
                    expectDiagnostics(diagnostics, [
                        { code: 'hash-const-does-not-exist', location: { range: util.createRange(2, 24, 2, 28) } },
                        { code: 'hash-const-does-not-exist', location: { range: util.createRange(5, 24, 5, 29) } },
                        { code: 'hash-const-does-not-exist', location: { range: util.createRange(8, 24, 8, 36) } }
                    ]);
                });

                it('reports undeclared constants with the default firmware', () => {
                    const { diagnostics } = validate(source);
                    expectDiagnostics(diagnostics, [
                        { code: 'hash-const-does-not-exist', location: { range: util.createRange(2, 24, 2, 28) } },
                        { code: 'hash-const-does-not-exist', location: { range: util.createRange(5, 24, 5, 29) } },
                        { code: 'hash-const-does-not-exist', location: { range: util.createRange(8, 24, 8, 36) } }
                    ]);
                });

                it('evaluates undeclared constants as false on firmware 16 and up', () => {
                    const { diagnostics } = validate(source, { minFirmwareVersion: '16.0.0' });
                    expectZeroDiagnostics(diagnostics);
                });

                it('reports an undeclared constant in an evaluated #else if before firmware 16', () => {
                    const { diagnostics } = validate(`
                        #if false
                        #else if NOPE
                        #end if
                    `, { minFirmwareVersion: '15.3.0' });
                    expectDiagnostics(diagnostics, [
                        { code: 'hash-const-does-not-exist', location: { range: util.createRange(2, 33, 2, 37) } }
                    ]);
                });

                it('does not report an undeclared constant in an #else if that is never reached', () => {
                    const { diagnostics } = validate(`
                        #if true
                        #else if NOPE
                        #end if
                    `, { minFirmwareVersion: '15.3.0' });
                    expectZeroDiagnostics(diagnostics);
                });

                it('does not report an undeclared constant inside an inactive branch', () => {
                    const { diagnostics } = validate(`
                        #if false
                        #if NOPE
                        #end if
                        #end if
                    `, { minFirmwareVersion: '15.3.0' });
                    expectZeroDiagnostics(diagnostics);
                });
            });

            describe('duplicate functions', () => {
                it('allows the same function in mutually exclusive branches', () => {
                    const { diagnostics } = validate(`
                        #if DEBUG
                        sub logit()
                            print "active"
                        end sub
                        #else
                        sub logit()
                            print "inactive"
                        end sub
                        #end if
                        sub main()
                            logit()
                        end sub
                    `, { bsConsts: { DEBUG: true } });
                    expectZeroDiagnostics(diagnostics);
                });

                it('allows the same function in branches chosen by a file-level #const', () => {
                    const { diagnostics } = validate(`
                        #const DEBUG = false
                        #if DEBUG
                        #const LOGGING = true
                        #else
                        #const LOGGING = false
                        #end if
                        #if LOGGING
                        sub logit()
                            print "log-on"
                        end sub
                        #else
                        sub logit()
                            print "log-off"
                        end sub
                        #end if
                        sub Main()
                            logit()
                        end sub
                    `);
                    expectZeroDiagnostics(diagnostics);
                });

                it('still reports a function duplicated within the active branch', () => {
                    const { diagnostics } = validate(`
                        #if true
                        sub logit()
                        end sub
                        sub logit()
                        end sub
                        #end if
                    `);
                    expectDiagnostics(diagnostics, [
                        { code: 'duplicate-function', location: { range: util.createRange(2, 28, 2, 33) } },
                        { code: 'duplicate-function', location: { range: util.createRange(4, 28, 4, 33) } }
                    ]);
                });
            });

            describe('invalid #const value', () => {
                it('rejects an alias of a declared constant at every firmware level', () => {
                    for (const minFirmwareVersion of ['15.3.0', '16.0.0']) {
                        const { diagnostics } = validate(`
                            #const A = true
                            #const B = A
                        `, { minFirmwareVersion: minFirmwareVersion });
                        expectDiagnostics(diagnostics, [
                            { code: 'invalid-hash-const-value', location: { range: util.createRange(2, 39, 2, 40) } }
                        ]);
                    }
                });

                it('rejects a value that is not a boolean', () => {
                    const { diagnostics } = validate(`
                        #const test = 4
                    `);
                    expectDiagnostics(diagnostics, [
                        { code: 'invalid-hash-const-value', location: { range: util.createRange(1, 38, 1, 39) } }
                    ]);
                });

                it('rejects an alias of an undeclared name', () => {
                    const { diagnostics } = validate(`
                        #const B = NOPE
                    `, { minFirmwareVersion: '16.0.0' });
                    expectDiagnostics(diagnostics, [
                        { code: 'invalid-hash-const-value', location: { range: util.createRange(1, 35, 1, 39) } }
                    ]);
                });

                it('treats a later #if on the alias as undeclared before firmware 16', () => {
                    const { diagnostics } = validate(`
                        #const A = true
                        #const B = A
                        #if B
                        #error alias-resolved
                        #end if
                    `, { minFirmwareVersion: '15.3.0' });
                    expectDiagnostics(diagnostics, [
                        { code: 'invalid-hash-const-value', location: { range: util.createRange(2, 35, 2, 36) } },
                        { code: 'hash-const-does-not-exist', location: { range: util.createRange(3, 28, 3, 29) } }
                    ]);
                });

                it('treats a later #if on the alias as false on firmware 16 and up', () => {
                    const { diagnostics } = validate(`
                        #const A = true
                        #const B = A
                        #if B
                        #error alias-resolved
                        #end if
                    `, { minFirmwareVersion: '16.0.0' });
                    expectDiagnostics(diagnostics, [
                        { code: 'invalid-hash-const-value', location: { range: util.createRange(2, 35, 2, 36) } }
                    ]);
                });

                it('does not report an alias inside an inactive branch', () => {
                    const { diagnostics } = validate(`
                        #const A = true
                        #if false
                        #const B = A
                        #end if
                    `);
                    expectZeroDiagnostics(diagnostics);
                });
            });

            describe('declarations in inactive branches', () => {
                async function transpile(source: string, options?: { bsConsts?: Record<string, boolean> }) {
                    const { file, diagnostics } = validate(source, { ...options, destPath: 'source/main.bs' });
                    const { code } = await evaluationProgram.getTranspiledFileContents(file.srcPath);
                    return { code: code, diagnostics: diagnostics };
                }

                it('uses the active const when the inactive #else declares the same name', async () => {
                    const { code, diagnostics } = await transpile(`
                        #if DEBUG
                        const LEVEL = 1
                        #else
                        const LEVEL = 2
                        #end if
                        sub main()
                            print LEVEL
                        end sub
                    `, { bsConsts: { DEBUG: true } });
                    expectZeroDiagnostics(diagnostics);
                    expect(code).to.include('print 1');
                    expect(code).not.to.include('print 2');
                });

                it('uses the active enum member when the inactive #else declares the same enum', async () => {
                    const { code, diagnostics } = await transpile(`
                        #if DEBUG
                        enum Color
                            red = "active-red"
                        end enum
                        #else
                        enum Color
                            red = "inactive-red"
                        end enum
                        #end if
                        sub main()
                            print Color.red
                        end sub
                    `, { bsConsts: { DEBUG: true } });
                    expectZeroDiagnostics(diagnostics);
                    expect(code).to.include('active-red');
                    expect(code).not.to.include('inactive-red');
                });

                it('uses the active class and interface without duplicate-name diagnostics', () => {
                    const { file, diagnostics } = validate(`
                        #if DEBUG
                        class Widget
                            activeField = 1
                        end class
                        interface Shape
                            activeMember as integer
                        end interface
                        #else
                        class Widget
                            inactiveField = 2
                        end class
                        interface Shape
                            inactiveMember as integer
                        end interface
                        #end if
                        sub main()
                            w = new Widget()
                            print w.activeField
                        end sub
                        function describeShape(item as Shape) as integer
                            return item.activeMember
                        end function
                    `, { bsConsts: { DEBUG: true }, destPath: 'source/main.bs' });
                    expectZeroDiagnostics(diagnostics);
                    const scope = evaluationProgram.getScopesForFile(file)[0];
                    const widget = scope.getClassMap().get('widget').item;
                    expect(widget.fields.map(field => field.tokens.name.text)).to.eql(['activeField']);
                    const shape = scope.getInterfaceMap().get('shape').item;
                    expect(shape.fields.map(field => field.tokens.name.text)).to.eql(['activeMember']);
                });

                it('inlines an inactive enum and const used in the inactive branch that declares them', async () => {
                    const { code, diagnostics } = await transpile(`
                        #if not DEBUG
                        enum Color
                            red = "r"
                        end enum
                        const LEVEL = 3
                        sub debugOnly()
                            print Color.red
                            print LEVEL
                        end sub
                        #end if
                        sub main()
                        end sub
                    `, { bsConsts: { DEBUG: true } });
                    expectZeroDiagnostics(diagnostics);
                    expect(code).to.include('print "r"');
                    expect(code).to.include('print 3');
                    expect(code).not.to.include('Color.red');
                    expect(code).not.to.include('print LEVEL');
                });

                it('inlines an active enum and const used in an inactive branch', async () => {
                    const { code, diagnostics } = await transpile(`
                        enum Color
                            red = "r"
                        end enum
                        const LEVEL = 3
                        sub main()
                        #if not DEBUG
                            print Color.red
                            print LEVEL
                        #end if
                        end sub
                    `, { bsConsts: { DEBUG: true } });
                    expectZeroDiagnostics(diagnostics);
                    expect(code).to.include('print "r"');
                    expect(code).to.include('print 3');
                });

                it('inlines a namespaced inactive enum and const used in an inactive branch', async () => {
                    const { code, diagnostics } = await transpile(`
                        namespace alpha
                        #if not DEBUG
                            enum Color
                                red = "r"
                            end enum
                            const LEVEL = 3
                            sub inside()
                                print Color.red
                                print LEVEL
                            end sub
                        #end if
                        end namespace
                        sub main()
                        #if not DEBUG
                            print alpha.Color.red
                            print alpha.LEVEL
                        #end if
                        end sub
                    `, { bsConsts: { DEBUG: true } });
                    expectZeroDiagnostics(diagnostics);
                    expect(code).to.include('print "r"');
                    expect(code).to.include('print 3');
                    expect(code).not.to.include('alpha_Color_red');
                    expect(code).not.to.include('alpha_LEVEL');
                });

                it('links an inactive class to its inactive parent when transpiling', async () => {
                    const { code, diagnostics } = await transpile(`
                        #if not DEBUG
                        class Parent
                            sub new()
                            end sub
                        end class
                        class Child extends Parent
                            sub new()
                                super()
                            end sub
                        end class
                        #end if
                        sub main()
                        end sub
                    `, { bsConsts: { DEBUG: true } });
                    expectZeroDiagnostics(diagnostics);
                    expect(code).to.include('instance = __Parent_builder()');
                    expect(code).to.include('instance.super0_new = instance.new');
                    expect(code).to.include('m.super0_new()');
                });

                it('qualifies an inactive class instantiated by a namespace-relative name', async () => {
                    const { code, diagnostics } = await transpile(`
                        namespace alpha
                        #if not DEBUG
                            class Widget
                            end class
                            sub make()
                                widget = new Widget()
                            end sub
                        #end if
                        end namespace
                    `, { bsConsts: { DEBUG: true } });
                    expectZeroDiagnostics(diagnostics);
                    expect(code).to.include('widget = alpha_Widget()');
                });

                it('does not capture an inactive enum or const as a ternary closure parameter', async () => {
                    const { code, diagnostics } = await transpile(`
                        #if not DEBUG
                        enum Color
                            red = "r"
                        end enum
                        const LEVEL = 3
                        sub debugOnly(flag)
                            print {k: flag ? Color.red : LEVEL}
                        end sub
                        #end if
                    `, { bsConsts: { DEBUG: true } });
                    expectZeroDiagnostics(diagnostics);
                    expect(code).to.include('(function(__bsCondition)');
                    expect(code).to.include('return "r"');
                    expect(code).to.include('return 3');
                });

                it('resolves a namespace-relative name to the active global declaration over an inactive namespaced one', async () => {
                    const { code, diagnostics } = await transpile(`
                        class Foo
                        end class
                        enum Color
                            red = "active-global"
                        end enum
                        const LEVEL = 1
                        namespace NS
                            sub main()
                                f = new Foo()
                                print Color.red
                                print LEVEL
                            end sub
                        end namespace
                        #if false
                        namespace NS
                            class Foo
                            end class
                            enum Color
                                red = "inactive-ns"
                            end enum
                            const LEVEL = 2
                        end namespace
                        #end if
                    `);
                    expectZeroDiagnostics(diagnostics);
                    expect(code).to.include('f = Foo()');
                    expect(code).not.to.include('f = NS_Foo()');
                    expect(code).to.include('print "active-global"');
                    expect(code).not.to.include('inactive-ns');
                    expect(code).to.include('print 1');
                });

                it('keeps resolving to the inactive namespaced declaration when no active global one exists', async () => {
                    const { code } = await transpile(`
                        #if false
                        namespace NS
                            enum Color
                                red = "inactive-ns"
                            end enum
                            sub inside()
                                print Color.red
                            end sub
                        end namespace
                        #end if
                        sub main()
                        end sub
                    `);
                    expect(code).to.include('print "inactive-ns"');
                });

                it('does not report a local variable shadowed by an inactive class', () => {
                    const { diagnostics } = validate(`
                        #if false
                        class Foo
                        end class
                        #end if
                        sub main()
                            foo = 1
                            print foo
                        end sub
                    `, { destPath: 'source/main.bs' });
                    expectZeroDiagnostics(diagnostics);
                });

                it('still reports a local variable shadowed by an active class', () => {
                    const { diagnostics } = validate(`
                        class Foo
                        end class
                        sub main()
                            foo = 1
                            print foo
                        end sub
                    `, { destPath: 'source/main.bs' });
                    expectDiagnostics(diagnostics, ['var-shadows-function']);
                });

                it('inlines the active enum in both branches when both branches declare it', async () => {
                    const { code, diagnostics } = await transpile(`
                        #if DEBUG
                        enum Color
                            red = "active-red"
                        end enum
                        #else
                        enum Color
                            red = "inactive-red"
                        end enum
                        #end if
                        sub main()
                        #if DEBUG
                            print Color.red
                        #else
                            print Color.red
                        #end if
                        end sub
                    `, { bsConsts: { DEBUG: true } });
                    expectZeroDiagnostics(diagnostics);
                    expect(code.match(/print "active-red"/g)).to.have.lengthOf(2);
                    expect(code).not.to.include('inactive-red');
                });

                it('inlines the active const in both branches when both branches declare it', async () => {
                    const { code, diagnostics } = await transpile(`
                        #if DEBUG
                        const LEVEL = 1
                        #else
                        const LEVEL = 2
                        #end if
                        sub main()
                        #if DEBUG
                            print LEVEL
                        #else
                            print LEVEL
                        #end if
                        end sub
                    `, { bsConsts: { DEBUG: true } });
                    expectZeroDiagnostics(diagnostics);
                    expect(code.match(/print 1/g)).to.have.lengthOf(2);
                    expect(code).not.to.include('print 2');
                });

                it('does not report circular consts declared in an inactive branch', () => {
                    const { diagnostics } = validate(`
                        #if not DEBUG
                        const A = B
                        const B = A
                        #end if
                    `, { bsConsts: { DEBUG: true }, destPath: 'source/main.bs' });
                    expectZeroDiagnostics(diagnostics);
                });

                it('picks the declaration using a file-level #const', async () => {
                    const { code, diagnostics } = await transpile(`
                        #const LOGGING = false
                        #if LOGGING
                        const LEVEL = 1
                        #else
                        const LEVEL = 2
                        #end if
                        sub main()
                            print LEVEL
                        end sub
                    `);
                    expectZeroDiagnostics(diagnostics);
                    expect(code).to.include('print 2');
                    expect(code).not.to.include('print 1');
                });

                it('picks the declaration from an #else if chain', async () => {
                    const { code, diagnostics } = await transpile(`
                        #if A
                        const LEVEL = 1
                        #else if B
                        const LEVEL = 2
                        #else
                        const LEVEL = 3
                        #end if
                        sub main()
                            print LEVEL
                        end sub
                    `, { bsConsts: { A: false, B: true } });
                    expectZeroDiagnostics(diagnostics);
                    expect(code).to.include('print 2');
                    expect(code).not.to.include('print 1');
                    expect(code).not.to.include('print 3');
                });

                it('picks the final #else declaration when every earlier condition is false', async () => {
                    const { code, diagnostics } = await transpile(`
                        #if A
                        const LEVEL = 1
                        #else if B
                        const LEVEL = 2
                        #else
                        const LEVEL = 3
                        #end if
                        sub main()
                            print LEVEL
                        end sub
                    `, { bsConsts: { A: false, B: false } });
                    expectZeroDiagnostics(diagnostics);
                    expect(code).to.include('print 3');
                });
            });

            describe('declaration location', () => {
                const chainBranchCases: Array<{ description: string; bsConsts: Record<string, boolean> }> = [
                    { description: 'the #if branch is active', bsConsts: { A: true, B: false } },
                    { description: 'the #else if branch is active', bsConsts: { A: false, B: true } },
                    { description: 'the #else branch is active', bsConsts: { A: false, B: false } }
                ];
                for (const chainBranchCase of chainBranchCases) {
                    it(`allows a function in every branch of a top-level #else if chain when ${chainBranchCase.description}`, () => {
                        const { diagnostics } = validate(`
                            #if A
                            sub one()
                            end sub
                            #else if B
                            sub two()
                            end sub
                            #else
                            sub three()
                            end sub
                            #end if
                        `, { bsConsts: chainBranchCase.bsConsts });
                        expectZeroDiagnostics(diagnostics);
                    });
                }

                it('allows a function in a nested #if at the top level', () => {
                    const { diagnostics } = validate(`
                        #if true
                        #if true
                        sub inner()
                        end sub
                        #end if
                        #end if
                    `);
                    expectZeroDiagnostics(diagnostics);
                });

                it('allows a function in the #else of a nested #if at the top level', () => {
                    const { diagnostics } = validate(`
                        #if true
                        #if false
                        #else
                        sub inner()
                        end sub
                        #end if
                        #end if
                    `);
                    expectZeroDiagnostics(diagnostics);
                });

                it('allows a function in a nested #if inside a namespace', () => {
                    const { diagnostics } = validate(`
                        namespace alpha
                            #if true
                            #if true
                            sub inner()
                            end sub
                            #end if
                            #end if
                        end namespace
                    `, { destPath: 'source/main.bs' });
                    expectZeroDiagnostics(diagnostics);
                });

                it('still rejects a namespace in a nested #if inside a function', () => {
                    const { diagnostics } = validate(`
                        function f()
                        #if true
                        #if true
                            namespace alpha
                            end namespace
                        #end if
                        #end if
                        end function
                    `, { destPath: 'source/main.bs' });
                    expectDiagnostics(diagnostics, [
                        { code: 'invalid-declaration-location', location: { range: util.createRange(4, 28, 4, 43) } }
                    ]);
                });

                it('still rejects a namespace inside an #else if chain within a function', () => {
                    const { diagnostics } = validate(`
                        function f()
                        #if A
                        #else if B
                            namespace alpha
                            end namespace
                        #end if
                        end function
                    `, { bsConsts: { A: false, B: true }, destPath: 'source/main.bs' });
                    expectDiagnostics(diagnostics, [
                        { code: 'invalid-declaration-location', location: { range: util.createRange(4, 28, 4, 43) } }
                    ]);
                });
            });
        });
    });

    describe('inactive conditional compile branches', () => {
        afterEach(() => {
            fsExtra.removeSync(`${rootDir}/manifest`);
        });

        /**
         * Validate the given lines in a fresh program and return the `inactive-conditional-compile-branch` diagnostics, those plus the `unreachable-code` ones, and every diagnostic code that was found
         */
        function validateLines(lines: string[], options?: { destPath?: string; bsConsts?: Record<string, boolean>; programOptions?: Partial<ConstructorParameters<typeof Program>[0]> }) {
            fsExtra.removeSync(`${rootDir}/manifest`);
            if (options?.bsConsts) {
                const bsConstText = Object.entries(options.bsConsts).map(([name, value]) => `${name}=${value}`).join(';');
                fsExtra.outputFileSync(`${rootDir}/manifest`, `title=test\nbs_const=${bsConstText}\n`);
            }
            const branchProgram = new Program({ rootDir: rootDir, ...options?.programOptions });
            branchProgram.setFile(options?.destPath ?? 'source/main.bs', lines.join('\n'));
            branchProgram.validate();
            const diagnostics = branchProgram.getDiagnostics();
            return {
                program: branchProgram,
                allCodes: diagnostics.map(diagnostic => diagnostic.code),
                inactive: diagnostics.filter(diagnostic => diagnostic.code === DiagnosticCodeMap.inactiveConditionalCompileBranch),
                unreachable: diagnostics.filter(diagnostic => diagnostic.code === DiagnosticCodeMap.inactiveConditionalCompileBranch || diagnostic.code === DiagnosticCodeMap.unreachableCode)
            };
        }

        function getRanges(diagnostics: BsDiagnostic[]) {
            return diagnostics.map(diagnostic => diagnostic.location.range);
        }

        it('defines the diagnostic as a hint tagged unnecessary', () => {
            const { inactive } = validateLines([
                '#if false',
                'print "a"',
                '#end if'
            ]);
            expect(inactive).to.have.lengthOf(1);
            expect(inactive[0].severity).to.eql(DiagnosticSeverity.Hint);
            expect(inactive[0].tags).to.eql([DiagnosticTag.Unnecessary]);
            expect(inactive[0].message).to.eql(DiagnosticMessages.inactiveConditionalCompileBranch().message);
        });

        it('carries the tags through to the LSP diagnostic', () => {
            const { inactive } = validateLines([
                '#if false',
                'print "a"',
                '#end if'
            ]);
            expect(util.toDiagnostic(inactive[0], 'file:///source/main.bs').tags).to.eql([DiagnosticTag.Unnecessary]);
        });

        it('covers exactly the body lines of an inactive #if', () => {
            const { inactive, allCodes } = validateLines([
                'sub main()',
                'end sub',
                '#if false',
                '    print "a"',
                '    print "bb"',
                '#end if'
            ]);
            expect(getRanges(inactive)).to.eql([util.createRange(3, 0, 5, 0)]);
            expect(allCodes).to.eql(['inactive-conditional-compile-branch']);
        });

        it('covers only the #else body when the #if is active', () => {
            const { inactive } = validateLines([
                '#if true',
                'print "a"',
                '#else',
                'print "b"',
                '#end if'
            ]);
            expect(getRanges(inactive)).to.eql([util.createRange(3, 0, 4, 0)]);
        });

        it('covers only the #if body when the #else is active', () => {
            const { inactive } = validateLines([
                '#if not true',
                'print "a"',
                '#else',
                'print "b"',
                '#end if'
            ]);
            expect(getRanges(inactive)).to.eql([util.createRange(1, 0, 2, 0)]);
        });

        it('covers the first and last bodies of an #else if chain when the middle branch is active', () => {
            const { inactive } = validateLines([
                '#const A = false',
                '#const B = true',
                '#if A',
                'print "a"',
                '#else if B',
                'print "b"',
                '#else',
                'print "c"',
                '#end if'
            ]);
            expect(getRanges(inactive)).to.eql([
                util.createRange(3, 0, 4, 0),
                util.createRange(7, 0, 8, 0)
            ]);
        });

        it('covers every later body of an #else if chain once an earlier branch is active', () => {
            const { inactive } = validateLines([
                '#if true',
                'print "a"',
                '#else if true',
                'print "b"',
                '#else',
                'print "c"',
                '#end if'
            ]);
            expect(getRanges(inactive)).to.eql([
                util.createRange(3, 0, 4, 0),
                util.createRange(5, 0, 6, 0)
            ]);
        });

        it('covers the last body of an #else if chain when every condition is false', () => {
            const { inactive } = validateLines([
                '#if false',
                'print "a"',
                '#else if false',
                'print "b"',
                '#else',
                'print "c"',
                '#end if'
            ]);
            expect(getRanges(inactive)).to.eql([
                util.createRange(1, 0, 2, 0),
                util.createRange(3, 0, 4, 0)
            ]);
        });

        it('ignores a comment on the directive line when the body is empty', () => {
            const { inactive } = validateLines([
                '#if false \' note',
                '#end if'
            ]);
            expect(inactive).to.eql([]);
        });

        it('fades a blank body without the comment on the directive line', () => {
            const { inactive } = validateLines([
                '#if false \' note',
                '',
                '    ',
                '#end if'
            ]);
            expect(getRanges(inactive)).to.eql([util.createRange(1, 0, 3, 0)]);
        });

        it('reports the normal range when a directive line comment is followed by real content', () => {
            const { inactive } = validateLines([
                '#if false \' note',
                'print "a"',
                '#end if'
            ]);
            expect(getRanges(inactive)).to.eql([util.createRange(1, 0, 2, 0)]);
        });

        it('ignores a comment on an #else line when the body is empty', () => {
            const { inactive } = validateLines([
                '#if true',
                'print "a"',
                '#else \' note',
                '#end if'
            ]);
            expect(inactive).to.eql([]);
        });

        it('supports single-word #elseif and #endif directives', () => {
            const { inactive } = validateLines([
                '#if false',
                'print "a"',
                '#elseif true',
                'print "b"',
                '#endif'
            ]);
            expect(getRanges(inactive)).to.eql([util.createRange(1, 0, 2, 0)]);
        });

        it('does not report nested conditional compile statements inside an inactive branch', () => {
            const { inactive } = validateLines([
                '#if false',
                '#if true',
                'print "a"',
                '#else',
                'print "b"',
                '#end if',
                '#end if'
            ]);
            expect(getRanges(inactive)).to.eql([util.createRange(1, 0, 6, 0)]);
        });

        it('reports an inactive branch nested inside an active branch', () => {
            const { inactive } = validateLines([
                '#if true',
                '#if false',
                'print "a"',
                '#end if',
                '#end if'
            ]);
            expect(getRanges(inactive)).to.eql([util.createRange(2, 0, 3, 0)]);
        });

        it('reports one range for an inactive body that does not parse', () => {
            const { inactive, allCodes } = validateLines([
                '#if false',
                'x = = 1',
                'if then',
                'print "a" +',
                'y = (',
                '#end if'
            ]);
            expect(getRanges(inactive)).to.eql([util.createRange(1, 0, 5, 0)]);
            expect(allCodes).to.eql(['inactive-conditional-compile-branch']);
        });

        it('covers an inactive branch inside a function', () => {
            const { inactive, allCodes } = validateLines([
                'sub main()',
                '    #if false',
                '        print "a"',
                '    #end if',
                'end sub'
            ]);
            expect(getRanges(inactive)).to.eql([util.createRange(2, 0, 3, 0)]);
            expect(allCodes).to.eql(['inactive-conditional-compile-branch']);
        });

        it('covers an inactive branch in a class body', () => {
            const { inactive, allCodes } = validateLines([
                'class Foo',
                '    #if false',
                '        sub hidden()',
                '        end sub',
                '    #else',
                '        sub shown()',
                '        end sub',
                '    #end if',
                'end class'
            ]);
            expect(getRanges(inactive)).to.eql([util.createRange(2, 0, 4, 0)]);
            expect(allCodes).to.eql(['inactive-conditional-compile-branch']);
        });

        it('covers an inactive branch in a namespace body', () => {
            const { inactive, allCodes } = validateLines([
                'namespace alpha',
                '    #if false',
                '        sub hidden()',
                '        end sub',
                '    #end if',
                'end namespace'
            ]);
            expect(getRanges(inactive)).to.eql([util.createRange(2, 0, 4, 0)]);
            expect(allCodes).to.eql(['inactive-conditional-compile-branch']);
        });

        it('does not report an inactive body with no lines, but fades one with only blank lines', () => {
            const { inactive } = validateLines([
                '#if false',
                '#end if',
                '#if true',
                'print "a"',
                '#else',
                '#end if',
                '#if false',
                '',
                '    ',
                '#end if'
            ]);
            expect(getRanges(inactive)).to.eql([util.createRange(7, 0, 9, 0)]);
        });

        it('covers a body that only contains a comment', () => {
            const { inactive } = validateLines([
                '#if false',
                '\' just a comment',
                '#end if'
            ]);
            expect(getRanges(inactive)).to.eql([util.createRange(1, 0, 2, 0)]);
        });

        it('handles windows line endings', () => {
            const { inactive } = validateLines(['#if false\r\nprint "a"\r\nprint "bb"\r\n#end if']);
            expect(getRanges(inactive)).to.eql([util.createRange(1, 0, 3, 0)]);
        });

        it('uses a manifest bs_const to decide the branch', () => {
            const source = [
                '#if FLAG',
                'print "a"',
                '#else',
                'print "b"',
                '#end if'
            ];
            expect(getRanges(validateLines(source, { bsConsts: { FLAG: true } }).inactive)).to.eql([util.createRange(3, 0, 4, 0)]);
            expect(getRanges(validateLines(source, { bsConsts: { FLAG: false } }).inactive)).to.eql([util.createRange(1, 0, 2, 0)]);
        });

        it('uses a file #const to decide the branch', () => {
            const { inactive } = validateLines([
                '#const FLAG = false',
                '#if FLAG',
                'print "a"',
                '#else',
                'print "b"',
                '#end if'
            ]);
            expect(getRanges(inactive)).to.eql([util.createRange(2, 0, 3, 0)]);
        });

        it('honors diagnosticSeverityOverrides', () => {
            const { program: overrideProgram } = validateLines([
                '#if false',
                'print "a"',
                '#end if'
            ], { programOptions: { diagnosticSeverityOverrides: { 'inactive-conditional-compile-branch': 'error' } } });
            const diagnostics = overrideProgram.getDiagnostics();
            expect(diagnostics.map(diagnostic => diagnostic.severity)).to.eql([DiagnosticSeverity.Error]);
            expect(diagnostics[0].tags).to.eql([DiagnosticTag.Unnecessary]);
        });

        it('honors diagnosticFilters', () => {
            const { program: filteredProgram } = validateLines([
                '#if false',
                'print "a"',
                '#end if'
            ], { programOptions: { diagnosticFilters: ['inactive-conditional-compile-branch'] } });
            expect(filteredProgram.getDiagnostics()).to.eql([]);
        });

        it('honors bs:disable-line on the first line of the body', () => {
            const { inactive } = validateLines([
                '#if false',
                'print "a" \' bs:disable-line: inactive-conditional-compile-branch',
                '#end if'
            ]);
            expect(inactive).to.eql([]);
        });

        it('honors a file-level bs:disable', () => {
            const { inactive } = validateLines([
                '\' bs:disable: inactive-conditional-compile-branch',
                '#if false',
                'print "a"',
                '#end if'
            ]);
            expect(inactive).to.eql([]);
        });

        describe('control flow', () => {
            /**
             * Validate the lines and return each `unreachable-code` diagnostic as `startLine:startCharacter-endLine:endCharacter reason`
             */
            function getRegions(lines: string[], destPath?: string, bsConsts?: Record<string, boolean>) {
                const { unreachable } = validateLines(lines, { destPath: destPath, bsConsts: bsConsts });
                const sorted = [...unreachable].sort((a, b) => a.location.range.start.line - b.location.range.start.line || a.location.range.start.character - b.location.range.start.character);
                return sorted.map(diagnostic => {
                    const range = diagnostic.location.range;
                    return `${range.start.line}:${range.start.character}-${range.end.line}:${range.end.character} ${diagnostic.message}`;
                });
            }

            it('reports code after return with an exact range', () => {
                expect(getRegions([
                    'sub main()',
                    '    return',
                    '    print "a"',
                    'end sub'
                ])).to.eql(['2:4-2:13 Unreachable code after return']);
            });

            it('reports Unreachable code after throw', () => {
                expect(getRegions([
                    'sub main()',
                    '    throw "error"',
                    '    print "a"',
                    'end sub'
                ])).to.eql(['2:4-2:13 Unreachable code after throw']);
            });

            describe('select case', () => {
                it('reports code after exit select within the case', () => {
                    expect(getRegions([
                        'sub main(x)',
                        '    select case x',
                        '        case 1',
                        '            exit select',
                        '            print "a"',
                        '    end select',
                        '    print "b"',
                        'end sub'
                    ], 'source/main.bs')).to.eql(['4:12-4:21 Unreachable code after exit select']);
                });

                it('reports code after a select whose cases all exit, including case else', () => {
                    expect(getRegions([
                        'sub main(x)',
                        '    select case x',
                        '        case 1',
                        '            return',
                        '        case else',
                        '            throw "e"',
                        '    end select',
                        '    print "a"',
                        'end sub'
                    ], 'source/main.bs')).to.eql(['7:4-7:13 Unreachable code after a select case whose cases all exit']);
                });

                it('does not report code after a select with no case else', () => {
                    expect(getRegions([
                        'sub main(x)',
                        '    select case x',
                        '        case 1',
                        '            return',
                        '    end select',
                        '    print "a"',
                        'end sub'
                    ], 'source/main.bs')).to.eql([]);
                });

                it('does not report code after a select that an exit select leaves', () => {
                    expect(getRegions([
                        'sub main(x)',
                        '    select case x',
                        '        case 1',
                        '            if x then',
                        '                exit select',
                        '            end if',
                        '            return',
                        '        case else',
                        '            return',
                        '    end select',
                        '    print "a"',
                        'end sub'
                    ], 'source/main.bs')).to.eql([]);
                });

                it('does not let exit select end an infinite while loop', () => {
                    expect(getRegions([
                        'sub main(x)',
                        '    while true',
                        '        select case x',
                        '            case 1',
                        '                exit select',
                        '        end select',
                        '    end while',
                        '    print "a"',
                        'end sub'
                    ], 'source/main.bs')).to.eql(['7:4-7:13 Unreachable code after an infinite loop']);
                });

                it('lets exit while inside a case end an infinite while loop', () => {
                    expect(getRegions([
                        'sub main(x)',
                        '    while true',
                        '        select case x',
                        '            case 1',
                        '                exit while',
                        '        end select',
                        '    end while',
                        '    print "a"',
                        'end sub'
                    ], 'source/main.bs')).to.eql([]);
                });

                it('treats a label inside a case as a goto target', () => {
                    expect(getRegions([
                        'sub main(x)',
                        '    goto inside',
                        '    print "a"',
                        '    select case x',
                        '        case 1',
                        '            inside:',
                        '            print "b"',
                        '    end select',
                        '    print "c"',
                        'end sub'
                    ], 'source/main.bs')).to.eql(['2:4-2:13 Unreachable code after goto']);
                });

                it('does not treat exit select outside of a select as an exit', () => {
                    expect(getRegions([
                        'sub main()',
                        '    exit select',
                        '    print "a"',
                        'end sub'
                    ], 'source/main.bs')).to.eql([]);
                });

                it('reports the case bodies of an unreachable select as part of one run', () => {
                    expect(getRegions([
                        'sub main(x)',
                        '    return',
                        '    select case x',
                        '        case 1',
                        '            print "a"',
                        '    end select',
                        'end sub'
                    ], 'source/main.bs')).to.eql(['2:4-5:14 Unreachable code after return']);
                });
            });

            it('reports Unreachable code after end', () => {
                expect(getRegions([
                    'sub main()',
                    '    end',
                    '    print "a"',
                    'end sub'
                ])).to.eql(['2:4-2:13 Unreachable code after end']);
            });

            it('reports Unreachable code after goto', () => {
                expect(getRegions([
                    'sub main()',
                    '    again:',
                    '    goto again',
                    '    print "a"',
                    'end sub'
                ])).to.eql(['3:4-3:13 Unreachable code after goto']);
            });

            it('reports code after exit for and exit while', () => {
                expect(getRegions([
                    'sub main()',
                    '    for i = 0 to 1',
                    '        exit for',
                    '        print "a"',
                    '    end for',
                    '    while true',
                    '        exit while',
                    '        print "b"',
                    '    end while',
                    'end sub'
                ])).to.eql([
                    '3:8-3:17 Unreachable code after exit for',
                    '7:8-7:17 Unreachable code after exit while'
                ]);
            });

            it('reports code after continue for and continue while', () => {
                expect(getRegions([
                    'sub main()',
                    '    for i = 0 to 1',
                    '        continue for',
                    '        print "a"',
                    '    end for',
                    '    while true',
                    '        continue while',
                    '        print "b"',
                    '    end while',
                    'end sub'
                ])).to.eql([
                    '3:8-3:17 Unreachable code after continue',
                    '7:8-7:17 Unreachable code after continue'
                ]);
            });

            it('reports several statements after a return as one range', () => {
                expect(getRegions([
                    'sub main()',
                    '    return',
                    '    print "a"',
                    '    print "bb"',
                    'end sub'
                ])).to.eql(['2:4-3:14 Unreachable code after return']);
            });

            it('makes code reachable again at a label after a return', () => {
                expect(getRegions([
                    'sub main()',
                    '    return',
                    '    print "a"',
                    'done:',
                    '    print "b"',
                    'end sub'
                ])).to.eql(['2:4-2:13 Unreachable code after return']);
            });

            it('keeps code after a label reachable when a goto targets it', () => {
                expect(getRegions([
                    'sub main()',
                    '    goto done',
                    '    print "a"',
                    'done:',
                    '    print "b"',
                    '    return',
                    '    print "c"',
                    'end sub'
                ])).to.eql([
                    '2:4-2:13 Unreachable code after goto',
                    '6:4-6:13 Unreachable code after return'
                ]);
            });

            it('does not treat stop as an exit', () => {
                expect(getRegions([
                    'sub main()',
                    '    stop',
                    '    print "a"',
                    'end sub'
                ])).to.eql([]);
            });

            it('reports code after an if where every branch exits', () => {
                expect(getRegions([
                    'sub main(x, y)',
                    '    if x then',
                    '        return',
                    '    else if y then',
                    '        throw "error"',
                    '    else',
                    '        end',
                    '    end if',
                    '    print "a"',
                    'end sub'
                ])).to.eql(['8:4-8:13 Unreachable code after an if statement whose branches all exit']);
            });

            it('does not treat an if without an else as exiting', () => {
                expect(getRegions([
                    'sub main(x, y)',
                    '    if x then',
                    '        return',
                    '    else if y then',
                    '        return',
                    '    end if',
                    '    print "a"',
                    'end sub'
                ])).to.eql([]);
            });

            it('does not treat an if as exiting when one branch continues', () => {
                expect(getRegions([
                    'sub main(x, y)',
                    '    if x then',
                    '        return',
                    '    else',
                    '        print "b"',
                    '    end if',
                    '    print "a"',
                    'end sub'
                ])).to.eql([]);
            });

            it('reports Unreachable code after a try/catch whose blocks both exit', () => {
                expect(getRegions([
                    'sub main()',
                    '    try',
                    '        return',
                    '    catch e',
                    '        throw e',
                    '    end try',
                    '    print "a"',
                    'end sub'
                ])).to.eql(['6:4-6:13 Unreachable code after a try/catch whose blocks both exit']);
            });

            it('does not treat a try/catch as exiting when only one block exits', () => {
                expect(getRegions([
                    'sub main()',
                    '    try',
                    '        return',
                    '    catch e',
                    '        print "b"',
                    '    end try',
                    '    try',
                    '        print "c"',
                    '    catch e',
                    '        return',
                    '    end try',
                    '    print "a"',
                    'end sub'
                ])).to.eql([]);
            });

            it('reports code after a while true loop with no way out', () => {
                expect(getRegions([
                    'sub main()',
                    '    while true',
                    '        print "x"',
                    '    end while',
                    '    print "a"',
                    'end sub'
                ])).to.eql(['4:4-4:13 Unreachable code after an infinite loop']);
            });

            it('sees through parentheses around a literal true loop condition', () => {
                expect(getRegions([
                    'sub main()',
                    '    while (true)',
                    '        print "x"',
                    '    end while',
                    '    print "a"',
                    'end sub'
                ])).to.eql(['4:4-4:13 Unreachable code after an infinite loop']);
            });

            it('does not treat while true with an exit while as infinite', () => {
                expect(getRegions([
                    'sub main(x)',
                    '    while true',
                    '        if x then',
                    '            exit while',
                    '        end if',
                    '    end while',
                    '    print "a"',
                    'end sub'
                ])).to.eql([]);
            });

            it('still treats while true as infinite when the only exit while belongs to a nested loop', () => {
                expect(getRegions([
                    'sub main(x)',
                    '    while true',
                    '        while x',
                    '            exit while',
                    '        end while',
                    '    end while',
                    '    print "a"',
                    'end sub'
                ])).to.eql(['6:4-6:13 Unreachable code after an infinite loop']);
            });

            it('does not treat while true containing a goto as infinite', () => {
                expect(getRegions([
                    'sub main()',
                    '    while true',
                    '        goto done',
                    '    end while',
                    '    print "a"',
                    'done:',
                    'end sub'
                ])).to.eql([]);
            });

            it('keeps code after while true unreachable when the body returns', () => {
                expect(getRegions([
                    'sub main(x)',
                    '    while true',
                    '        if x then',
                    '            return',
                    '        end if',
                    '    end while',
                    '    print "a"',
                    'end sub'
                ])).to.eql(['6:4-6:13 Unreachable code after an infinite loop']);
            });

            it('never treats for and for each loops as infinite', () => {
                expect(getRegions([
                    'sub main(items)',
                    '    for i = 0 to 10',
                    '        print i',
                    '    end for',
                    '    print "a"',
                    '    for each item in items',
                    '        print item',
                    '    end for',
                    '    print "b"',
                    'end sub'
                ])).to.eql([]);
            });

            it('limits exit for inside an if inside a loop to that if block', () => {
                expect(getRegions([
                    'sub main(x)',
                    '    for i = 0 to 10',
                    '        if x then',
                    '            exit for',
                    '            print "a"',
                    '        end if',
                    '        print "b"',
                    '    end for',
                    '    print "c"',
                    'end sub'
                ])).to.eql(['4:12-4:21 Unreachable code after exit for']);
            });

            it('limits continue for inside an if inside a loop to that if block', () => {
                expect(getRegions([
                    'sub main(x)',
                    '    for i = 0 to 10',
                    '        if x then',
                    '            continue for',
                    '            print "a"',
                    '        end if',
                    '        print "b"',
                    '    end for',
                    '    print "c"',
                    'end sub'
                ])).to.eql(['4:12-4:21 Unreachable code after continue']);
            });

            it('reports the then branch of if false', () => {
                expect(getRegions([
                    'sub main()',
                    '    if false then',
                    '        print "a"',
                    '    end if',
                    '    print "b"',
                    'end sub'
                ])).to.eql(['2:8-2:17 Unreachable code: condition is always false']);
            });

            it('reports the then branch of a parenthesized false', () => {
                expect(getRegions([
                    'sub main()',
                    '    if (false) then',
                    '        print "a"',
                    '    end if',
                    'end sub'
                ])).to.eql(['2:8-2:17 Unreachable code: condition is always false']);
            });

            it('reports every else if and else after if true', () => {
                expect(getRegions([
                    'sub main(x)',
                    '    if true then',
                    '        print "a"',
                    '    else if x then',
                    '        print "b"',
                    '    else',
                    '        print "c"',
                    '    end if',
                    'end sub'
                ])).to.eql([
                    '4:8-4:17 Unreachable code: an earlier condition is always true',
                    '6:8-6:17 Unreachable code: an earlier condition is always true'
                ]);
            });

            it('reports the body of an else if false', () => {
                expect(getRegions([
                    'sub main(x)',
                    '    if x then',
                    '        print "a"',
                    '    else if false then',
                    '        print "b"',
                    '    end if',
                    'end sub'
                ])).to.eql(['4:8-4:17 Unreachable code: condition is always false']);
            });

            it('does not fold comparisons', () => {
                expect(getRegions([
                    'sub main()',
                    '    if 1 = 1 then',
                    '        print "a"',
                    '    else',
                    '        print "b"',
                    '    end if',
                    '    while 1 = 1',
                    '        print "c"',
                    '    end while',
                    '    print "d"',
                    'end sub'
                ])).to.eql([]);
            });

            it('reports the body of while false', () => {
                expect(getRegions([
                    'sub main()',
                    '    while false',
                    '        print "a"',
                    '    end while',
                    '    print "b"',
                    'end sub'
                ])).to.eql(['2:8-2:17 Unreachable code: condition is always false']);
            });

            it('folds not', () => {
                expect(getRegions([
                    'sub main()',
                    '    if not true then',
                    '        print "a"',
                    '    end if',
                    'end sub'
                ])).to.eql(['2:8-2:17 Unreachable code: condition is always false']);
            });

            it('folds not in an else if', () => {
                expect(getRegions([
                    'sub main(x)',
                    '    if x then',
                    '        print "a"',
                    '    else if not true then',
                    '        print "b"',
                    '    end if',
                    'end sub'
                ])).to.eql(['4:8-4:17 Unreachable code: condition is always false']);
            });

            it('folds nested parentheses and not', () => {
                expect(getRegions([
                    'sub main()',
                    '    if (not (true)) then',
                    '        print "a"',
                    '    end if',
                    'end sub'
                ])).to.eql(['2:8-2:17 Unreachable code: condition is always false']);
            });

            it('folds and with a known false on either side', () => {
                expect(getRegions([
                    'sub main(x)',
                    '    if x and false then',
                    '        print "a"',
                    '    end if',
                    '    if false and x then',
                    '        print "b"',
                    '    end if',
                    'end sub'
                ])).to.eql([
                    '2:8-2:17 Unreachable code: condition is always false',
                    '5:8-5:17 Unreachable code: condition is always false'
                ]);
            });

            it('does not fold and when one side is unknown and the other is true', () => {
                expect(getRegions([
                    'sub main(x)',
                    '    if x and true then',
                    '        print "a"',
                    '    else',
                    '        print "b"',
                    '    end if',
                    'end sub'
                ])).to.eql([]);
            });

            it('folds or with a known true on either side', () => {
                expect(getRegions([
                    'sub main(x)',
                    '    if x or true then',
                    '        print "a"',
                    '    else',
                    '        print "b"',
                    '    end if',
                    'end sub'
                ])).to.eql(['4:8-4:17 Unreachable code: an earlier condition is always true']);
            });

            it('treats while with a known true or condition as infinite', () => {
                expect(getRegions([
                    'sub main(x)',
                    '    while true or x',
                    '        print "a"',
                    '    end while',
                    '    print "b"',
                    'end sub'
                ])).to.eql(['4:4-4:13 Unreachable code after an infinite loop']);
            });

            it('analyzes nested anonymous functions separately', () => {
                expect(getRegions([
                    'sub main()',
                    '    callback = function()',
                    '        return 1',
                    '        print "inner"',
                    '    end function',
                    '    print "after"',
                    'end sub'
                ])).to.eql(['3:8-3:21 Unreachable code after return']);
            });

            it('keeps code after an anonymous function that returns reachable', () => {
                expect(getRegions([
                    'sub main()',
                    '    callback = function()',
                    '        return 1',
                    '    end function',
                    '    print "after"',
                    'end sub'
                ])).to.eql([]);
            });

            it('reports one outer range for an unreachable region containing a nested return', () => {
                expect(getRegions([
                    'sub main(x)',
                    '    return',
                    '    if x then',
                    '        return',
                    '        print "a"',
                    '    end if',
                    '    print "b"',
                    'end sub'
                ])).to.eql(['2:4-6:13 Unreachable code after return']);
            });

            it('does not report a function nested in an unreachable region separately', () => {
                expect(getRegions([
                    'sub main()',
                    '    return',
                    '    callback = function()',
                    '        return 1',
                    '        print "inner"',
                    '    end function',
                    'end sub'
                ])).to.eql(['2:4-5:16 Unreachable code after return']);
            });

            it('ignores a return inside an inactive branch', () => {
                expect(getRegions([
                    'sub main()',
                    '    #if false',
                    '        return',
                    '    #end if',
                    '    print "a"',
                    'end sub'
                ])).to.eql(['2:0-3:0 Inactive conditional compile branch: this code is not compiled with the current constants']);
            });

            it('does not report an inactive branch separately inside a run that began before it', () => {
                expect(getRegions([
                    'sub main()',
                    '    return',
                    '    print 1',
                    '    #if false',
                    '        print "a"',
                    '    #end if',
                    '    print 2',
                    'end sub'
                ])).to.eql(['2:4-6:11 Unreachable code after return']);
            });

            it('reports an inactive branch that no run covers', () => {
                expect(getRegions([
                    'sub main()',
                    '    return',
                    '    #if false',
                    '        print "a"',
                    '    #end if',
                    '    print 1',
                    'end sub'
                ])).to.eql([
                    '3:0-4:0 Inactive conditional compile branch: this code is not compiled with the current constants',
                    '5:4-5:11 Unreachable code after return'
                ]);
            });

            it('analyzes statements inside an active conditional compile branch', () => {
                expect(getRegions([
                    'sub main()',
                    '    #if true',
                    '        return',
                    '        print "a"',
                    '    #end if',
                    'end sub'
                ])).to.eql(['3:8-3:17 Unreachable code after return']);
            });

            it('excludes trailing comments from the range', () => {
                expect(getRegions([
                    'sub main()',
                    '    return',
                    '    print "a" \' trailing',
                    '    \' another comment',
                    'end sub'
                ])).to.eql(['2:4-2:13 Unreachable code after return']);
            });

            it('analyzes class methods', () => {
                expect(getRegions([
                    'class Foo',
                    '    sub bar()',
                    '        return',
                    '        print "a"',
                    '    end sub',
                    'end class'
                ])).to.eql(['3:8-3:17 Unreachable code after return']);
            });

            it('analyzes namespace functions', () => {
                expect(getRegions([
                    'namespace alpha',
                    '    sub beta()',
                    '        return',
                    '        print "a"',
                    '    end sub',
                    'end namespace'
                ])).to.eql(['3:8-3:17 Unreachable code after return']);
            });

            it('keeps one range from before an #if through an active branch up to a label', () => {
                expect(getRegions([
                    'sub main()',
                    '    return',
                    '    print 1',
                    '    #if true',
                    '        print 2',
                    'skip:',
                    '        print 3',
                    '    #end if',
                    '    print 4',
                    'end sub'
                ])).to.eql(['2:4-4:15 Unreachable code after return']);
            });

            it('keeps one range across an active #if when the run continues past #end if', () => {
                expect(getRegions([
                    'sub main()',
                    '    return',
                    '    print 1',
                    '    #if true',
                    '        print 2',
                    '    #else',
                    '        print 3',
                    '    #end if',
                    '    print 4',
                    'end sub'
                ])).to.eql(['2:4-8:11 Unreachable code after return']);
            });

            it('ends a run that begins inside an active branch at #end if', () => {
                expect(getRegions([
                    'sub main()',
                    '    #if true',
                    '        return',
                    '        print 1',
                    '    #else',
                    '        print 2',
                    '    #end if',
                    '    print 3',
                    'end sub'
                ])).to.eql([
                    '3:8-3:15 Unreachable code after return',
                    '5:0-6:0 Inactive conditional compile branch: this code is not compiled with the current constants',
                    '7:4-7:11 Unreachable code after return'
                ]);
            });

            it('reports code after #end if when the active branch returns', () => {
                expect(getRegions([
                    'sub main()',
                    '    #if true',
                    '        return',
                    '    #end if',
                    '    print "a"',
                    'end sub'
                ])).to.eql(['4:4-4:13 Unreachable code after return']);
            });

            it('reports code after #end if when an active else if branch returns', () => {
                expect(getRegions([
                    'sub main()',
                    '    #if false',
                    '        print 1',
                    '    #else if true',
                    '        return',
                    '    #end if',
                    '    print "a"',
                    'end sub'
                ])).to.eql([
                    '2:0-3:0 Inactive conditional compile branch: this code is not compiled with the current constants',
                    '6:4-6:13 Unreachable code after return'
                ]);
            });

            it('follows the manifest bs_const for an exit in an #if branch', () => {
                const source = [
                    'sub main()',
                    '    #if DEBUG',
                    '        return',
                    '    #end if',
                    '    print "a"',
                    'end sub'
                ];
                expect(getRegions(source, undefined, { DEBUG: true })).to.eql(['4:4-4:13 Unreachable code after return']);
                expect(getRegions(source, undefined, { DEBUG: false })).to.eql(['2:0-3:0 Inactive conditional compile branch: this code is not compiled with the current constants']);
            });

            it('ignores a goto inside an inactive branch', () => {
                expect(getRegions([
                    'sub main()',
                    '    #if false',
                    '        goto done',
                    '    #end if',
                    '    print "a"',
                    'done:',
                    'end sub'
                ])).to.eql(['2:0-3:0 Inactive conditional compile branch: this code is not compiled with the current constants']);
            });

            it('treats while true as infinite when its only exit while is in an inactive branch', () => {
                expect(getRegions([
                    'sub main()',
                    '    while true',
                    '        #if false',
                    '            exit while',
                    '        #end if',
                    '    end while',
                    '    print "a"',
                    'end sub'
                ])).to.eql([
                    '3:0-4:0 Inactive conditional compile branch: this code is not compiled with the current constants',
                    '6:4-6:13 Unreachable code after an infinite loop'
                ]);
            });

            it('does not treat while true as infinite when its exit while is in an active branch', () => {
                expect(getRegions([
                    'sub main()',
                    '    while true',
                    '        #if true',
                    '            exit while',
                    '        #end if',
                    '    end while',
                    '    print "a"',
                    'end sub'
                ])).to.eql([]);
            });

            it('makes code reachable from a label nested inside an if body after a return', () => {
                expect(getRegions([
                    'sub main(x)',
                    '    goto skip',
                    '    print 1',
                    '    if x then',
                    '        print 2',
                    'skip:',
                    '        print 3',
                    '    end if',
                    '    print 4',
                    'end sub'
                ])).to.eql(['2:4-4:15 Unreachable code after goto']);
            });

            it('makes code reachable from a label nested inside an else branch', () => {
                expect(getRegions([
                    'sub main(x)',
                    '    return',
                    '    if x then',
                    '        print 1',
                    '    else',
                    '        print 2',
                    'skip:',
                    '        print 3',
                    '    end if',
                    '    print 4',
                    'end sub'
                ])).to.eql([
                    '3:8-3:15 Unreachable code after return',
                    '5:8-5:15 Unreachable code after return'
                ]);
            });

            it('reports an if false body only up to a label inside it', () => {
                expect(getRegions([
                    'sub main(x)',
                    '    if x then',
                    '        goto skip',
                    '    end if',
                    '    if false then',
                    '        print 1',
                    'skip:',
                    '        print 2',
                    '    end if',
                    '    print 3',
                    'end sub'
                ])).to.eql(['5:8-5:15 Unreachable code: condition is always false']);
            });

            it('does not report an if false body when a label comes first', () => {
                expect(getRegions([
                    'sub main(x)',
                    '    if x then',
                    '        goto skip',
                    '    end if',
                    '    if false then',
                    'skip:',
                    '        print 1',
                    '    end if',
                    'end sub'
                ])).to.eql([]);
            });

            it('reports the branches after if true only up to a label', () => {
                expect(getRegions([
                    'sub main(x)',
                    '    if true then',
                    '        print 1',
                    '    else',
                    '        print 2',
                    'skip:',
                    '        print 3',
                    '    end if',
                    'end sub'
                ])).to.eql(['4:8-4:15 Unreachable code: an earlier condition is always true']);
            });

            it('keeps code after while true unreachable when a label in its body resumes the body', () => {
                expect(getRegions([
                    'sub main()',
                    '    goto skip',
                    '    while true',
                    '        print 1',
                    'skip:',
                    '        print 2',
                    '    end while',
                    '    print 3',
                    'end sub'
                ])).to.eql(['7:4-7:11 Unreachable code after goto']);
            });

            it('makes code after a loop reachable when a label in its body is followed by an exit while', () => {
                expect(getRegions([
                    'sub main()',
                    '    goto skip',
                    '    while true',
                    '        print 1',
                    'skip:',
                    '        exit while',
                    '    end while',
                    '    print 3',
                    'end sub'
                ])).to.eql([]);
            });

            it('makes code reachable from a label inside a for body', () => {
                expect(getRegions([
                    'sub main()',
                    '    goto skip',
                    '    for i = 0 to 1',
                    '        print 1',
                    'skip:',
                    '        print 2',
                    '    end for',
                    '    print 3',
                    'end sub'
                ])).to.eql(['3:8-3:15 Unreachable code after goto']);
            });

            it('makes code reachable from a label inside a catch block', () => {
                expect(getRegions([
                    'sub main()',
                    '    goto skip',
                    '    try',
                    '        print 1',
                    '    catch e',
                    '        print 2',
                    'skip:',
                    '        print 3',
                    '    end try',
                    '    print 4',
                    'end sub'
                ])).to.eql([
                    '3:8-3:15 Unreachable code after goto',
                    '5:8-5:15 Unreachable code after goto'
                ]);
            });

            it('does not count a label inside a nested function', () => {
                expect(getRegions([
                    'sub main()',
                    '    return',
                    '    callback = sub()',
                    'skip:',
                    '        print 1',
                    '    end sub',
                    '    print 2',
                    'end sub'
                ])).to.eql(['2:4-6:11 Unreachable code after return']);
            });

            describe('loops entered through a label', () => {
                it('keeps the start of a while body reachable when a goto jumps to a label in it', () => {
                    expect(getRegions([
                        'sub main(x)',
                        '    goto skip',
                        '    while x',
                        '        print "a"',
                        '        skip:',
                        '        x = x - 1',
                        '    end while',
                        'end sub'
                    ])).to.eql([]);
                });

                it('keeps the start of a while body reachable when the label is inside an if', () => {
                    expect(getRegions([
                        'sub main(x, y)',
                        '    goto skip',
                        '    while x',
                        '        print "a"',
                        '        if y then',
                        '            skip:',
                        '            print "b"',
                        '        end if',
                        '    end while',
                        'end sub'
                    ])).to.eql([]);
                });

                it('keeps the start of a while body reachable when the body ends with continue while after the label', () => {
                    expect(getRegions([
                        'sub main(x)',
                        '    return',
                        '    while x',
                        '        print "a"',
                        '        skip:',
                        '        continue while',
                        '    end while',
                        'end sub'
                    ])).to.eql([]);
                });

                it('keeps the start of a while true body reachable but reports the code after the loop', () => {
                    expect(getRegions([
                        'sub main(x)',
                        '    goto skip',
                        '    while true',
                        '        print "a"',
                        '        skip:',
                        '        print "b"',
                        '    end while',
                        '    print "after"',
                        'end sub'
                    ])).to.eql(['7:4-7:17 Unreachable code after goto']);
                });

                it('does not fade the headers of the statements that lead to a label deep in a while body', () => {
                    expect(getRegions([
                        'sub main(x, y)',
                        '    return',
                        '    print "dead"',
                        '    while x',
                        '        if y then',
                        '            try',
                        '                print "a"',
                        '            catch e',
                        '                print "b"',
                        '                deep:',
                        '                print "c"',
                        '            end try',
                        '        end if',
                        '    end while',
                        'end sub'
                    ])).to.eql(['2:4-2:16 Unreachable code after return']);
                });

                it('keeps the start of a while body reachable inside a dead if false branch', () => {
                    expect(getRegions([
                        'sub main(x)',
                        '    goto skip',
                        '    if false then',
                        '        while x',
                        '            print "a"',
                        '            skip:',
                        '            print "b"',
                        '        end while',
                        '    end if',
                        'end sub'
                    ])).to.eql([]);
                });

                it('still reports code before a label in a for loop body', () => {
                    expect(getRegions([
                        'sub main(x)',
                        '    return',
                        '    for i = 0 to 3',
                        '        print "pre"',
                        '        lbl:',
                        '        print "post"',
                        '    end for',
                        'end sub'
                    ])).to.eql(['3:8-3:19 Unreachable code after return']);
                });
            });

            describe('inactive branches next to a run', () => {
                const bsConsts = { DEBUG: true, PROD: false };

                it('reports an inactive #if branch after a run that ends before it', () => {
                    expect(getRegions([
                        'sub main()',
                        '    return',
                        '    print 1',
                        '#if PROD',
                        '    print "inactive"',
                        '#end if',
                        'end sub'
                    ], undefined, bsConsts)).to.eql([
                        '2:4-2:11 Unreachable code after return',
                        '4:0-5:0 Inactive conditional compile branch: this code is not compiled with the current constants'
                    ]);
                });

                it('reports an inactive #if branch when a label right after #end if ends the run', () => {
                    expect(getRegions([
                        'sub main()',
                        '    return',
                        '    print 1',
                        '#if PROD',
                        '    print "inactive"',
                        '#end if',
                        'skip:',
                        '    print 2',
                        'end sub'
                    ], undefined, bsConsts)).to.eql([
                        '2:4-2:11 Unreachable code after return',
                        '4:0-5:0 Inactive conditional compile branch: this code is not compiled with the current constants'
                    ]);
                });

                it('reports the inactive #else after an active #if branch that starts with a label', () => {
                    expect(getRegions([
                        'sub main()',
                        '    return',
                        '    print 1',
                        '#if DEBUG',
                        'skip:',
                        '    print 2',
                        '#else',
                        '    print "inactive"',
                        '#end if',
                        'end sub'
                    ], undefined, bsConsts)).to.eql([
                        '2:4-2:11 Unreachable code after return',
                        '7:0-8:0 Inactive conditional compile branch: this code is not compiled with the current constants'
                    ]);
                });

                it('does not report an inactive branch that lies inside a run ending within the chain', () => {
                    expect(getRegions([
                        'sub main()',
                        '    return',
                        '    print 1',
                        '#if PROD',
                        '    print "inactive"',
                        '#else',
                        '    print 2',
                        'skip:',
                        '    print 3',
                        '#end if',
                        'end sub'
                    ], undefined, bsConsts)).to.eql(['2:4-6:11 Unreachable code after return']);
                });

                it('keeps one range and no inactive hint when the run continues past #end if', () => {
                    expect(getRegions([
                        'sub main()',
                        '    return',
                        '    print 1',
                        '#if PROD',
                        '    print "inactive"',
                        '#end if',
                        '    print 2',
                        'end sub'
                    ], undefined, bsConsts)).to.eql(['2:4-6:11 Unreachable code after return']);
                });

                function expectNoOverlap(lines: string[]) {
                    const ranges = getRanges(validateLines(lines, { bsConsts: bsConsts }).unreachable);
                    for (let firstIndex = 0; firstIndex < ranges.length; firstIndex++) {
                        for (let secondIndex = firstIndex + 1; secondIndex < ranges.length; secondIndex++) {
                            const first = ranges[firstIndex];
                            const second = ranges[secondIndex];
                            const isDisjoint = util.comparePosition(first.end, second.start) <= 0 || util.comparePosition(second.end, first.start) <= 0;
                            expect(isDisjoint, `${JSON.stringify(first)} overlaps ${JSON.stringify(second)}`).to.be.true;
                        }
                    }
                }

                it('ends a run that starts after a label in an active branch at #end if', () => {
                    const lines = [
                        'sub main(x)',
                        '    return',
                        '    print 0',
                        '#if DEBUG',
                        '    print 1',
                        '    lbl:',
                        '    return',
                        '    print 2',
                        '#else',
                        '    print "inactive"',
                        '#end if',
                        '    print 3',
                        'end sub'
                    ];
                    expect(getRegions(lines, undefined, bsConsts)).to.eql([
                        '2:4-4:11 Unreachable code after return',
                        '7:4-7:11 Unreachable code after return',
                        '9:0-10:0 Inactive conditional compile branch: this code is not compiled with the current constants',
                        '11:4-11:11 Unreachable code after return'
                    ]);
                    expectNoOverlap(lines);
                });

                it('ends a run that starts after a while true containing a label in an active branch at #end if', () => {
                    const lines = [
                        'sub main(x)',
                        '    return',
                        '    print 0',
                        '#if DEBUG',
                        '    print 1',
                        '    while true',
                        '        lbl:',
                        '        print 2',
                        '    end while',
                        '    print 3',
                        '    return',
                        '    print 4',
                        '#else',
                        '    print "inactive"',
                        '#end if',
                        '    print 5',
                        'end sub'
                    ];
                    expect(getRegions(lines, undefined, bsConsts)).to.eql([
                        '2:4-4:11 Unreachable code after return',
                        '9:4-11:11 Unreachable code after return',
                        '13:0-14:0 Inactive conditional compile branch: this code is not compiled with the current constants',
                        '15:4-15:11 Unreachable code after return'
                    ]);
                    expectNoOverlap(lines);
                });

                it('ends a run that starts after an if containing a label in an active branch at #end if', () => {
                    const lines = [
                        'sub main(x)',
                        '    return',
                        '    print 0',
                        '#if DEBUG',
                        '    print 1',
                        '    if x',
                        '        lbl:',
                        '    end if',
                        '    return',
                        '    print 2',
                        '#else',
                        '    print "inactive"',
                        '#end if',
                        '    print 3',
                        'end sub'
                    ];
                    expect(getRegions(lines, undefined, bsConsts)).to.eql([
                        '2:4-4:11 Unreachable code after return',
                        '9:4-9:11 Unreachable code after return',
                        '11:0-12:0 Inactive conditional compile branch: this code is not compiled with the current constants',
                        '13:4-13:11 Unreachable code after return'
                    ]);
                    expectNoOverlap(lines);
                });

                it('ends a run that starts after a label in a nested active branch at its own #end if', () => {
                    const lines = [
                        'sub main(x)',
                        '    return',
                        '    print 0',
                        '#if DEBUG',
                        '    print 1',
                        '    #if DEBUG',
                        '        print 2',
                        '        lbl:',
                        '        return',
                        '        print 3',
                        '    #else',
                        '        print "inactive inner"',
                        '    #end if',
                        '    print 4',
                        '#else',
                        '    print "inactive"',
                        '#end if',
                        '    print 5',
                        'end sub'
                    ];
                    expect(getRegions(lines, undefined, bsConsts)).to.eql([
                        '2:4-6:15 Unreachable code after return',
                        '9:8-9:15 Unreachable code after return',
                        '11:0-12:0 Inactive conditional compile branch: this code is not compiled with the current constants',
                        '13:4-13:11 Unreachable code after return',
                        '15:0-16:0 Inactive conditional compile branch: this code is not compiled with the current constants',
                        '17:4-17:11 Unreachable code after return'
                    ]);
                    expectNoOverlap(lines);
                });

                it('ends a run that starts after a label in an active branch at #end if with CRLF line endings', () => {
                    const lines = [
                        'sub main(x)',
                        '    return',
                        '    print 0',
                        '#if DEBUG',
                        '    print 1',
                        '    lbl:',
                        '    return',
                        '    print 2',
                        '#else',
                        '    print "inactive"',
                        '#end if',
                        '    print 3',
                        'end sub'
                    ].map(line => `${line}\r`);
                    expect(getRegions(lines, undefined, bsConsts)).to.eql([
                        '2:4-4:11 Unreachable code after return',
                        '7:4-7:11 Unreachable code after return',
                        '9:0-10:0 Inactive conditional compile branch: this code is not compiled with the current constants',
                        '11:4-11:11 Unreachable code after return'
                    ]);
                    expectNoOverlap(lines);
                });
            });

            it('skips control flow analysis for the outer function when a nested anonymous function has a parse error', () => {
                const { unreachable } = validateLines([
                    'sub main()',
                    '    return',
                    '    print 1',
                    '    inner = sub()',
                    '        print (',
                    '    end sub',
                    'end sub'
                ]);
                expect(unreachable).to.eql([]);
            });

            it('skips control flow analysis for a function with a parse error', () => {
                const { allCodes, unreachable } = validateLines([
                    'sub main()',
                    '    return',
                    '    print 1',
                    '    if true then',
                    '        print 2',
                    'end sub'
                ]);
                expect(allCodes.filter(code => code !== DiagnosticCodeMap.unreachableCode)).to.not.eql([]);
                expect(unreachable).to.eql([]);
            });

            it('still analyzes other functions in a file with a parse error', () => {
                const { unreachable } = validateLines([
                    'sub first()',
                    '    return',
                    '    print 1',
                    'end sub',
                    'sub second()',
                    '    if true then',
                    '        print 2',
                    'end sub'
                ]);
                expect(unreachable).to.have.lengthOf(1);
            });

            it('keeps the disable quick fixes available for control flow diagnostics', () => {
                const { program, unreachable } = validateLines([
                    'sub main()',
                    '    return',
                    '    print "a"',
                    'end sub'
                ]);
                const file = program.getFile('source/main.bs');
                const actions = program.getCodeActions(file.srcPath, unreachable[0].location.range);
                expect(actions.some(action => action.title.startsWith('Disable unreachable-code for this file'))).to.be.true;
            });
        });
    });

    describe('type designators on parameters', () => {
        it('flags an `as` type that does not match the type designator', () => {
            program.setFile('source/main.brs', `
                sub test(args! as string, name$ as integer, count% as string, big& as float, precise# as boolean)
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.typeDesignatorMismatch('args!', 'float', 'string'),
                DiagnosticMessages.typeDesignatorMismatch('name$', 'string', 'integer'),
                DiagnosticMessages.typeDesignatorMismatch('count%', 'integer', 'string'),
                DiagnosticMessages.typeDesignatorMismatch('big&', 'longinteger', 'float'),
                DiagnosticMessages.typeDesignatorMismatch('precise#', 'double', 'boolean')
            ]);
        });

        it('flags `as dynamic` and `as object` with a type designator, since those fail to compile on device too', () => {
            program.setFile('source/main.brs', `
                sub test(name$ as dynamic, other$ as object)
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.typeDesignatorMismatch('name$', 'string', 'dynamic'),
                DiagnosticMessages.typeDesignatorMismatch('other$', 'string', 'object')
            ]);
        });

        it('allows an `as` type that matches the type designator (case-insensitive), or no `as` type at all', () => {
            program.setFile('source/main.brs', `
                sub test(args! as float, name$ as String, count% as INTEGER, big& as longinteger, precise# as double, plain$, other)
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('checks parameters of anonymous functions and class methods', () => {
            program.setFile('source/main.bs', `
                sub main()
                    callback = sub(name$ as integer)
                    end sub
                end sub
                class Person
                    sub greet(name$ as integer)
                    end sub
                end class
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.typeDesignatorMismatch('name$', 'string', 'integer'),
                DiagnosticMessages.typeDesignatorMismatch('name$', 'string', 'integer')
            ]);
        });

        it('does not check parameters in function type annotations, since those are not emitted', () => {
            program.setFile('source/main.bs', `
                sub test(callback as function(name$ as integer) as void)
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('types the parameter from its type designator when the `as` type conflicts with it', () => {
            const file = program.setFile<BrsFile>('source/main.brs', `
                sub test(name$ as integer, count% as dynamic, other! as float, plain as integer)
                end sub
            `);
            program.validate();
            const params = file.ast.findChild<FunctionExpression>(isFunctionExpression).parameters;
            expectTypeToBe(params[0].getType({ flags: SymbolTypeFlag.runtime }), StringType);
            expectTypeToBe(params[1].getType({ flags: SymbolTypeFlag.runtime }), IntegerType);
            expectTypeToBe(params[2].getType({ flags: SymbolTypeFlag.runtime }), FloatType);
            expectTypeToBe(params[3].getType({ flags: SymbolTypeFlag.runtime }), IntegerType);
        });

        it('uses the type designator type for downstream validation', () => {
            program.setFile('source/main.brs', `
                sub test(name$ as integer)
                    takesString(name$)
                    takesInteger(name$)
                end sub
                sub takesString(value as string)
                end sub
                sub takesInteger(value as integer)
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.typeDesignatorMismatch('name$', 'string', 'integer'),
                DiagnosticMessages.argumentTypeMismatch('string', 'integer').message
            ]);
        });

        it('keeps the declared type for parameters of function type annotations', () => {
            const file = program.setFile<BrsFile>('source/main.bs', `
                sub test(callback as function(name$ as integer) as void)
                end sub
            `);
            program.validate();
            const callbackType = file.ast.findChild<FunctionExpression>(isFunctionExpression).parameters[0].getType({ flags: SymbolTypeFlag.typetime }) as TypedFunctionType;
            expectTypeToBe(callbackType, TypedFunctionType);
            expectTypeToBe(callbackType.params[0].type, IntegerType);
        });
    });

    describe('types', () => {
        it('sets assignments of invalid as dynamic', () => {
            const file = program.setFile<BrsFile>('source/main.bs', `
                sub test()
                    channel = invalid
                    if true
                        channel = {
                            height: 123
                        }
                    end if

                    height = 0
                    if channel <> invalid then
                        height += channel.height
                    end if
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
            const func = file.ast.statements[0].findChild<FunctionExpression>(isFunctionExpression, { walkMode: WalkMode.visitAllRecursive });
            const table = func.body.getSymbolTable();
            const data = {} as ExtraSymbolData;
            const channelType = table.getSymbolType('channel', { flags: SymbolTypeFlag.runtime, data: data });
            expectTypeToBe(channelType, DynamicType);
        });

        it('sets default arg of invalid as dynamic', () => {
            const file = program.setFile<BrsFile>('source/main.bs', `
                sub test(channel = invalid)
                    if true
                        channel = {
                            height: 123
                        }
                    end if

                    height = 0
                    if channel <> invalid then
                        height += channel.height
                    end if
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
            const func = file.ast.statements[0].findChild<FunctionExpression>(isFunctionExpression, { walkMode: WalkMode.visitAllRecursive });
            const table = func.body.getSymbolTable();
            const data = {} as ExtraSymbolData;
            const channelType = table.getSymbolType('channel', { flags: SymbolTypeFlag.runtime, data: data });
            expectTypeToBe(channelType, DynamicType);
        });
    });

    describe('instances of types', () => {
        it('sets assigned variables as instances', () => {
            const file = program.setFile<BrsFile>('source/main.bs', `
            sub makeKlass()
                x = new Klass()
            end sub

            class Klass
            end class
        `);
            program.validate();
            expectZeroDiagnostics(program);
            const func = file.ast.statements[0].findChild<FunctionExpression>(isFunctionExpression, { walkMode: WalkMode.visitAllRecursive });
            const table = func.body.getSymbolTable();
            const data = {} as ExtraSymbolData;
            const xType = table.getSymbolType('x', { flags: SymbolTypeFlag.runtime, data: data });
            expectTypeToBe(xType, ClassType);
            expect(data.isInstance).to.be.true;
            expect(table.isSymbolTypeInstance('x')).to.be.true;
        });

        it('sets params as instances', () => {
            const file = program.setFile<BrsFile>('source/main.bs', `
            sub makeKlass(x as Klass, n = x.name)
            end sub

            class Klass
                name as string
            end class
        `);
            program.validate();
            expectZeroDiagnostics(program);
            const func = file.ast.statements[0].findChild<FunctionExpression>(isFunctionExpression, { walkMode: WalkMode.visitAllRecursive });
            const table = func.getSymbolTable();
            const data = {} as ExtraSymbolData;
            const xType = table.getSymbolType('x', { flags: SymbolTypeFlag.runtime, data: data });
            expectTypeToBe(xType, ClassType);
            expect(data.isInstance).to.be.true;
            expect(table.isSymbolTypeInstance('x')).to.be.true;
            const nType = table.getSymbolType('n', { flags: SymbolTypeFlag.runtime, data: data });
            expectTypeToBe(nType, StringType);
            expect(data.isInstance).to.be.true;
            expect(table.isSymbolTypeInstance('n')).to.be.true;
        });

        it('allows super as instance', () => {
            const file = program.setFile<BrsFile>('source/main.bs', `
            class SuperKlass
                name as string
                sub new(name as string)
                    m.name = name
                end sub
            end class

            class Klass extends SuperKlass
                sub new()
                    super("hello")
                end sub

                function getName()
                    return super.name
                end function
            end class
        `);
            program.validate();
            expectZeroDiagnostics(program);
            const klass = file.ast.statements[1] as ClassStatement;
            const newTable = klass.methods[0].func.body.getSymbolTable();
            let data = {} as ExtraSymbolData;
            const newSuperType = newTable.getSymbolType('super', { flags: SymbolTypeFlag.runtime, data: data });
            expectTypeToBe(newSuperType, ClassType);
            expect(data.isInstance).to.be.true;

            const getNameTable = klass.methods[0].func.body.getSymbolTable();
            data = {} as ExtraSymbolData;
            const getNameSuperType = getNameTable.getSymbolType('super', { flags: SymbolTypeFlag.runtime, data: data });
            expectTypeToBe(getNameSuperType, ClassType);
            expect(data.isInstance).to.be.true;
        });
    });

    describe('types in comments', () => {

        describe('@param', () => {
            it('uses @param type in brs file', () => {
                const file = program.setFile<BrsFile>('source/main.brs', `
                    ' @param {string} name
                    function sayHello(name)
                        print "Hello " + name
                    end function
                `);
                program.validate();
                expectZeroDiagnostics(program);
                let data = {} as ExtraSymbolData;
                expectTypeToBe(
                    file.ast.findChild(isFunctionParameterExpression).getType({
                        flags: SymbolTypeFlag.runtime, data: data
                    }),
                    StringType
                );
                data = {};
                const printSymbolTable = file.ast.findChild(isPrintStatement).getSymbolTable();
                expectTypeToBe(
                    printSymbolTable.getSymbolType('name', {
                        flags: SymbolTypeFlag.runtime, data: data
                    }),
                    StringType
                );
                expect(data.isFromDocComment).to.be.true;
            });

            it('handles no type in @param tag', () => {
                const file = program.setFile<BrsFile>('source/main.brs', `
                    ' @param  name
                    function sayHello(name)
                        print "Hello " + name
                    end function
                `);
                program.validate();
                expectZeroDiagnostics(program);
                let data = {} as ExtraSymbolData;
                expectTypeToBe(
                    file.ast.findChild(isFunctionParameterExpression).getType({
                        flags: SymbolTypeFlag.runtime, data: data
                    }),
                    DynamicType
                );
                data = {};
                const printSymbolTable = file.ast.findChild(isPrintStatement).getSymbolTable();
                expectTypeToBe(
                    printSymbolTable.getSymbolType('name', {
                        flags: SymbolTypeFlag.runtime, data: data
                    }),
                    DynamicType
                );
            });

            it('uses @param type in brs file that can refer to a custom type', () => {
                const file = program.setFile<BrsFile>('source/main.brs', `
                    ' @param {Klass} myClass
                    function sayHello(myClass)
                        print "Hello " + myClass.name
                    end function
                `);
                program.setFile<BrsFile>('source/klass.bs', `
                    class Klass
                        name as string
                    end class
                `);
                program.validate();
                expectZeroDiagnostics(program);
                const data = {} as ExtraSymbolData;
                const funcParamExpr = file.ast.findChild(isFunctionParameterExpression);
                expectTypeToBe(
                    funcParamExpr.getType({
                        flags: SymbolTypeFlag.typetime, data: data
                    }),
                    ClassType
                );
                const myClassType = file.ast.findChild(isPrintStatement).getSymbolTable().getSymbolType('myClass', {
                    flags: SymbolTypeFlag.runtime, data: data
                });
                expectTypeToBe(myClassType, ClassType);
                expectTypeToBe(myClassType.getMemberType('name', { flags: SymbolTypeFlag.runtime }), StringType);
                expect(data.isFromDocComment).to.be.true;
            });

            it('uses @param type in brs file that can refer to a built in type', () => {
                const file = program.setFile<BrsFile>('source/main.brs', `
                    ' @param {roDeviceInfo} info
                    function sayHello(info)
                        print "Hello " + info.getModel()
                    end function
                `);
                program.validate();
                expectZeroDiagnostics(program);
                const data = {} as ExtraSymbolData;
                expectTypeToBe(
                    file.ast.findChild(isFunctionParameterExpression).getType({
                        flags: SymbolTypeFlag.typetime, data: data
                    }),
                    InterfaceType
                );
                const infoType = file.ast.findChild(isPrintStatement).getSymbolTable().getSymbolType('info', {
                    flags: SymbolTypeFlag.runtime, data: data
                });
                expectTypeToBe(infoType, InterfaceType);
                expectTypeToBe(infoType.getMemberType('getModel', { flags: SymbolTypeFlag.runtime }), TypedFunctionType);
                expect(data.isFromDocComment).to.be.true;
            });

            it('allows jsdoc comment style /** prefix', () => {
                const file = program.setFile<BrsFile>('source/main.brs', `
                    ' /**
                    ' * @param {string} info
                    ' */
                    function sayHello(info)
                        print "Hello " + info
                    end function
                `);
                program.validate();
                expectZeroDiagnostics(program);
                const data = {} as ExtraSymbolData;
                expectTypeToBe(
                    file.ast.findChild(isFunctionParameterExpression).getType({
                        flags: SymbolTypeFlag.runtime, data: data
                    }),
                    StringType
                );
                const infoType = file.ast.findChild(isPrintStatement).getSymbolTable().getSymbolType('info', {
                    flags: SymbolTypeFlag.runtime, data: data
                });
                expectTypeToBe(infoType, StringType);
                expect(data.isFromDocComment).to.be.true;
            });

            it('ignores types it cannot find', () => {
                const file = program.setFile<BrsFile>('source/main.brs', `
                    ' @param {TypeNotThere} info
                    function sayHello(info)
                        print "Hello " + info.prop
                    end function
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.cannotFindName('TypeNotThere').message
                ]);
                const data = {} as ExtraSymbolData;
                expectTypeToBe(
                    file.ast.findChild(isFunctionParameterExpression).getType({
                        flags: SymbolTypeFlag.runtime, data: data
                    }),
                    DynamicType
                );
                const infoType = file.ast.findChild(isPrintStatement).getSymbolTable().getSymbolType('info', {
                    flags: SymbolTypeFlag.runtime, data: data
                });
                expectTypeToBe(infoType, DynamicType);
                expect(data.isFromDocComment).to.be.true;
            });

            it('allows built-in type in @param in Brightscript mode', () => {
                const file = program.setFile<BrsFile>('source/main.brs', `
                    ' @param {roAssociativeArray} thing
                    function sayHello(thing)
                        print "Hello " + thing.name
                    end function
                `);
                program.validate();
                expectZeroDiagnostics(program);
                let data = {} as ExtraSymbolData;
                expectTypeToBe(
                    file.ast.findChild(isFunctionParameterExpression).getType({
                        flags: SymbolTypeFlag.runtime, data: data
                    }),
                    InterfaceType
                );
                data = {};
                const printSymbolTable = file.ast.findChild(isPrintStatement).getSymbolTable();
                const thingType = printSymbolTable.getSymbolType('thing', {
                    flags: SymbolTypeFlag.runtime, data: data
                });
                expectTypeToBe(thingType, InterfaceType);
                expect(thingType.toString()).to.eql('roAssociativeArray');
                expect(data.isFromDocComment).to.be.true;
            });
        });

        describe('@return', () => {
            it('uses @return type in brs file', () => {
                const file = program.setFile<BrsFile>('source/main.brs', `
                    ' @return {string}
                    function getPie()
                        return "pumpkin"
                    end function
                `);
                program.validate();
                expectZeroDiagnostics(program);
                const data = {} as ExtraSymbolData;
                const funcStmt = file.ast.findChild(isFunctionStatement);
                const funcType = funcStmt.getType({ flags: SymbolTypeFlag.runtime, data: data });
                expectTypeToBe(funcType, TypedFunctionType);
                const returnType = (funcType as TypedFunctionType).returnType;
                expectTypeToBe(returnType, StringType);
            });

            it('allows unknown type when using @return tag', () => {
                const file = program.setFile<BrsFile>('source/main.brs', `
                    ' @return {TypeNotThere}
                    function getPie()
                        return "pumpkin"
                    end function
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.cannotFindName('TypeNotThere').message
                ]);
                const data = {} as ExtraSymbolData;
                const funcStmt = file.ast.findChild(isFunctionStatement);
                const funcType = funcStmt.getType({ flags: SymbolTypeFlag.runtime, data: data });
                expectTypeToBe(funcType, TypedFunctionType);
                const returnType = (funcType as TypedFunctionType).returnType;
                expectTypeToBe(returnType, DynamicType);
            });

            it('validates return statements against @return tag with valid type', () => {
                const file = program.setFile<BrsFile>('source/main.brs', `
                    ' @return {integer}
                    function getPie()
                        return "pumpkin"
                    end function
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.returnTypeMismatch('string', 'integer').message
                ]);
                const data = {} as ExtraSymbolData;
                const funcStmt = file.ast.findChild(isFunctionStatement);
                const funcType = funcStmt.getType({ flags: SymbolTypeFlag.runtime, data: data });
                expectTypeToBe(funcType, TypedFunctionType);
                const returnType = (funcType as TypedFunctionType).returnType;
                expectTypeToBe(returnType, IntegerType);
            });

            it('checks return statements against @return tag with valid custom type', () => {
                const file = program.setFile<BrsFile>('source/main.brs', `
                    ' @return {alpha.Klass}
                    function getPie()
                        return alpha_Klass()
                    end function
                `);
                program.setFile<BrsFile>('source/klass.bs', `
                    namespace alpha
                        class Klass
                            name as string
                        end class
                    end namespace
                `);
                program.validate();
                expectZeroDiagnostics(program);
                const data = {} as ExtraSymbolData;
                const funcStmt = file.ast.findChild(isFunctionStatement);
                const funcType = funcStmt.getType({ flags: SymbolTypeFlag.typetime, data: data });
                expectTypeToBe(funcType, TypedFunctionType);
                const returnType = (funcType as TypedFunctionType).returnType;
                expectTypeToBe(returnType, ClassType);
            });

            it('validates return statements against @return tag with valid custom type', () => {
                program.setFile<BrsFile>('source/main.brs', `
                    ' @return {alpha.Klass}
                    function getPie()
                        return "foo"
                    end function
                `);
                program.setFile<BrsFile>('source/klass.bs', `
                    namespace alpha
                        class Klass
                            name as string
                        end class
                    end namespace
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.returnTypeMismatch('string', 'alpha.Klass').message
                ]);
            });
        });

        describe('@type', () => {
            it('uses @type type in brs file', () => {
                const file = program.setFile<BrsFile>('source/main.brs', `
                    function getPie() as string
                        ' @type {string}
                        pieType = getFruit()
                        return pieType
                    end function

                    function getFruit()
                        return "apple"
                    end function
                `);
                program.validate();
                expectZeroDiagnostics(program);
                const data = {} as ExtraSymbolData;
                const funcStmt = file.ast.findChild(isFunctionStatement);
                const returnStmt = funcStmt.findChild(isReturnStatement);
                const varType = returnStmt.getSymbolTable().getSymbolType('pieType', { flags: SymbolTypeFlag.runtime, data: data });
                expectTypeToBe(varType, StringType);
            });

            it('allows unknown type when using @type tag', () => {
                const file = program.setFile<BrsFile>('source/main.brs', `

                    function getValue()
                        ' @type {unknown}
                        something = {}
                        return something
                    end function
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.cannotFindName('unknown').message
                ]);
                const data = {} as ExtraSymbolData;
                const funcStmt = file.ast.findChild(isFunctionStatement);
                const funcType = funcStmt.getType({ flags: SymbolTypeFlag.runtime, data: data });
                expectTypeToBe(funcType, TypedFunctionType);
                const returnType = (funcType as TypedFunctionType).returnType;
                expectTypeToBe(returnType, DynamicType);
            });

            it('treats variable as type given in @type', () => {
                const file = program.setFile<BrsFile>('source/main.brs', `
                    function getModelName()
                        ' @type {roDeviceInfo}
                        info = getData()
                        return info.getModel()
                    end function

                    function getData()
                        return {}
                    end function
                `);
                program.validate();
                expectZeroDiagnostics(program);
                const data = {} as ExtraSymbolData;
                const assignStmt = file.ast.findChild(isAssignmentStatement);
                const infoType = assignStmt.getSymbolTable().getSymbolType('info', { flags: SymbolTypeFlag.runtime, data: data });
                expectTypeToBe(infoType, InterfaceType);
                expect(infoType.toString()).to.eq('roDeviceInfo');
                expect(data.isFromDocComment).to.be.true;
            });

        });

        // Skipped until we can figure out how to handle @var tags
        describe.skip('@var', () => {
            it('uses @var type in brs file to define types of variables', () => {
                const file = program.setFile<BrsFile>('source/main.brs', `
                    function getPie() as string
                        ' @var {string} someDate
                        if m.top.isTrue
                            someDate = getDate()
                        else
                            someDate = m.date2
                        end if

                        if m.someProp
                            someDate = m.someProp.date
                        end if

                        return someDate
                    end function

                    function getDate()
                        return "Dec 25"
                    end function
                `);
                program.validate();
                expectZeroDiagnostics(program);
                const data = {} as ExtraSymbolData;
                const funcStmt = file.ast.findChild(isFunctionStatement);
                const returnStmt = funcStmt.findChild(isReturnStatement);
                const varType = returnStmt.getSymbolTable().getSymbolType('someDate', { flags: SymbolTypeFlag.runtime, data: data });
                expectTypeToBe(varType, StringType);
            });
        });
    });

    describe('try/catch', () => {
        it('allows omitting the exception variable in standard brightscript mode', () => {
            program.setFile('source/main.brs', `
                sub new()
                    try
                        print "hello"
                    catch
                        print "error"
                    end try
                end sub
            `);
            expectZeroDiagnostics(program);
        });

        it('shows diagnostic when omitting the exception variable in standard brightscript mode', () => {
            program.setFile('source/main.brs', `
                sub new()
                    try
                        print "hello"
                    catch
                        print "error"
                    end try
                end sub
            `);
            expectDiagnostics(program, []);
        });

        it('shows diagnostics when using  when omitting the exception variable in standard brightscript mode', () => {
            program.setFile('source/main.brs', `
                sub new()
                    try
                        print "hello"
                    catch
                        print "error"
                    end try
                end sub
            `);
            expectDiagnostics(program, []);
        });
    });

    describe('function return values', () => {
        it('catches sub with return value', () => {
            program.setFile('source/main.brs', `
                sub test()
                    return true
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                {
                    ...DiagnosticMessages.voidFunctionMayNotReturnValue('sub'),
                    location: util.createLocation(2, 20, 2, 31, s`${rootDir}/source/main.brs`)
                },
                DiagnosticMessages.returnTypeMismatch('boolean', 'void', {})
            ]);
        });

        it('catches sub as void with return value', () => {
            program.setFile('source/main.brs', `
                sub test() as void
                    return true
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                {
                    ...DiagnosticMessages.voidFunctionMayNotReturnValue('sub'),
                    location: util.createLocation(2, 20, 2, 31, s`${rootDir}/source/main.brs`)
                },
                DiagnosticMessages.returnTypeMismatch('boolean', 'void', {})
            ]);
        });

        it('catches function as void with return value', () => {
            program.setFile('source/main.brs', `
                function test() as void
                    return true
                end function
            `);
            program.validate();
            expectDiagnostics(program, [
                {
                    ...DiagnosticMessages.voidFunctionMayNotReturnValue('function'),
                    location: util.createLocation(2, 20, 2, 31, s`${rootDir}/source/main.brs`)
                },
                DiagnosticMessages.returnTypeMismatch('boolean', 'void', {})
            ]);
        });

        it('catches sub as <type> without return value', () => {
            program.setFile('source/main.brs', `
                sub test() as integer
                    return
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                {
                    ...DiagnosticMessages.nonVoidFunctionMustReturnValue('sub'),
                    location: util.createLocation(2, 20, 2, 26, s`${rootDir}/source/main.brs`)
                },
                DiagnosticMessages.returnTypeMismatch('void', 'integer', {})
            ]);
        });

        it('catches function without return value', () => {
            program.setFile('source/main.brs', `
                function test()
                    return
                end function
            `);
            program.validate();
            expectDiagnostics(program, [{
                ...DiagnosticMessages.nonVoidFunctionMustReturnValue('function'),
                location: util.createLocation(2, 20, 2, 26, s`${rootDir}/source/main.brs`)
            }]);
        });

        it('catches function as <type> without return value', () => {
            program.setFile('source/main.brs', `
                function test() as integer
                    return
                end function
            `);
            program.validate();
            expectDiagnostics(program, [
                {
                    ...DiagnosticMessages.nonVoidFunctionMustReturnValue('function'),
                    location: util.createLocation(2, 20, 2, 26, s`${rootDir}/source/main.brs`)
                },
                DiagnosticMessages.returnTypeMismatch('void', 'integer', {})
            ]);
        });

        it('catches anon sub with return value', () => {
            program.setFile('source/main.brs', `
                sub main()
                    test = sub()
                        return true
                    end sub
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                {
                    ...DiagnosticMessages.voidFunctionMayNotReturnValue('sub'),
                    location: util.createLocation(3, 24, 3, 35, s`${rootDir}/source/main.brs`)
                },
                DiagnosticMessages.returnTypeMismatch('boolean', 'void', {})]
            );
        });

        it('catches sub as void with return value', () => {
            program.setFile('source/main.brs', `
                sub main()
                    test = sub() as void
                        return true
                    end sub
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                {
                    ...DiagnosticMessages.voidFunctionMayNotReturnValue('sub'),
                    location: util.createLocation(3, 24, 3, 35, s`${rootDir}/source/main.brs`)
                },
                DiagnosticMessages.returnTypeMismatch('boolean', 'void', {})
            ]);
        });

        it('catches function as void with return value', () => {
            program.setFile('source/main.brs', `
                sub main()
                    test = function() as void
                        return true
                    end function
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                {
                    ...DiagnosticMessages.voidFunctionMayNotReturnValue('function'),
                    location: util.createLocation(3, 24, 3, 35, s`${rootDir}/source/main.brs`)
                },
                DiagnosticMessages.returnTypeMismatch('boolean', 'void', {})
            ]);
        });

        it('catches sub as <type> without return value', () => {
            program.setFile('source/main.brs', `
                sub main()
                    test = sub() as integer
                        return
                    end sub
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                {
                    ...DiagnosticMessages.nonVoidFunctionMustReturnValue('sub'),
                    location: util.createLocation(3, 24, 3, 30, s`${rootDir}/source/main.brs`)
                },
                DiagnosticMessages.returnTypeMismatch('void', 'integer', {})
            ]);
        });

        it('catches function without return value', () => {
            program.setFile('source/main.brs', `
                sub main()
                    test = function()
                        return
                    end function
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [{
                ...DiagnosticMessages.nonVoidFunctionMustReturnValue('function'),
                location: util.createLocation(3, 24, 3, 30, s`${rootDir}/source/main.brs`)
            }]);
        });

        it('catches function as <type> without return value', () => {
            program.setFile('source/main.brs', `
                sub main()
                    test = function() as integer
                        return
                    end function
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                {
                    ...DiagnosticMessages.nonVoidFunctionMustReturnValue('function'),
                    location: util.createLocation(3, 24, 3, 30, s`${rootDir}/source/main.brs`)
                },
                DiagnosticMessages.returnTypeMismatch('void', 'integer', {})
            ]);
        });
    });

    describe('minFirmwareVersion', () => {
        describe('optional chaining', () => {
            it('allows optional chaining in .brs files when minFirmwareVersion is not set', () => {
                program.setFile('source/main.brs', `
                    sub main()
                        obj = {}
                        value = obj?.name
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('allows optional chaining in .bs files when minFirmwareVersion is not set', () => {
                program.setFile('source/main.bs', `
                    sub main()
                        obj = {}
                        value = obj?.name
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('allows optional chaining in .brs files when minFirmwareVersion is 11.0.0', () => {
                program = new Program({ minFirmwareVersion: '11.0.0' });
                program.setFile('source/main.brs', `
                    sub main()
                        obj = {}
                        value = obj?.name
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('allows optional chaining in .bs files when minFirmwareVersion is 11.0.0', () => {
                program = new Program({ minFirmwareVersion: '11.0.0' });
                program.setFile('source/main.bs', `
                    sub main()
                        obj = {}
                        value = obj?.name
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('allows optional chaining in .brs files when minFirmwareVersion is above 11.0.0', () => {
                program = new Program({ minFirmwareVersion: '12.0.0' });
                program.setFile('source/main.brs', `
                    sub main()
                        obj = {}
                        value = obj?.name
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('flags optional chaining (dotted get) in .brs files when minFirmwareVersion is below 11.0.0', () => {
                program = new Program({ minFirmwareVersion: '10.0.0' });
                program.setFile('source/main.brs', `
                    sub main()
                        obj = {}
                        value = obj?.name
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.featureRequiresMinFirmwareVersion('optional chaining', '11.0.0', '10.0.0')
                }]);
            });

            it('flags optional chaining (dotted get) in .bs files when minFirmwareVersion is below 11.0.0', () => {
                program = new Program({ minFirmwareVersion: '10.0.0' });
                program.setFile('source/main.bs', `
                    sub main()
                        obj = {}
                        value = obj?.name
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.featureRequiresMinFirmwareVersion('optional chaining', '11.0.0', '10.0.0')
                }]);
            });

            it('flags optional chaining (indexed get) in .brs files when minFirmwareVersion is below 11.0.0', () => {
                program = new Program({ minFirmwareVersion: '10.0.0' });
                program.setFile('source/main.brs', `
                    sub main()
                        arr = []
                        value = arr?[0]
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.featureRequiresMinFirmwareVersion('optional chaining', '11.0.0', '10.0.0')
                }]);
            });

            it('flags optional chaining (call expression) in .brs files when minFirmwareVersion is below 11.0.0', () => {
                program = new Program({ minFirmwareVersion: '10.0.0' });
                program.setFile('source/main.brs', `
                    sub main()
                        obj = {}
                        obj.doSomething?()
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.featureRequiresMinFirmwareVersion('optional chaining', '11.0.0', '10.0.0')
                }]);
            });

            it('flags optional chaining (callfunc) in .bs files when minFirmwareVersion is below 11.0.0', () => {
                program = new Program({ minFirmwareVersion: '10.0.0' });
                program.setFile('source/main.bs', `
                    sub main(node)
                        node?@.doSomething()
                        node@.doSomething?()
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.featureRequiresMinFirmwareVersion('optional chaining', '11.0.0', '10.0.0')
                }, {
                    ...DiagnosticMessages.featureRequiresMinFirmwareVersion('optional chaining', '11.0.0', '10.0.0')
                }]);
            });

            it('allows optional chaining (callfunc) in .bs files when minFirmwareVersion is 11.0.0 or above', () => {
                program = new Program({ minFirmwareVersion: '11.0.0' });
                program.setFile('source/main.bs', `
                    sub main(node)
                        node?@.doSomething()
                        node@.doSomething?()
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });
        });

        describe('continue', () => {
            it('allows `continue` in .brs files when minFirmwareVersion is not set', () => {
                program = new Program({});
                program.setFile('source/main.brs', `
                    sub main()
                        for i = 0 to 10
                            continue for
                        end for
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('allows `continue` in .brs files when minFirmwareVersion is exactly 11.5.0', () => {
                program = new Program({ minFirmwareVersion: '11.5.0' });
                program.setFile('source/main.brs', `
                    sub main()
                        for i = 0 to 10
                            continue for
                        end for
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('flags `continue` in .brs files when minFirmwareVersion is below 11.5.0', () => {
                program = new Program({ minFirmwareVersion: '11.0.0' });
                program.setFile('source/main.brs', `
                    sub main()
                        for i = 0 to 10
                            continue for
                        end for
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.featureRequiresMinFirmwareVersion('continue', '11.5.0', '11.0.0')
                }]);
            });

            it('flags `continue while` in .brs files when minFirmwareVersion is below 11.5.0', () => {
                program = new Program({ minFirmwareVersion: '11.0.0' });
                program.setFile('source/main.brs', `
                    sub main()
                        while true
                            continue while
                        end while
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.featureRequiresMinFirmwareVersion('continue', '11.5.0', '11.0.0')
                }]);
            });

            it('does not flag `continue` in .bs files below 11.5.0 because it gets transpiled', () => {
                program = new Program({ minFirmwareVersion: '11.0.0' });
                program.setFile('source/main.bs', `
                    sub main()
                        for i = 0 to 10
                            continue for
                        end for
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('does not flag `continue` in .brs files below 11.5.0 when allowBrighterScriptInBrightScript forces transpilation', () => {
                program = new Program({ minFirmwareVersion: '11.0.0', allowBrighterScriptInBrightScript: true });
                program.setFile('source/main.brs', `
                    sub main()
                        for i = 0 to 10
                            continue for
                        end for
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });
        });
    });

    describe('eval deprecation', () => {
        beforeEach(() => {
            fsExtra.ensureDirSync(tempDir);
            fsExtra.emptyDirSync(tempDir);
        });
        afterEach(() => {
            fsExtra.emptyDirSync(tempDir);
        });

        function setupProgram(opts: { rsgVersion?: string; minFirmwareVersion?: string }) {
            const manifestContents = opts.rsgVersion
                ? trim`
                    title=t
                    rsg_version=${opts.rsgVersion}
                `
                : trim`title=t`;
            fsExtra.writeFileSync(`${tempDir}/manifest`, manifestContents);
            program.dispose();
            program = new Program({
                rootDir: tempDir,
                minFirmwareVersion: opts.minFirmwareVersion
            });
        }

        it('flags `eval(...)` under default settings (no manifest rsg_version, default minFirmwareVersion)', () => {
            //default minFirmwareVersion is 15.0.0, so effective rsg_version is 1.2
            setupProgram({});
            program.setFile('source/main.brs', `
                sub main()
                    eval("print 1")
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [{
                ...DiagnosticMessages.globalCallableRemoved('eval', 'rsg', '1.2.0', '1.2.0')
            }]);
        });

        it('flags `eval(...)` when manifest declares rsg_version=1.2', () => {
            setupProgram({ rsgVersion: '1.2' });
            program.setFile('source/main.brs', `
                sub main()
                    eval("print 1")
                end sub
            `);
            program.validate();
            const evalDiags = program.getDiagnostics().filter(d => d.code === DiagnosticMessages.globalCallableRemoved('eval', 'rsg', '1.2.0').code
            );
            expect(evalDiags).to.be.lengthOf(1);
        });

        it('flags `eval(...)` when manifest declares rsg_version=1.3', () => {
            setupProgram({ rsgVersion: '1.3' });
            program.setFile('source/main.brs', `
                sub main()
                    eval("print 1")
                end sub
            `);
            program.validate();
            const evalDiags = program.getDiagnostics().filter(d => d.code === DiagnosticMessages.globalCallableRemoved('eval', 'rsg', '1.2.0').code
            );
            expect(evalDiags).to.be.lengthOf(1);
        });

        it('flags `eval(...)` via os axis when manifest declares rsg_version=1.1 on modern firmware', () => {
            //rsg=1.1 explicit on default firmware (15.0) is an invalid manifest entry — rsg=1.1
            //was removed at OS 14.5. The manifest validator separately flags that. With rsg axis
            //silent (1.1 < 1.2), the os.deprecated fallback fires as a secondary nudge.
            setupProgram({ rsgVersion: '1.1' });
            program.setFile('source/main.brs', `
                sub main()
                    eval("print 1")
                end sub
            `);
            program.validate();
            const evalDiags = program.getDiagnostics().filter(d => d.code === DiagnosticMessages.globalCallableDeprecated().code
            );
            expect(evalDiags).to.be.lengthOf(1);
            expect((evalDiags[0] as any).data?.axis).to.equal('os');
        });

        it('does NOT flag `eval(...)` when minFirmwareVersion is set below 9.3.0 and manifest is silent', () => {
            setupProgram({ minFirmwareVersion: '8.0.0' });
            program.setFile('source/main.brs', `
                sub main()
                    eval("print 1")
                end sub
            `);
            program.validate();
            const evalDiags = program.getDiagnostics().filter(d => d.code === DiagnosticMessages.globalCallableRemoved('eval', 'rsg', '1.2.0').code
            );
            expect(evalDiags).to.be.lengthOf(0);
        });

        it('does NOT flag `m.eval(...)` (method call on object)', () => {
            setupProgram({});
            program.setFile('source/main.brs', `
                sub main()
                    m.eval("print 1")
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('does NOT flag `alpha.eval(...)` (namespaced call via dotted-get)', () => {
            setupProgram({});
            program.setFile('source/main.brs', `
                sub main()
                    alpha.eval("print 1")
                end sub
            `);
            program.validate();
            const evalDiags = program.getDiagnostics().filter(d => d.code === DiagnosticMessages.globalCallableRemoved('eval', 'rsg', '1.2.0').code
            );
            expect(evalDiags).to.be.lengthOf(0);
        });

        it('flags eval case-insensitively (Eval, EVAL)', () => {
            setupProgram({});
            program.setFile('source/main.brs', `
                sub main()
                    Eval("print 1")
                end sub
            `);
            program.validate();
            const evalDiags = program.getDiagnostics().filter(d => d.code === DiagnosticMessages.globalCallableRemoved('eval', 'rsg', '1.2.0').code
            );
            expect(evalDiags).to.be.lengthOf(1);
        });
    });

    describe('unreferencable builtins', () => {
        const reservedBuiltinCode = DiagnosticMessages.reservedBuiltinUsedAsValue('').code;

        function reservedBuiltinDiagnostics() {
            return program.getDiagnostics().filter(diagnostic => diagnostic.code === reservedBuiltinCode);
        }

        function expectFlagged(names: string[]) {
            expect(
                reservedBuiltinDiagnostics().map(diagnostic => diagnostic.message)
            ).to.eql(
                names.map(name => DiagnosticMessages.reservedBuiltinUsedAsValue(name).message)
            );
        }

        function expectNotFlagged() {
            expect(reservedBuiltinDiagnostics()).to.eql([]);
        }

        it('flags `x = ObjFun` (RHS value read)', () => {
            program.setFile('source/main.brs', `
                sub a()
                    x = ObjFun
                    print x
                end sub
            `);
            program.validate();
            expectFlagged(['ObjFun']);
        });

        it('flags `print type(ObjFun)` (passed as argument)', () => {
            program.setFile('source/main.brs', `
                sub a()
                    print type(ObjFun)
                end sub
            `);
            program.validate();
            expectFlagged(['ObjFun']);
        });

        it('flags `f(ObjFun, 2)` (passed by value)', () => {
            program.setFile('source/main.brs', `
                sub a()
                    f(ObjFun, 2)
                end sub
                sub f(arg1, arg2)
                end sub
            `);
            program.validate();
            expectFlagged(['ObjFun']);
        });

        it('flags `x = type` (RHS value read)', () => {
            program.setFile('source/main.brs', `
                sub a()
                    x = type
                    print x
                end sub
            `);
            program.validate();
            expectFlagged(['type']);
        });

        it('does not flag `ObjFun(m)` (canonical call)', () => {
            program.setFile('source/main.brs', `
                sub a()
                    ObjFun(m, "")
                end sub
            `);
            program.validate();
            expectNotFlagged();
        });

        it('does not flag `type(123)` (canonical call)', () => {
            program.setFile('source/main.brs', `
                sub a()
                    print type(123)
                end sub
            `);
            program.validate();
            expectNotFlagged();
        });

        it('does not flag `m.ObjFun = 1` (property assignment)', () => {
            program.setFile('source/main.brs', `
                sub a()
                    m.ObjFun = 1
                end sub
            `);
            program.validate();
            expectNotFlagged();
        });

        it('does not flag `m.type = 1` (property assignment)', () => {
            program.setFile('source/main.brs', `
                sub a()
                    m.type = 1
                end sub
            `);
            program.validate();
            expectNotFlagged();
        });

        it('does not flag `{ ObjFun: 1 }` (AA literal key)', () => {
            program.setFile('source/main.brs', `
                sub a()
                    aa = { ObjFun: 1 }
                end sub
            `);
            program.validate();
            expectNotFlagged();
        });

        it('does not flag `{ type: 1 }` (AA literal key)', () => {
            program.setFile('source/main.brs', `
                sub a()
                    aa = { type: 1 }
                end sub
            `);
            program.validate();
            expectNotFlagged();
        });

        it('does not flag a BrighterScript `type Name = ...` statement', () => {
            program.setFile('source/main.bs', `
                type MyAlias = string or integer
            `);
            program.validate();
            expectNotFlagged();
        });

        it('case-insensitive match for OBJFUN, ObjFun, objfun', () => {
            program.setFile('source/main.brs', `
                sub a()
                    x = OBJFUN
                    y = objfun
                end sub
            `);
            program.validate();
            expectFlagged(['OBJFUN', 'objfun']);
        });

        //per-builtin coverage for each device-verified entry in UnreferencableBuiltins.
        //each pair: (1) bare value read flags, (2) canonical call form does not flag.

        it('flags `x = Box` (RHS value read)', () => {
            program.setFile('source/main.brs', `sub a()\nx = Box\nend sub`);
            program.validate();
            expectFlagged(['Box']);
        });

        it('does not flag `Box(1)` (canonical call)', () => {
            program.setFile('source/main.brs', `sub a()\nx = Box(1)\nend sub`);
            program.validate();
            expectNotFlagged();
        });

        it('flags `x = CreateObject` (RHS value read)', () => {
            program.setFile('source/main.brs', `sub a()\nx = CreateObject\nend sub`);
            program.validate();
            expectFlagged(['CreateObject']);
        });

        it('does not flag `CreateObject("roSGNode", "Node")` (canonical call)', () => {
            program.setFile('source/main.brs', `sub a()\nx = CreateObject("roSGNode", "Node")\nend sub`);
            program.validate();
            expectNotFlagged();
        });

        it('flags `x = GetGlobalAA` (RHS value read)', () => {
            program.setFile('source/main.brs', `sub a()\nx = GetGlobalAA\nend sub`);
            program.validate();
            expectFlagged(['GetGlobalAA']);
        });

        it('does not flag `GetGlobalAA()` (canonical call)', () => {
            program.setFile('source/main.brs', `sub a()\nx = GetGlobalAA()\nend sub`);
            program.validate();
            expectNotFlagged();
        });

        it('flags `x = GetLastRunCompileError` (RHS value read)', () => {
            program.setFile('source/main.brs', `sub a()\nx = GetLastRunCompileError\nend sub`);
            program.validate();
            expectFlagged(['GetLastRunCompileError']);
        });

        it('does not flag `GetLastRunCompileError()` (canonical call)', () => {
            program.setFile('source/main.brs', `sub a()\nx = GetLastRunCompileError()\nend sub`);
            program.validate();
            expectNotFlagged();
        });

        it('flags `x = GetLastRunRunTimeError` (RHS value read)', () => {
            program.setFile('source/main.brs', `sub a()\nx = GetLastRunRunTimeError\nend sub`);
            program.validate();
            expectFlagged(['GetLastRunRunTimeError']);
        });

        it('does not flag `GetLastRunRunTimeError()` (canonical call)', () => {
            program.setFile('source/main.brs', `sub a()\nx = GetLastRunRunTimeError()\nend sub`);
            program.validate();
            expectNotFlagged();
        });

        it('flags `x = Pos` (RHS value read)', () => {
            program.setFile('source/main.brs', `sub a()\nx = Pos\nend sub`);
            program.validate();
            expectFlagged(['Pos']);
        });

        it('does not flag `Pos(0)` (canonical call)', () => {
            program.setFile('source/main.brs', `sub a()\nx = Pos(0)\nend sub`);
            program.validate();
            expectNotFlagged();
        });

        it('flags `x = Run` (RHS value read)', () => {
            program.setFile('source/main.brs', `sub a()\nx = Run\nend sub`);
            program.validate();
            expectFlagged(['Run']);
        });

        it('does not flag `Run("pkg:/source/foo.brs")` (canonical call)', () => {
            program.setFile('source/main.brs', `sub a()\nx = Run("pkg:/source/foo.brs")\nend sub`);
            program.validate();
            expectNotFlagged();
        });

        it('flags `x = Tab` (RHS value read)', () => {
            program.setFile('source/main.brs', `sub a()\nx = Tab\nend sub`);
            program.validate();
            expectFlagged(['Tab']);
        });

        it('does not flag `Tab(5)` (canonical call)', () => {
            program.setFile('source/main.brs', `sub a()\nx = Tab(5)\nend sub`);
            program.validate();
            expectNotFlagged();
        });

        it('flags `x = eval` (RHS value read)', () => {
            program.setFile('source/main.brs', `sub a()\nx = eval\nend sub`);
            program.validate();
            expectFlagged(['eval']);
        });

        it('does not flag `eval("print 1")` (canonical call)', () => {
            program.setFile('source/main.brs', `sub a()\neval("print 1")\nend sub`);
            program.validate();
            expectNotFlagged();
        });
    });

    describe('goto and labels', () => {
        beforeEach(() => {
            fsExtra.ensureDirSync(tempDir);
            fsExtra.emptyDirSync(tempDir);
        });
        afterEach(() => {
            fsExtra.emptyDirSync(tempDir);
        });

        function validate(code: string, fileName = 'source/main.brs') {
            program.setFile(fileName, code);
            program.validate();
        }

        describe('label-in-try', () => {
            it('flags a label inside a try block', () => {
                validate(trim`
                    sub main()
                        try
                            foo:
                        catch e
                        end try
                    end sub
                `);
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.labelInTryBlock('foo'),
                    location: { range: util.createRange(2, 8, 2, 11) }
                }]);
            });

            it('allows a label inside a catch block', () => {
                validate(trim`
                    sub main()
                        try
                            print 1
                        catch e
                            foo:
                        end try
                    end sub
                `);
                expectZeroDiagnostics(program);
            });

            it('flags a label in a catch nested inside a try', () => {
                validate(trim`
                    sub main()
                        try
                            try
                                print 2
                            catch e2
                                foo:
                            end try
                        catch e
                        end try
                    end sub
                `);
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.labelInTryBlock('foo'),
                    location: { range: util.createRange(5, 12, 5, 15) }
                }]);
            });

            it('flags a label in a try nested inside a catch', () => {
                validate(trim`
                    sub main()
                        try
                            print 1
                        catch e
                            try
                                foo:
                            catch e2
                            end try
                        end try
                    end sub
                `);
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.labelInTryBlock('foo'),
                    location: { range: util.createRange(5, 12, 5, 15) }
                }]);
            });

            it('flags a label in a try inside an active #if', () => {
                validate(trim`
                    #const flag = true
                    sub main()
                        #if flag
                            try
                                foo:
                            catch e
                            end try
                        #end if
                    end sub
                `);
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.labelInTryBlock('foo'),
                    location: { range: util.createRange(4, 12, 4, 15) }
                }]);
            });

            it('does not flag a label in a try inside an inactive #if', () => {
                validate(trim`
                    sub main()
                        #if false
                            try
                                foo:
                            catch e
                            end try
                        #end if
                    end sub
                `);
                expectDiagnostics(program, [
                    { ...DiagnosticMessages.inactiveConditionalCompileBranch(), location: { range: util.createRange(2, 0, 6, 0) } }
                ]);
            });

            it('flags a label in a try inside an anonymous function', () => {
                validate(trim`
                    sub main()
                        cb = sub()
                            try
                                foo:
                            catch e
                            end try
                        end sub
                    end sub
                `);
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.labelInTryBlock('foo'),
                    location: { range: util.createRange(3, 12, 3, 15) }
                }]);
            });
        });

        describe('edge cases', () => {
            it('produces no label diagnostics for a goto outside any function', () => {
                validate('goto foo');
                expectDiagnostics(program, [
                    {
                        ...DiagnosticMessages.unexpectedStatementOutsideFunction(),
                        location: { range: util.createRange(0, 0, 0, 8) }
                    }
                ]);
            });

            it('reports only expected-label for a goto with no label', () => {
                validate(trim`
                    sub main()
                        goto
                    end sub
                `);
                expectDiagnostics(program, [
                    DiagnosticMessages.expectedLabelIdentifierAfterGotoKeyword()
                ]);
            });

            it('reports only label-in-try for a goto targeting a label inside a try', () => {
                validate(trim`
                    sub main()
                        goto foo
                        try
                            foo:
                        catch e
                        end try
                    end sub
                `);
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.labelInTryBlock('foo'),
                    location: { range: util.createRange(3, 8, 3, 11) }
                }]);
            });
        });

        describe('duplicate-label', () => {
            it('flags two labels at the top level of a function', () => {
                validate(trim`
                    sub main()
                        foo:
                        foo:
                    end sub
                `);
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.duplicateLabel('foo'),
                    location: { range: util.createRange(2, 4, 2, 7) }
                }]);
            });

            it('flags nested labels that duplicate a top-level one', () => {
                validate(trim`
                    sub main()
                        foo:
                        if true then
                            foo:
                        end if
                        for i = 0 to 1
                            foo:
                        end for
                    end sub
                `);
                expectDiagnostics(program, [
                    {
                        ...DiagnosticMessages.duplicateLabel('foo'),
                        location: { range: util.createRange(3, 8, 3, 11) }
                    },
                    {
                        ...DiagnosticMessages.duplicateLabel('foo'),
                        location: { range: util.createRange(6, 8, 6, 11) }
                    }
                ]);
            });

            it('is case insensitive', () => {
                validate(trim`
                    sub main()
                        Foo:
                        FOO:
                    end sub
                `);
                expectDiagnostics(program, [
                    {
                        ...DiagnosticMessages.duplicateLabel('FOO'),
                        location: { range: util.createRange(2, 4, 2, 7) }
                    }
                ]);
            });

            it('reports each later occurrence', () => {
                validate(trim`
                    sub main()
                        foo:
                        foo:
                        foo:
                    end sub
                `);
                expectDiagnostics(program, [
                    {
                        ...DiagnosticMessages.duplicateLabel('foo'),
                        location: { range: util.createRange(2, 4, 2, 7) }
                    },
                    {
                        ...DiagnosticMessages.duplicateLabel('foo'),
                        location: { range: util.createRange(3, 4, 3, 7) }
                    }
                ]);
            });

            it('allows the same name in different functions', () => {
                validate(trim`
                    sub a()
                        foo:
                    end sub
                    sub b()
                        foo:
                    end sub
                `);
                expectZeroDiagnostics(program);
            });

            it('allows the same name in an outer and an anonymous function', () => {
                validate(trim`
                    sub main()
                        foo:
                        cb = sub()
                            foo:
                        end sub
                    end sub
                `);
                expectZeroDiagnostics(program);
            });

            it('allows the same name in #if and #else branches', () => {
                validate(trim`
                    #const flag = true
                    sub main()
                        #if flag
                            foo:
                        #else
                            foo:
                        #end if
                    end sub
                `);
                expectDiagnostics(program, [
                    { ...DiagnosticMessages.inactiveConditionalCompileBranch(), location: { range: util.createRange(5, 0, 6, 0) } }
                ]);
            });
        });

        describe('label-not-found', () => {
            it('flags a goto with no matching label', () => {
                validate(trim`
                    sub main()
                        goto missing
                    end sub
                `);
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.labelNotFound('missing'),
                    location: { range: util.createRange(1, 9, 1, 16) }
                }]);
            });

            it('matches labels case insensitively', () => {
                validate(trim`
                    sub main()
                        goto Done
                        done:
                    end sub
                `);
                expectZeroDiagnostics(program);
            });

            it('flags a label that only exists in another function', () => {
                validate(trim`
                    sub a()
                        foo:
                    end sub
                    sub b()
                        goto foo
                    end sub
                `);
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.labelNotFound('foo'),
                    location: { range: util.createRange(4, 9, 4, 12) }
                }]);
            });

            it('flags a label that only exists in a nested anonymous function', () => {
                validate(trim`
                    sub main()
                        goto foo
                        cb = sub()
                            foo:
                        end sub
                    end sub
                `);
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.labelNotFound('foo'),
                    location: { range: util.createRange(1, 9, 1, 12) }
                }, {
                    ...DiagnosticMessages.unreachableCode('Unreachable code after goto'),
                    location: { range: util.createRange(2, 4, 4, 11) }
                }]);
            });

            it('flags a goto in an anonymous function targeting an outer label', () => {
                validate(trim`
                    sub main()
                        foo:
                        cb = sub()
                            goto foo
                        end sub
                    end sub
                `);
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.labelNotFound('foo'),
                    location: { range: util.createRange(3, 13, 3, 16) }
                }]);
            });

            it('flags a label that is only in an inactive #if', () => {
                validate(trim`
                    sub main()
                        goto foo
                        #if false
                            foo:
                        #end if
                    end sub
                `);
                expectDiagnostics(program, [
                    {
                        ...DiagnosticMessages.labelNotFound('foo'),
                        location: { range: util.createRange(1, 9, 1, 12) }
                    },
                    { ...DiagnosticMessages.inactiveConditionalCompileBranch(), location: { range: util.createRange(3, 0, 4, 0) } }
                ]);
            });

            it('finds a label active through a file-level #const', () => {
                validate(trim`
                    #const flag = true
                    sub main()
                        goto foo
                        #if flag
                            foo:
                        #end if
                    end sub
                `);
                expectZeroDiagnostics(program);
            });

            it('finds a label inside a literal #if true', () => {
                validate(trim`
                    sub main()
                        goto foo
                        #if true
                            foo:
                        #end if
                    end sub
                `);
                expectZeroDiagnostics(program);
            });

            it('finds a label active through a #const inside the function', () => {
                validate(trim`
                    sub main()
                        #const flag = true
                        goto foo
                        #if flag
                            foo:
                        #end if
                    end sub
                `);
                expectZeroDiagnostics(program);
            });

            it('finds a label active through a manifest bs_const', () => {
                fsExtra.outputFileSync(`${rootDir}/manifest`, 'title=t\nbs_const=FLAG=true');
                program.dispose();
                program = new Program({ rootDir: rootDir });
                validate(trim`
                    sub main()
                        goto foo
                        #if FLAG
                            foo:
                        #end if
                    end sub
                `);
                expectZeroDiagnostics(program);
            });

            it('does not flag a goto inside an inactive #if', () => {
                validate(trim`
                    sub main()
                        #if false
                            goto missing
                        #end if
                    end sub
                `);
                expectDiagnostics(program, [
                    { ...DiagnosticMessages.inactiveConditionalCompileBranch(), location: { range: util.createRange(2, 0, 3, 0) } }
                ]);
            });

            it('flags a single-line if with goto to a missing label', () => {
                validate(trim`
                    sub main()
                        if true then goto missing
                    end sub
                `);
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.labelNotFound('missing'),
                    location: { range: util.createRange(1, 22, 1, 29) }
                }]);
            });

            it('works in brighterscript files', () => {
                validate(trim`
                    sub main()
                        goto missing
                    end sub
                `, 'source/main.bs');
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.labelNotFound('missing'),
                    location: { range: util.createRange(1, 9, 1, 16) }
                }]);
            });
        });

        describe('goto-into-for-loop', () => {
            function expectIntoFor(code: string, range: Range) {
                validate(code);
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.gotoIntoForLoop('foo'),
                    location: { range: range }
                }]);
            }

            function expectNoDiagnostics(code: string) {
                validate(code);
                //code after a `goto` is faded, which says nothing about the jump itself
                expectZeroDiagnostics(program.getDiagnostics().filter(diagnostic => diagnostic.code !== DiagnosticCodeMap.unreachableCode));
            }

            it('warns when jumping from before a for loop into its body', () => {
                expectIntoFor(trim`
                    sub main()
                        goto foo
                        for i = 0 to 1
                            foo:
                        end for
                    end sub
                `, util.createRange(1, 9, 1, 12));
            });

            it('warns when jumping into a for each body', () => {
                expectIntoFor(trim`
                    sub main()
                        goto foo
                        for each i in [1]
                            foo:
                        end for
                    end sub
                `, util.createRange(1, 9, 1, 12));
            });

            it('warns when jumping into a for each nested in a while', () => {
                expectIntoFor(trim`
                    sub main()
                        goto foo
                        while true
                            for each i in [1]
                                foo:
                            end for
                        end while
                    end sub
                `, util.createRange(1, 9, 1, 12));
            });

            it('allows a jump within the same loop', () => {
                expectNoDiagnostics(trim`
                    sub main()
                        for i = 0 to 1
                            goto foo
                            foo:
                        end for
                    end sub
                `);
            });

            it('allows a jump from an inner loop to the outer loop body', () => {
                expectNoDiagnostics(trim`
                    sub main()
                        for i = 0 to 1
                            foo:
                            for j = 0 to 1
                                goto foo
                            end for
                        end for
                    end sub
                `);
            });

            it('warns when jumping from an outer loop body into a nested inner loop', () => {
                expectIntoFor(trim`
                    sub main()
                        for i = 0 to 1
                            goto foo
                            for j = 0 to 1
                                foo:
                            end for
                        end for
                    end sub
                `, util.createRange(2, 13, 2, 16));
            });

            it('warns when jumping from one loop into a sibling loop', () => {
                expectIntoFor(trim`
                    sub main()
                        for i = 0 to 1
                            goto foo
                        end for
                        for j = 0 to 1
                            foo:
                        end for
                    end sub
                `, util.createRange(2, 13, 2, 16));
            });

            it('allows jumping into if, else, while and catch bodies', () => {
                expectNoDiagnostics(trim`
                    sub main()
                        goto foo
                        if true then
                            foo:
                        end if
                        goto bar
                        if false then
                            print 1
                        else
                            bar:
                        end if
                        goto baz
                        while false
                            baz:
                        end while
                        goto qux
                        try
                            print 1
                        catch e
                            qux:
                        end try
                    end sub
                `);
            });

            it('allows jumping into a select case body', () => {
                validate(trim`
                    sub main()
                        x = 1
                        goto foo
                        select case x
                            case 1
                                foo:
                            case else
                                print 2
                        end select
                    end sub
                `, 'source/main.bs');
                //only the `case else` body is unreachable. The `select` itself is not, since the label makes `case 1` reachable
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.unreachableCode('Unreachable code after goto'),
                    location: { range: util.createRange(7, 12, 7, 19) }
                }]);
            });

            it('allows jumping out of a loop', () => {
                expectNoDiagnostics(trim`
                    sub main()
                        for i = 0 to 1
                            goto foo
                        end for
                        foo:
                    end sub
                `);
            });

            it('warns for a label in a while inside a for when the goto is outside the for', () => {
                expectIntoFor(trim`
                    sub main()
                        goto foo
                        for i = 0 to 1
                            while true
                                foo:
                            end while
                        end for
                    end sub
                `, util.createRange(1, 9, 1, 12));
            });

            it('reports the diagnostic as a warning at the goto label', () => {
                validate(trim`
                    sub main()
                        goto foo
                        for i = 0 to 1
                            foo:
                        end for
                    end sub
                `);
                const diagnostics = program.getDiagnostics().filter(x => x.code === 'goto-into-for-loop');
                expect(diagnostics).to.have.lengthOf(1);
                expect(diagnostics[0].severity).to.equal(DiagnosticSeverity.Warning);
                expect(diagnostics[0].location.range).to.eql(util.createRange(1, 9, 1, 12));
            });
        });
    });

    describe('index signatures', () => {
        function validate(code: string) {
            program.setFile('source/main.bs', code);
            program.validate();
            return program.getDiagnostics().filter(diagnostic => [
                DiagnosticMessages.indexSignatureCannotBeOptional().code,
                DiagnosticMessages.indexSignatureMissingValueType().code,
                DiagnosticMessages.duplicateIndexSignature().code
            ].includes(diagnostic.code as any));
        }

        it('flags an optional index signature in an interface body at the optional keyword', () => {
            const diagnostics = validate(trim`
                interface MovieList
                    optional [movieId as string] as string
                end interface
            `);
            expectDiagnostics(diagnostics, [{
                ...DiagnosticMessages.indexSignatureCannotBeOptional(),
                location: { range: util.createRange(1, 4, 1, 12) }
            }]);
        });

        it('flags a missing value type in an interface body at the closing bracket', () => {
            const diagnostics = validate(trim`
                interface MovieList
                    [movieId as string]
                    title as string
                end interface
            `);
            expectDiagnostics(diagnostics, [{
                ...DiagnosticMessages.indexSignatureMissingValueType(),
                location: { range: util.createRange(1, 22, 1, 23) }
            }]);
        });

        it('flags a dangling value `as` in an interface body at the `as` token', () => {
            const diagnostics = validate(trim`
                interface MovieList
                    [movieId as string] as
                end interface
            `);
            expectDiagnostics(diagnostics, [{
                ...DiagnosticMessages.indexSignatureMissingValueType(),
                location: { range: util.createRange(1, 24, 1, 26) }
            }]);
        });

        it('flags every index signature after the first in an interface body', () => {
            const diagnostics = validate(trim`
                interface MovieList
                    [movieId as string] as string
                    [otherId as string] as integer
                    [thirdId as string] as float
                end interface
            `);
            expectDiagnostics(diagnostics, [{
                ...DiagnosticMessages.duplicateIndexSignature(),
                location: { range: util.createRange(2, 4, 2, 34) }
            }, {
                ...DiagnosticMessages.duplicateIndexSignature(),
                location: { range: util.createRange(3, 4, 3, 32) }
            }]);
        });

        it('does not flag a valid index signature', () => {
            expectZeroDiagnostics(validate(trim`
                interface MovieList
                    [movieId as string] as string
                end interface
                sub test(x as { [key as string] as integer })
                end sub
            `));
        });

        it('flags an optional inline index signature in a parameter type', () => {
            const diagnostics = validate(trim`
                sub test(x as { optional [key as string] as integer })
                end sub
            `);
            expectDiagnostics(diagnostics, [{
                ...DiagnosticMessages.indexSignatureCannotBeOptional(),
                location: { range: util.createRange(0, 16, 0, 24) }
            }]);
        });

        it('flags a missing value type in an inline type statement', () => {
            const diagnostics = validate(trim`
                type Lookup = { [key as string] }
            `);
            expectDiagnostics(diagnostics, [{
                ...DiagnosticMessages.indexSignatureMissingValueType(),
                location: { range: util.createRange(0, 30, 0, 31) }
            }]);
        });

        it('flags a duplicate inline index signature in an interface field', () => {
            const diagnostics = validate(trim`
                interface Holder
                    items as { [key as string] as integer, [other as string] as string }
                end interface
            `);
            expectDiagnostics(diagnostics, [{
                ...DiagnosticMessages.duplicateIndexSignature(),
                location: { range: util.createRange(1, 43, 1, 70) }
            }]);
        });

        it('flags problems in nested inline types and return types', () => {
            const diagnostics = validate(trim`
                function test(x as { inner as { optional [key as string] as integer } }) as { [key as string] }
                end function
            `);
            expectDiagnostics(diagnostics, [{
                ...DiagnosticMessages.indexSignatureMissingValueType(),
                location: { range: util.createRange(0, 92, 0, 93) }
            }, {
                ...DiagnosticMessages.indexSignatureCannotBeOptional(),
                location: { range: util.createRange(0, 32, 0, 40) }
            }]);
        });

        it('flags problems in inline types inside typecasts', () => {
            const diagnostics = validate(trim`
                sub test(data as dynamic)
                    value = data as { [key as string] }
                end sub
            `);
            expectDiagnostics(diagnostics, [{
                ...DiagnosticMessages.indexSignatureMissingValueType(),
                location: { range: util.createRange(1, 36, 1, 37) }
            }]);
        });
    });

    describe('annotations', () => {
        it('validates when unknown annotation is used', () => {
            program.setFile<BrsFile>('source/main.bs', `
                @unknownAnnotation
                sub someFunc()
                    print "hello"
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.cannotFindAnnotation('unknownAnnotation')
            ]);
        });

        it('allows known annotations', () => {
            program.addAnnotationSymbol('knownAnnotation', new TypedFunctionType(VoidType.instance));

            program.setFile<BrsFile>('source/main.bs', `
                @knownAnnotation
                sub someFunc()
                    print "hello"
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('checks annotation function arg count', () => {
            program.addAnnotationSymbol('takesOneOrTwo',
                new TypedFunctionType(VoidType.instance)
                    .setName('takesOneOrTwo')
                    .addParameter('x', DynamicType.instance)
                    .addParameter('y', DynamicType.instance, true),
                { pluginName: 'Test' });

            program.setFile<BrsFile>('source/main.bs', `
                @takesOneOrTwo
                sub someFunc()
                    print "hello"
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.mismatchArgumentCount('1-2', 0)
            ]);
        });

        it('allows valid arg counts', () => {
            program.addAnnotationSymbol('takesOneOrTwo',
                new TypedFunctionType(VoidType.instance)
                    .setName('takesOneOrTwo')
                    .addParameter('x', DynamicType.instance)
                    .addParameter('y', DynamicType.instance, true));

            program.setFile<BrsFile>('source/main.bs', `
                @takesOneOrTwo(1)
                sub someFunc()
                end sub

                @takesOneOrTwo(1, "test")
                sub otherFunc()
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('allows valid arg counts for variadic functions', () => {
            program.addAnnotationSymbol('takesOneOrMore',
                new TypedFunctionType(VoidType.instance)
                    .setName('takesOneOrMore')
                    .addParameter('x', DynamicType.instance)
                    .setVariadic(true));

            program.setFile<BrsFile>('source/main.bs', `
                @takesOneOrMore(1)
                sub someFunc()
                end sub

                @takesOneOrMore(1, "test", {test: 1}, [1,2,3], "more", "args")
                sub otherFunc()
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('treats multiple annotations of same name as overloads', () => {
            program.addAnnotationSymbol('usedTwice',
                new TypedFunctionType(VoidType.instance)
                    .setName('usedTwice')
                    .addParameter('x', IntegerType.instance));

            program.addAnnotationSymbol('usedTwice',
                new TypedFunctionType(VoidType.instance)
                    .setName('usedTwice'));

            program.setFile<BrsFile>('source/main.bs', `
                @usedTwice(1)
                sub someFunc()
                end sub

                @usedTwice
                sub otherFunc()
                end sub

                @usedTwice("no overload matches", "these args")
                sub yetAnotherFunc()
                end sub
            `);
            program.validate();
            //reports the diagnostics for the first declaration
            expectDiagnostics(program, [
                DiagnosticMessages.mismatchArgumentCount(1, 2).message,
                DiagnosticMessages.argumentTypeMismatch('string', 'integer').message
            ]);
        });

        it('accepts an overload whose arg types match even when another overload has the same arg count', () => {
            program.addAnnotationSymbol('either', new TypedFunctionType(VoidType.instance).addParameter('x', IntegerType.instance));
            program.addAnnotationSymbol('either', new TypedFunctionType(VoidType.instance).addParameter('x', StringType.instance));

            program.setFile<BrsFile>('source/main.bs', `
                @either(1)
                sub a()
                end sub

                @either("one")
                sub b()
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('flags unknown annotations on every kind of statement', () => {
            program.setFile<BrsFile>('source/main.bs', `
                @onNamespace
                namespace alpha
                    @onFunction
                    sub someFunc()
                        @onAssignment
                        m.child = {}
                    end sub
                end namespace

                @onClass
                class Person
                    @onField
                    name as string

                    @onMethod
                    sub speak()
                    end sub
                end class

                @onInterface
                interface IThing
                    @onInterfaceField
                    name as string
                    @onInterfaceMethod
                    function getName() as string
                end interface

                @onEnum
                enum Direction
                    up
                end enum

                @onConst
                const PI = 3.14
            `);
            program.validate();
            expectDiagnostics(program, [
                'onNamespace',
                'onFunction',
                'onAssignment',
                'onClass',
                'onField',
                'onMethod',
                'onInterface',
                'onInterfaceField',
                'onInterfaceMethod',
                'onEnum',
                'onConst'
            ].map(name => DiagnosticMessages.cannotFindAnnotation(name)));
        });

        it('places the cannot-find-annotation diagnostic on the annotation name', () => {
            program.setFile<BrsFile>('source/main.bs', `
                @unknownThing("arg")
                sub someFunc()
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [{
                ...DiagnosticMessages.cannotFindAnnotation('unknownThing'),
                location: { range: util.createRange(1, 17, 1, 29) }
            }]);
        });

        it('matches annotation names case-insensitively', () => {
            program.addAnnotationSymbol('myAnnotation', new TypedFunctionType(VoidType.instance));
            program.setFile<BrsFile>('source/main.bs', `
                @MYANNOTATION
                sub someFunc()
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('can suppress cannot-find-annotation with a bs:disable comment', () => {
            program.setFile<BrsFile>('source/main.bs', `
                'bs:disable-next-line: cannot-find-annotation
                @unknownAnnotation
                sub someFunc()
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('does not validate annotations in typedef files', () => {
            program.setFile<BrsFile>('source/lib.d.bs', `
                @someOtherPluginsAnnotation("value")
                sub libFunc()
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('allows literal values of every kind', () => {
            program.addAnnotationSymbol('anyArgs', new TypedFunctionType(VoidType.instance).setVariadic(true));
            program.setFile<BrsFile>('source/main.bs', `
                @anyArgs(1, -1, 3.14, -2.5, &HFF, true, false, invalid, "str", [1, [2, 3]], {a: {b: [1]}})
                sub someFunc()
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('flags enum values, function calls, and dotted names used as annotation args', () => {
            program.addAnnotationSymbol('anyArgs', new TypedFunctionType(VoidType.instance).setVariadic(true));
            program.setFile<BrsFile>('source/main.bs', `
                enum Direction
                    up = "up"
                end enum
                @anyArgs(Direction.up)
                sub a()
                end sub
                @anyArgs(getValue())
                sub b()
                end sub
                @anyArgs(m.value)
                sub c()
                end sub
                function getValue()
                    return 1
                end function
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.expectedLiteralValue('in annotation argument', 'Direction.up').message,
                DiagnosticMessages.expectedLiteralValue('in annotation argument', 'getValue').message,
                DiagnosticMessages.expectedLiteralValue('in annotation argument', 'm.value').message
            ]);
        });

        it('flags non-literal values nested inside array and AA args', () => {
            program.addAnnotationSymbol('anyArgs', new TypedFunctionType(VoidType.instance).setVariadic(true));
            program.setFile<BrsFile>('source/main.bs', `
                @anyArgs([1, someVar])
                sub a()
                end sub
                @anyArgs({ name: m.name })
                sub b()
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.expectedLiteralValue('in annotation argument', 'someVar').message,
                DiagnosticMessages.expectedLiteralValue('in annotation argument', 'm.name').message
            ]);
        });

        it('allows template strings without expressions', () => {
            program.addAnnotationSymbol('annoString', new TypedFunctionType(VoidType.instance).addParameter('str', StringType.instance));
            program.setFile<BrsFile>('source/main.bs', `
                @annoString(\`hello\`)
                sub someFunc()
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('checks the type of template string args', () => {
            program.addAnnotationSymbol('annoInt', new TypedFunctionType(VoidType.instance).addParameter('int', IntegerType.instance));
            program.setFile<BrsFile>('source/main.bs', `
                @annoInt(\`hello\`)
                sub someFunc()
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.argumentTypeMismatch('string', 'integer').message
            ]);
        });

        it('flags template strings that contain expressions', () => {
            program.addAnnotationSymbol('annoString', new TypedFunctionType(VoidType.instance).addParameter('str', StringType.instance));
            program.setFile<BrsFile>('source/main.bs', `
                @annoString(\`hello \${someVar}\`)
                sub someFunc()
                end sub
            `);
            program.validate();
            expect(program.getDiagnostics().map(x => x.code)).to.eql([
                DiagnosticMessages.expectedLiteralValue('', '').code
            ]);
        });

        describe('allowNonLiteralArgs', () => {
            it('allows args that are not literals', () => {
                program.plugins.add({
                    name: 'params',
                    annotations: [{
                        type: new TypedFunctionType(VoidType.instance).setName('params').setVariadic(true),
                        allowNonLiteralArgs: true
                    }]
                });
                program.setFile<BrsFile>('source/main.bs', `
                    enum Direction
                        up = "up"
                    end enum
                    const PI = 3.14
                    @params(Direction.up, PI, 1 + 2, getValue(), [PI], { dir: Direction.up })
                    sub someFunc()
                    end sub
                    function getValue()
                        return 1
                    end function
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('still checks arg count', () => {
                program.plugins.add({
                    name: 'params',
                    annotations: [{ type: 'sub one(value as string)', allowNonLiteralArgs: true }]
                });
                program.setFile<BrsFile>('source/main.bs', `
                    const NAME = "name"
                    @one(NAME, NAME)
                    sub someFunc()
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.mismatchArgumentCount(1, 2).message
                ]);
            });

            it('still checks the types of literal args', () => {
                program.plugins.add({
                    name: 'params',
                    annotations: [{ type: 'sub two(first as string, second as string)', allowNonLiteralArgs: true }]
                });
                program.setFile<BrsFile>('source/main.bs', `
                    const NAME = "name"
                    @two(NAME, 1)
                    sub someFunc()
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.argumentTypeMismatch('integer', 'string').message
                ]);
            });

            it('only applies to the declaration that sets it', () => {
                program.plugins.add({
                    name: 'params',
                    annotations: [
                        'sub overloaded(value as string)',
                        { type: 'sub overloaded(first as string, second as string)', allowNonLiteralArgs: true }
                    ]
                });
                program.setFile<BrsFile>('source/main.bs', `
                    const NAME = "name"
                    @overloaded(NAME, NAME)
                    sub a()
                    end sub
                    @overloaded(NAME)
                    sub b()
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.expectedLiteralValue('in annotation argument', 'NAME').message
                ]);
            });
        });

        describe('plugin declarations', () => {
            it('picks up annotations from plugins added after the program was created', () => {
                program.setFile<BrsFile>('source/main.bs', `
                    @lateAnnotation
                    sub someFunc()
                    end sub
                `);
                program.plugins.add({
                    name: 'late',
                    annotations: [new TypedFunctionType(VoidType.instance).setName('lateAnnotation')]
                });
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('flags annotations again after the declaring plugin is removed', () => {
                const plugin = program.plugins.add({
                    name: 'temp',
                    annotations: ['sub tempAnnotation()']
                });
                const source = `
                    @tempAnnotation
                    sub someFunc()
                    end sub
                `;
                program.setFile<BrsFile>('source/main.bs', source);
                program.validate();
                expectZeroDiagnostics(program);

                program.plugins.remove(plugin);
                program.setFile<BrsFile>('source/main.bs', source);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.cannotFindAnnotation('tempAnnotation')
                ]);
            });

            it('keeps annotations from multiple plugins that share a name', () => {
                program.plugins.add({ name: 'same', annotations: ['sub first()'] });
                program.plugins.add({ name: 'same', annotations: ['sub second()'] });
                program.setFile<BrsFile>('source/main.bs', `
                    @first
                    @second
                    sub someFunc()
                    end sub
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('supports brighterscript function declarations as strings', () => {
                program.plugins.add({
                    name: 'strings',
                    annotations: [
                        'sub log(prefix as string, addLineNumbers = false as boolean)',
                        { description: 'Inject a node', type: 'function inject(nodeId as string) as void' }
                    ]
                });
                program.setFile<BrsFile>('source/main.bs', `
                    @log("hello")
                    @inject("child")
                    sub a()
                    end sub

                    @log("hello", true)
                    sub b()
                    end sub

                    @log(1)
                    sub c()
                    end sub

                    @inject
                    sub d()
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.argumentTypeMismatch('integer', 'string').message,
                    DiagnosticMessages.mismatchArgumentCount(1, 0).message
                ]);
            });

            it('stores the description and plugin name for string declarations', () => {
                program.plugins.add({
                    name: 'described',
                    annotations: [{ description: 'Does a thing', type: 'sub thing()' }]
                });
                program.validate();
                const data: ExtraSymbolData = {};
                program.pluginAnnotationTable.getSymbolType('thing', { flags: SymbolTypeFlag.annotation, data: data });
                expect(data.description).to.eql('Does a thing');
                expect(data.pluginName).to.eql('described');
            });

            it('ignores invalid string declarations', () => {
                program.plugins.add({
                    name: 'broken',
                    annotations: [
                        'this is not a function',
                        'sub one()\nend sub\nsub two()\nend sub'
                    ]
                });
                program.setFile<BrsFile>('source/main.bs', `
                    @one
                    sub someFunc()
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.cannotFindAnnotation('one')
                ]);
            });

            it('ignores TypedFunctionType declarations without a name', () => {
                program.plugins.add({
                    name: 'unnamed',
                    annotations: [new TypedFunctionType(VoidType.instance)]
                });
                program.setFile<BrsFile>('source/main.bs', `
                    @something
                    sub someFunc()
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.cannotFindAnnotation('something')
                ]);
            });

            it('keeps manually added annotations when the table is rebuilt', () => {
                program.addAnnotationSymbol('manual', new TypedFunctionType(VoidType.instance));
                program.plugins.add({ name: 'other', annotations: ['sub fromPlugin()'] });
                program.setFile<BrsFile>('source/main.bs', `
                    @manual
                    @fromPlugin
                    sub someFunc()
                    end sub
                `);
                program.validate();
                program.setFile<BrsFile>('source/main.bs', program.getFile<BrsFile>('source/main.bs').fileContents);
                program.validate();
                expectZeroDiagnostics(program);
            });
        });

        it('validates arg types', () => {
            program.addAnnotationSymbol('annoStringInt',
                new TypedFunctionType(VoidType.instance)
                    .addParameter('str', StringType.instance)
                    .addParameter('int', IntegerType.instance));

            program.setFile<BrsFile>('source/main.bs', `
                @annoStringInt(3.14, "test")
                sub someFunc()
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.argumentTypeMismatch('float', 'string').message,
                DiagnosticMessages.argumentTypeMismatch('string', 'integer').message
            ]);
        });

        it('allows valid arg types', () => {
            program.addAnnotationSymbol('annoStringInt',
                new TypedFunctionType(VoidType.instance)
                    .addParameter('str', StringType.instance)
                    .addParameter('int', IntegerType.instance));

            program.setFile<BrsFile>('source/main.bs', `
                @annoStringInt("test", 123)
                sub someFunc()
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('flags variables used as annotation args', () => {
            program.addAnnotationSymbol('annoString',
                new TypedFunctionType(VoidType.instance)
                    .addParameter('str', StringType.instance));

            program.setFile<BrsFile>('source/main.bs', `
                @annoString(someVar)
                sub someFunc()
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.expectedLiteralValue('in annotation argument', 'someVar').message
            ]);
        });

        it('flags consts used as annotation args', () => {
            program.addAnnotationSymbol('annoString',
                new TypedFunctionType(VoidType.instance)
                    .addParameter('str', StringType.instance));

            program.setFile<BrsFile>('source/main.bs', `

                const myConst = "hello"
                @annoString(myConst)
                sub someFunc()
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.expectedLiteralValue('in annotation argument', 'myConst').message
            ]);
        });

        it('allows associative arrays', () => {
            program.addAnnotationSymbol('annoAA',
                new TypedFunctionType(VoidType.instance)
                    .addParameter('aa', new AssociativeArrayType()));

            program.setFile<BrsFile>('source/main.bs', `
                @annoAA({name: "John Doe", age: 25, ids: [1, 2, 3, 4]})
                sub someFunc()
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });
    });
});
