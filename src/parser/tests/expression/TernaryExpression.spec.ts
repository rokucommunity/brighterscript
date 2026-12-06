/* eslint-disable @typescript-eslint/no-for-in-array */
import { expect } from '../../../chai-config.spec';
import { DiagnosticMessages } from '../../../DiagnosticMessages';
import { TokenKind } from '../../../lexer/TokenKind';
import { Parser, ParseMode } from '../../Parser';
import { token, EOF } from '../Parser.spec';
import type { PrintStatement } from '../../Statement';
import { AssignmentStatement, ExpressionStatement, ForEachStatement } from '../../Statement';
import type {
    AAMemberExpression
} from '../../Expression';
import {
    AALiteralExpression,
    ArrayLiteralExpression,
    CallExpression,
    TernaryExpression,
    LiteralExpression
} from '../../Expression';
import { Program } from '../../../Program';
import { expectZeroDiagnostics, getTestTranspile } from '../../../testHelpers.spec';

describe('ternary expressions', () => {
    it('throws exception when used in brightscript scope', () => {
        let { diagnostics } = Parser.parse(`a = true ? "human" : "Zombie"`, { mode: ParseMode.BrightScript });
        expect(diagnostics[0]?.message).to.equal(DiagnosticMessages.bsFeatureNotSupportedInBrsFiles('ternary operator').message);
    });

    it('cannot be used as a statement', () => {
        let { diagnostics } = Parser.parse([
            token(TokenKind.True, 'true'),
            token(TokenKind.Question, '?'),
            token(TokenKind.StringLiteral, 'Human'),
            token(TokenKind.Colon, ':'),
            token(TokenKind.StringLiteral, 'Zombie'),
            EOF
        ], { mode: ParseMode.BrighterScript });

        expect(diagnostics).not.to.be.empty;
    });

    it(`cannot be used as a statement`, () => {
        expect(parseBs(`true ? true : "zombie"`).diagnostics).not.to.be.empty;
        expect(parseBs(`false ? true : "zombie"`).diagnostics).not.to.be.empty;
        expect(parseBs(`len("person") = 10 ? true : "zombie"`).diagnostics).not.to.be.empty;
        expect(parseBs(`m.getResponse() ? true : "zombie"`).diagnostics).not.to.be.empty;
    });

    it(`supports boolean expression condition`, () => {
        let { ast, diagnostics } = parseBs(`being = isZombie = false ? "human" : "zombie"`);
        expect(ast.statements[0]).to.be.instanceof(AssignmentStatement);
        expect((ast.statements[0] as AssignmentStatement).value).to.be.instanceof(TernaryExpression);
        expectZeroDiagnostics(diagnostics);
    });

    it(`supports function condition`, () => {
        let { ast, diagnostics } = parseBs(`a = user.getAccount() ? "logged in" : "not logged in"`);
        expect(ast.statements[0]).to.be.instanceof(AssignmentStatement);
        expect((ast.statements[0] as AssignmentStatement).value).to.be.instanceof(TernaryExpression);
        expectZeroDiagnostics(diagnostics);
    });

    it(`supports various tests with primitive values:`, () => {
        expectZeroDiagnostics(parseBs(`result = true ? "human" : "zombie"`));
        expectZeroDiagnostics(parseBs(`result = false ? "human" : "zombie"`));
        expectZeroDiagnostics(parseBs(`result = len("person") = 10 ? "human" : "zombie"`));
        expectZeroDiagnostics(parseBs(`result = m.getResponse() ? "human" : "zombie"`));
        expectZeroDiagnostics(parseBs(`result = m.myZombies[3].hasEaten = true ? "human" : "zombie"`));
    });

    it(`supports simple consequents`, () => {
        expectZeroDiagnostics(parseBs(`result = true ? true : "zombie"`));
        expectZeroDiagnostics(parseBs(`result = true ? false : "zombie"`));
        expectZeroDiagnostics(parseBs(`result = true ? len("person") = 10 : "zombie"`));
        expectZeroDiagnostics(parseBs(`result = true ? m.getResponse() : "zombie"`));
        expectZeroDiagnostics(parseBs(`result = true ? m.myZombies[3].hasEaten = true : "zombie"`));
        expectZeroDiagnostics(parseBs(`result = true ? getZombieName : "zombie"`));
    });

    it(`supports simple alternates`, () => {
        expectZeroDiagnostics(parseBs(`result = true ? "zombie": true`));
        expectZeroDiagnostics(parseBs(`result = true ? "zombie": false`));
        expectZeroDiagnostics(parseBs(`result = true ? "zombie": len("person") = 10`));
        expectZeroDiagnostics(parseBs(`result = true ? "zombie": m.getResponse()`));
        expectZeroDiagnostics(parseBs(`result = true ? "zombie": m.myZombies[3].hasEaten = true`));
        expectZeroDiagnostics(parseBs(`result = true ? "zombie": getZombieName`));
        expectZeroDiagnostics(parseBs(`result = true ? "zombie": true`));
    });

    it('supports multi-line and comments', () => {
        expectZeroDiagnostics(parseBs(`result = true ? \n"zombie"\n: \ntrue`));
        expectZeroDiagnostics(parseBs(`result = true ? "zombie"\n: \ntrue`));
        expectZeroDiagnostics(parseBs(`result = true ? \n"zombie": \ntrue`));
        expectZeroDiagnostics(parseBs(`result = true ? \n"zombie"\n: true`));
        expectZeroDiagnostics(parseBs(`result = true ? "zombie"\n: \ntrue`));
        expectZeroDiagnostics(parseBs(`result = true ? "zombie": \ntrue`));
        expectZeroDiagnostics(parseBs(`result = true ? \n\n\n"zombie": \n\n\n\ntrue`));
        //with comments
        expectZeroDiagnostics(parseBs(`result = true ?'comment\n"zombie"'comment\n:'comment\nntrue`));
    });

    describe('in assignment', () => {
        it(`simple case`, () => {
            let { ast, diagnostics } = parseBs(`a = true ? "human" : "zombie"`);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements[0]).instanceof(AssignmentStatement);
        });

        it(`multi line arrays case`, () => {
            let { ast, diagnostics } = parseBs(`
                a = true ? [
                        "one"
                        "two"
                        "three"
                    ] : [
                        "one"
                        "two"
                        "three"
                    ]
            `);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements[0]).instanceof(AssignmentStatement);
        });

        it(`single line assoc array`, () => {
            let { ast, diagnostics } = parseBs(`a = true ? {"a":"a"} : {}`);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements[0]).instanceof(AssignmentStatement);
        });

        it(`multi line assoc array`, () => {
            let { ast, diagnostics } = parseBs(`
                a = true ? {"a":"a"} : {
                    "b": "test"
                }`
            );
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements[0]).instanceof(AssignmentStatement);
        });

        it(`multi line assoc array - both sides`, () => {
            let { ast, diagnostics } = parseBs(`
                a = true ? {
                        "a":"a"
                        "b":"b"
                    } : {
                        "b": "test"
                    }
            `);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements[0]).instanceof(AssignmentStatement);
        });

        it(`in func call with array args`, () => {
            let { ast, diagnostics } = parseBs(`m.eatBrains(a.count() > 10 ? ["a","B"] : ["c", "d"])`);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements[0]).instanceof(ExpressionStatement);
            expect((ast.statements[0] as ExpressionStatement).expression).instanceof(CallExpression);
            let callExpression = (ast.statements[0] as ExpressionStatement).expression as CallExpression;
            expect(callExpression.args.length).to.equal(1);
            expect(callExpression.args[0]).instanceof(TernaryExpression);
        });

        it(`in func call with aa args`, () => {
            let { ast, diagnostics } = parseBs(`m.eatBrains(a.count() > 10 ? {"a":1} : {"b": ["c", "d"]})`);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements[0]).instanceof(ExpressionStatement);
            expect((ast.statements[0] as ExpressionStatement).expression).instanceof(CallExpression);
            let callExpression = (ast.statements[0] as ExpressionStatement).expression as CallExpression;
            expect(callExpression.args.length).to.equal(1);
            expect(callExpression.args[0]).instanceof(TernaryExpression);
        });

        it(`in simple func call`, () => {
            let { ast, diagnostics } = parseBs(`m.eatBrains(a = true ? "a" : "b")`);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements[0]).instanceof(ExpressionStatement);
            expect((ast.statements[0] as ExpressionStatement).expression).instanceof(CallExpression);
            let callExpression = (ast.statements[0] as ExpressionStatement).expression as CallExpression;
            expect(callExpression.args.length).to.equal(1);
            expect(callExpression.args[0]).instanceof(TernaryExpression);
        });

        it(`in func call with more args`, () => {
            let { ast, diagnostics } = parseBs(`m.eatBrains(a = true ? "a" : "b", true, 12)`);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements[0]).instanceof(ExpressionStatement);
            expect((ast.statements[0] as ExpressionStatement).expression).instanceof(CallExpression);
            let callExpression = (ast.statements[0] as ExpressionStatement).expression as CallExpression;
            expect(callExpression.args.length).to.equal(3);
            expect(callExpression.args[0]).instanceof(TernaryExpression);
        });

        it(`in func call with more args, and comparing value`, () => {
            let { ast, diagnostics } = parseBs(`m.eatBrains((a = true ? "a" : "b").count() = 3, true, 12)`);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements[0]).instanceof(ExpressionStatement);
            expect((ast.statements[0] as ExpressionStatement).expression).instanceof(CallExpression);
            let callExpression = (ast.statements[0] as ExpressionStatement).expression as CallExpression;
            expect(callExpression.args.length).to.equal(3);
        });

        it(`in array`, () => {
            let { ast, diagnostics } = parseBs(`a = [a = true ? {"a":"a"} : {"b":"b"}, "c"]`);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements[0]).instanceof(AssignmentStatement);
            expect((ast.statements[0] as AssignmentStatement).value).instanceof(ArrayLiteralExpression);
            let literalExpression = (ast.statements[0] as AssignmentStatement).value as ArrayLiteralExpression;
            expect(literalExpression.elements[0]).instanceOf(TernaryExpression);
            expect(literalExpression.elements[1]).instanceOf(LiteralExpression);
        });

        it(`in aa`, () => {
            let { ast, diagnostics } = parseBs(`a = {"v1": a = true ? {"a":"a"} : {"b":"b"}, "v2": "c"}`);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements[0]).instanceof(AssignmentStatement);
            expect((ast.statements[0] as AssignmentStatement).value).instanceof(AALiteralExpression);
            let literalExpression = (ast.statements[0] as AssignmentStatement).value as AALiteralExpression;
            expect((literalExpression.elements[0] as AAMemberExpression).tokens.key.text).is.equal('"v1"');
            expect((literalExpression.elements[0] as any).value).instanceOf(TernaryExpression);
            expect((literalExpression.elements[1] as AAMemberExpression).tokens.key.text).is.equal('"v2"');
            expect((literalExpression.elements[1] as any).value).instanceOf(LiteralExpression);
        });

        it(`in for each`, () => {
            let { ast, diagnostics } = parseBs(
                `for each person in isZombieMode ? zombies : humans
                    ? "person is " ; person
                end for
            `);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements[0]).instanceof(ForEachStatement);
            expect((ast.statements[0] as ForEachStatement).target).instanceof(TernaryExpression);
        });

        it('creates TernaryExpression with missing alternate', () => {
            const { ast } = parseBs(`
                print name = "bob" ? "human":
            `);
            const expr = (ast.statements[0] as PrintStatement).expressions[0];
            expect(expr).to.be.instanceof(TernaryExpression);
            expect(expr).property('alternate').to.be.undefined;
            expect(expr).property('consequent').not.to.be.undefined;
        });

        it('creates TernaryExpression with missing consequent', () => {
            const { ast } = parseBs(`
                print name = "bob" ? : "human"
            `);
            const expr = (ast.statements[0] as PrintStatement).expressions[0];
            expect(expr).to.be.instanceof(TernaryExpression);
            expect(expr).property('consequent').to.be.undefined;
            expect(expr).property('alternate').not.to.be.undefined;
        });
    });

    describe('transpile', () => {
        let rootDir = process.cwd();
        let program: Program;
        let testTranspile = getTestTranspile(() => [program, rootDir]);

        beforeEach(() => {
            program = new Program({ rootDir: rootDir });
        });
        afterEach(() => {
            program.dispose();
        });

        it('transpiles top-level ternary expression', async () => {
            await testTranspile(`
                a += true ? 1 : 2
            `, `
                if true then
                    a += 1
                else
                    a += 2
                end if
            `, undefined, undefined, false);
        });

        it('transpiles ternary in RHS of AssignmentStatement to IfStatement', async () => {
            await testTranspile(`
                sub main()
                    a = true ? 1 : 2
                end sub
            `, `
                sub main()
                    if true then
                        a = 1
                    else
                        a = 2
                    end if
                end sub
            `);
        });

        it('transpiles ternary in RHS of incrementor AssignmentStatement to IfStatement', async () => {
            await testTranspile(`
                sub main()
                    a = 1
                    a += true ? 1 : 2
                end sub
            `, `
                sub main()
                    a = 1
                    if true then
                        a += 1
                    else
                        a += 2
                    end if
                end sub
            `);
        });

        it('transpiles ternary in RHS of DottedSetStatement to IfStatement', async () => {
            await testTranspile(`
                sub main()
                    m.a = true ? 1 : 2
                end sub
            `, `
                sub main()
                    if true then
                        m.a = 1
                    else
                        m.a = 2
                    end if
                end sub
            `);
        });

        it('transpiles ternary in RHS of incrementor DottedSetStatement to IfStatement', async () => {
            await testTranspile(`
                sub main()
                    m.a += true ? 1 : 2
                end sub
            `, `
                sub main()
                    if true then
                        m.a += 1
                    else
                        m.a += 2
                    end if
                end sub
            `);
        });

        it('transpiles ternary in RHS of IndexedSetStatement to IfStatement', async () => {
            await testTranspile(`
                sub main()
                    m["a"] = true ? 1 : 2
                end sub
            `, `
                sub main()
                    if true then
                        m["a"] = 1
                    else
                        m["a"] = 2
                    end if
                end sub
            `);
        });

        it('transpiles ternary in RHS of incrementor IndexedSetStatement to IfStatement', async () => {
            await testTranspile(`
                sub main()
                    m["a"] += true ? 1 : 2
                end sub
            `, `
                sub main()
                    if true then
                        m["a"] += 1
                    else
                        m["a"] += 2
                    end if
                end sub
            `);
        });

        it('uses the proper prefix when aliased package is installed', async () => {
            program.setFile('source/roku_modules/rokucommunity_bslib/bslib.brs', '');
            await testTranspile(`
                sub main()
                    user = {}
                    result = [
                        user = invalid ? "no user" : "logged in"
                    ]
                end sub
            `, `
                sub main()
                    user = {}
                    result = [
                        rokucommunity_bslib_ternary(user = invalid, "no user", "logged in")
                    ]
                end sub
            `);
        });

        it('simple consequents', async () => {
            await testTranspile(`
                sub main()
                    user = {}
                    a = user = invalid ? "no user" : "logged in"
                end sub
            `, `
                sub main()
                    user = {}
                    if user = invalid then
                        a = "no user"
                    else
                        a = "logged in"
                    end if
                end sub
            `);

            await testTranspile(`
                sub main()
                    user = {}
                    a = user = invalid ? 1 : "logged in"
                end sub
            `, `
                sub main()
                    user = {}
                    if user = invalid then
                        a = 1
                    else
                        a = "logged in"
                    end if
                end sub
            `);

            await testTranspile(`
                sub main()
                    user = {}
                    a = user = invalid ? 1.2 : "logged in"
                end sub
            `, `
                sub main()
                    user = {}
                    if user = invalid then
                        a = 1.2
                    else
                        a = "logged in"
                    end if
                end sub
            `);

            await testTranspile(`
                sub main()
                    user = {}
                    a = user = invalid ? {} : "logged in"
                end sub
            `, `
                sub main()
                    user = {}
                    if user = invalid then
                        a = {}
                    else
                        a = "logged in"
                    end if
                end sub
            `);

            await testTranspile(`
                sub main()
                    user = {}
                    a = user = invalid ? [] : "logged in"
                end sub
            `, `
                sub main()
                    user = {}
                    if user = invalid then
                        a = []
                    else
                        a = "logged in"
                    end if
                end sub
            `);
        });

        it('simple alternates', async () => {
            await testTranspile(`
                sub main()
                    user = {}
                    a = user = invalid ? "logged in" : "no user"
                end sub
            `, `
                sub main()
                    user = {}
                    if user = invalid then
                        a = "logged in"
                    else
                        a = "no user"
                    end if
                end sub
            `);

            await testTranspile(`
                sub main()
                    user = {}
                    a = user = invalid ? "logged in" : 1
                end sub
            `, `
                sub main()
                    user = {}
                    if user = invalid then
                        a = "logged in"
                    else
                        a = 1
                    end if
                end sub
            `);

            await testTranspile(`
                sub main()
                    user = {}
                    a = user = invalid ? "logged in" : 1.2
                end sub
            `, `
                sub main()
                    user = {}
                    if user = invalid then
                        a = "logged in"
                    else
                        a = 1.2
                    end if
                end sub
            `);

            await testTranspile(`
                sub main()
                    user = {}
                    a = user = invalid ? "logged in" :  []
                end sub
            `, `
                sub main()
                    user = {}
                    if user = invalid then
                        a = "logged in"
                    else
                        a = []
                    end if
                end sub
            `);

            await testTranspile(`
                sub main()
                    user = {}
                    a = user = invalid ? "logged in" :  {}
                end sub
            `, `
                sub main()
                    user = {}
                    if user = invalid then
                        a = "logged in"
                    else
                        a = {}
                    end if
                end sub
            `);
        });

        it('does not capture restricted OS functions', async () => {
            //failOnDiagnostic=false: the bare `eval("print 1")` triggers the rsg_version=1.2
            //deprecation diagnostic under default settings, which is unrelated to what this test covers.
            await testTranspile(`
                sub main()
                    test(true ? invalid : [
                        createObject("roDeviceInfo")
                        type(true)
                        GetGlobalAA()
                        box(1)
                        run("file.brs", invalid)
                        eval("print 1")
                        GetLastRunCompileError()
                        GetLastRunRuntimeError()
                        Tab(1)
                        Pos(0)
                    ])
                end sub
                sub test(p1)
                end sub
            `, `
                sub main()
                    test((function(__bsCondition)
                            if __bsCondition then
                                return invalid
                            else
                                return [
                                    createObject("roDeviceInfo")
                                    type(true)
                                    GetGlobalAA()
                                    box(1)
                                    run("file.brs", invalid)
                                    eval("print 1")
                                    GetLastRunCompileError()
                                    GetLastRunRuntimeError()
                                    Tab(1)
                                    Pos(0)
                                ]
                            end if
                        end function)(true))
                end sub

                sub test(p1)
                end sub
            `, 'trim', 'source/main.bs', false);
        });

        it('complex conditions do not cause scope capture', async () => {
            await testTranspile(`
                sub main()
                    a = str(123) = "123" ? true : false
                end sub
            `, `
                sub main()
                    if str(123) = "123" then
                        a = true
                    else
                        a = false
                    end if
                end sub
            `);

            await testTranspile(`
                sub main()
                    a = m.top.service.IsTrue() ? true : false
                end sub
            `, `
                sub main()
                    if m.top.service.IsTrue() then
                        a = true
                    else
                        a = false
                    end if
                end sub
            `);

            await testTranspile(`
                sub test(param1)
                end sub

                sub main()
                    a = test(test(test(test(m.fifth()[123].truthy(1))))) ? true : false
                end sub
            `, `
                sub test(param1)
                end sub

                sub main()
                    if test(test(test(test(m.fifth()[123].truthy(1))))) then
                        a = true
                    else
                        a = false
                    end if
                end sub
            `);
        });

        it('captures scope for function call conseqent', async () => {
            await testTranspile(`
                sub main()
                    zombie = {}
                    result = [
                        zombie.getName() <> invalid ? zombie.GetName() : "zombie"
                    ]
                end sub
            `, `
                sub main()
                    zombie = {}
                    result = [
                        (function(__bsCondition, zombie)
                                if __bsCondition then
                                    return zombie.GetName()
                                else
                                    return "zombie"
                                end if
                            end function)(zombie.getName() <> invalid, zombie)
                    ]
                end sub
            `);
        });

        it('captures scope for function call alternate', async () => {
            await testTranspile(`
                sub main()
                    zombie = {}
                    result = [
                        zombie.getName() = invalid ? "zombie" :  zombie.GetName()
                    ]
                end sub
            `, `
                sub main()
                    zombie = {}
                    result = [
                        (function(__bsCondition, zombie)
                                if __bsCondition then
                                    return "zombie"
                                else
                                    return zombie.GetName()
                                end if
                            end function)(zombie.getName() = invalid, zombie)
                    ]
                end sub
            `);
        });

        it('captures scope for complex consequent', async () => {
            await testTranspile(`
                sub main()
                    settings = {}
                    result = [
                        {} ? m.defaults.getAccount(settings.name) : "no"
                    ]
                end sub
            `, `
                sub main()
                    settings = {}
                    result = [
                        (function(__bsCondition, m, settings)
                                if __bsCondition then
                                    return m.defaults.getAccount(settings.name)
                                else
                                    return "no"
                                end if
                            end function)({}, m, settings)
                    ]
                end sub
            `);
        });

        it('ignores enum variable names for scope capturing', async () => {
            await testTranspile(`
                enum Direction
                    up = "up"
                    down = "down"
                end enum
                sub main()
                    d = Direction.up
                    result = [
                        d = Direction.up ? Direction.up : false
                    ]
                end sub
            `, `
                sub main()
                    d = "up"
                    result = [
                        (function(__bsCondition)
                                if __bsCondition then
                                    return "up"
                                else
                                    return false
                                end if
                            end function)(d = "up")
                    ]
                end sub
            `);
        });

        it('ignores const variable names for scope capturing', async () => {
            await testTranspile(`
                enum Direction
                    up = "up"
                    down = "down"
                end enum
                const UP = "up"
                sub main()
                    d = Direction.up
                    result = [
                        d = Direction.up ? UP : Direction.down
                    ]
                end sub
            `, `
                sub main()
                    d = "up"
                    result = [
                        (function(__bsCondition)
                                if __bsCondition then
                                    return "up"
                                else
                                    return "down"
                                end if
                            end function)(d = "up")
                    ]
                end sub
            `);
        });

        describe('namespace names in scope capturing', () => {
            beforeEach(() => {
                program.setFile('source/lib.bs', `
                    namespace promises
                        function isPromise(value)
                            return false
                        end function
                        function resolve(value)
                            return value
                        end function
                    end namespace
                    namespace alpha.beta
                        function isReady(value)
                            return true
                        end function
                        function getValue()
                            return 1
                        end function
                        class Thing
                        end class
                    end namespace
                `);
            });

            it('does not capture a namespace', async () => {
                await testTranspile(`
                    sub main(value)
                        print promises.isPromise(value) ? value : promises.resolve(value)
                    end sub
                `, `
                    sub main(value)
                        print (function(__bsCondition, value)
                                if __bsCondition then
                                    return value
                                else
                                    return promises_resolve(value)
                                end if
                            end function)(promises_isPromise(value), value)
                    end sub
                `);
            });

            it('does not capture a nested namespace', async () => {
                await testTranspile(`
                    sub main(value)
                        print alpha.beta.isReady(value) ? alpha.beta.getValue() : value
                    end sub
                `, `
                    sub main(value)
                        print (function(__bsCondition, value)
                                if __bsCondition then
                                    return alpha_beta_getValue()
                                else
                                    return value
                                end if
                            end function)(alpha_beta_isReady(value), value)
                    end sub
                `);
            });

            it('does not capture the namespace of a namespaced class', async () => {
                await testTranspile(`
                    sub main(value)
                        print value.ok ? new alpha.beta.Thing() : invalid
                    end sub
                `, `
                    sub main(value)
                        print (function(__bsCondition)
                                if __bsCondition then
                                    return alpha_beta_Thing()
                                else
                                    return invalid
                                end if
                            end function)(value.ok)
                    end sub
                `);
            });

            it('still captures a parameter that shadows a namespace name', async () => {
                await testTranspile(`
                    sub main(promises, value)
                        print value.ok ? promises : value.fallback()
                    end sub
                `, `
                    sub main(promises, value)
                        print (function(__bsCondition, promises, value)
                                if __bsCondition then
                                    return promises
                                else
                                    return value.fallback()
                                end if
                            end function)(value.ok, promises, value)
                    end sub
                `);
            });

            it('still captures a local variable that shadows a namespace name', async () => {
                await testTranspile(`
                    sub main(value)
                        promises = [1, 2]
                        print value.ok ? promises : value.fallback()
                    end sub
                `, `
                    sub main(value)
                        promises = [
                            1
                            2
                        ]
                        print (function(__bsCondition, promises, value)
                                if __bsCondition then
                                    return promises
                                else
                                    return value.fallback()
                                end if
                            end function)(value.ok, promises, value)
                    end sub
                `);
            });

            it('still captures a shadowing parameter used with a dotted get', async () => {
                await testTranspile(`
                    sub main(promises as object, value)
                        print value.ok ? promises.first : value.fallback()
                    end sub
                `, `
                    sub main(promises as object, value)
                        print (function(__bsCondition, promises, value)
                                if __bsCondition then
                                    return promises.first
                                else
                                    return value.fallback()
                                end if
                            end function)(value.ok, promises, value)
                    end sub
                `);
            });
        });

        it('supports scope-captured outer, and simple inner', async () => {
            await testTranspile(
                `
                    sub main()
                        zombie = {}
                        human = {}
                        result = zombie <> invalid ? zombie.Attack(human <> invalid ? human: zombie) : "zombie"
                    end sub
                `,
                `
                    sub main()
                        zombie = {}
                        human = {}
                        if zombie <> invalid then
                            result = zombie.Attack(bslib_ternary(human <> invalid, human, zombie))
                        else
                            result = "zombie"
                        end if
                    end sub
                `
            );
        });

        it('supports nested ternary in assignment', async () => {
            await testTranspile(
                `
                    sub main()
                        result = true ? (false ? "one" : "two") : "three"
                    end sub
                `,
                `
                    sub main()
                        if true then
                            if false then
                                result = "one"
                            else
                                result = "two"
                            end if
                        else
                            result = "three"
                        end if
                    end sub
                `
            );
        });

        it('supports nested ternary in DottedSet', async () => {
            await testTranspile(
                `
                    sub main()
                        m.result = true ? (false ? "one" : "two") : "three"
                    end sub
                `,
                `
                    sub main()
                        if true then
                            if false then
                                m.result = "one"
                            else
                                m.result = "two"
                            end if
                        else
                            m.result = "three"
                        end if
                    end sub
                `
            );
        });

        it('supports nested ternary in IndexedSet', async () => {
            await testTranspile(
                `
                    sub main()
                        m["result"] = true ? (false ? "one" : "two") : "three"
                    end sub
                `,
                `
                    sub main()
                        if true then
                            if false then
                                m["result"] = "one"
                            else
                                m["result"] = "two"
                            end if
                        else
                            m["result"] = "three"
                        end if
                    end sub
                `
            );
        });

        it('supports ternary in indexedSet key', async () => {
            await testTranspile(
                `
                    sub main()
                        m[m.isShiftPressed ? "a" : "b"] = 0
                        m[m.useAltKey ? m.altKey : m.key] = 1
                    end sub
                `,
                `
                    sub main()
                        m[bslib_ternary(m.isShiftPressed, "a", "b")] = 0
                        m[(function(__bsCondition, m)
                                if __bsCondition then
                                    return m.altKey
                                else
                                    return m.key
                                end if
                            end function)(m.useAltKey, m)] = 1
                    end sub
                `
            );
        });

        it('supports scope-captured outer, and simple inner', async () => {
            await testTranspile(
                `
                    sub main()
                        zombie = {}
                        human = {}
                        result = [
                            zombie <> invalid ? zombie.Attack(human <> invalid ? human: zombie) : "zombie"
                        ]
                    end sub
                `,
                `
                    sub main()
                        zombie = {}
                        human = {}
                        result = [
                            (function(__bsCondition, human, zombie)
                                    if __bsCondition then
                                        return zombie.Attack(bslib_ternary(human <> invalid, human, zombie))
                                    else
                                        return "zombie"
                                    end if
                                end function)(zombie <> invalid, human, zombie)
                        ]
                    end sub
                `
            );
        });

        it('uses scope capture for property access', async () => {
            await testTranspile(
                `
                    sub main()
                        person = {}
                        result = [
                            person <> invalid ? person.name : "John Doe"
                        ]
                    end sub
                    `,
                `
                    sub main()
                        person = {}
                        result = [
                            (function(__bsCondition, person)
                                    if __bsCondition then
                                        return person.name
                                    else
                                        return "John Doe"
                                    end if
                                end function)(person <> invalid, person)
                        ]
                    end sub
                `
            );
        });

        it('short-circuits indexed get branches when not a simple assignment', async () => {
            await testTranspile(
                `print str(q ? 1 : cfg["key"])`,
                'print str((function(__bsCondition, cfg)\n' +
                '        if __bsCondition then\n' +
                '            return 1\n' +
                '        else\n' +
                '            return cfg["key"]\n' +
                '        end if\n' +
                '    end function)(q, cfg))'
                , 'none', undefined, false);
        });

        it('uses bslib_ternary for plain variables and literals', async () => {
            await testTranspile(
                `print q ? name : "nobody"`,
                `print bslib_ternary(q, name, "nobody")`
                , 'none', undefined, false);
        });

        it('transpiles ternary in a ReturnStatement to IfStatement', async () => {
            await testTranspile(`
                function main(q, name)
                    return q ? name : "nobody"
                end function
            `, `
                function main(q, name)
                    if q then
                        return name
                    else
                        return "nobody"
                    end if
                end function
            `);
        });

        it('transpiles parenthesized ternary with complex branches in a ReturnStatement to IfStatement', async () => {
            await testTranspile(`
                function main(user)
                    return (user.isAdmin ? user.getAdminName() : user.name)
                end function
            `, `
                function main(user)
                    if user.isAdmin then
                        return user.getAdminName()
                    else
                        return user.name
                    end if
                end function
            `);
        });

        it('leaves a ternary that is only part of the return value inline', async () => {
            await testTranspile(`
                function main(q)
                    return type(q ? 1 : 2)
                end function
            `, `
                function main(q)
                    return type(bslib_ternary(q, 1, 2))
                end function
            `);
        });

        it('uses `invalid` for missing branches when transpiling to IfStatement', async () => {
            await testTranspile(`
                function main(q)
                    x = q ? : "b"
                    m.x = q ? "a" :
                    return q ? "a" :
                end function
            `, `
                function main(q)
                    if q then
                        x = invalid
                    else
                        x = "b"
                    end if
                    if q then
                        m.x = "a"
                    else
                        m.x = invalid
                    end if
                    if q then
                        return "a"
                    else
                        return invalid
                    end if
                end function
            `, 'trim', undefined, false);
        });

        it('uses `invalid` in place of missing consequent ', async () => {
            await testTranspile(
                `print name = "bob" ? :"zombie"`,
                `print bslib_ternary(name = "bob", invalid, "zombie")`
                , 'none', undefined, false);
        });

        it('uses `invalid` in place of missing alternate ', async () => {
            await testTranspile(
                `print name = "bob" ? "human"`,
                `print bslib_ternary(name = "bob", "human", invalid)`
                , 'none', undefined, false);
        });

        it('uses `invalid` in place of missing alternate and consequent ', async () => {
            await testTranspile(
                `print name = "bob" ?:`,
                `print bslib_ternary(name = "bob", invalid, invalid)`
                , 'none', undefined, false);
        });
    });
});

function parseBs(text: string) {
    return Parser.parse(text, { mode: ParseMode.BrighterScript });
}
