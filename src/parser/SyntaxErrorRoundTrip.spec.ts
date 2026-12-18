import { expect } from '../chai-config.spec';
import { Parser, ParseMode } from './Parser';
import { isFunctionStatement } from '../astUtils/reflection';
import type { FunctionStatement } from './Statement';
import { Lexer } from '../lexer/Lexer';
import { DiagnosticMessages } from '../DiagnosticMessages';
import { TokenKind } from '../lexer/TokenKind';

/**
 * Code with syntax errors (i.e. while the user is still typing) should still round-trip through `ast.toString()`
 */
describe('AST toString with syntax errors', () => {
    /**
     * Parse the text (which has syntax errors), and verify that converting the AST back to a string produces the exact same text.
     * Also verifies the same for a clone of the AST
     */
    function testRoundTrip(text: string) {
        const parser = Parser.parse(text, { mode: ParseMode.BrighterScript });
        expect(parser.diagnostics).not.to.be.empty;
        expect(parser.ast.toString()).to.eql(text);
        expect(parser.ast.clone().toString()).to.eql(text);
    }

    it('keeps tokens that were skipped by the parser', () => {
        testRoundTrip(`
            sub test()
                thing = alpha.Direction.
                print name.
                t =
                foo(
                    1,
                    2
            end sub
            function DoSomething
            end function
            class
        `);
    });

    it('moves skipped tokens into the leading trivia of the next token in the AST', () => {
        const parser = Parser.parse(`sub main()\n    print a.\nend sub`);
        expect(parser.diagnostics).not.to.be.empty;
        const func = parser.ast.findChild<FunctionStatement>(isFunctionStatement);
        expect(func.func.tokens.endFunctionType.leadingTrivia.map(x => x.text)).to.eql(['.', '\n']);
    });

    it('keeps unexpected characters', () => {
        testRoundTrip(`
            sub main()
                print thi|
                z::;;%%%%%% 'comment
                #if %
                    print "true"
                #end if
            end sub
        `);
    });

    it('keeps unexpected characters as leading trivia, but not in the token list', () => {
        const { tokens, diagnostics } = Lexer.scan(`x = 1 |%\ny = 2`);
        //the lexer still reports them
        expect(diagnostics.map(x => x.message)).to.eql([
            DiagnosticMessages.unexpectedCharacter('|').message,
            DiagnosticMessages.unexpectedCharacter('%').message
        ]);
        //but the parser never sees them
        expect(tokens.map(x => x.kind)).not.to.include(TokenKind.UnexpectedCharacter);
        expect(tokens.find(x => x.kind === TokenKind.Newline).text).to.eql('\n');
        //they're in the leading trivia of the next token
        const y = tokens.find(x => x.text === 'y');
        expect(y.leadingTrivia.map(x => `${x.kind}:${x.text}`)).to.eql([
            'Whitespace: ',
            'UnexpectedCharacter:|',
            'UnexpectedCharacter:%',
            'Newline:\n'
        ]);
    });

    it('keeps tokens for unterminated blocks', () => {
        testRoundTrip(`
            sub test()
                m.data = {hello:
            end sub
        `);
        testRoundTrip(`sub test()\n    if true\n`);
        testRoundTrip(`class Animal\n    public name as string\n`);
        testRoundTrip(`sub main()\n    #if true\n        print "hello"\n`);
    });

    it('keeps tokens from invalid code in conditional compile blocks', () => {
        testRoundTrip(`
            sub main()
                #if true
                    print "debug"
                #else
                    this is not valid code
                #end if
                #if false
                    this is not valid code either
                #endif
            end sub
        `);
    });

    it('handles `#error` with no message', () => {
        const parser = Parser.parse(`#error\nprint "hello"`);
        expect(parser.ast.toString()).to.eql(`#error\nprint "hello"`);
    });
});
