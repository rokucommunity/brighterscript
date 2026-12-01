import { expect, assert } from '../chai-config.spec';
import { Lexer } from '../lexer/Lexer';
import { ReservedWords, TokenKind } from '../lexer/TokenKind';
import type { AAMemberExpression, BinaryExpression, GroupingExpression, InlineInterfaceExpression, LiteralExpression, TypecastExpression, TypeExpression, UnaryExpression } from './Expression';
import { TernaryExpression, NewExpression, IndexedGetExpression, DottedGetExpression, XmlAttributeGetExpression, CallfuncExpression, AnnotationExpression, CallExpression, FunctionExpression, VariableExpression } from './Expression';
import { Parser, ParseMode } from './Parser';
import type { AliasStatement, AssignmentStatement, ClassStatement, ConditionalCompileConstStatement, ConditionalCompileErrorStatement, ExitStatement, ForStatement, IfStatement, InterfaceStatement, ReturnStatement, TypecastStatement, TypeStatement } from './Statement';
import { PrintStatement, FunctionStatement, NamespaceStatement, ImportStatement, Block, ConditionalCompileStatement } from './Statement';
import { Range } from 'vscode-languageserver';
import { DiagnosticMessages } from '../DiagnosticMessages';
import { isAliasStatement, isAssignmentStatement, isBinaryExpression, isBlock, isBody, isCallExpression, isCallfuncExpression, isClassStatement, isConditionalCompileConstStatement, isConditionalCompileErrorStatement, isConditionalCompileStatement, isDottedGetExpression, isExitStatement, isExpression, isExpressionStatement, isFunctionStatement, isGroupingExpression, isIfStatement, isIndexedGetExpression, isInlineInterfaceExpression, isInterfaceStatement, isLiteralExpression, isNamespaceStatement, isPrintStatement, isTypecastExpression, isTypecastStatement, isTypeExpression, isTypeStatement, isUnaryExpression, isVariableExpression } from '../astUtils/reflection';
import { expectDiagnostics, expectDiagnosticsIncludes, expectTypeToBe, expectZeroDiagnostics, getDiagnosticRange, rootDir } from '../testHelpers.spec';
import { createVisitor, WalkMode } from '../astUtils/visitors';
import type { Expression, Statement } from './AstNode';
import { SymbolTypeFlag } from '../SymbolTypeFlag';
import { IntegerType } from '../types/IntegerType';
import { FloatType } from '../types/FloatType';
import { StringType } from '../types/StringType';
import { ArrayType, DynamicType, UnionType } from '../types';
import { standardizePath as s, util } from '../util';
import { InlineInterfaceType } from '../types/InlineInterfaceType';

