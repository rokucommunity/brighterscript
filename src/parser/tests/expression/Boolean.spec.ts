import { expect } from '../../../chai-config.spec';

import { Parser } from '../../Parser';
import { TokenKind } from '../../../lexer/TokenKind';
import { EOF, identifier, token } from '../Parser.spec';
import { Range } from 'vscode-languageserver';
import { util } from '../../../util';
import { expectZeroDiagnostics, getTestTranspile, rootDir, testLocatable } from '../../../testHelpers.spec';
import type { AssignmentStatement } from '../../Statement';
import type { BinaryExpression, VariableExpression } from '../../Expression';
import { isBinaryExpression, isLiteralExpression, isUnaryExpression } from '../../../astUtils/reflection';
import { Program } from '../../../Program';

describe('parser boolean expressions', () => {

    it('parses boolean ANDs', () => {
        let { ast, diagnostics } = Parser.parse([
            identifier('_'),
            token(TokenKind.Equal, '='),
            token(TokenKind.True, 'true'),
            token(TokenKind.And, 'and'),
            token(TokenKind.False, 'false'),
            EOF
        ]);

        expect(diagnostics).to.be.lengthOf(0);
        expect(ast.statements).to.be.length.greaterThan(0);
    });

    it('parses boolean ORs', () => {
        let { ast, diagnostics } = Parser.parse([
            identifier('_'),
            token(TokenKind.Equal, '='),
            token(TokenKind.True, 'true'),
            token(TokenKind.Or, 'or'),
            token(TokenKind.False, 'false'),
            EOF
        ]);

        expect(diagnostics).to.be.lengthOf(0);
        expect(ast.statements).to.be.length.greaterThan(0);
    });

    it('location tracking', () => {
        /**
         *    0   0   0   1   1   2
         *    0   4   8   2   6   0
         *  +----------------------
         * 0| a = true and false
         */
        const parser = Parser.parse([
            {
                kind: TokenKind.Identifier,
                text: 'a',
                leadingTrivia: [],
                ...testLocatable(0, 0, 0, 1)
            },
            {
                kind: TokenKind.Equal,
                text: '=',
                leadingTrivia: [],
                ...testLocatable(0, 2, 0, 3)
            },
            {
                kind: TokenKind.True,
                text: 'true',
                leadingTrivia: [],
                ...testLocatable(0, 4, 0, 8)
            },
            {
                kind: TokenKind.And,
                text: 'and',
                leadingTrivia: [],
                ...testLocatable(0, 9, 0, 12)
            },
            {
                kind: TokenKind.False,
                text: 'false',
                leadingTrivia: [],
                ...testLocatable(0, 13, 0, 18)
            },
            {
                kind: TokenKind.Eof,
                text: '\0',
                leadingTrivia: [],
                ...testLocatable(0, 18, 0, 19)
            }
        ]);

        expectZeroDiagnostics(parser);
        expect(util.getLocation((parser.ast.statements[0] as AssignmentStatement).value).range).deep.include(
            Range.create(0, 4, 0, 18)
        );
    });

    describe('precedence', () => {
        function stringify(expr: any): string {
            if (isBinaryExpression(expr)) {
                return `(${stringify(expr.left)} ${expr.tokens.operator.text} ${stringify(expr.right)})`;
            } else if (isUnaryExpression(expr)) {
                return `(${expr.tokens.operator.text} ${stringify(expr.right)})`;
            } else if (isLiteralExpression(expr)) {
                return expr.tokens.value.text;
            }
            return (expr as VariableExpression).tokens.name.text;
        }

        function parseValue(text: string) {
            const parser = Parser.parse(text);
            expectZeroDiagnostics(parser);
            return (parser.ast.statements[0] as AssignmentStatement).value as BinaryExpression;
        }

        it('binds AND tighter than OR when OR comes first', () => {
            const value = parseValue('x = a or b and c');
            expect(value.tokens.operator.kind).to.equal(TokenKind.Or);
            expect(stringify(value)).to.equal('(a or (b and c))');
        });

        it('binds AND tighter than OR when AND comes first', () => {
            const value = parseValue('x = a and b or c');
            expect(value.tokens.operator.kind).to.equal(TokenKind.Or);
            expect(stringify(value)).to.equal('((a and b) or c)');
        });

        it('binds AND tighter than OR in longer chains', () => {
            expect(
                stringify(parseValue('x = a or b and c or d and e'))
            ).to.equal('((a or (b and c)) or (d and e))');
        });

        it('keeps AND left-associative', () => {
            expect(stringify(parseValue('x = a and b and c'))).to.equal('((a and b) and c)');
        });

        it('keeps OR left-associative', () => {
            expect(stringify(parseValue('x = a or b or c'))).to.equal('((a or b) or c)');
        });

        it('handles not and relational operands', () => {
            expect(stringify(parseValue('x = not a or b and c'))).to.equal('((not a) or (b and c))');
            expect(stringify(parseValue('x = not a and b or c'))).to.equal('(((not a) and b) or c)');
            expect(stringify(parseValue('x = a = 1 or b and c = 2'))).to.equal('((a = 1) or (b and (c = 2)))');
            expect(stringify(parseValue('x = a = 1 or b < 2 and not c'))).to.equal('((a = 1) or ((b < 2) and (not c)))');
        });
    });

    describe('transpile', () => {
        let program: Program;
        const testTranspile = getTestTranspile(() => [program, rootDir]);

        beforeEach(() => {
            program = new Program({ rootDir: rootDir });
        });

        afterEach(() => {
            program.dispose();
        });

        it('keeps mixed AND/OR output unchanged', async () => {
            await testTranspile(`
                sub main(a, b, c, d)
                    print a or b and c or d
                    print not a and b = 1 or c < 2
                end sub
            `);
        });
    });
});
