/* eslint no-template-curly-in-string: 0 */
import { expect } from '../chai-config.spec';
import { Parser, ParseMode } from './Parser';
import { util } from '../util';
import { TokenKind } from '../lexer/TokenKind';
import { Lexer } from '../lexer/Lexer';
import type { Token } from '../lexer/Token';
import {
    isAAMemberExpression,
    isAALiteralExpression,
    isArrayLiteralExpression,
    isCallExpression,
    isCallfuncExpression,
    isCaseStatement,
    isDimStatement,
    isFunctionStatement,
    isIndexedGetExpression,
    isIndexedSetStatement,
    isInlineInterfaceExpression,
    isInterfaceMethodStatement,
    isLabelStatement,
    isMethodStatement,
    isPrintStatement,
    isTaggedTemplateStringExpression,
    isTemplateStringExpression,
    isTernaryExpression,
    isTypedFunctionTypeExpression
} from '../astUtils/reflection';
import type { Body, CaseStatement, ConditionalCompileErrorStatement, DimStatement, FunctionStatement, IndexedSetStatement, InterfaceMethodStatement, LabelStatement, MethodStatement, PrintStatement } from './Statement';
import type { AALiteralExpression, AAMemberExpression, ArrayLiteralExpression, CallExpression, CallfuncExpression, IndexedGetExpression, InlineInterfaceExpression, SpreadExpression, TaggedTemplateStringExpression, TemplateStringExpression, TernaryExpression, TypedFunctionTypeExpression } from './Expression';
import type { AstNode } from './AstNode';

/**
 * The parser keeps the tokens it used to consume and throw away, so that the AST holds all of the source code
 */