describe('parser', () => {
    it('emits empty object when empty token list is provided', () => {
        let { ast, diagnostics } = Parser.parse([]);
        expect(isBody(ast)).to.be.true;
        expect(ast.statements).to.be.empty;
        expect(diagnostics).to.be.empty;
    });

    describe('callfunc operator', () => {
        it('is not allowed in brightscript mode', () => {
            let parser = parse(`
                sub main(node as dynamic)
                    node@.doSomething(1, 2)
                end sub
            `, ParseMode.BrightScript);
            expect(
                parser.diagnostics[0]?.message
            ).to.equal(
                DiagnosticMessages.bsFeatureNotSupportedInBrsFiles('callfunc operator').message
            );
        });

        it('does not cause parse errors', () => {
            let parser = parse(`
                sub main(node as dynamic)
                    node@.doSomething(1, 2)
                end sub
            `, ParseMode.BrighterScript);
            expect(parser.diagnostics[0]?.message).not.to.exist;
            expect((parser as any).ast.statements[0]?.func?.body?.statements[0]?.expression).to.be.instanceof(CallfuncExpression);
        });
    });

    it('flags function names with invalid characters', () => {
        const { diagnostics } = Parser.parse(`
            function alpha$() : end function
            function beta%() : end function
            function charlie!() : end function
            function delta#() : end function
            function echo&() : end function
        `);
        expectDiagnostics(diagnostics, [
            DiagnosticMessages.invalidIdentifier('alpha$', '$'),
            DiagnosticMessages.invalidIdentifier('beta%', '%'),
            DiagnosticMessages.invalidIdentifier('charlie!', '!'),
            DiagnosticMessages.invalidIdentifier('delta#', '#'),
            DiagnosticMessages.invalidIdentifier('echo&', '&')
        ]);
    });

    describe('optional chaining operator', () => {
        function getExpression<T>(text: string, options?: { matcher?: any; parseMode?: ParseMode }) {
            const parser = parse(text, options?.parseMode);
            expectZeroDiagnostics(parser);
            const expressions = parser.ast.findChildren<Expression>(isExpression);
            if (options?.matcher) {
                return expressions.find(options.matcher) as unknown as T;
            } else {
                return expressions[0] as unknown as T;
            }
        }
        it('works for ?.', () => {
            const expression = getExpression<DottedGetExpression>(`value = person?.name`);
            expect(expression).to.be.instanceOf(DottedGetExpression);
            expect(expression.tokens.dot.kind).to.eql(TokenKind.QuestionDot);
        });

        it('works for ?[', () => {
            const expression = getExpression<IndexedGetExpression>(`value = person?["name"]`, { matcher: isIndexedGetExpression });
            expect(expression).to.be.instanceOf(IndexedGetExpression);
            expect(expression.tokens.openingSquare.kind).to.eql(TokenKind.QuestionLeftSquare);
            expect(expression.tokens.questionDot).not.to.exist;
        });

        it('works for ?.[', () => {
            const expression = getExpression<IndexedGetExpression>(`value = person?.["name"]`, { matcher: isIndexedGetExpression });
            expect(expression).to.be.instanceOf(IndexedGetExpression);
            expect(expression.tokens.openingSquare.kind).to.eql(TokenKind.LeftSquareBracket);
            expect(expression.tokens.questionDot?.kind).to.eql(TokenKind.QuestionDot);
        });

        it('works for ?@', () => {
            const expression = getExpression<XmlAttributeGetExpression>(`value = someXml?@someAttr`);
            expect(expression).to.be.instanceOf(XmlAttributeGetExpression);
            expect(expression.tokens.at.kind).to.eql(TokenKind.QuestionAt);
        });

        it('works for ?(', () => {
            const expression = getExpression<CallExpression>(`value = person.getName?()`);
            expect(expression).to.be.instanceOf(CallExpression);
            expect(expression.tokens.openingParen.kind).to.eql(TokenKind.QuestionLeftParen);
        });

        it('works for print statements using question mark', () => {
            const { ast } = parse(`
                ?[1]
                ?(1+1)
            `);
            expect(ast.statements[0]).to.be.instanceOf(PrintStatement);
            expect(ast.statements[1]).to.be.instanceOf(PrintStatement);
        });

        //TODO enable this once we properly parse IIFEs
        it.skip('works for ?( in anonymous function', () => {
            const expression = getExpression<CallExpression>(`thing = (function() : end function)?()`);
            expect(expression).to.be.instanceOf(CallExpression);
            expect(expression.tokens.openingParen.kind).to.eql(TokenKind.QuestionLeftParen);
        });

        it('works for ?( in new call', () => {
            const expression = getExpression<NewExpression>(`thing = new Person?()`, { parseMode: ParseMode.BrighterScript });
            expect(expression).to.be.instanceOf(NewExpression);
            expect(expression.call.tokens.openingParen.kind).to.eql(TokenKind.QuestionLeftParen);
        });

        it('distinguishes between optional chaining and ternary expression', () => {
            const parser = parse(`
                sub main()
                    name = person?["name"]
                    isTrue = true
                    key = isTrue ? ["name"] : ["age"]
                end sub
            `, ParseMode.BrighterScript);
            const assignmentStatements = parser.ast.findChildren<AssignmentStatement>(isAssignmentStatement);
            expect(assignmentStatements[0].value).is.instanceof(IndexedGetExpression);
            expect(assignmentStatements[2].value).is.instanceof(TernaryExpression);
        });

        it('distinguishes between optional chaining and ternary expression', () => {
            const parser = parse(`
                sub main()
                    'optional chain. the lack of whitespace between ? and [ matters
                    key = isTrue ?["name"] : getDefault()
                    'ternary
                    key = isTrue ? ["name"] : getDefault()
                end sub
            `, ParseMode.BrighterScript);
            const assignmentStatements = parser.ast.findChildren<AssignmentStatement>(isAssignmentStatement);
            expect(assignmentStatements[0].value).is.instanceof(IndexedGetExpression);
            expect(assignmentStatements[1].value).is.instanceof(TernaryExpression);
        });
    });

    describe('diagnostic locations', () => {
        it('tracks basic diagnostic locations', () => {
            expect(parse(`
                sub main()
                    call()a
                end sub
            `).diagnostics.map(x => rangeToArray(getDiagnosticRange(x)))).to.eql([
                [2, 26, 2, 27],
                [2, 27, 2, 28]
            ]);
        });

        it.skip('handles edge cases', () => {
            let diagnostics = parse(`
                function BuildCommit()
                    return "6c5cdf1"
                end functionasdf
            `).diagnostics;
            expect(diagnostics[0]?.message).to.exist.and.to.eql(
                DiagnosticMessages.expectedStatement().message
            );

            expect(getDiagnosticRange(diagnostics[0])).to.eql(
                Range.create(3, 20, 3, 32)
            );
        });
    });

    describe('parse', () => {
        it('supports ungrouped iife in assignment', () => {
            const parser = parse(`
                sub main()
                    result = sub()
                    end sub()
                    result = function()
                    end function()
                end sub
            `);
            expectZeroDiagnostics(parser);
        });

        it('supports grouped iife in assignment', () => {
            const parser = parse(`
                sub main()
                    result = (sub()
                    end sub)()
                    result = (function()
                    end function)()
                end sub
            `);
            expectZeroDiagnostics(parser);
        });

        it('supports returning iife call', () => {
            const parser = parse(`
                sub main()
                    return (sub()
                    end sub)()
                end sub
            `);
            expectZeroDiagnostics(parser);
        });

        it('supports using "interface" as parameter name', () => {
            expect(parse(`
                sub main(interface as object)
                end sub
            `, ParseMode.BrighterScript).diagnostics[0]?.message).not.to.exist;
        });

        it('does not scrap the entire function when encountering unknown parameter type', () => {
            const parser = parse(`
                sub test(param1 as unknownType)
                end sub
            `, ParseMode.BrighterScript);
            // type validation happens at scope validation, not at the parser
            expectZeroDiagnostics(parser);
            expect(
                isFunctionStatement(parser.ast.statements[0])
            ).to.be.true;
        });

        it('does not scrap the entire function when encountering unknown parameter type in brightscript mode', () => {
            const parser = parse(`
                sub test(param1 as unknownType)
                end sub
            `, ParseMode.BrightScript);
            // type validation happens at scope validation, not at the parser
            expectDiagnosticsIncludes(parser, DiagnosticMessages.bsFeatureNotSupportedInBrsFiles('custom types'));
            expect(
                isFunctionStatement(parser.ast.statements[0])
            ).to.be.true;
        });

        it('adds diagnostics when missing end for statements', () => {
            let parser = parse(`
                sub test1(x)
                    for each item in x
                        print item
                 end sub
            `, ParseMode.BrightScript);
            expectDiagnosticsIncludes(parser, [
                DiagnosticMessages.expectedEndForOrNextToTerminateForLoop('for each')
            ]);

            parser = parse(`
                sub test2()
                    for i = 0 to 10
                        print i
                 end sub
            `, ParseMode.BrightScript);
            expectDiagnosticsIncludes(parser, [
                DiagnosticMessages.expectedEndForOrNextToTerminateForLoop('for')
            ]);

            parser = parse(`
                sub test3(x )
                    for each item in x
                        print item
                    next

                    for i = 0 to 10
                        print i
                    next ' next works the same as "end for"
                 end sub
            `, ParseMode.BrightScript);
            expectZeroDiagnostics(parser);
        });

        it('does not allow return type as invalid', () => {
            let parser = parse(`
                function test(x) as invalid
                    return invalid
                 end function
            `, ParseMode.BrighterScript);
            expectDiagnosticsIncludes(parser, [
                DiagnosticMessages.expectedIdentifier('as').message
            ]);
        });

        it('does not allow param type as invalid', () => {
            let parser = parse(`
                function test(x as invalid)
                    return invalid
                 end function
            `, ParseMode.BrighterScript);
            expectDiagnosticsIncludes(parser, [
                DiagnosticMessages.expectedIdentifier('as').message
            ]);
        });

        it('validates when theres a fraction hex', () => {
            let parser = parse(`
                function test()
                    x = &HFF.01234
                    return x
                end function
            `);

            expectDiagnostics(parser, [
                DiagnosticMessages.expectedStatement(),
                DiagnosticMessages.expectedNewlineOrColon()
            ]);
        });

        it('allows print statement with hex followed by dot <number>', () => {
            let parser = parse(`
                function test()
                    print  &HFF.01234
                end function
            `);

            expectZeroDiagnostics(parser);
        });

        describe('namespace', () => {
            it('allows namespaces declared inside other namespaces', () => {
                const parser = parse(`
                    namespace Level1
                        namespace Level2.Level3
                            sub main()
                            end sub
                        end namespace
                    end namespace
                `, ParseMode.BrighterScript);
                expectZeroDiagnostics(parser);
                // We expect these names to be "as given" in this context, because we aren't evaluating a full program.
                const namespaceStatements = parser.ast.findChildren<NamespaceStatement>(isNamespaceStatement);
                expect(namespaceStatements.map(statement => statement.getName(ParseMode.BrighterScript))).to.have.deep.members([
                    'Level1.Level2.Level3',
                    'Level1'
                ]);
            });
            it('parses empty namespace', () => {
                let { ast, diagnostics } =
                    parse(`
                        namespace Name.Space
                        end namespace
                    `, ParseMode.BrighterScript);
                expect(diagnostics[0]?.message).not.to.exist;
                expect(ast.statements[0]).to.be.instanceof(NamespaceStatement);
            });
            it('includes body', () => {
                let { ast, diagnostics } =
                    parse(`
                        namespace Name.Space
                            sub main()
                            end sub
                        end namespace
                    `, ParseMode.BrighterScript);
                expect(diagnostics[0]?.message).not.to.exist;
                expect(ast.statements[0]).to.be.instanceof(NamespaceStatement);
                expect((ast.statements[0] as NamespaceStatement).body.statements[0]).to.be.instanceof(FunctionStatement);
            });
            it('supports comments and newlines', () => {
                let { diagnostics } =
                    parse(`
                        namespace Name.Space 'comment

                        'comment

                            sub main() 'comment
                            end sub 'comment
                            'comment

                            'comment
                        end namespace 'comment
                    `, ParseMode.BrighterScript);
                expect(diagnostics[0]?.message).not.to.exist;
            });

            it('catches missing name', () => {
                let { diagnostics } =
                    parse(`
                        namespace
                        end namespace
                    `, ParseMode.BrighterScript);
                expect(diagnostics[0]?.message).to.equal(
                    DiagnosticMessages.expectedIdentifier('namespace').message
                );
            });

            it('recovers after missing `end namespace`', () => {
                let parser = parse(`
                    namespace Name.Space
                        sub main()
                        end sub
                `, ParseMode.BrighterScript);
                expect(parser.ast.statements[0]).to.be.instanceof(NamespaceStatement);

                expect(parser.diagnostics[0]?.message).to.equal(
                    DiagnosticMessages.couldNotFindMatchingEndKeyword('namespace').message
                );

                expect((parser.ast.statements[0] as NamespaceStatement)?.body?.statements[0]).to.be.instanceof(FunctionStatement);
            });

            it('adds diagnostic when encountering namespace in brightscript mode', () => {
                let parser = Parser.parse(`
                    namespace Name.Space
                    end namespace
                `);
                expect(parser.diagnostics[0]?.message).to.equal(
                    DiagnosticMessages.bsFeatureNotSupportedInBrsFiles('namespace').message
                );
            });
        });

        it('supports << operator', () => {
            expect(parse(`
                sub main()
                    print ((r << 24) + (g << 16) + (b << 8) + a)
                end sub
            `).diagnostics[0]?.message).not.to.exist;
        });

        it('supports >> operator', () => {
            expect(parse(`
                sub main()
                    print ((r >> 24) + (g >> 16) + (b >> 8) + a)
                end sub
            `).diagnostics[0]?.message).not.to.exist;
        });

        it('allows global function names with same as token to be called', () => {
            expect(parse(`
                sub main()
                    print string(123)
                end sub
            `).diagnostics[0]?.message).not.to.exist;
        });

        it('supports @ symbol between names', () => {
            let parser = parse(`
                sub main()
                    firstName = personXml@firstName
                    age = personXml.firstChild@age
                end sub
            `);
            expect(parser.diagnostics[0]?.message).to.not.exist;

            let assignments = (parser.ast.statements[0] as FunctionStatement).func.body.statements as AssignmentStatement[];
            let first = assignments[0].value as XmlAttributeGetExpression;
            expect(first).to.be.instanceof(XmlAttributeGetExpression);
            expect(first.tokens.name.text).to.equal('firstName');
            expect(first.tokens.at.text).to.equal('@');
            expect((first.obj as any).tokens.name.text).to.equal('personXml');

            let second = assignments[1].value as XmlAttributeGetExpression;
            expect(second).to.be.instanceof(XmlAttributeGetExpression);
            expect(second.tokens.name.text).to.equal('age');
            expect(second.tokens.at.text).to.equal('@');
            expect((second.obj as any).tokens.name.text).to.equal('firstChild');
        });

        it('does not allow chaining of @ symbols', () => {
            let parser = parse(`
                sub main()
                    personXml = invalid
                    name = personXml@name@age@shoeSize
                end sub
            `);
            expect(parser.diagnostics).not.to.be.empty;
        });
        it('unknown function type does not invalidate rest of function', () => {
            let { ast, diagnostics } = parse(`
                function log() as UNKNOWN_TYPE
                end function
            `, ParseMode.BrightScript);
            expectDiagnosticsIncludes(diagnostics, DiagnosticMessages.bsFeatureNotSupportedInBrsFiles('custom types').message); // type validation happens at scope validation step
            expect(ast.statements[0]).to.exist;
        });
        it('unknown function type is not a problem in Brighterscript mode', () => {
            let { ast, diagnostics } = parse(`
                function log() as UNKNOWN_TYPE
                end function
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements[0]).to.exist;
        });
        it('allows namespaced function type in Brighterscript mode', () => {
            let { ast, diagnostics } = parse(`
                function log() as SOME_NAMESPACE.UNKNOWN_TYPE
                end function
            `, ParseMode.BrighterScript);
            expect(diagnostics.length).to.equal(0);
            expect(ast.statements[0]).to.exist;
        });
        it('allows custom parameter types in BrighterscriptMode', () => {
            let { ast, diagnostics } = parse(`
                sub foo(value as UNKNOWN_TYPE)
                end sub
            `, ParseMode.BrighterScript);
            expect(diagnostics.length).to.equal(0);
            expect(ast.statements[0]).to.exist;
        });
        it('does cause diagnostics when custom parameter types are used in Brightscript Mode', () => {
            let { diagnostics } = parse(`
                sub foo(value as UNKNOWN_TYPE)
                end sub
            `, ParseMode.BrightScript);
            expectDiagnosticsIncludes(diagnostics, DiagnosticMessages.bsFeatureNotSupportedInBrsFiles('custom types').message);
        });
        it('allows custom namespaced parameter types in BrighterscriptMode', () => {
            let { ast, diagnostics } = parse(`
                sub foo(value as SOME_NAMESPACE.UNKNOWN_TYPE)
                end sub
            `, ParseMode.BrighterScript);
            expect(diagnostics.length).to.equal(0);
            expect(ast.statements[0]).to.exist;
        });

        it('works with conditionals', () => {
            expect(parse(`
                function printNumber()
                    if true then
                        print 1
                    else if true
                        return false
                    end if
                end function
            `).diagnostics[0]?.message).not.to.exist;
        });

        it('supports single-line if statements', () => {
            expect(parse(`If true Then print "error" : Stop`).diagnostics[0]?.message).to.not.exist;
        });

        it('works with excess newlines', () => {
            let { tokens } = Lexer.scan(
                'function boolToNumber() as string\n\n' +
                '   if true then\n\n' +
                '       print 1\n\n' +
                '   elseif true then\n\n' +
                '       print 0\n\n' +
                '   else\n\n' +
                '       print 1\n\n' +
                '   end if\n\n' +
                'end function\n\n'
            );
            expect(Parser.parse(tokens).diagnostics[0]?.message).to.not.exist;
        });
        it('does not invalidate entire file when line ends with a period', () => {
            let { tokens } = Lexer.scan(`
                sub main()
                    person.a
                end sub

            `);
            let { diagnostics } = Parser.parse(tokens) as any;
            expect(diagnostics).to.be.lengthOf(1, 'Error count should be 0');
        });

        it('allows printing object with trailing period', () => {
            let { tokens } = Lexer.scan(`print a.`);
            let { ast, diagnostics } = Parser.parse(tokens);
            let printStatement = ast.statements[0] as PrintStatement;
            expectDiagnosticsIncludes(diagnostics, DiagnosticMessages.expectedIdentifier());
            expect(printStatement).to.be.instanceof(PrintStatement);
            expect(printStatement.expressions[0]).to.be.instanceof(VariableExpression);
        });

        it('allows printing object with trailing period with multiple dotted gets', () => {
            let { tokens } = Lexer.scan(`print a.b.`);
            let { ast, diagnostics } = Parser.parse(tokens);
            let printStatement = ast.statements[0] as PrintStatement;
            expectDiagnosticsIncludes(diagnostics, DiagnosticMessages.expectedIdentifier());
            expect(printStatement).to.be.instanceof(PrintStatement);
            expect(printStatement.expressions[0]).to.be.instanceof(DottedGetExpression);
        });

        describe('incomplete statements in the ast', () => {
            it('adds variable expressions to the ast', () => {
                let { tokens } = Lexer.scan(`
                    function a()
                        NameA.
                    end function

                    namespace NameA
                        sub noop()
                        end sub
                    end namespace
                `);
                let { ast, diagnostics } = Parser.parse(tokens) as any;
                expectDiagnosticsIncludes(diagnostics, DiagnosticMessages.expectedStatement());
                let stmt = ast.statements[0].func.body.statements[0];

                expect(isExpressionStatement(stmt)).to.be.true;
                expect(isVariableExpression((stmt).expression)).to.be.true;
                expect(stmt.expression.tokens.name.text).to.equal('NameA');
            });

            it('adds unended call statements', () => {
                let { tokens } = Lexer.scan(`
                    function a()
                        lcase(
                    end function
                `);
                let { ast } = Parser.parse(tokens) as any;
                let stmt = ast.statements[0].func.body.statements[0];

                expect(isExpressionStatement(stmt)).to.be.true;
                expect(isCallExpression((stmt).expression)).to.be.true;
                expect(stmt.expression.callee.tokens.name.text).to.equal('lcase');
            });

            it('adds unended indexed get statements', () => {
                let { tokens } = Lexer.scan(`
                    function a()
                        nums[
                    end function

                    const nums = [1, 2, 3]
                `);
                let { ast } = Parser.parse(tokens) as any;
                let stmt = ast.statements[0].func.body.statements[0];

                expect(isExpressionStatement(stmt)).to.be.true;
                expect(isIndexedGetExpression((stmt).expression)).to.be.true;
                expect(stmt.expression.obj.tokens.name.text).to.equal('nums');
            });

            it('adds dotted gets', () => {
                let { tokens } = Lexer.scan(`
                    function foo(a as KlassA)
                        a.b.
                    end function

                    class KlassA
                        b as KlassB
                    end class

                    class KlassB
                        sub noop()
                        end sub
                    end class
                `);
                let { ast } = Parser.parse(tokens) as any;
                let stmt = ast.statements[0].func.body.statements[0];

                expect(isExpressionStatement(stmt)).to.be.true;
                expect(isDottedGetExpression((stmt).expression)).to.be.true;
                expect(stmt.expression.obj.tokens.name.text).to.equal('a');
                expect(stmt.expression.tokens.name.text).to.equal('b');
            });

            it('adds function statement with missing type after as', () => {
                let parser = parse(`
                    sub foo(thing as  )
                        print thing
                    end sub
                `, ParseMode.BrighterScript);
                expect(parser.diagnostics[0]?.message).to.exist;
                expect(parser.ast.statements[0]).to.be.instanceof(FunctionStatement);
            });

            it('adds binary expressions to the ast', () => {
                let { tokens } = Lexer.scan(`
                    function a(x, y)
                        1 or 2
                        x * y
                        x + y
                        x - y
                    end function
                `);
                let { ast, diagnostics } = Parser.parse(tokens) as any;
                expectDiagnosticsIncludes(diagnostics, DiagnosticMessages.expectedStatement());
                for (const stmt of ast.statements[0].func.body.statements) {
                    expect(isExpressionStatement(stmt)).to.be.true;
                    expect(isBinaryExpression((stmt).expression)).to.be.true;
                }
            });

            it('adds callfunc expressions', () => {
                let parser = parse(`
                    sub foo(thing)
                        thing@.
                    end sub
                `, ParseMode.BrighterScript);
                expect(parser.diagnostics[0]?.message).to.exist;
                let body = (parser.ast.statements[0] as FunctionStatement).func.body;

                let callFunc = body.findChild<CallExpression>(isCallfuncExpression);
                expect(callFunc).to.exist;
            });

            it('adds if statements', () => {
                let parser = parse(`
                    sub foo(thing)
                        if thing.
                    end sub
                `, ParseMode.BrighterScript);
                expect(parser.diagnostics[0]?.message).to.exist;
                let body = (parser.ast.statements[0] as FunctionStatement).func.body;

                let ifStmt = body.findChild<IfStatement>(isIfStatement);
                expect(ifStmt).to.exist;
            });
        });

        describe('comments', () => {
            it('does not include comments', () => {
                let { tokens } = Lexer.scan(`
                    'line 1
                    'line 2
                    'line 3
                `);
                let { ast, diagnostics } = Parser.parse(tokens) as any;
                expectZeroDiagnostics(diagnostics);

                expect(ast.statements.length).to.equal(0);
            });

            it('does matter if comments separated by newlines', () => {
                let { tokens } = Lexer.scan(`
                    'line 1

                    'line 2

                    'line 3
                `);
                let { ast, diagnostics } = Parser.parse(tokens) as any;
                expectZeroDiagnostics(diagnostics);
                expect(ast.statements).to.be.lengthOf(0);
            });

            it('works after print statement', () => {
                let { tokens } = Lexer.scan(`
                    sub main()
                        print "hi" 'comment 1
                    end sub
                `);
                let { ast, diagnostics } = Parser.parse(tokens);
                expectZeroDiagnostics(diagnostics);

                expect((ast.statements[0] as FunctionStatement).func.body.statements.length).to.equal(1);
            });

            it('declaration-level should be set as leading trivia', () => {
                let { tokens } = Lexer.scan(`
                    'comment 1
                    function a()
                    end function
                    'comment 2
                `);
                let { ast, diagnostics } = Parser.parse(tokens);
                expect(diagnostics).to.be.lengthOf(0, 'Error count should be 0');
                expect(ast.statements[0].leadingTrivia[2].text).to.equal(`'comment 1`);
            });

            it('works in aa literal as its own statement', () => {
                let { tokens } = Lexer.scan(`
                    obj = {
                        "name": true,
                        'comment
                    }
                `);
                let { diagnostics } = Parser.parse(tokens);
                expect(diagnostics).to.be.lengthOf(0, 'Error count should be 0');
            });

            it('parses after function call', () => {
                let { tokens } = Lexer.scan(`
                    sub Main()
                        name = "Hello"
                        DoSomething(name) 'comment 1
                    end sub
                `);
                let { diagnostics } = Parser.parse(tokens) as any;
                expect(diagnostics).to.be.lengthOf(0, 'Should have zero diagnostics');

            });

            it('function', () => {
                let { tokens } = Lexer.scan(`
                    function a() 'comment 1
                        'comment 2
                        num = 1
                        'comment 3
                    end function 'comment 4
                `);
                let { ast, diagnostics } = Parser.parse(tokens) as any;
                expect(diagnostics).to.be.lengthOf(0, 'Should have zero diagnostics');

                expect(ast.statements[0].func.body.statements[0].leadingTrivia.filter(x => x.kind === TokenKind.Comment).map(x => x.text)).members([`'comment 1`, `'comment 2`]);
            });

            it('if statement`', () => {
                let { tokens } = Lexer.scan(`
                    function a()
                        if true then 'comment 1
                            'comment 2
                            print "hello"
                            'comment 3
                        else if true then 'comment 4
                            'comment 5
                            print "hello"
                            'comment 6
                        else 'comment 7
                            'comment 8
                            print "hello"
                            'comment 9
                        end if 'comment 10
                    end function
                `);
                let { ast, diagnostics } = Parser.parse(tokens);
                expect(diagnostics).to.be.lengthOf(0, 'Should have zero diagnostics');
                let fnSmt = ast.statements[0];
                if (isFunctionStatement(fnSmt)) {
                    let ifStmt = fnSmt.func.body.statements[0];
                    if (isIfStatement(ifStmt)) {
                        expectCommentWithText(ifStmt.thenBranch.statements[0], `'comment 1\n'comment 2`);

                        let elseIfBranch = ifStmt.elseBranch!;
                        if (isIfStatement(elseIfBranch)) {
                            expectCommentWithText(elseIfBranch.thenBranch.statements[0], `'comment 4\n'comment 5`);

                            let elseBranch = elseIfBranch.elseBranch!;
                            if (isBlock(elseBranch)) {
                                expectCommentWithText(elseBranch.statements[0], `'comment 7\n'comment 8`);
                            } else {
                                failStatementType(elseBranch, 'Block');
                            }

                        } else {
                            failStatementType(elseIfBranch, 'If');
                        }
                    } else {
                        failStatementType(ifStmt, 'If');
                    }
                } else {
                    failStatementType(fnSmt, 'Function');
                }
            });

            it('while', () => {
                let { tokens } = Lexer.scan(`
                    function a()
                        while true 'comment 1
                            'comment 2
                            print "true"
                            'comment 3
                        end while 'comment 4
                    end function
                `);
                let { ast, diagnostics } = Parser.parse(tokens) as any;
                expect(diagnostics).to.be.lengthOf(0, 'Error count should be zero');
                let stmt = ast.statements[0].func.body.statements[0];

                expectCommentWithText(stmt.body.statements[0], `'comment 1\n'comment 2`);
            });

            it('for', () => {
                let { tokens } = Lexer.scan(`
                    function a()
                        for i = 0 to 10 step 1 'comment 1
                            'comment 2
                            print 1
                            'comment 3
                        end for 'comment 4
                    end function
                `);
                let { ast, diagnostics } = Parser.parse(tokens) as any;
                expect(diagnostics).to.be.lengthOf(0, 'Error count should be zero');
                let stmt = ast.statements[0].func.body.statements[0];

                expectCommentWithText(stmt.body.statements[0], `'comment 1\n'comment 2`);
            });

            it('for each', () => {
                let { tokens } = Lexer.scan(`
                    function a()
                        for each val in [1,2,3] 'comment 1
                            'comment 2
                            print 1
                            'comment 3
                        end for 'comment 4
                    end function
                `);
                let { ast, diagnostics } = Parser.parse(tokens) as any;
                expect(diagnostics).to.be.lengthOf(0, 'Error count should be zero');
                let stmt = ast.statements[0].func.body.statements[0];

                expectCommentWithText(stmt.body.statements[0], `'comment 1\n'comment 2`);
            });

        });
    });

    describe('reservedWords', () => {
        describe('`then`', () => {
            it('is not allowed as a local identifier', () => {
                let { diagnostics } = parse(`
                    sub main()
                        then = true
                    end sub
                `);
                expect(diagnostics).to.be.lengthOf(1);
            });
            it('is allowed as an AA property name', () => {
                let { diagnostics } = parse(`
                    sub main()
                        person = {
                            then: true
                        }
                        person.then = false
                        print person.then
                    end sub
                `);
                expect(diagnostics[0]?.message).not.to.exist;
            });

            it('allows `mod` as an AA literal property', () => {
                const parser = parse(`
                    sub main()
                        person = {
                            mod: true
                        }
                        person.mod = false
                        print person.mod
                    end sub
                `);
                expectZeroDiagnostics(parser);
            });

            it('converts aa literal property TokenKind to Identifier', () => {
                const parser = parse(`
                    sub main()
                        person = {
                            mod: true
                            and: true
                        }
                    end sub
                `);
                expectZeroDiagnostics(parser);
                const elements = [] as AAMemberExpression[];
                parser.ast.walk(createVisitor({
                    AAMemberExpression: (node) => {
                        elements.push(node as any);
                    }
                }), {
                    walkMode: WalkMode.visitAllRecursive
                });

                expect(
                    elements.map(x => x.tokens.key.kind)
                ).to.eql(
                    [TokenKind.Identifier, TokenKind.Identifier]
                );
            });
        });

        it('"end" is not allowed as a local identifier', () => {
            let { diagnostics } = parse(`
                sub main()
                    end = true
                end sub
            `);
            expect(diagnostics).to.be.length.greaterThan(0);
        });
        it('none of them can be used as local variables', () => {
            let reservedWords = new Set(ReservedWords);
            //remove the rem keyword because it's a comment...won't cause error
            reservedWords.delete('rem');
            for (let reservedWord of reservedWords) {
                let { tokens } = Lexer.scan(`
                    sub main()
                        ${reservedWord} = true
                    end sub
                `);
                let { diagnostics } = Parser.parse(tokens);
                expect(diagnostics, `assigning to reserved word "${reservedWord}" should have been an error`).to.be.length.greaterThan(0);
            }
        });

        describe('unreferencable builtins as parameter names', () => {
            it('flags `function f(Box)` (parameter name)', () => {
                let { diagnostics } = parse(`function f(Box)\nend function`);
                expectDiagnostics(diagnostics, [DiagnosticMessages.cannotUseReservedWordAsIdentifier('Box')]);
            });

            it('flags `function f(CreateObject)` (parameter name)', () => {
                let { diagnostics } = parse(`function f(CreateObject)\nend function`);
                expectDiagnostics(diagnostics, [DiagnosticMessages.cannotUseReservedWordAsIdentifier('CreateObject')]);
            });

            it('flags `function f(GetGlobalAA)` (parameter name)', () => {
                let { diagnostics } = parse(`function f(GetGlobalAA)\nend function`);
                expectDiagnostics(diagnostics, [DiagnosticMessages.cannotUseReservedWordAsIdentifier('GetGlobalAA')]);
            });

            it('flags `function f(GetLastRunCompileError)` (parameter name)', () => {
                let { diagnostics } = parse(`function f(GetLastRunCompileError)\nend function`);
                expectDiagnostics(diagnostics, [DiagnosticMessages.cannotUseReservedWordAsIdentifier('GetLastRunCompileError')]);
            });

            it('flags `function f(GetLastRunRunTimeError)` (parameter name)', () => {
                let { diagnostics } = parse(`function f(GetLastRunRunTimeError)\nend function`);
                expectDiagnostics(diagnostics, [DiagnosticMessages.cannotUseReservedWordAsIdentifier('GetLastRunRunTimeError')]);
            });

            it('flags `function f(ObjFun)` (parameter name)', () => {
                let { diagnostics } = parse(`function f(ObjFun)\nend function`);
                expectDiagnostics(diagnostics, [DiagnosticMessages.cannotUseReservedWordAsIdentifier('ObjFun')]);
            });

            it('flags `function f(Pos)` (parameter name)', () => {
                let { diagnostics } = parse(`function f(Pos)\nend function`);
                expectDiagnostics(diagnostics, [DiagnosticMessages.cannotUseReservedWordAsIdentifier('Pos')]);
            });

            it('flags `function f(Run)` (parameter name)', () => {
                let { diagnostics } = parse(`function f(Run)\nend function`);
                expectDiagnostics(diagnostics, [DiagnosticMessages.cannotUseReservedWordAsIdentifier('Run')]);
            });

            it('flags `function f(Tab)` (parameter name)', () => {
                let { diagnostics } = parse(`function f(Tab)\nend function`);
                expectDiagnostics(diagnostics, [DiagnosticMessages.cannotUseReservedWordAsIdentifier('Tab')]);
            });

            it('flags `function f(type)` (parameter name)', () => {
                let { diagnostics } = parse(`function f(type)\nend function`);
                expectDiagnostics(diagnostics, [DiagnosticMessages.cannotUseReservedWordAsIdentifier('type')]);
            });

            it('flags `function f(eval)` (parameter name)', () => {
                let { diagnostics } = parse(`function f(eval)\nend function`);
                expectDiagnostics(diagnostics, [DiagnosticMessages.cannotUseReservedWordAsIdentifier('eval')]);
            });
        });
    });

    describe('import keyword', () => {

        it('parses without errors', () => {
            let { ast, diagnostics } = parse(`
                import "somePath"
            `, ParseMode.BrighterScript);
            expect(diagnostics[0]?.message).not.to.exist;
            expect(ast.statements[0]).to.be.instanceof(ImportStatement);
        });

        it('catches import statements used in brightscript files', () => {
            let { ast, diagnostics } = parse(`
                import "somePath"
            `, ParseMode.BrightScript);
            expect(diagnostics[0]?.message).to.eql(
                DiagnosticMessages.bsFeatureNotSupportedInBrsFiles('import statements').message
            );
            expect(ast.statements[0]).to.be.instanceof(ImportStatement);
        });

        it('catchs missing file path', () => {
            let { ast, diagnostics } = parse(`
                import
            `, ParseMode.BrighterScript);
            expect(diagnostics[0]?.message).to.equal(
                DiagnosticMessages.expectedStringLiteralAfterKeyword('import').message
            );
            expect(ast.statements[0]).to.be.instanceof(ImportStatement);
        });
    });

    describe('Annotations', () => {
        it('parses with error if malformed', () => {
            let { diagnostics } = parse(`
                @
                sub main()
                end sub
            `, ParseMode.BrighterScript);
            expect(diagnostics[0]?.message).to.equal(DiagnosticMessages.unexpectedToken('@').message);
        });

        it('properly handles empty annotation above class method', () => {
            //this code used to cause an infinite loop, so the fact that the test passes/fails on its own is a success!
            let { diagnostics } = parse(`
                class Person
                    @
                    sub new()
                    end sub
                end class
            `, ParseMode.BrighterScript);
            expect(diagnostics[0]?.message).to.equal(DiagnosticMessages.expectedIdentifier().message);
        });

        it('parses with error if annotation is not followed by a statement', () => {
            let { diagnostics } = parse(`
                sub main()
                    @meta2
                end sub
                class MyClass
                    @meta3
                    @meta4
                end class
                @meta1
            `, ParseMode.BrighterScript);
            expect(diagnostics.length).to.equal(4);
            expect(diagnostics[0]?.message).to.equal(
                DiagnosticMessages.unusedAnnotation().message
            );
            expect(diagnostics[1]?.message).to.equal(
                DiagnosticMessages.unusedAnnotation().message
            );
            expect(diagnostics[2]?.message).to.equal(
                DiagnosticMessages.unusedAnnotation().message
            );
            expect(diagnostics[3]?.message).to.equal(
                DiagnosticMessages.unusedAnnotation().message
            );
        });

        it('attaches an annotation to next statement', () => {
            let { ast, diagnostics } = parse(`
                @meta1
                function main()
                end function

                @meta2 sub init()
                end sub
            `, ParseMode.BrighterScript);
            expect(diagnostics[0]?.message).not.to.exist;
            expect(ast.statements[0]).to.be.instanceof(FunctionStatement);
            let fn = ast.statements[0] as FunctionStatement;
            expect(fn.annotations).to.exist;
            expect(fn.annotations![0]).to.be.instanceof(AnnotationExpression);
            expect(fn.annotations![0].tokens.name.text).to.equal('meta1');
            expect(fn.annotations![0].name).to.equal('meta1');

            expect(ast.statements[1]).to.be.instanceof(FunctionStatement);
            fn = ast.statements[1] as FunctionStatement;
            expect(fn.annotations).to.exist;
            expect(fn.annotations![0]).to.be.instanceof(AnnotationExpression);
            expect(fn.annotations![0].tokens.name.text).to.equal('meta2');
        });

        it('attaches annotations inside a function body', () => {
            let { ast, diagnostics } = parse(`
                function main()
                    @meta1
                    print "hello"
                end function
            `, ParseMode.BrighterScript);
            expect(diagnostics[0]?.message).not.to.exist;
            let fn = ast.statements[0] as FunctionStatement;
            let fnStatements = fn.func.body.statements;
            let stat = fnStatements[0];
            expect(stat).to.exist;
            expect(stat.annotations?.length).to.equal(1);
            expect(stat.annotations![0]).to.be.instanceof(AnnotationExpression);
        });

        it('attaches annotations on the same line as a statement inside a function body', () => {
            let { ast, diagnostics } = parse(`
                sub init()
                    @inject m.someChild = {}
                    @inject("name") m.otherChild = {}
                    @inject @observe("itemSelected", "itemFocused") m.someComponent = {}
                    @inject @observe("itemSelected")
                    m.lastComponent = {}
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            const statements = (ast.statements[0] as FunctionStatement).func.body.statements;
            expect(
                statements.map(x => x.annotations?.map(a => a.name))
            ).to.eql([
                ['inject'],
                ['inject'],
                ['inject', 'observe'],
                ['inject', 'observe']
            ]);
        });

        it('still requires a separator between statements that follow a same-line annotation', () => {
            let { diagnostics } = parse(`
                sub init()
                    @inject m.someChild = {} m.otherChild = {}
                end sub
            `, ParseMode.BrighterScript);
            expectDiagnosticsIncludes(diagnostics, [
                DiagnosticMessages.expectedNewlineOrColon()
            ]);
        });

        it('attaches multiple annotations to next statement', () => {
            let { ast, diagnostics } = parse(`
                @meta1
                @meta2 @meta3
                function main()
                end function
            `, ParseMode.BrighterScript);
            expect(diagnostics[0]?.message).not.to.exist;
            expect(ast.statements[0]).to.be.instanceof(FunctionStatement);
            let fn = ast.statements[0] as FunctionStatement;
            expect(fn.annotations).to.exist;
            expect(fn.annotations!.length).to.equal(3);
            expect(fn.annotations![0]).to.be.instanceof(AnnotationExpression);
            expect(fn.annotations![1]).to.be.instanceof(AnnotationExpression);
            expect(fn.annotations![2]).to.be.instanceof(AnnotationExpression);
        });

        it('allows annotations with parameters', () => {
            let { ast, diagnostics } = parse(`
                @meta1("arg", 2, true, { prop: "value" })
                function main()
                end function
            `, ParseMode.BrighterScript);
            expect(diagnostics[0]?.message).not.to.exist;
            let fn = ast.statements[0] as FunctionStatement;
            expect(fn.annotations).to.exist;
            expect(fn.annotations![0]).to.be.instanceof(AnnotationExpression);
            expect(fn.annotations![0].tokens.name.text).to.equal('meta1');
            expect(fn.annotations![0].call).to.be.instanceof(CallExpression);
        });

        it('attaches annotations to a class', () => {
            let { ast, diagnostics } = parse(`
                @meta1
                class MyClass
                    function main()
                        print "hello"
                    end function
                end class
            `, ParseMode.BrighterScript);
            expect(diagnostics[0]?.message).not.to.exist;
            let cs = ast.statements[0] as ClassStatement;
            expect(cs.annotations?.length).to.equal(1);
            expect(cs.annotations![0]).to.be.instanceof(AnnotationExpression);
        });

        it('attaches annotations to multiple clases', () => {
            let { ast, diagnostics } = parse(`
                @meta1
                class MyClass
                    function main()
                        print "hello"
                    end function
                end class
                @meta2
                class MyClass2
                    function main()
                        print "hello"
                    end function
                end class
            `, ParseMode.BrighterScript);
            expect(diagnostics[0]?.message).not.to.exist;
            let cs = ast.statements[0] as ClassStatement;
            expect(cs.annotations?.length).to.equal(1);
            expect(cs.annotations![0]).to.be.instanceof(AnnotationExpression);
            expect(cs.annotations![0].name).to.equal('meta1');
            let cs2 = ast.statements[1] as ClassStatement;
            expect(cs2.annotations?.length).to.equal(1);
            expect(cs2.annotations![0]).to.be.instanceof(AnnotationExpression);
            expect(cs2.annotations![0].name).to.equal('meta2');
        });

        it('attaches annotations to a namespaced class', () => {
            let { ast, diagnostics } = parse(`
                namespace ns
                    @meta1
                    class MyClass
                        function main()
                            print "hello"
                        end function
                    end class
                end namespace
            `, ParseMode.BrighterScript);
            expect(diagnostics[0]?.message).not.to.exist;
            let ns = ast.statements[0] as NamespaceStatement;
            let cs = ns.body.statements[0] as ClassStatement;
            expect(cs.annotations?.length).to.equal(1);
            expect(cs.annotations![0]).to.be.instanceof(AnnotationExpression);
        });

        it('attaches annotations to a namespaced class - multiple', () => {
            let { ast, diagnostics } = parse(`
                namespace ns
                    @meta1
                    class MyClass
                        function main()
                            print "hello"
                        end function
                    end class
                    @meta2
                    class MyClass2
                        function main()
                            print "hello"
                        end function
                    end class
                end namespace
            `, ParseMode.BrighterScript);
            expect(diagnostics[0]?.message).not.to.exist;
            let ns = ast.statements[0] as NamespaceStatement;
            let cs = ns.body.statements[0] as ClassStatement;
            expect(cs.annotations?.length).to.equal(1);
            expect(cs.annotations![0]).to.be.instanceof(AnnotationExpression);
            expect(cs.annotations![0].name).to.equal('meta1');
            let cs2 = ns.body.statements[1] as ClassStatement;
            expect(cs2.annotations?.length).to.equal(1);
            expect(cs2.annotations![0]).to.be.instanceof(AnnotationExpression);
            expect(cs2.annotations![0].name).to.equal('meta2');

        });

        it('attaches annotations to a class constructor', () => {
            let { ast, diagnostics } = parse(`
                class MyClass
                    @meta1
                    function new()
                        print "hello"
                    end function
                    function methodA()
                        print "hello"
                    end function
                end class
            `, ParseMode.BrighterScript);
            expect(diagnostics[0]?.message).not.to.exist;
            let cs = ast.statements[0] as ClassStatement;
            let stat = cs.body[0];
            expect(stat.annotations?.length).to.equal(1);
            expect(stat.annotations![0]).to.be.instanceof(AnnotationExpression);
        });

        it('attaches annotations to a class methods', () => {
            let { ast, diagnostics } = parse(`
                class MyClass
                    function new()
                        print "hello"
                    end function
                    @meta1
                    function methodA()
                        print "hello"
                    end function
                end class
            `, ParseMode.BrighterScript);
            expect(diagnostics[0]?.message).not.to.exist;
            let cs = ast.statements[0] as ClassStatement;
            let stat = cs.body[1];
            expect(stat.annotations?.length).to.equal(1);
            expect(stat.annotations![0]).to.be.instanceof(AnnotationExpression);
        });
        it('attaches annotations to a class methods, fields and constructor', () => {
            let { ast, diagnostics } = parse(`
                @meta2
                @meta1
                class MyClass
                    @meta3
                    @meta4
                    function new()
                        print "hello"
                    end function
                    @meta5
                    @meta6
                    function methodA()
                        print "hello"
                    end function

                    @meta5
                    @meta6
                    public foo="bar"
                end class
            `, ParseMode.BrighterScript);
            expect(diagnostics[0]?.message).not.to.exist;
            let cs = ast.statements[0] as ClassStatement;
            expect(cs.annotations?.length).to.equal(2);
            expect(cs.annotations![0]).to.be.instanceof(AnnotationExpression);
            let stat1 = cs.body[0];
            let stat2 = cs.body[1];
            let f1 = cs.body[2];
            expect(stat1.annotations?.length).to.equal(2);
            expect(stat1.annotations![0]).to.be.instanceof(AnnotationExpression);
            expect(stat2.annotations?.length).to.equal(2);
            expect(stat2.annotations![0]).to.be.instanceof(AnnotationExpression);
            expect(f1.annotations?.length).to.equal(2);
            expect(f1.annotations![0]).to.be.instanceof(AnnotationExpression);
        });

        it('ignores annotations on commented out lines', () => {
            let { ast, diagnostics } = parse(`
                '@meta1
                '   @meta1
                function new()
                    print "hello"
                end function
            `, ParseMode.BrighterScript);
            expect(diagnostics[0]?.message).not.to.exist;
            let cs = ast.statements[0] as ClassStatement;
            expect(cs.annotations).to.be.undefined;
        });

        it('can convert argument of an annotation to JS types', () => {
            let { ast, diagnostics } = parse(`
                @meta1
                function main()
                end function

                @meta2(
                    "arg", 2, true,
                    { prop: "value" }, [1, 2],
                    sub()
                    end sub
                )
                sub init()
                end sub
            `, ParseMode.BrighterScript);
            expect(diagnostics[0]?.message).not.to.exist;
            expect(ast.statements[0]).to.be.instanceof(FunctionStatement);
            let fn = ast.statements[0] as FunctionStatement;
            expect(fn.annotations).to.exist;
            expect(fn.annotations![0].getArguments()).to.deep.equal([]);

            expect(ast.statements[1]).to.be.instanceof(FunctionStatement);
            fn = ast.statements[1] as FunctionStatement;
            expect(fn.annotations).to.exist;
            expect(fn.annotations![0]).to.be.instanceof(AnnotationExpression);
            expect(fn.annotations![0].getArguments()).to.deep.equal([
                'arg', 2, true,
                { prop: 'value' }, [1, 2],
                null
            ]);
            let allArgs = fn.annotations![0].getArguments(false);
            expect(allArgs.pop()).to.be.instanceOf(FunctionExpression);
        });

        it('can handle negative numbers', () => {
            let { ast, diagnostics } = parse(`
                @meta(-100)
                function main()
                end function

                sub init()
                end sub
            `, ParseMode.BrighterScript);
            expect(diagnostics[0]?.message).not.to.exist;
            expect(ast.statements[0]).to.be.instanceof(FunctionStatement);
            let fn = ast.statements[0] as FunctionStatement;
            expect(fn.annotations).to.exist;
            expect(fn.annotations![0].getArguments()).to.deep.equal([-100]);
        });
    });

    describe('type casts', () => {

        it('is not allowed in brightscript mode', () => {
            let parser = parse(`
                sub main(node as dynamic)
                    print lcase((node as string))
                end sub
            `, ParseMode.BrightScript);
            expect(
                parser.diagnostics[0]?.message
            ).to.equal(
                DiagnosticMessages.bsFeatureNotSupportedInBrsFiles('type cast').message
            );
        });

        it('allows type casts after function calls', () => {
            let { ast, diagnostics } = parse(`
                sub main()
                    value = getValue() as integer
                end sub

                function getValue()
                    return 123
                end function
            `, ParseMode.BrighterScript);
            expect(diagnostics[0]?.message).not.to.exist;
            expect(ast.statements[0]).to.be.instanceof(FunctionStatement);
            let fn = ast.statements[0] as FunctionStatement;
            expect(fn.func.body.statements).to.exist;
            let assignment = fn.func.body.statements[0] as AssignmentStatement;
            expect(isAssignmentStatement(assignment)).to.be.true;
            expect(isTypecastExpression(assignment.value)).to.be.true;
            expect(isCallExpression((assignment.value as TypecastExpression).obj)).to.be.true;
            expectTypeToBe(assignment.getType({ flags: SymbolTypeFlag.typetime }), IntegerType);
        });

        it('allows type casts in the middle of expressions', () => {
            let { ast, diagnostics } = parse(`
                sub main()
                    value = (getValue() as integer).toStr()
                end sub

                function getValue()
                    return 123
                end function
            `, ParseMode.BrighterScript);
            expect(diagnostics[0]?.message).not.to.exist;
            expect(ast.statements[0]).to.be.instanceof(FunctionStatement);
            let fn = ast.statements[0] as FunctionStatement;
            expect(fn.func.body.statements).to.exist;
            let assignment = fn.func.body.statements[0] as any;
            expect(isAssignmentStatement(assignment)).to.be.true;
            expect(isCallExpression(assignment.value)).to.be.true;
            expect(isDottedGetExpression(assignment.value.callee)).to.be.true;
            expect(isGroupingExpression(assignment.value.callee.obj)).to.be.true;
            expect(isTypecastExpression(assignment.value.callee.obj.expression)).to.be.true;
            //grouping expression is an integer
            expectTypeToBe(assignment.value.callee.obj.getType({ flags: SymbolTypeFlag.typetime }), IntegerType);
        });

        it('allows type casts in a function call', () => {
            let { ast, diagnostics } = parse(`
                sub main()
                    print cos(getAngle() as float)
                end sub

                function getAngle()
                    return 123
                end function
            `, ParseMode.BrighterScript);
            expect(diagnostics[0]?.message).not.to.exist;
            expect(ast.statements[0]).to.be.instanceof(FunctionStatement);
            let fn = ast.statements[0] as FunctionStatement;
            expect(fn.func.body.statements).to.exist;
            let print = fn.func.body.statements[0] as any;
            expect(isPrintStatement(print)).to.be.true;
            expect(isCallExpression(print.expressions[0])).to.be.true;
            let fnCall = print.expressions[0] as CallExpression;
            expect(isTypecastExpression(fnCall.args[0])).to.be.true;
            let arg = fnCall.args[0] as TypecastExpression;
            //argument type is float
            expectTypeToBe(arg.getType({ flags: SymbolTypeFlag.typetime }), FloatType);
        });

        it('allows multiple type casts', () => {
            let { ast, diagnostics } = parse(`
                sub main()
                    print getData() as dynamic as float as string
                end sub
            `, ParseMode.BrighterScript);
            expect(diagnostics[0]?.message).not.to.exist;
            expect(ast.statements[0]).to.be.instanceof(FunctionStatement);
            let fn = ast.statements[0] as FunctionStatement;
            expect(fn.func.body.statements).to.exist;
            let print = fn.func.body.statements[0] as any;
            expect(isPrintStatement(print)).to.be.true;
            expect(isTypecastExpression(print.expressions[0])).to.be.true;
            //argument type is float
            expectTypeToBe(print.expressions[0].getType({ flags: SymbolTypeFlag.typetime }), StringType);
        });

        it('flags invalid type cast syntax - multiple as', () => {
            let { diagnostics } = parse(`
                sub foo(key)
                    getData(key as as string)
                end sub
            `, ParseMode.BrighterScript);
            expect(diagnostics[0]?.message).to.exist;
        });

        it('flags invalid type cast syntax - no type after as', () => {
            let { diagnostics } = parse(`
                sub foo(key)
                    getData(key as)
                end sub
            `, ParseMode.BrighterScript);
            expect(diagnostics[0]?.message).to.exist;
        });

        it('allows declaring types on assignment in Brighterscript mode', () => {
            let { diagnostics } = parse(`
                sub foo()
                    x as string = formatJson("some string")
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('does not allow declaring types on assignment in brightscript mode', () => {
            let { diagnostics } = parse(`
                sub foo()
                    x as string = formatJson("some string")
                end sub
            `, ParseMode.BrightScript);
            expect(diagnostics[0]?.message).to.exist;
            expect(diagnostics[0]?.message).to.include('typed assignment');
        });
    });

    describe('grouped type expressions', () => {
        it('is not allowed in brightscript mode', () => {
            let parser = parse(`
                sub main(param as (string or integer))
                    print param
                end sub
            `, ParseMode.BrightScript);
            expectDiagnosticsIncludes(parser.diagnostics, [DiagnosticMessages.bsFeatureNotSupportedInBrsFiles('custom types')]);
        });

        it('allows group type expressions in parameters', () => {
            let { diagnostics } = parse(`
                sub main(param as (string or integer))
                    print param
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('allows group type expressions in type casts', () => {
            let { diagnostics } = parse(`
                sub main(val)
                    printThing(val as (string or integer))
                end sub
                sub printThing(thing as (string or integer))
                    print thing
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('allows union of grouped type expressions', () => {
            let { diagnostics } = parse(`
                sub main(param as (string or integer) or (float or dynamic))
                    print param
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('allows nested grouped type expressions', () => {
            let { diagnostics } = parse(`
                sub main(param as ((string or integer) or (float or dynamic)))
                    print param
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });


        it('allows complicated grouped type expression', () => {
            let { diagnostics } = parse(`
                sub main(param as (({name as string} and {age as integer}) or (string and SomeInterface) or Klass and roAssociativeArray) )
                    print param
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });
    });

    describe('union types', () => {

        it('is not allowed in brightscript mode', () => {
            let parser = parse(`
                sub main(param as string or integer)
                    print param
                end sub
            `, ParseMode.BrightScript);
            expectDiagnosticsIncludes(parser.diagnostics, [DiagnosticMessages.bsFeatureNotSupportedInBrsFiles('custom types')]);
        });

        it('allows union types in parameters', () => {
            let { diagnostics } = parse(`
                sub main(param as string or integer)
                    print param
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('allows union types in type casts', () => {
            let { diagnostics } = parse(`
                sub main(val)
                    printThing(val as string or integer)
                end sub
                sub printThing(thing as string or integer)
                    print thing
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });
    });


    describe('intersection types', () => {

        it('is not allowed in brightscript mode', () => {
            let parser = parse(`
                sub main(param as string and integer)
                    print param
                end sub
            `, ParseMode.BrightScript);
            expectDiagnosticsIncludes(parser.diagnostics, [DiagnosticMessages.bsFeatureNotSupportedInBrsFiles('custom types')]);
        });

        it('allows intersection types in parameters', () => {
            let { diagnostics } = parse(`
                sub main(param as string and integer)
                    print param
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('allows intersection types in type casts', () => {
            let { diagnostics } = parse(`
                sub main(val)
                    printThing(val as string and integer)
                end sub
                sub printThing(thing as string and integer)
                    print thing
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('follows order of operations with "or" first lexically', () => {
            let { ast, diagnostics } = parse(`
                sub main(param as string or integer and float)
                    print param
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            const func = (ast.statements[0] as FunctionStatement).func;
            const paramExpr = func.parameters[0];
            let binExpr = paramExpr.typeExpression.expression as BinaryExpression;
            //first level should be 'or'
            expect(binExpr.tokens.operator.kind).to.equal(TokenKind.Or);
            //right side should be 'and'
            expect(isBinaryExpression(binExpr.right)).to.be.true;
            const rightAndExpr = binExpr.right as BinaryExpression;
            expect(rightAndExpr.tokens.operator.kind).to.equal(TokenKind.And);
        });


        it('follows order of operations with "and" first lexically', () => {
            let { ast, diagnostics } = parse(`
                sub main(param as string and integer or float)
                    print param
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            const func = (ast.statements[0] as FunctionStatement).func;
            const paramExpr = func.parameters[0];
            let binExpr = paramExpr.typeExpression.expression as BinaryExpression;
            //first level should be 'or'
            expect(binExpr.tokens.operator.kind).to.equal(TokenKind.Or);
            //left side should be 'and'
            expect(isBinaryExpression(binExpr.left)).to.be.true;
            const leftAndExpr = binExpr.left as BinaryExpression;
            expect(leftAndExpr.tokens.operator.kind).to.equal(TokenKind.And);
        });

        it('allows grouped expression to override order of operations', () => {
            let { ast, diagnostics } = parse(`
                sub main(param as string and (integer or float))
                    print param
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            const func = (ast.statements[0] as FunctionStatement).func;
            const paramExpr = func.parameters[0];
            let binExpr = paramExpr.typeExpression.expression as BinaryExpression;
            //first level should be 'and'
            expect(binExpr.tokens.operator.kind).to.equal(TokenKind.And);
            //right side should be 'or'
            expect(isGroupingExpression(binExpr.right)).to.be.true;
            const groupedExpr = binExpr.right as GroupingExpression;
            expect(isGroupingExpression(groupedExpr)).to.be.true;
            expect(isTypeExpression(groupedExpr.expression)).to.be.true;
            const rightOrExpr = (groupedExpr.expression as TypeExpression).expression as BinaryExpression;
            expect(rightOrExpr.tokens.operator.kind).to.equal(TokenKind.Or);
        });

        describe('invalid syntax', () => {

            it('flags union type with missing sides', () => {
                let { diagnostics } = parse(`
                    sub main(param as Thing or )
                        print param
                    end sub
                `, ParseMode.BrighterScript);
                expectDiagnosticsIncludes(diagnostics, DiagnosticMessages.expectedIdentifier('or').message);
            });

            it('flags missing type inside binary type', () => {
                let { diagnostics } = parse(`
                    sub main(param as string or and float)
                        print param
                    end sub
                `, ParseMode.BrighterScript);
                expect(diagnostics[0]?.message).to.exist;
            });

            it('flags missing group paren', () => {
                let { diagnostics } = parse(`
                    sub main(param as (string or float)
                        print param
                    end sub
                `, ParseMode.BrighterScript);
                expect(diagnostics[0]?.message).to.exist;
            });
        });
    });


    describe('typed arrays', () => {

        it('is not allowed in brightscript mode', () => {
            let parser = parse(`
                sub main(things as string[])
                    print things
                end sub
            `, ParseMode.BrightScript);
            expectDiagnosticsIncludes(parser.diagnostics,
                [DiagnosticMessages.bsFeatureNotSupportedInBrsFiles('typed arrays')]
            );
        });


        it('is allowed in brighterscript mode', () => {
            let { ast, diagnostics } = parse(`
                sub main(things as string[])
                    print things
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            const paramType = (ast.statements[0] as FunctionStatement).func.parameters[0].getType({ flags: SymbolTypeFlag.typetime });
            expectTypeToBe(paramType, ArrayType);
            expectTypeToBe((paramType as ArrayType).defaultType, StringType);
        });

        it('allows multi dimensional arrays', () => {
            let { ast, diagnostics } = parse(`
                sub main(things as string[][])
                    print things
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            const paramType = (ast.statements[0] as FunctionStatement).func.parameters[0].getType({ flags: SymbolTypeFlag.typetime });
            expectTypeToBe(paramType, ArrayType);
            expectTypeToBe((paramType as ArrayType).defaultType, ArrayType);
            expectTypeToBe(((paramType as ArrayType).defaultType as ArrayType).defaultType, StringType);
        });

        it('allows arrays as return types', () => {
            let { ast, diagnostics } = parse(`
                function getFourPrimes() as integer[]
                    return [2, 3, 5, 7]
                end function
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            const paramType = (ast.statements[0] as FunctionStatement).func.returnTypeExpression.getType({ flags: SymbolTypeFlag.typetime });
            expectTypeToBe(paramType, ArrayType);
            expectTypeToBe((paramType as ArrayType).defaultType, IntegerType);
        });

        it('allows arrays in union types', () => {
            let { ast, diagnostics } = parse(`
                sub foo(x as integer or integer[] or string or string[])
                  print x
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            const paramType = (ast.statements[0] as FunctionStatement).func.parameters[0].getType({ flags: SymbolTypeFlag.typetime });
            expectTypeToBe(paramType, UnionType);
            expect(paramType.toString().includes('Array<string>')).to.be.true;
            expect(paramType.toString().includes('Array<integer>')).to.be.true;
        });

    });

    describe('interfaces', () => {

        it('allows fields and methods', () => {
            let { ast, diagnostics } = parse(`
                interface SomeIFace
                    name as string
                    height as integer
                    function getValue(thing as float) as object
                    function getMe() as SomeIFace
                    sub noop()
                end interface
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements.length).to.eq(1);
            expect(isInterfaceStatement(ast.statements[0])).to.be.true;
        });

        describe('index signatures', () => {
            function getInterface(source: string) {
                const result = parse(source, ParseMode.BrighterScript);
                return {
                    diagnostics: result.diagnostics,
                    iface: result.ast.statements[0] as InterfaceStatement
                };
            }

            it('parses an index signature between other members', () => {
                const { diagnostics, iface } = getInterface(`
                    interface MovieList
                        title as string
                        [movieId as string] as string or boolean
                        sub play()
                    end interface
                `);
                expectZeroDiagnostics(diagnostics);
                expect(iface.body.length).to.eql(3);
                expect(iface.indexSignatures.length).to.eql(1);
                expect(iface.fields.length).to.eql(1);
                expect(iface.methods.length).to.eql(1);
                const signature = iface.indexSignatures[0];
                expect(signature.tokens.keyName.text).to.eql('movieId');
                expect(signature.tokens.keyName.kind).to.eql(TokenKind.Identifier);
                expect(util.getTypeExpressionName(signature.keyTypeExpression.expression)).to.eql('string');
                expect(util.getTypeExpressionName(signature.valueTypeExpression.expression)).to.eql('string or boolean');
            });

            it('parses an index signature as the first member', () => {
                const { diagnostics, iface } = getInterface(`
                    interface MovieList
                        [movieId as string] as string
                        title as string
                    end interface
                `);
                expectZeroDiagnostics(diagnostics);
                expect(iface.indexSignatures.length).to.eql(1);
                expect(iface.fields.length).to.eql(1);
            });

            it('parses comments and annotations attached to an index signature', () => {
                const { diagnostics, iface } = getInterface(`
                    interface MovieList
                        ' lookup by id
                        @deprecated
                        [movieId as string] as string
                    end interface
                `);
                expectZeroDiagnostics(diagnostics);
                expect(iface.indexSignatures.length).to.eql(1);
                expect(iface.indexSignatures[0].annotations?.length).to.eql(1);
            });

            it('allows a keyword as the key name', () => {
                const { diagnostics, iface } = getInterface(`
                    interface MovieList
                        [function as string] as string
                    end interface
                `);
                expectZeroDiagnostics(diagnostics);
                expect(iface.indexSignatures[0].tokens.keyName.text).to.eql('function');
            });

            it('still allows `optional` as a regular member name', () => {
                const { diagnostics, iface } = getInterface(`
                    interface HasOptionalName
                        optional as string
                        optional
                        [key as string] as string
                    end interface
                `);
                expectZeroDiagnostics(diagnostics);
                expect(iface.fields.map(field => field.name)).to.eql(['optional', 'optional']);
                expect(iface.indexSignatures.length).to.eql(1);
            });

            it('flags an optional index signature', () => {
                const { diagnostics, iface } = getInterface(`
                    interface MovieList
                        optional [movieId as string] as string
                    end interface
                `);
                expectDiagnostics(diagnostics, [
                    DiagnosticMessages.indexSignatureCannotBeOptional()
                ]);
                expect(iface.indexSignatures.length).to.eql(1);
            });

            it('flags a missing value type', () => {
                const { diagnostics, iface } = getInterface(`
                    interface MovieList
                        [movieId as string]
                        title as string
                    end interface
                `);
                expectDiagnostics(diagnostics, [
                    DiagnosticMessages.indexSignatureMissingValueType()
                ]);
                expect(iface.indexSignatures[0].valueTypeExpression).not.to.exist;
                expect(iface.fields.length).to.eql(1);
            });

            it('flags a value `as` with nothing after it as a missing value type', () => {
                const { diagnostics } = getInterface(`
                    interface MovieList
                        [movieId as string] as
                    end interface
                `);
                expectDiagnosticsIncludes(diagnostics, [
                    DiagnosticMessages.indexSignatureMissingValueType()
                ]);
            });

            it('flags a missing closing bracket', () => {
                const { diagnostics, iface } = getInterface(`
                    interface MovieList
                        [movieId as string as string
                        title as string
                    end interface
                `);
                expectDiagnosticsIncludes(diagnostics, [
                    DiagnosticMessages.unmatchedLeftToken('[', 'index signature')
                ]);
                expect(iface.fields.length).to.eql(1);
            });

            it('flags a missing key name', () => {
                const { diagnostics } = getInterface(`
                    interface MovieList
                        [] as string
                    end interface
                `);
                expectDiagnosticsIncludes(diagnostics, [
                    DiagnosticMessages.expectedIdentifier()
                ]);
            });

            it('flags a second index signature', () => {
                const { diagnostics, iface } = getInterface(`
                    interface MovieList
                        [movieId as string] as string
                        [otherId as string] as integer
                    end interface
                `);
                expectDiagnostics(diagnostics, [
                    DiagnosticMessages.duplicateIndexSignature()
                ]);
                expect(iface.indexSignatures.length).to.eql(2);
                expect(getDiagnosticRange(diagnostics[0]).start.line).to.eql(3);
            });

            it('is disallowed in brightscript mode', () => {
                const { diagnostics } = parse(`
                    interface MovieList
                        [movieId as string] as string
                    end interface
                `, ParseMode.BrightScript);
                expectDiagnosticsIncludes(diagnostics, [
                    DiagnosticMessages.bsFeatureNotSupportedInBrsFiles('interface declarations')
                ]);
            });
        });

        it('allows untyped fields', () => {
            let { ast, diagnostics } = parse(`
                interface HasUntyped
                    name
                end interface
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements.length).to.eq(1);
            expect(isInterfaceStatement(ast.statements[0])).to.be.true;
        });

        it('allows optional fields', () => {
            let { ast, diagnostics } = parse(`
                interface HasOptional
                    optional name as string
                    optional height
                end interface
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements.length).to.eq(1);
            expect(isInterfaceStatement(ast.statements[0])).to.be.true;
            const iface = ast.statements[0] as InterfaceStatement;
            iface.fields.forEach(f => expect(f.isOptional).to.be.true);
            const ifaceType = iface.getType({ flags: SymbolTypeFlag.typetime });
            // eslint-disable-next-line no-bitwise
            ifaceType.getMemberTable().getAllSymbols(SymbolTypeFlag.runtime).forEach(sym => expect(sym.flags & SymbolTypeFlag.optional).to.eq(SymbolTypeFlag.optional));
        });

        it('allows fields named optional', () => {
            let { ast, diagnostics } = parse(`
                interface IsJustOptional
                    optional
                    someThingElse
                end interface
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements.length).to.eq(1);
            expect(isInterfaceStatement(ast.statements[0])).to.be.true;
            const iface = ast.statements[0] as InterfaceStatement;
            iface.fields.forEach(f => expect(f.isOptional).to.be.false);
            const ifaceType = iface.getType({ flags: SymbolTypeFlag.typetime });
            const iFaceMembers = ifaceType.getMemberTable().getAllSymbols(SymbolTypeFlag.runtime);
            expect(iFaceMembers.length).to.eq(2);
            // eslint-disable-next-line no-bitwise
            iFaceMembers.forEach(sym => expect(sym.flags & SymbolTypeFlag.optional).to.eq(0));
        });

        it('allows fields named optional that are also optional', () => {
            let { ast, diagnostics } = parse(`
                interface IsJustOptional
                    optional optional
                end interface
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements.length).to.eq(1);
            expect(isInterfaceStatement(ast.statements[0])).to.be.true;
            const iface = ast.statements[0] as InterfaceStatement;
            iface.fields.forEach(f => expect(f.isOptional).to.be.true);
            const ifaceType = iface.getType({ flags: SymbolTypeFlag.typetime });
            const iFaceMembers = ifaceType.getMemberTable().getAllSymbols(SymbolTypeFlag.runtime);
            expect(iFaceMembers.length).to.eq(1);
            // eslint-disable-next-line no-bitwise
            iFaceMembers.forEach(sym => expect(sym.flags & SymbolTypeFlag.optional).to.eq(SymbolTypeFlag.optional));
        });

        it('allows optional methods', () => {
            let { ast, diagnostics } = parse(`
                interface HasOptional
                    optional function getValue() as boolean
                    optional sub noop()
                    optional function process()
                end interface
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements.length).to.eq(1);
            expect(isInterfaceStatement(ast.statements[0])).to.be.true;
            const iface = ast.statements[0] as InterfaceStatement;
            iface.methods.forEach(m => expect(m.isOptional).to.equal(true));
            const ifaceType = iface.getType({ flags: SymbolTypeFlag.typetime });
            // eslint-disable-next-line no-bitwise
            ifaceType.getMemberTable().getAllSymbols(SymbolTypeFlag.runtime).forEach(sym => expect(sym.flags & SymbolTypeFlag.optional).to.eq(SymbolTypeFlag.optional));
        });

        it('allows fields named `as` that are also optional', () => {
            let { ast, diagnostics } = parse(`
                interface IsJustOptional
                    optional as
                end interface
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements.length).to.eq(1);
            expect(isInterfaceStatement(ast.statements[0])).to.be.true;
            const iface = ast.statements[0] as InterfaceStatement;
            iface.fields.forEach(f => expect(f.isOptional).to.be.true);
            const ifaceType = iface.getType({ flags: SymbolTypeFlag.typetime });
            const iFaceMembers = ifaceType.getMemberTable().getAllSymbols(SymbolTypeFlag.runtime);
            expect(iFaceMembers.length).to.eq(1);
            // eslint-disable-next-line no-bitwise
            iFaceMembers.forEach(sym => expect(sym.flags & SymbolTypeFlag.optional).to.eq(SymbolTypeFlag.optional));
        });

        it('allows fields named `as` that are also typed', () => {
            let { ast, diagnostics } = parse(`
                interface IsJustOptional
                    optional as as string
                end interface
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements.length).to.eq(1);
            expect(isInterfaceStatement(ast.statements[0])).to.be.true;
            const iface = ast.statements[0] as InterfaceStatement;
            iface.fields.forEach(f => expect(f.isOptional).to.be.true);
            const ifaceType = iface.getType({ flags: SymbolTypeFlag.typetime });
            const iFaceMembers = ifaceType.getMemberTable().getAllSymbols(SymbolTypeFlag.runtime);
            expect(iFaceMembers.length).to.eq(1);
            // eslint-disable-next-line no-bitwise
            iFaceMembers.forEach(sym => expect(sym.flags & SymbolTypeFlag.optional).to.eq(SymbolTypeFlag.optional));
        });

        it('allows fields named `optional` that are also typed', () => {
            let { ast, diagnostics } = parse(`
                interface IsJustOptional
                    optional as string
                end interface
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements.length).to.eq(1);
            expect(isInterfaceStatement(ast.statements[0])).to.be.true;
            const iface = ast.statements[0] as InterfaceStatement;
            iface.fields.forEach(f => expect(f.isOptional).to.be.false);
            const ifaceType = iface.getType({ flags: SymbolTypeFlag.typetime });
            const iFaceMembers = ifaceType.getMemberTable().getAllSymbols(SymbolTypeFlag.runtime);
            expect(iFaceMembers.length).to.eq(1);
            // eslint-disable-next-line no-bitwise
            iFaceMembers.forEach(sym => expect(sym.flags & SymbolTypeFlag.optional).to.eq(0));
        });
    });

    describe('leadingTrivia', () => {
        it('gets leading trivia from functions', () => {
            let { ast } = parse(`
                ' Nice function, bro
                function foo()
                    return 1
                end function
            `);
            const funcStatements = ast.statements.filter(isFunctionStatement);
            const fooTrivia = funcStatements[0].leadingTrivia;
            expect(fooTrivia.length).to.be.greaterThan(0);
            expect(fooTrivia.filter(t => t.kind === TokenKind.Comment).length).to.eq(1);
        });

        it('gets multiple lines of leading trivia', () => {
            let { ast, diagnostics } = parse(`
                ' Say hello to someone
                '
                ' @param {string} name the person you want to say hello to.
                sub sayHello(name = "world" as string)
                end sub
            `);
            expectZeroDiagnostics(diagnostics);
            const funcStatements = ast.statements.filter(isFunctionStatement);
            const helloTrivia = funcStatements[0].leadingTrivia;
            expect(helloTrivia.length).to.be.greaterThan(0);
            expect(helloTrivia.filter(t => t.kind === TokenKind.Comment).length).to.eq(3);
        });

        it('gets leading trivia from classes', () => {
            let { ast } = parse(`
                ' hello
                ' classes
                class Hello
                end class
            `, ParseMode.BrighterScript);
            const classStatements = ast.statements.filter(isClassStatement);
            const trivia = classStatements[0].leadingTrivia;
            expect(trivia.length).to.be.greaterThan(0);
            expect(trivia.filter(t => t.kind === TokenKind.Comment).length).to.eq(2);
        });

        it('gets leading trivia from functions with annotations', () => {
            let { ast } = parse(`
                ' hello comment 1
                ' hello comment 2
                @annotation
                ' hello comment 3
                @otherAnnotation
                sub sayHello(name  = "world" as string)
                end sub
            `, ParseMode.BrighterScript);
            const funcStatements = ast.statements.filter(isFunctionStatement);
            const helloTrivia = funcStatements[0].leadingTrivia;
            expect(helloTrivia.filter(t => t.kind === TokenKind.Comment).length).to.eq(0);
            const helloAnnotationTrivia = funcStatements[0].annotations[0].leadingTrivia;
            expect(helloAnnotationTrivia.length).to.be.greaterThan(0);
            expect(helloAnnotationTrivia.filter(t => t.kind === TokenKind.Comment).length).to.eq(2);
            const otherAnnotationTrivia = funcStatements[0].annotations[1].leadingTrivia;
            expect(otherAnnotationTrivia.length).to.be.greaterThan(0);
            expect(otherAnnotationTrivia.filter(t => t.kind === TokenKind.Comment).length).to.eq(1);
        });


        it('gets leading trivia from class methods', () => {
            let { ast } = parse(`
                ' hello
                ' classes
                class Hello

                    ' Gets the value of PI
                    ' Not a dessert
                    function getPi() as float
                        return 3.14
                    end function

                    ' Gets a dessert
                    function getPie() as string
                        return "Apple Pie"
                    end function
                end class
            `, ParseMode.BrighterScript);
            const classStatement = ast.statements.filter(isClassStatement)[0];
            const methodStatements = classStatement.methods;

            // function getPi()
            let trivia = methodStatements[0].leadingTrivia;
            expect(trivia.length).to.be.greaterThan(0);
            expect(trivia.filter(t => t.kind === TokenKind.Comment).length).to.eq(2);

            // function getPie()
            trivia = methodStatements[1].leadingTrivia;
            expect(trivia.length).to.be.greaterThan(0);
            expect(trivia.filter(t => t.kind === TokenKind.Comment).length).to.eq(1);
        });

        it('gets leading trivia from class fields', () => {
            let { ast } = parse(`
                ' hello
                ' classes
                class Thing
                    ' like the sky
                    ' or a blueberry, evn though that's purple
                    color = "blue"

                    ' My name
                    public name as string

                    ' Only I know how old I am
                    private age = 42
                end class
            `, ParseMode.BrighterScript);
            const classStatement = ast.statements.filter(isClassStatement)[0];
            const fieldStatements = classStatement.fields;

            // color = "blue"
            let trivia = fieldStatements[0].leadingTrivia;
            expect(trivia.length).to.be.greaterThan(0);
            expect(trivia.filter(t => t.kind === TokenKind.Comment).length).to.eq(2);

            // public name as string
            trivia = fieldStatements[1].leadingTrivia;
            expect(trivia.length).to.be.greaterThan(0);
            expect(trivia.filter(t => t.kind === TokenKind.Comment).length).to.eq(1);

            // private age = 42
            trivia = fieldStatements[2].leadingTrivia;
            expect(trivia.length).to.be.greaterThan(0);
            expect(trivia.filter(t => t.kind === TokenKind.Comment).length).to.eq(1);
        });

        it('gets leading trivia from interfaces', () => {
            let { ast } = parse(`
                ' Description of interface
                interface myIface
                    ' comment
                    someField as integer

                    'comment
                    function someFunc() as string
                end interface
            `, ParseMode.BrighterScript);
            const ifaceStatement = ast.statements.filter(isInterfaceStatement)[0];
            const fieldStatements = ifaceStatement.fields;
            const methodStatements = ifaceStatement.methods;

            // interface myIface
            let trivia = ifaceStatement.leadingTrivia;
            expect(trivia.length).to.be.greaterThan(0);
            expect(trivia.filter(t => t.kind === TokenKind.Comment).length).to.eq(1);

            // someField as integer
            trivia = fieldStatements[0].leadingTrivia;
            expect(trivia.length).to.be.greaterThan(0);
            expect(trivia.filter(t => t.kind === TokenKind.Comment).length).to.eq(1);

            // function someFunc() as string
            trivia = methodStatements[0].leadingTrivia;
            expect(trivia.length).to.be.greaterThan(0);
            expect(trivia.filter(t => t.kind === TokenKind.Comment).length).to.eq(1);
        });


        it('gets leading trivia from namespaces', () => {
            let { ast } = parse(`
                ' Description of interface
                namespace Nested.Name.Space

                end  namespace
            `, ParseMode.BrighterScript);
            const nameSpaceStatement = ast.statements.filter(isNamespaceStatement)[0];

            // namespace Nested.Name.Space
            let trivia = nameSpaceStatement.leadingTrivia;
            expect(trivia.length).to.be.greaterThan(0);
            expect(trivia.filter(t => t.kind === TokenKind.Comment).length).to.eq(1);
        });
    });

    describe('unary/binary ordering', () => {
        it('creates the correct operator order for `not x = x` code', () => {
            let { ast, diagnostics } = parse(`
                function isStrNotEmpty(myStr as string) as boolean
                    return not myStr = ""
                end function
            `);
            expectZeroDiagnostics(diagnostics);
            expect(isFunctionStatement(ast.statements[0])).to.be.true;
            const insideReturn = ((ast.statements[0] as FunctionStatement).func.body.statements[0] as ReturnStatement).value;
            expect(isUnaryExpression(insideReturn)).to.be.true;
            expect(isBinaryExpression((insideReturn as UnaryExpression).right)).to.be.true;
        });

        it('creates the correct operator order for `not x + x` code', () => {
            let { ast, diagnostics } = parse(`
                function tryStuff() as integer
                    return not 1 + 3 ' same as "not (3)" ... eg. the "flipped bits" of 3 (0000 0011) -> 1111 1100, or -4
                end function
            `);
            expectZeroDiagnostics(diagnostics);
            expect(isFunctionStatement(ast.statements[0])).to.be.true;
            const insideReturn = ((ast.statements[0] as FunctionStatement).func.body.statements[0] as ReturnStatement).value;
            expect(isUnaryExpression(insideReturn)).to.be.true;
            expect(isBinaryExpression((insideReturn as UnaryExpression).right)).to.be.true;
        });

        it('creates the correct operator order for `x = not x` code', () => {
            let { ast, diagnostics } = parse(`
                function tryStuff() as boolean
                    return 4 = not -5 ' same as "4 = 4"
                end function
            `);
            expectZeroDiagnostics(diagnostics);
            expect(isFunctionStatement(ast.statements[0])).to.be.true;
            const insideReturn = ((ast.statements[0] as FunctionStatement).func.body.statements[0] as ReturnStatement).value;
            expect(isBinaryExpression(insideReturn)).to.be.true;
            expect(isLiteralExpression((insideReturn as BinaryExpression).left)).to.be.true;

            const right = (insideReturn as BinaryExpression).right as UnaryExpression;
            expect(isUnaryExpression(right)).to.be.true;
            expect(isUnaryExpression(right.right)).to.be.true; // not ( - ( 5))
        });

        it('allows multiple nots', () => {
            let { ast, diagnostics } = parse(`
                function tryStuff() as integer
                    return not not not 4
                end function
            `);
            expectZeroDiagnostics(diagnostics);
            expect(isFunctionStatement(ast.statements[0])).to.be.true;
            const insideReturn = ((ast.statements[0] as FunctionStatement).func.body.statements[0] as ReturnStatement).value;
            expect(isUnaryExpression(insideReturn)).to.be.true;
            expect(isUnaryExpression((insideReturn as UnaryExpression).right)).to.be.true;
            expect(isUnaryExpression(((insideReturn as UnaryExpression).right as UnaryExpression).right)).to.be.true;
        });

        it('allows multiple -', () => {
            let { ast, diagnostics } = parse(`
                function tryStuff() as integer
                    return - - - 4
                end function
            `);
            expectZeroDiagnostics(diagnostics);
            expect(isFunctionStatement(ast.statements[0])).to.be.true;
            const insideReturn = ((ast.statements[0] as FunctionStatement).func.body.statements[0] as ReturnStatement).value;
            expect(isUnaryExpression(insideReturn)).to.be.true;
            expect(isUnaryExpression((insideReturn as UnaryExpression).right)).to.be.true;
            expect(isUnaryExpression(((insideReturn as UnaryExpression).right as UnaryExpression).right)).to.be.true;
        });
    });

    describe('typecast statement', () => {
        it('allows typecast statement ', () => {
            let { ast, diagnostics } = parse(`
                typeCAST m AS roAssociativeArray
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect(isTypecastStatement(ast.statements[0])).to.be.true;
            const stmt = ast.statements[0] as TypecastStatement;
            expect(stmt.tokens.typecast.text).to.eq('typeCAST');
            expect(stmt.typecastExpression).to.exist;
        });

        it('is disallowed in brightscript mode', () => {
            let { diagnostics } = parse(`
                typecast m AS roAssociativeArray
            `, ParseMode.BrightScript);
            expectDiagnosticsIncludes(diagnostics, [
                DiagnosticMessages.bsFeatureNotSupportedInBrsFiles('typecast statements')
            ]);
        });

        it('allows `typecast` for function name', () => {
            let { ast, diagnostics } = parse(`
                function typecast() as integer
                    return 1
                end function
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect((ast.statements[0] as FunctionStatement).tokens.name.text).to.eq('typecast');
        });

        it('allows `typecast` for variable name', () => {
            let { ast, diagnostics } = parse(`
                function foo() as integer
                    typecast = 1
                    return typecast
                end function
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect(((ast.statements[0] as FunctionStatement).func.body.statements[0] as AssignmentStatement).tokens.name.text).to.eq('typecast');
        });

        it('is allowed in function', () => {
            let { diagnostics } = parse(`
                function foo() as integer
                    typecast m as MyObject
                    return m.getNum()
                end function
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('is allowed in function literal', () => {
            let { diagnostics } = parse(`
                interface PiGetter
                    pi as float
                    function getPi() as float
                end interface

                function makePiGetter() as object
                    x = {
                        pi: 3.14,
                        getPi: function() as float
                            typecast m as PiGetter
                            return m.pi
                        end function
                    }
                    return x
                end function
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });
    });

    describe('conditional compilation', () => {

        it('contains code from conditional compile blocks', () => {
            let { ast, diagnostics } = parse(`
                sub foo()
                #if DEBUG
                    print "hello"
                #end if
                end sub
            `, ParseMode.BrighterScript, { debug: true });
            expectZeroDiagnostics(diagnostics);
            const funcBlock = (ast.statements[0] as FunctionStatement).func.body;
            expect(funcBlock.statements.length).to.eq(1);
            const ccStmt = funcBlock.statements[0] as ConditionalCompileStatement;
            expect(isConditionalCompileStatement(ccStmt)).to.true;
            const printStmt = ccStmt.thenBranch.statements[0];
            expect(isPrintStatement(printStmt)).to.true;
        });

        it('contains code from conditional compile else blocks', () => {
            let { ast, diagnostics } = parse(`
                sub foo()
                #if DEBUG
                    m.pi = 3.14
                #else
                    print "hello"
                #end if
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            const funcBlock = (ast.statements[0] as FunctionStatement).func.body;
            const ccStmt = funcBlock.statements[0] as ConditionalCompileStatement;
            expect(isConditionalCompileStatement(ccStmt)).to.true;
            expect(ccStmt.elseBranch).to.exist;
            expect(isBlock(ccStmt.elseBranch)).to.true;
            const printStmt = (ccStmt.elseBranch as Block).statements[0];
            expect(isPrintStatement(printStmt)).to.true;
        });

        it('contains code from conditional compile else if blocks', () => {
            let { ast, diagnostics } = parse(`
                sub foo()
                #if DEBUG
                    m.pi = 3.14
                #else if PROD
                    print "hello"
                #end if
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            const funcBlock = (ast.statements[0] as FunctionStatement).func.body;
            const ccStmt = funcBlock.statements[0] as ConditionalCompileStatement;
            expect(isConditionalCompileStatement(ccStmt)).to.true;
            expect(ccStmt.elseBranch).to.exist;
            const elseBranch = ccStmt.elseBranch as ConditionalCompileStatement;
            expect(isConditionalCompileStatement(elseBranch)).to.true;
            expect(elseBranch.tokens.condition.text).to.eq('PROD');
            const printStmt = elseBranch.thenBranch.statements[0];
            expect(isPrintStatement(printStmt)).to.true;
        });

        it('contains code from multiple conditional compile else if blocks', () => {
            let { ast, diagnostics } = parse(`
                sub foo()
                #if DEBUG
                    m.pi = 3.14
                #else if PROD
                    print "hello"
                #else if ABC
                    print "hello"
                #else if DEF
                    print "hello"
                #else if HIJ
                    print "hello"
                #else
                    x = 78
                #end if
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            const funcBlock = (ast.statements[0] as FunctionStatement).func.body;
            const ccStmt = funcBlock.statements[0] as ConditionalCompileStatement;
            expect(isConditionalCompileStatement(ccStmt)).to.true;
            expect(ccStmt.elseBranch).to.exist;
            let elseBranch = ccStmt.elseBranch as ConditionalCompileStatement;
            expect(isConditionalCompileStatement(elseBranch)).to.true;
            expect(elseBranch.tokens.condition.text).to.eq('PROD');
            elseBranch = elseBranch.elseBranch as ConditionalCompileStatement;
            expect(isConditionalCompileStatement(elseBranch)).to.true;
            expect(elseBranch.tokens.condition.text).to.eq('ABC');
            elseBranch = elseBranch.elseBranch as ConditionalCompileStatement;
            expect(isConditionalCompileStatement(elseBranch)).to.true;
            expect(elseBranch.tokens.condition.text).to.eq('DEF');
            elseBranch = elseBranch.elseBranch as ConditionalCompileStatement;
            expect(isConditionalCompileStatement(elseBranch)).to.true;
            expect(elseBranch.tokens.condition.text).to.eq('HIJ');
            let lastElse = elseBranch.elseBranch as Block;
            expect(isBlock(lastElse)).to.true;
            expect(isAssignmentStatement(lastElse.statements[0])).to.true;
        });

        it('allows empty conditional compilation blocks', () => {
            let { ast, diagnostics } = parse(`
                #if DEBUG
                #else if PROD
                #else
                #end if
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            const ccStmt = ast.statements[0] as ConditionalCompileStatement;
            expect(isConditionalCompileStatement(ccStmt)).to.true;
            expect(ccStmt.thenBranch.statements.length).to.eq(0);
            expect((ccStmt.elseBranch as ConditionalCompileStatement).thenBranch.statements.length).to.eq(0);
            expect(((ccStmt.elseBranch as ConditionalCompileStatement).elseBranch as Block).statements.length).to.eq(0);
        });

        it('allows only comments in compilation blocks', () => {
            let { ast, diagnostics } = parse(`
                ' before if
                #if DEBUG
                    ' this is debug
                #else if PROD
                    ' this is prod
                #else
                    ' this is neither
                #end if
                ' after if
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            const ccStmt = ast.statements[0] as ConditionalCompileStatement;
            expect(isConditionalCompileStatement(ccStmt)).to.true;
            expect(ccStmt.thenBranch.statements.length).to.eq(0);
            expect((ccStmt.elseBranch as ConditionalCompileStatement).thenBranch.statements.length).to.eq(0);
            expect(((ccStmt.elseBranch as ConditionalCompileStatement).elseBranch as Block).statements.length).to.eq(0);
        });

        it('has no error when safely closing block', () => {
            let { diagnostics } = parse(`
                sub foo()
                #if DEBUG
                    if m.enabled
                        print "hello"
                    end if
                #end if
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('has error when unsafely closing block', () => {
            let { diagnostics } = parse(`
                sub foo()
                    if m.enabled
                #if DEBUG
                        print "hello"
                    end if
                #end if
                end sub
            `, ParseMode.BrighterScript);
            expectDiagnosticsIncludes(diagnostics, [
                DiagnosticMessages.unsafeUnmatchedTerminatorInConditionalCompileBlock('end if').message
            ]);
        });


        it('has error when unsafely opening block', () => {
            let { diagnostics } = parse(`
                sub foo()
                #if DEBUG
                    if m.enabled
                        print "hello"
                #end if
                    end if
                end sub
            `, ParseMode.BrighterScript, { debug: true });
            expectDiagnostics(diagnostics, [
                DiagnosticMessages.expectedTerminator('end if', 'if').message,
                DiagnosticMessages.unexpectedToken('end if').message
            ]);
        });

        it('keeps the diagnostics from inactive blocks, because validation decides which branches are inactive', () => {
            let { diagnostics } = parse(`
                sub foo()
                #if DEBUG
                    blah blah blah
                #end if

                #if false
                    there are no diagnostics here
                #end if
                end sub
            `, ParseMode.BrighterScript, { debug: false });
            expect(diagnostics.map(diagnostic => getDiagnosticRange(diagnostic).start.line)).to.include.members([3, 7]);
        });

        it('allows a chain with #else if to end at end of file without a trailing newline', () => {
            const { diagnostics } = parse('#if A\nx = 1\n#else if B\ny = 2\n#end if', ParseMode.BrighterScript, { A: true, B: false });
            expectZeroDiagnostics(diagnostics);
        });

        it('allows a chain with #else if and #else to end at end of file without a trailing newline', () => {
            const { diagnostics } = parse('#if A\nx = 1\n#else if B\ny = 2\n#else\nz = 3\n#end if', ParseMode.BrighterScript, { A: true, B: false });
            expectZeroDiagnostics(diagnostics);
        });

        it('allows a chain with #elseif and #endif to end at end of file without a trailing newline', () => {
            const { diagnostics } = parse('#if A\nx = 1\n#elseif B\ny = 2\n#endif', ParseMode.BrighterScript, { A: true, B: false });
            expectZeroDiagnostics(diagnostics);
        });

        it('parses a statement on the line after #end if at the top level', () => {
            const { ast, diagnostics } = parse('#if bla\n#end if \ndoesThisStillWork()\n', ParseMode.BrighterScript, { bla: false });
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements).to.be.lengthOf(2);
            expect(isConditionalCompileStatement(ast.statements[0])).to.be.true;
            expect(isExpressionStatement(ast.statements[1])).to.be.true;
        });

        for (const [description, directives] of [
            ['#if', '#if bla\n#end if '],
            ['an #else if chain', '#if bla\n#else if foo\n#end if '],
            ['an #else if and #else chain', '#if bla\n#else if foo\n#else\n#end if ']
        ]) {
            it(`parses a statement on the line after the #end if of ${description} in a function`, () => {
                const { ast, diagnostics } = parse(`sub main()\n${directives}\ndoesThisStillWork()\nend sub\n`, ParseMode.BrighterScript, { bla: false, foo: true });
                expectZeroDiagnostics(diagnostics);
                const statements = (ast.statements[0] as FunctionStatement).func.body.statements;
                expect(statements).to.be.lengthOf(2);
                expect(isConditionalCompileStatement(statements[0])).to.be.true;
                expect(isExpressionStatement(statements[1])).to.be.true;
            });
        }

        it('gives each branch a location from the end of its opening directive to the start of its closing directive', () => {
            const { ast } = parse(`#if A\n    x = 1\n#else if B\n#else\n    ' only a comment\n#end if\n`, ParseMode.BrighterScript, { A: false, B: false });
            const statement = ast.statements[0] as ConditionalCompileStatement;
            const elseIf = statement.elseBranch as ConditionalCompileStatement;
            expect(statement.thenBranch.location.range).to.eql({ start: { line: 0, character: 5 }, end: { line: 2, character: 0 } });
            //an empty branch
            expect(elseIf.thenBranch.location.range).to.eql({ start: { line: 2, character: 10 }, end: { line: 3, character: 0 } });
            //a branch with only a comment, which is not a statement
            expect((elseIf.elseBranch as Block).location.range).to.eql({ start: { line: 3, character: 5 }, end: { line: 5, character: 0 } });
        });

        it('gives the branches of a statement built without the parser their locations once it is linked', () => {
            const { ast } = parse(`#if A\n    x = 1\n#else\n    y = 2\n#end if\n`, ParseMode.BrighterScript, { A: false });
            const parsed = ast.statements[0] as ConditionalCompileStatement;
            const built = new ConditionalCompileStatement({
                hashIf: parsed.tokens.hashIf,
                condition: parsed.tokens.condition,
                hashElse: parsed.tokens.hashElse,
                hashEndIf: parsed.tokens.hashEndIf,
                thenBranch: new Block({ statements: [] }),
                elseBranch: new Block({ statements: [] })
            });
            ast.statements[0] = built;
            ast.link();
            expect(built.thenBranch.location.range).to.eql({ start: { line: 0, character: 5 }, end: { line: 2, character: 0 } });
            expect((built.elseBranch as Block).location.range).to.eql({ start: { line: 2, character: 5 }, end: { line: 4, character: 0 } });
        });

        it('reports junk after the #end if of a chain', () => {
            const { diagnostics } = parse('#if A\nx = 1\n#else if B\ny = 2\n#end if x\n', ParseMode.BrighterScript, { A: true, B: false });
            expect(diagnostics).to.not.be.empty;
        });

        it('allows #if not bs_const', () => {
            let { diagnostics } = parse(`
                sub foo()
                #if not DEBUG
                    print "not debug"
                #end if
                end sub
            `, ParseMode.BrighterScript, { debug: false });
            expectZeroDiagnostics(diagnostics);
        });

        it('allows #elseif not bs_const', () => {
            let { diagnostics } = parse(`
                sub foo()
                #if DEBUG
                    print "debug"
                #else if not STAGING
                    print "not debug and not staging"
                #end if
                end sub
            `, ParseMode.BrighterScript, { debug: false, staging: false });
            expectZeroDiagnostics(diagnostics);
        });

        describe('#const', () => {
            it('parses #const', () => {
                let { ast, diagnostics } = parse(`
                    #const test = true
                    sub foo()
                        #const debug = test
                    end sub
                    #    const spaces = false
                `, ParseMode.BrighterScript);
                expectZeroDiagnostics(diagnostics);
                //#const test = true
                let ccc = ast.statements[0] as ConditionalCompileConstStatement;
                expect(isConditionalCompileConstStatement(ccc)).to.be.true;
                expect(ccc.assignment.tokens.name.text).to.eq('test');
                expect(isLiteralExpression(ccc.assignment.value)).to.be.true;
                expect((ccc.assignment.value as LiteralExpression).tokens.value.text).to.eq('true');
                //#const debug = test
                ccc = (ast.statements[1] as FunctionStatement).func.body.statements[0] as ConditionalCompileConstStatement;
                expect(isConditionalCompileConstStatement(ccc)).to.be.true;
                expect(ccc.assignment.tokens.name.text).to.eq('debug');
                expect(isVariableExpression(ccc.assignment.value)).to.be.true;
                expect((ccc.assignment.value as VariableExpression).tokens.name.text).to.eq('test');
                //#    const spaces = false
                ccc = ast.statements[2] as ConditionalCompileConstStatement;
                expect(isConditionalCompileConstStatement(ccc)).to.be.true;
                expect(ccc.assignment.tokens.name.text).to.eq('spaces');
                expect(isLiteralExpression(ccc.assignment.value)).to.be.true;
                expect((ccc.assignment.value as LiteralExpression).tokens.value.text).to.eq('false');
            });

            it('has diagnostic if no lhs', () => {
                let { diagnostics } = parse(`
                    #const test
                `, ParseMode.BrighterScript);
                expectDiagnostics(diagnostics, [
                    DiagnosticMessages.expectedOperator([TokenKind.Equal], 'test').message
                ]);
            });

            it('has diagnostic if invalid operator', () => {
                let { diagnostics } = parse(`
                    #const test += other
                `, ParseMode.BrighterScript);
                expectDiagnostics(diagnostics, [
                    DiagnosticMessages.expectedOperator([TokenKind.Equal], 'test').message
                ]);
            });

            it('parses a value that is not true or false without a diagnostic, because the value is validated later', () => {
                let { ast, diagnostics } = parse(`
                    #const test = 4
                `, ParseMode.BrighterScript);
                expectZeroDiagnostics(diagnostics);
                expect(isConditionalCompileConstStatement(ast.statements[0])).to.be.true;
            });
        });

        describe('#error', () => {
            it('parses #error', () => {
                let { ast, diagnostics } = parse(`
                    #error
                    sub foo()
                        #error this is a LONG "message" :: with colons, etc.
                    end sub
                    #    error this one has spaces
                `, ParseMode.BrighterScript);
                expectZeroDiagnostics(diagnostics);

                //#error
                let cce = ast.statements[0] as ConditionalCompileErrorStatement;
                expect(isConditionalCompileErrorStatement(cce)).to.be.true;
                expect(cce.tokens.message.kind).to.eq(TokenKind.HashErrorMessage);
                expect(cce.tokens.message.text).to.eq('');

                //#error this is a long "message" :: with colons, etc.
                cce = (ast.statements[1] as FunctionStatement).func.body.statements[0] as ConditionalCompileErrorStatement;
                expect(isConditionalCompileErrorStatement(cce)).to.be.true;
                expect(cce.tokens.message.kind).to.eq(TokenKind.HashErrorMessage);
                expect(cce.tokens.message.text).to.eq('this is a LONG "message" :: with colons, etc.');

                //#    error this one has spaces
                cce = ast.statements[2] as ConditionalCompileErrorStatement;
                expect(isConditionalCompileErrorStatement(cce)).to.be.true;
                expect(cce.tokens.message.kind).to.eq(TokenKind.HashErrorMessage);
                expect(cce.tokens.message.text).to.eq('this one has spaces');
            });
        });
    });

    describe('alias statement', () => {
        it('allows alias statement ', () => {
            let { ast, diagnostics } = parse(`
                ALIAS x = lcase
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect(isAliasStatement(ast.statements[0])).to.be.true;
            const stmt = ast.statements[0] as AliasStatement;
            expect(stmt.tokens.alias.text).to.eq('ALIAS');
            expect(stmt.value).to.exist;
        });

        it('is disallowed in brightscript mode', () => {
            let { diagnostics } = parse(`
                alias x = lcase
            `, ParseMode.BrightScript);
            expectDiagnosticsIncludes(diagnostics, [
                DiagnosticMessages.bsFeatureNotSupportedInBrsFiles('alias statements')
            ]);
        });

        it('allows `alias` for function name', () => {
            let { ast, diagnostics } = parse(`
                function alias() as integer
                    return 1
                end function
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect((ast.statements[0] as FunctionStatement).tokens.name.text).to.eq('alias');
        });

        it('allows `alias` for variable name', () => {
            let { ast, diagnostics } = parse(`
                function foo() as integer
                    alias = 1
                    return alias
                end function
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect(((ast.statements[0] as FunctionStatement).func.body.statements[0] as AssignmentStatement).tokens.name.text).to.eq('alias');
        });
    });

    describe('type statement', () => {
        it('allows type statement ', () => {
            let { ast, diagnostics } = parse(`
                TYPE x = string
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect(isTypeStatement(ast.statements[0])).to.be.true;
            const stmt = ast.statements[0] as TypeStatement;
            expect(stmt.tokens.type.text).to.eq('TYPE');
            expect(stmt.value).to.exist;
        });

        it('is disallowed in brightscript mode', () => {
            let { diagnostics } = parse(`
                type x = string
            `, ParseMode.BrightScript);
            expectDiagnosticsIncludes(diagnostics, [
                DiagnosticMessages.bsFeatureNotSupportedInBrsFiles('type statements')
            ]);
        });

        it('disallows `type` for function name', () => {
            let { diagnostics } = parse(`
                function type() as integer
                    return 1
                end function
            `, ParseMode.BrighterScript);
            expectDiagnostics(diagnostics, [
                DiagnosticMessages.cannotUseReservedWordAsIdentifier('type').message
            ]);
        });

        it('disallows `type` for variable name', () => {
            let { diagnostics } = parse(`
                function foo() as integer
                    type = 1
                    return type
                end function
            `, ParseMode.BrighterScript);
            expectDiagnostics(diagnostics, [
                DiagnosticMessages.cannotUseReservedWordAsIdentifier('type').message
            ]);
        });

        it('has error when rhs is not a type', () => {
            let { diagnostics } = parse(`
                type x = 123
            `, ParseMode.BrighterScript);
            expectDiagnostics(diagnostics, [
                DiagnosticMessages.expectedIdentifier('=').message
            ]);
        });

        it('allows type statement with complicated type', () => {
            let { ast, diagnostics } = parse(`
                type x = string or CustomKlass or roAssociativeArray
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect(isTypeStatement(ast.statements[0])).to.be.true;
            const stmt = ast.statements[0] as TypeStatement;
            expect(stmt.tokens.type.text).to.eq('type');
            expect(stmt.value).to.exist;
        });

        it('allows grouped expressions in type statement', () => {
            let { ast, diagnostics } = parse(`
                type guy = ({name as string} or {age as integer}) and {foo as boolean, age as integer}

            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect(isTypeStatement(ast.statements[0])).to.be.true;
            const stmt = ast.statements[0] as TypeStatement;
            expect(stmt.tokens.type.text).to.eq('type');
            expect(stmt.value).to.exist;
        });
    });

    describe('jump statements', () => {
        it('should recognize `exit for`', () => {
            let { ast, diagnostics } = parse(`
                sub main()
                    for i = 1 to 10
                        exit for
                    end for
                end sub
            `);
            expectZeroDiagnostics(diagnostics);
            let loop = (ast.statements[0] as FunctionStatement).func.body.statements[0] as ForStatement;
            let exitStmt = loop.body.statements[0] as ExitStatement;
            expect(isExitStatement(exitStmt)).to.be.true;
            expect(exitStmt.tokens.loopType.text).to.eq('for');
        });

        it('should recognize `exit while`', () => {
            let { ast, diagnostics } = parse(`
                sub main(i)
                    while i < 10
                        exit while
                        i++
                    end while
                end sub
            `);
            expectZeroDiagnostics(diagnostics);
            let loop = (ast.statements[0] as FunctionStatement).func.body.statements[0] as ForStatement;
            let exitStmt = loop.body.statements[0] as ExitStatement;
            expect(isExitStatement(exitStmt)).to.be.true;
            expect(exitStmt.tokens.loopType.text).to.eq('while');
        });

        it('should recognize `exitwhile` (one word)', () => {
            let { ast, diagnostics } = parse(`
                sub main(i)
                    while i < 10
                        exitwhile
                        i++
                    end while
                end sub
            `);
            expectZeroDiagnostics(diagnostics);
            let loop = (ast.statements[0] as FunctionStatement).func.body.statements[0] as ForStatement;
            let exitStmt = loop.body.statements[0] as ExitStatement;
            expect(isExitStatement(exitStmt)).to.be.true;
            expect(exitStmt.tokens.loopType.text).to.eq('while');
        });

        it('should allow identifiers named `exitfor` (one word)', () => {
            let { ast, diagnostics } = parse(`
                sub main()
                    for i = 1 to 10
                        exitfor = 1
                        exit for
                    end for
                end sub
            `);
            expectZeroDiagnostics(diagnostics);
            let loop = (ast.statements[0] as FunctionStatement).func.body.statements[0] as ForStatement;
            let assignment = loop.body.statements[0] as AssignmentStatement;
            expect(assignment.tokens.name.text).to.eq('exitfor');
            let exitStmt = loop.body.statements[1] as ExitStatement;
            expect(isExitStatement(exitStmt)).to.be.true;
            expect(exitStmt.tokens.loopType.text).to.eq('for');
        });
    });

    describe('custom types', () => {
        it('built-in interface param types disallowed in brightscript mode', () => {
            let { diagnostics } = parse(`
                sub test(foo as roAssociativeArray)
                    print foo.x
                end sub
            `, ParseMode.BrightScript);
            expectDiagnosticsIncludes(diagnostics, [
                DiagnosticMessages.bsFeatureNotSupportedInBrsFiles('custom types')
            ]);
        });

        it('built-in interface types disallowed in brightscript mode', () => {
            let { diagnostics } = parse(`
                function test(foo) as roAssociativeArray
                    return foo.x
                end function
            `, ParseMode.BrightScript);
            expectDiagnosticsIncludes(diagnostics, [
                DiagnosticMessages.bsFeatureNotSupportedInBrsFiles('custom types')
            ]);
        });

        it('custom param types disallowed in brightscript mode', () => {
            let { diagnostics } = parse(`
                sub test(foo as Whatever)
                    print foo.x
                end sub
            `, ParseMode.BrightScript);
            expectDiagnosticsIncludes(diagnostics, [
                DiagnosticMessages.bsFeatureNotSupportedInBrsFiles('custom types')
            ]);
        });

        it('custom return types disallowed in brightscript mode', () => {
            let { diagnostics } = parse(`
                function test(foo) as Whatever
                    return foo.x
                end function
            `, ParseMode.BrightScript);
            expectDiagnosticsIncludes(diagnostics, [
                DiagnosticMessages.bsFeatureNotSupportedInBrsFiles('custom types')
            ]);
        });

        it('built-in interface param types allowed in brighterscript mode', () => {
            let { diagnostics } = parse(`
                sub test(foo as roAssociativeArray)
                    print foo.x
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('built-in interface types allowed in brighterscript mode', () => {
            let { diagnostics } = parse(`
                function test(foo) as roAssociativeArray
                    return foo.x
                end function
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('custom param types allowed in brighterscript mode', () => {
            let { diagnostics } = parse(`
                sub test(foo as Whatever)
                    print foo.x
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('custom return types allowed in brighterscript mode', () => {
            let { diagnostics } = parse(`
                function test(foo) as Whatever
                    return foo.x
                end function
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });
    });

    describe('inline interfaces', () => {
        it('inline interface param types disallowed in brightscript mode', () => {
            let { diagnostics } = parse(`
                sub test(foo as {x as string})
                    print foo.x
                end sub
            `, ParseMode.BrightScript);
            expectDiagnosticsIncludes(diagnostics, [
                DiagnosticMessages.bsFeatureNotSupportedInBrsFiles('inline interface')
            ]);
        });

        it('inline interface return types disallowed in brightscript mode', () => {
            let { diagnostics } = parse(`
                function test() as {x as string}
                    print {x: "hello"}
                end function
            `, ParseMode.BrightScript);
            expectDiagnosticsIncludes(diagnostics, [
                DiagnosticMessages.bsFeatureNotSupportedInBrsFiles('inline interface')
            ]);
        });

        it('inline interface as param type', () => {
            let { ast, diagnostics } = parse(`
                sub test(foo as {x as string})
                    print foo.x
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements.length).to.eq(1);
            const func = (ast.statements[0] as FunctionStatement).func;
            expect(isInlineInterfaceExpression(func.parameters[0].typeExpression?.expression)).to.be.true;
        });

        it('inline interface as return type', () => {
            let { ast, diagnostics } = parse(`
               function test() as {x as string}
                    print {x: "hello"}
                end function
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements.length).to.eq(1);
            const func = (ast.statements[0] as FunctionStatement).func;
            expect(isInlineInterfaceExpression(func.returnTypeExpression.expression)).to.be.true;
        });

        it('parses a big inline interface as param type', () => {
            let { ast, diagnostics } = parse(`
                sub test(foo as {
                    x as string,
                    y as {a as integer}
                    z})
                    print foo.x + y.a.toStr()
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements.length).to.eq(1);
            const func = (ast.statements[0] as FunctionStatement).func;
            const inlineIface = func.parameters[0].typeExpression?.expression as InlineInterfaceExpression;
            expect(isInlineInterfaceExpression(inlineIface)).to.be.true;

            expect(inlineIface.tokens.open).not.to.be.undefined;
            expect(inlineIface.tokens.close).not.to.be.undefined;
            expect(inlineIface.members).to.have.length(3);
            const iFaceType = inlineIface.getType({ flags: SymbolTypeFlag.typetime });
            expectTypeToBe(iFaceType, InlineInterfaceType);

            expectTypeToBe(iFaceType.getMemberType('x', { flags: SymbolTypeFlag.runtime }), StringType);
            expectTypeToBe(iFaceType.getMemberType('y', { flags: SymbolTypeFlag.runtime }), InlineInterfaceType);
            expectTypeToBe(iFaceType.getMemberType('z', { flags: SymbolTypeFlag.runtime }), DynamicType);
        });

        it('allows optional members', () => {
            let { ast, diagnostics } = parse(`
                sub test(p as {x as string, optional y})
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements.length).to.eq(1);
            const func = (ast.statements[0] as FunctionStatement).func;
            const inlineIface = func.parameters[0].typeExpression?.expression as InlineInterfaceExpression;
            expect(isInlineInterfaceExpression(inlineIface)).to.be.true;
            expect(inlineIface.members).to.have.length(2);
            expect(inlineIface.members[1].isOptional).to.be.true;
        });

        it('is allowed as typecast', () => {
            let { diagnostics } = parse(`
                sub test(p)
                    print (p as {name as string}).name
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('is allowed as class and interface field', () => {
            let { diagnostics } = parse(`
                class Klass
                    x as {name as string}
                end class

                interface Iface
                    y as {age as integer}
                end interface
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('can have custom type as member type', () => {
            let { diagnostics } = parse(`
                interface IFace
                   name as string
                end interface

                function test(z as {foo as IFace})
                    return z.foo.name
                end function
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('can have per-member doc comment', () => {
            let { diagnostics } = parse(`
                interface IFace
                    inline as {
                        ' comment 1
                        name as string
                        ' comment 2
                        age as integer
                    }
                end interface

                function test(z as {foo as IFace})
                    return z.foo.inline.name
                end function
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('can have string literals as members', () => {
            let { diagnostics } = parse(`
                function test(z as {"this is a stringliteral" as string})
                    return z["this is a stringliteral"]
                end function
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });
    });

    describe('typed functions as types', () => {
        it('disallowed in brightscript mode', () => {
            let { diagnostics } = parse(`
                function test(func as function())
                    return func()
                end function
             `, ParseMode.BrightScript);
            expectDiagnosticsIncludes(diagnostics, [
                DiagnosticMessages.bsFeatureNotSupportedInBrsFiles('typed function types')
            ]);
        });

        it('can be passed as param types', () => {
            let { diagnostics } = parse(`
                function test(func as function())
                    return func()
                end function
             `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('can have a return type', () => {
            let { diagnostics } = parse(`
                function test(func as sub() as integer) as integer
                    return func()
                end function
             `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('can use sub or function', () => {
            let { diagnostics } = parse(`
                function test(func as sub() as integer) as integer
                    return func()
                end function

                function test2(func as function() as integer) as integer
                    return func()
                 end function
             `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('can have primitive parameters', () => {
            let { diagnostics } = parse(`
                function test(func as function(name as string, num as integer) as integer) as integer
                    return func("hello", 123)
                end function
             `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('can have complex parameters', () => {
            let { diagnostics } = parse(`
                interface IFace
                    name as string
                end interface

                function test(func as function(thing as IFace) as integer) as integer
                    return func({name: "hello"})
                end function
             `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('can have compound parameters', () => {
            let { diagnostics } = parse(`
                interface IFace
                    name as string
                end interface

                function test(func as function(arg1 as string or integer, arg2 as IFace) as integer) as integer
                    return func("hello", {name: "hello"})
                end function
             `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('invalid syntax inside the function type causes errors', () => {
            let { diagnostics } = parse(`
                function test(func as function(arg2 noAsBeforeType) as integer) as integer
                    return func({name: "hello"})
                end function
             `, ParseMode.BrighterScript);
            expectDiagnosticsIncludes(diagnostics, [
                DiagnosticMessages.unmatchedLeftToken('(', 'function type expression').message
            ]);
        });

        it('can be used as return types', () => {
            let { diagnostics } = parse(`
                function test() as function() as integer
                    return function() as integer
                        return 123
                    end function
                end function
             `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('can have a union as return type', () => {
            let { diagnostics } = parse(`
                type foo = function() as integer or string
                function test() as foo
                    return function() as integer
                        return 123
                    end function
                end function
             `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('can have optional parameters', () => {
            let { diagnostics } = parse(`
                function test(func as function(arg1 as string,  arg2 = 0 as integer) as integer) as integer
                    return func("hello")
                end function
             `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('can have a function type as a parameter to a function type', () => {
            let { diagnostics } = parse(`
                function test(func as function(arg1 as function() as integer) as integer) as integer
                    return func(function() as integer
                        return 123
                    end function)
                end function
             `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });
    });

    describe('type statement', () => {
        it('allows type statement ', () => {
            let { ast, diagnostics } = parse(`
                TYPE x = string
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect(isTypeStatement(ast.statements[0])).to.be.true;
            const stmt = ast.statements[0] as TypeStatement;
            expect(stmt.tokens.type.text).to.eq('TYPE');
            expect(stmt.value).to.exist;
        });

        it('is disallowed in brightscript mode', () => {
            let { diagnostics } = parse(`
                type x = string
            `, ParseMode.BrightScript);
            expectDiagnosticsIncludes(diagnostics, [
                DiagnosticMessages.bsFeatureNotSupportedInBrsFiles('type statements')
            ]);
        });

        it('disallows `type` for function name', () => {
            let { diagnostics } = parse(`
                function type() as integer
                    return 1
                end function
            `, ParseMode.BrighterScript);
            expectDiagnostics(diagnostics, [
                DiagnosticMessages.cannotUseReservedWordAsIdentifier('type').message
            ]);
        });

        it('disallows `type` for variable name', () => {
            let { diagnostics } = parse(`
                function foo() as integer
                    type = 1
                    return type
                end function
            `, ParseMode.BrighterScript);
            expectDiagnostics(diagnostics, [
                DiagnosticMessages.cannotUseReservedWordAsIdentifier('type').message
            ]);
        });

        it('has error when rhs is not a type', () => {
            let { diagnostics } = parse(`
                type x = 123
            `, ParseMode.BrighterScript);
            expectDiagnostics(diagnostics, [
                DiagnosticMessages.expectedIdentifier('=').message
            ]);
        });

        it('allows type statement with complicated type', () => {
            let { ast, diagnostics } = parse(`
                type x = string or CustomKlass or roAssociativeArray
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect(isTypeStatement(ast.statements[0])).to.be.true;
            const stmt = ast.statements[0] as TypeStatement;
            expect(stmt.tokens.type.text).to.eq('type');
            expect(stmt.value).to.exist;
        });
    });


    describe('inline interface index signatures', () => {
        function getInlineInterface(source: string) {
            const result = parse(source, ParseMode.BrighterScript);
            const func = (result.ast.statements[0] as FunctionStatement).func;
            return {
                diagnostics: result.diagnostics,
                inlineInterface: func.parameters[0].typeExpression?.expression as InlineInterfaceExpression
            };
        }

        it('parses a signature alongside members', () => {
            const { diagnostics, inlineInterface } = getInlineInterface(`
                sub t(x as { [key as string] as integer, one as integer })
                end sub
            `);
            expectZeroDiagnostics(diagnostics);
            expect(inlineInterface.indexSignatures.length).to.eql(1);
            expect(inlineInterface.members.map(member => member.tokens.name.text)).to.eql(['one']);
            expect(inlineInterface.indexSignatures[0].tokens.keyName.text).to.eql('key');
            expect(util.getTypeExpressionName(inlineInterface)).to.eql('{ [key as string] as integer, one as integer }');
        });

        it('parses a signature after members and across lines', () => {
            const { diagnostics, inlineInterface } = getInlineInterface(`
                sub t(x as {
                    one as integer
                    [key as string] as string or boolean
                })
                end sub
            `);
            expectZeroDiagnostics(diagnostics);
            expect(inlineInterface.indexSignatures.length).to.eql(1);
            expect(inlineInterface.members.length).to.eql(1);
        });

        it('parses a signature as the only entry', () => {
            const { diagnostics, inlineInterface } = getInlineInterface(`
                sub t(x as {[key as string] as integer})
                end sub
            `);
            expectZeroDiagnostics(diagnostics);
            expect(inlineInterface.indexSignatures.length).to.eql(1);
            expect(inlineInterface.members.length).to.eql(0);
        });

        it('flags an optional signature without treating `optional` as a member', () => {
            const { diagnostics, inlineInterface } = getInlineInterface(`
                sub t(x as { optional [key as string] as integer })
                end sub
            `);
            expectDiagnostics(diagnostics, [
                DiagnosticMessages.indexSignatureCannotBeOptional()
            ]);
            expect(inlineInterface.indexSignatures.length).to.eql(1);
            expect(inlineInterface.members.length).to.eql(0);
        });

        it('still allows `optional` as a regular member name', () => {
            const { diagnostics, inlineInterface } = getInlineInterface(`
                sub t(x as { optional as string, optional, [key as string] as string })
                end sub
            `);
            expectZeroDiagnostics(diagnostics);
            expect(inlineInterface.members.map(member => member.tokens.name.text)).to.eql(['optional', 'optional']);
            expect(inlineInterface.indexSignatures.length).to.eql(1);
        });

        it('flags a missing value type', () => {
            const { diagnostics, inlineInterface } = getInlineInterface(`
                sub t(x as { [key as string], one as integer })
                end sub
            `);
            expectDiagnostics(diagnostics, [
                DiagnosticMessages.indexSignatureMissingValueType()
            ]);
            expect(inlineInterface.indexSignatures[0].valueTypeExpression).not.to.exist;
            expect(inlineInterface.members.length).to.eql(1);
        });

        it('flags a missing closing bracket', () => {
            const { diagnostics } = parse(`
                sub t(x as { [key as string as integer })
                end sub
            `, ParseMode.BrighterScript);
            expectDiagnosticsIncludes(diagnostics, [
                DiagnosticMessages.unmatchedLeftToken('[', 'index signature')
            ]);
        });

        it('flags a second signature', () => {
            const { diagnostics, inlineInterface } = getInlineInterface(`
                sub t(x as { [key as string] as integer, [other as string] as string })
                end sub
            `);
            expectDiagnostics(diagnostics, [
                DiagnosticMessages.duplicateIndexSignature()
            ]);
            expect(inlineInterface.indexSignatures.length).to.eql(2);
        });

        it('is disallowed in brightscript mode', () => {
            const { diagnostics } = parse(`
                sub t(x as { [key as string] as integer })
                end sub
            `, ParseMode.BrightScript);
            expectDiagnosticsIncludes(diagnostics, [
                DiagnosticMessages.bsFeatureNotSupportedInBrsFiles('inline interface')
            ]);
        });
    });

    describe('inline interfaces (more)', () => {
        it('inline interface as return type', () => {
            let { ast, diagnostics } = parse(`
               function test() as {x as string}
                    print {x: "hello"}
                end function
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements.length).to.eq(1);
        });

        it('parses a big inline interface as param type', () => {
            let { ast, diagnostics } = parse(`
                sub test(foo as {
                    x as string,
                    y as {a as integer}
                    z})
                    print foo.x + y.a.toStr()
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements.length).to.eq(1);
        });

        it('allows optional members', () => {
            let { ast, diagnostics } = parse(`
                sub test(p as {x as string, optional y})
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
            expect(ast.statements.length).to.eq(1);
        });

        it('is allowed as typecast', () => {
            let { diagnostics } = parse(`
                sub test(p)
                    print (p as {name as string}).name
                end sub
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('is allowed as class and interface field', () => {
            let { diagnostics } = parse(`
                class Klass
                    x as {name as string}
                end class
                interface Iface
                    y as {age as integer}
                end interface
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('can have custom type as member type', () => {
            let { diagnostics } = parse(`
                interface IFace
                   name as string
                end interface
                function test(z as {foo as IFace})
                    return z.foo.name
                end function
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('can have per-member doc comment', () => {
            let { diagnostics } = parse(`
                interface IFace
                    inline as {
                        ' comment 1
                        name as string
                        ' comment 2
                        age as integer
                    }
                end interface
                function test(z as {foo as IFace})
                    return z.foo.inline.name
                end function
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('can have string literals as members', () => {
            let { diagnostics } = parse(`
                function test(z as {"this is a stringliteral" as string})
                    return z["this is a stringliteral"]
                end function
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });
    });

    describe('for each with types', () => {
        it('parses without errors', () => {
            let { diagnostics } = parse(`
                function main()
                    for each item as string in ["a", "b", "c"]
                        print item
                    end for
                end function
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });

        it('allows complicated expressions', () => {
            let { diagnostics } = parse(`
                function main(data)
                    for each item as {a as integer or boolean, b as SomeInterface[], c as {id as string} } or string in data
                        print item
                    end for
                end function
            `, ParseMode.BrighterScript);
            expectZeroDiagnostics(diagnostics);
        });
    });

    describe('line continuation', () => {
        describe('binary operator continuation', () => {
            it('is allowed after arithmetic operators in BrighterScript mode', () => {
                let { diagnostics } = parse(`
                    sub main()
                        a = x +
                            y
                        b = x -
                            y
                        c = x *
                            y
                        d = x /
                            y
                        e = x \\
                            y
                        f = x mod
                            y
                        g = x ^
                            y
                    end sub
                `, ParseMode.BrighterScript);
                expectZeroDiagnostics(diagnostics);
            });

            it('is allowed after boolean operators in BrighterScript mode', () => {
                let { diagnostics } = parse(`
                    sub main()
                        a = isValid and
                            isEnabled
                        b = isValid or
                            isEnabled
                    end sub
                `, ParseMode.BrighterScript);
                expectZeroDiagnostics(diagnostics);
            });

            it('is allowed after relational operators in BrighterScript mode', () => {
                let { diagnostics } = parse(`
                    sub main()
                        a = x =
                            y
                        b = x <>
                            y
                        c = x >
                            y
                        d = x >=
                            y
                        e = x <
                            y
                        f = x <=
                            y
                    end sub
                `, ParseMode.BrighterScript);
                expectZeroDiagnostics(diagnostics);
            });

            it('is not allowed in BrightScript mode', () => {
                let { diagnostics } = parse(`
                    sub main()
                        result = value1 +
                                 value2
                    end sub
                `, ParseMode.BrightScript);
                expectDiagnosticsIncludes(diagnostics, [
                    DiagnosticMessages.unexpectedToken('\n'),
                    DiagnosticMessages.expectedStatement()
                ]);
            });
        });

        describe('function call argument continuation', () => {
            it('is not allowed in BrightScript mode', () => {
                let { diagnostics } = parse(`
                    sub main()
                        result = foo(
                            arg1,
                            arg2
                        )
                    end sub
                    sub foo(a, b)
                    end sub
                `, ParseMode.BrightScript);
                expectDiagnosticsIncludes(diagnostics, [
                    DiagnosticMessages.unexpectedToken('\n'),
                    DiagnosticMessages.unmatchedLeftToken('(', 'function call arguments'),
                    DiagnosticMessages.expectedStatement()
                ]);
            });

            it('is allowed in BrighterScript mode', () => {
                let { diagnostics } = parse(`
                    sub main()
                        result = foo(
                            arg1,
                            arg2
                        )
                    end sub
                    sub foo(a, b)
                    end sub
                `, ParseMode.BrighterScript);
                expectZeroDiagnostics(diagnostics);
            });

            it('does not affect inline objects passed as arguments in BrightScript mode', () => {
                let { diagnostics } = parse(`
                    sub main()
                        foo({
                            key: "value"
                        })
                    end sub
                    sub foo(a)
                    end sub
                `, ParseMode.BrightScript);
                expectZeroDiagnostics(diagnostics);
            });
        });

        describe('minFirmwareVersion >= 15.3 in BrightScript mode', () => {
            it('allows binary operator continuation in BrightScript mode when minFirmwareVersion is 15.3', () => {
                let { tokens } = Lexer.scan(`
                    sub main()
                        result = value1 +
                                 value2
                    end sub
                `);
                let { diagnostics } = Parser.parse(tokens, {
                    mode: ParseMode.BrightScript,
                    minFirmwareVersion: '15.3'
                });
                expectZeroDiagnostics(diagnostics);
            });

            it('allows binary operator continuation in BrightScript mode when minFirmwareVersion is above 15.3', () => {
                let { tokens } = Lexer.scan(`
                    sub main()
                        result = value1 +
                                 value2
                    end sub
                `);
                let { diagnostics } = Parser.parse(tokens, {
                    mode: ParseMode.BrightScript,
                    minFirmwareVersion: '16.0.0'
                });
                expectZeroDiagnostics(diagnostics);
            });

            it('does not allow binary operator continuation in BrightScript mode when minFirmwareVersion is below 15.3', () => {
                let { tokens } = Lexer.scan(`
                    sub main()
                        result = value1 +
                                 value2
                    end sub
                `);
                let { diagnostics } = Parser.parse(tokens, {
                    mode: ParseMode.BrightScript,
                    minFirmwareVersion: '11.0.0'
                });
                expectDiagnosticsIncludes(diagnostics, [
                    DiagnosticMessages.unexpectedToken('\n'),
                    DiagnosticMessages.expectedStatement()
                ]);
            });

            it('allows function call argument continuation in BrightScript mode when minFirmwareVersion is 15.3', () => {
                let { tokens } = Lexer.scan(`
                    sub main()
                        result = foo(
                            arg1,
                            arg2
                        )
                    end sub
                    sub foo(a, b)
                    end sub
                `);
                let { diagnostics } = Parser.parse(tokens, {
                    mode: ParseMode.BrightScript,
                    minFirmwareVersion: '15.3.0'
                });
                expectZeroDiagnostics(diagnostics);
            });

            it('does not allow function call argument continuation in BrightScript mode when minFirmwareVersion is below 15.3', () => {
                let { tokens } = Lexer.scan(`
                    sub main()
                        result = foo(
                            arg1,
                            arg2
                        )
                    end sub
                    sub foo(a, b)
                    end sub
                `);
                let { diagnostics } = Parser.parse(tokens, {
                    mode: ParseMode.BrightScript,
                    minFirmwareVersion: '15.2.9'
                });
                expectDiagnosticsIncludes(diagnostics, [
                    DiagnosticMessages.unexpectedToken('\n'),
                    DiagnosticMessages.unmatchedLeftToken('(', 'function call arguments'),
                    DiagnosticMessages.expectedStatement()
                ]);
            });
        });
    });

    /* eslint-disable no-template-curly-in-string */
    describe('location boundaries', () => {
        const srcPath = s`${rootDir}/source/main.bs`;
        const uri = util.pathToUri(srcPath);

        function parseDiagnostics(text: string, mode = ParseMode.BrighterScript) {
            return Parser.parse(text, {
                srcPath: srcPath,
                mode: mode
            }).diagnostics;
        }

        it('flags a CRLF newline token at the end of a line', () => {
            expectDiagnostics(parseDiagnostics('sub main()\r\n    print 1 +\r\nend sub', ParseMode.BrightScript), [{
                ...DiagnosticMessages.unexpectedToken('\r\n'),
                location: { uri: uri, range: Range.create(1, 13, 1, 15) }
            }]);
        });

        it('flags a LF newline token at the end of a line after a surrogate-pair emoji', () => {
            expectDiagnostics(parseDiagnostics('sub main()\n    print "😀" +\nend sub', ParseMode.BrightScript), [{
                ...DiagnosticMessages.unexpectedToken('\n'),
                location: { uri: uri, range: Range.create(1, 16, 1, 17) }
            }]);
        });

        it('flags a token at column 0 after a multi-line template string containing CRLF', () => {
            expectDiagnostics(parseDiagnostics('sub main()\n    x = `a\r\n${1}\n` +\nend sub'), [{
                ...DiagnosticMessages.unexpectedToken('end sub'),
                location: { uri: uri, range: Range.create(4, 0, 4, 7) }
            }]);
        });

        it('flags a token inside a template string expression', () => {
            expectDiagnostics(parseDiagnostics('sub main()\n    x = `a ${1 +}`\nend sub'), [{
                ...DiagnosticMessages.unexpectedToken('}'),
                location: { uri: uri, range: Range.create(1, 16, 1, 17) }
            }]);
        });

        it('flags a token inside a template string expression on a later line of the template', () => {
            expectDiagnostics(parseDiagnostics('sub main()\r\n    x = `😀 ${1}\r\n  and ${1 +}`\r\nend sub'), [{
                ...DiagnosticMessages.unexpectedToken('}'),
                location: { uri: uri, range: Range.create(2, 11, 2, 12) }
            }]);
        });

        it('flags the end of a file with no trailing newline', () => {
            expectDiagnostics(parseDiagnostics('sub main()\n    print 1\nend sub\nsub'), [{
                ...DiagnosticMessages.expectedIdentifier('sub'),
                location: { uri: uri, range: Range.create(3, 3, 3, 4) }
            }]);
        });

        it('flags an unmatched token at the end of a file with no trailing newline', () => {
            expectDiagnostics(parseDiagnostics('sub main()\r\n    print 1\r\nend sub\r\nprint (1'), [{
                ...DiagnosticMessages.unmatchedLeftToken('(', 'expression'),
                location: { uri: uri, range: Range.create(3, 8, 3, 9) }
            }]);
        });
    });
    /* eslint-enable no-template-curly-in-string */
});

export function parse(text: string, mode?: ParseMode, bsConsts: Record<string, boolean> = {}) {
    let { tokens } = Lexer.scan(text);
    const bsConstMap = new Map<string, boolean>();
    for (const constName in bsConsts) {
        bsConstMap.set(constName.toLowerCase(), bsConsts[constName]);
    }
    return Parser.parse(tokens, {
        srcPath: s`${rootDir}/source/main.brs`,
        mode: mode!,
        bsConsts: bsConstMap
    });
}

export function rangeToArray(range: Range) {
    return [
        range.start.line,
        range.start.character,
        range.end.line,
        range.end.character
    ];
}

function expectCommentWithText(stat: Statement, text: string) {
    const trivia = stat.leadingTrivia;
    if (trivia) {
        expect(trivia.filter(tok => tok.kind === TokenKind.Comment).map(t => t.text).join('\n')).to.equal(text);
    } else {
        failStatementType(stat, 'Comment');
    }
}

export function failStatementType(stat: Statement, type: string) {
    assert.fail(`Statement ${stat.constructor.name} line ${util.getLocation(stat)?.range.start.line} is not a ${type}`);
}