describe('Parser tokens', () => {
    function parse(text: string) {
        const parser = Parser.parse(text, { mode: ParseMode.BrighterScript });
        expect(parser.diagnostics.map(x => x.message)).to.eql([]);
        return parser.ast;
    }

    function texts(tokens: Token[]) {
        return tokens?.map(x => x?.text);
    }

    it('stores commas on the nodes that use them', () => {
        const ast = parse(`
            function test(a, b)
                doSomething(1, 2)
                x = [1, 2
                    3]
                y = z[1, 2]
                z[1, 2] = 3
                dim w[1, 2]
                m.node@.callfunc(1, 2)
            end function
        `);
        expect(texts(ast.findChild<FunctionStatement>(isFunctionStatement).func.tokens.commas)).to.eql([',']);
        expect(texts(ast.findChild<CallExpression>(isCallExpression).tokens.commas)).to.eql([',']);
        //elements separated by a newline have no comma
        expect(texts(ast.findChild<ArrayLiteralExpression>(isArrayLiteralExpression).tokens.commas)).to.eql([',']);
        expect(texts(ast.findChild<IndexedGetExpression>(isIndexedGetExpression).tokens.commas)).to.eql([',']);
        expect(texts(ast.findChild<IndexedSetStatement>(isIndexedSetStatement).tokens.commas)).to.eql([',']);
        expect(texts(ast.findChild<DimStatement>(isDimStatement).tokens.commas)).to.eql([',']);
        expect(texts(ast.findChild<CallfuncExpression>(isCallfuncExpression).tokens.commas)).to.eql([',']);
    });

    it('stores commas in types, interfaces, and case values', () => {
        const ast = parse(`
            interface IThing
                function doSomething(a, b, c)
            end interface
            sub test(callback as function(a, b), value)
                select case value
                    case 1, 2, 3
                end select
            end sub
        `);
        expect(texts(ast.findChild<InterfaceMethodStatement>(isInterfaceMethodStatement).tokens.commas)).to.eql([',', ',']);
        expect(texts(ast.findChild<TypedFunctionTypeExpression>(isTypedFunctionTypeExpression).tokens.commas)).to.eql([',']);
        expect(texts(ast.findChild<CaseStatement>(isCaseStatement).tokens.commas)).to.eql([',', ',']);
    });

    it('indexes inline interface commas by the source order of the members and index signatures', () => {
        const ast = parse(`sub test(a as { [key as string] as integer, name as string, [other as string] as float })\nend sub`);
        const inlineInterface = ast.findChild<InlineInterfaceExpression>(isInlineInterfaceExpression);
        expect(inlineInterface.getItemsInSourceOrder().map(x => x.kind)).to.eql([
            'InlineInterfaceIndexSignatureExpression',
            'InlineInterfaceMemberExpression',
            'InlineInterfaceIndexSignatureExpression'
        ]);
        expect(texts(inlineInterface.tokens.commas)).to.eql([',', ',']);
    });

    it('stores the comma after a spread in an AA literal', () => {
        const ast = parse(`sub test(a)\n    d = { ...a, key: 1 }\nend sub`);
        const aa = ast.findChild<AALiteralExpression>(isAALiteralExpression);
        expect((aa.elements[0] as SpreadExpression).tokens.comma?.text).to.eql(',');
    });

    it('stores the `.` in `obj.[index]`', () => {
        const ast = parse(`sub test(arr)\n    print arr.[1]\n    arr.[1] = 2\nend sub`);
        expect(ast.findChild<IndexedGetExpression>(isIndexedGetExpression).tokens.dot?.text).to.eql('.');
        expect(ast.findChild<IndexedSetStatement>(isIndexedSetStatement).tokens.dot?.text).to.eql('.');
    });

    it('stores the template string expression begin and end tokens', () => {
        const ast = parse('x = `a${b}c${d}`\ny = tag`a${b}`');
        const template = ast.findChild<TemplateStringExpression>(isTemplateStringExpression);
        expect(texts(template.tokens.expressionBegins)).to.eql(['${', '${']);
        expect(texts(template.tokens.expressionEnds)).to.eql(['}', '}']);
        const tagged = ast.findChild<TaggedTemplateStringExpression>(isTaggedTemplateStringExpression);
        expect(texts(tagged.tokens.expressionBegins)).to.eql(['${']);
        expect(texts(tagged.tokens.expressionEnds)).to.eql(['}']);
    });

    it('stores the end of file token, which holds the trivia after the last statement', () => {
        const ast = parse(`sub main()\nend sub\n'trailing comment\n`) as Body;
        expect(ast.tokens.eof.kind).to.eql(TokenKind.Eof);
        expect(texts(ast.tokens.eof.leadingTrivia)).to.eql(['\n', `'trailing comment`, '\n']);
    });

    it('does not include colons in the leading trivia of the next token when the colon is part of the AST', () => {
        const ast = parse(`x = { a : 1 }\ny = true ? 1 : 2\nsub test()\n    label:\n    goto label\nend sub`);
        const member = ast.findChild<AAMemberExpression>(isAAMemberExpression);
        expect(texts(member.tokens.colon.leadingTrivia)).to.eql([' ']);
        expect(texts(member.value.leadingTrivia)).to.eql([' ']);
        const ternary = ast.findChild<TernaryExpression>(isTernaryExpression);
        expect(texts(ternary.tokens.colon.leadingTrivia)).to.eql([' ']);
        expect(texts(ternary.alternate.leadingTrivia)).to.eql([' ']);
        const label = ast.findChild<LabelStatement>(isLabelStatement);
        expect(label.tokens.colon.text).to.eql(':');
        //the colon is no longer in the trivia of the next statement
        const allTrivia = [] as Token[];
        ast.walk((node: AstNode) => {
            allTrivia.push(...(node.leadingTrivia ?? []));
        }, { walkMode: 3 });
        expect(allTrivia.filter(x => x === label.tokens.colon || x === member.tokens.colon || x === ternary.tokens.colon)).to.be.empty;
    });

    it('handles colons that are not in the leading trivia of the next token', () => {
        //plugins can pass tokens directly to the parser, and those might not have any trivia
        const tokens = Lexer.scan(`x = {a:1}`).tokens.map(x => ({ ...x, leadingTrivia: undefined } as Token));
        const parser = Parser.parse(tokens);
        expect(parser.diagnostics).to.be.empty;
        expect(parser.ast.findChild<AAMemberExpression>(isAAMemberExpression).tokens.colon.text).to.eql(':');
    });

    it('gives tokens that are not in the source code a zero-width location', () => {
        const ast = Parser.parse(`sub main()\n    print\nend sub\nclass Person\n    public getName()\n    end function\nend class`, { mode: ParseMode.BrighterScript }).ast;
        //the empty string the parser adds to an empty print statement
        const literal = ast.findChild<PrintStatement>(isPrintStatement).expressions[0];
        expect(literal.endPosition - literal.startPosition).to.eql(0);
        expect(literal.sourceInfo).to.exist;
        //the `function` keyword the parser adds to a method that doesn't have one
        const functionType = ast.findChild<MethodStatement>(isMethodStatement).func.tokens.functionType;
        expect(functionType.endPosition - functionType.startPosition).to.eql(0);
        expect(functionType.sourceInfo).to.exist;
    });

    it('handles derived tokens when not tracking locations', () => {
        const ast = Parser.parse(`sub main()\n    print\nend sub\nclass Person\n    public getName()\n    end function\nend class`, { mode: ParseMode.BrighterScript, trackLocations: false }).ast;
        expect(ast.findChild<PrintStatement>(isPrintStatement).expressions[0].location).to.be.undefined;
        expect(ast.findChild<MethodStatement>(isMethodStatement).func.tokens.functionType.location).to.be.undefined;
    });

    it('keeps the location of the `#error` message', () => {
        const statement = parse(`#error some message`).statements[0] as ConditionalCompileErrorStatement;
        expect(statement.tokens.message.text).to.eql('some message');
        expect(util.getLocation(statement.tokens.message)?.range).to.eql(util.createRange(0, 7, 0, 19));
    });

    it('joins `#error` messages made from multiple tokens', () => {
        //the lexer always produces a single message token, but plugins can pass their own tokens to the parser
        const tokens = Lexer.scan(`#error\n`).tokens;
        const brsTokens = [
            { ...tokens[0] },
            { kind: TokenKind.Identifier, text: 'some', leadingTrivia: [] } as Token,
            { kind: TokenKind.Identifier, text: 'message', leadingTrivia: [] } as Token,
            ...tokens.slice(1)
        ];
        const parser = Parser.parse(brsTokens);
        expect((parser.ast.statements[0] as ConditionalCompileErrorStatement).tokens.message.text).to.eql('some message');
    });

    it('keeps the new tokens when cloning', () => {
        const ast = parse(`
            sub test(a, b)
                doSomething(1, 2)
                x = \`a\${b}\`
                y = { ...a, key: 1 }
                select case a
                    case 1, 2
                end select
            end sub
        `);
        const clone = ast.clone() as Body;
        expect(texts(clone.findChild<FunctionStatement>(isFunctionStatement).func.tokens.commas)).to.eql([',']);
        expect(texts(clone.findChild<CallExpression>(isCallExpression).tokens.commas)).to.eql([',']);
        expect(texts(clone.findChild<TemplateStringExpression>(isTemplateStringExpression).tokens.expressionBegins)).to.eql(['${']);
        expect((clone.findChild<AALiteralExpression>(isAALiteralExpression).elements[0] as SpreadExpression).tokens.comma?.text).to.eql(',');
        expect(texts(clone.findChild<CaseStatement>(isCaseStatement).tokens.commas)).to.eql([',']);
        expect(clone.tokens.eof).to.exist;
    });
});
