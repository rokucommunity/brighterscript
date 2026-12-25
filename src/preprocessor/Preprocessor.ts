import type { Token } from '../lexer/Token';
import { TokenKind } from '../lexer/TokenKind';
import type * as CC from './Chunk';
import type { Diagnostic } from 'vscode-languageserver';
import { DiagnosticMessages } from '../DiagnosticMessages';
import { PreprocessorParser } from './PreprocessorParser';
import type { Manifest } from './Manifest';
import { getBsConst } from './Manifest';

/**
 * A simple pre-processor that executes BrightScript's conditional compilation directives by
 * selecting chunks of tokens to be considered for later evaluation.
 */
export class Preprocessor implements CC.Visitor {
    private constants = new Map<string, boolean>();

    /** The set of errors encountered when pre-processing conditional compilation directives. */
    public diagnostics = [] as Diagnostic[];

    public processedTokens: Token[] = [];

    /**
     * Filters the tokens contained within a set of chunks based on a set of constants.
     * @param tokens the tokens
     * @param manifest a manifest used to extract bs_const properties from
     * @returns an object containing an array of `errors` and an array of `processedTokens` filtered by conditional
     *          compilation directives included within
     */
    public process(tokens: Token[], manifest: Manifest) {
        this.processedTokens = [];
        let parser = PreprocessorParser.parse(tokens);
        //absorb the parser's diagnostic messages
        this.diagnostics.push(...parser.diagnostics);

        //if we found diagnostics, quit now
        if (parser.diagnostics.length > 0) {
            return this;
        }
        let bsConst = getBsConst(manifest);
        this.filter(parser.chunks, bsConst);
        return this;
    }

    public filter(chunks: ReadonlyArray<CC.Chunk>, bsConst?: Map<string, boolean>) {
        this.constants = new Map(bsConst);

        this.processedTokens = chunks
            .map(chunk => chunk.accept(this))
            .reduce(
                (allTokens: Token[], chunkTokens: Token[]) => [
                    ...allTokens,
                    ...chunkTokens
                ], []
            );
        return this;
    }

    public static process(tokens: Token[], manifest: Manifest) {
        return new Preprocessor().process(tokens, manifest);
    }

    /**
     * Emits an error via this processor's `events` property, then throws it.
     * @param diagnostic the ParseError to emit then throw
     */
    private addError(diagnostic: Diagnostic) {
        this.diagnostics.push(diagnostic);
        return diagnostic;
    }


    /**
     * Handles a simple chunk of BrightScript tokens by returning the tokens contained within.
     * @param chunk the chunk to extract tokens from
     * @returns the array of tokens contained within `chunk`
     */
    public visitBrightScript(chunk: CC.BrightScriptChunk) {
        return chunk.tokens;
    }

    /**
     * Handles a BrightScript `#const` directive, creating a variable in-scope only for the
     * conditional compilation pass.
     * @param chunk the `#const` directive, including the name and variable to use for the constant
     * @returns an empty array, since `#const` directives are always removed from the evaluated script.
     */
    public visitDeclaration(chunk: CC.DeclarationChunk) {
        const nameLower = chunk.name?.text?.toLocaleLowerCase();
        if (this.constants.has(nameLower)) {
            this.addError({
                ...DiagnosticMessages.duplicateConstDeclaration(chunk.name.text),
                range: chunk.name.range
            });
        }

        let value: boolean;
        switch (chunk.value.kind) {
            case TokenKind.True:
                value = true;
                break;
            case TokenKind.False:
                value = false;
                break;
            case TokenKind.Identifier:
                if (this.constants.has(nameLower)) {
                    value = this.constants.get(nameLower);
                    break;
                }

                this.addError({
                    ...DiagnosticMessages.constAliasDoesNotExist(chunk.value.text),
                    range: chunk.value.range
                });
                break;
            default:
                this.addError({
                    ...DiagnosticMessages.invalidHashConstValue(),
                    range: chunk.value.range
                });
        }

        this.constants.set(nameLower, value);

        return [];
    }

    /**
     * Throws an error, stopping "compilation" of the program.
     * @param chunk the error to report to users
     * @throws a JavaScript error with the provided message
     */
    public visitError(chunk: CC.ErrorChunk): never {
        // eslint-disable-next-line @typescript-eslint/no-throw-literal
        throw this.addError({
            ...DiagnosticMessages.hashError(chunk.message.text),
            range: chunk.range
        });
    }

    /**
     * Produces tokens from a branch of a conditional-compilation `#if`, or no tokens if no branches evaluate to `true`.
     * @param chunk the `#if` directive, any `#else if` or `#else` directives, and their associated BrightScript chunks.
     * @returns an array of tokens to include in the final executed script.
     */
    public visitIf(chunk: CC.HashIfStatement): Token[] {
        if (this.evaluateCondition(chunk.condition, chunk.not)) {
            return chunk.thenChunks
                .map(chunk => chunk.accept(this))
                .reduce((allTokens, chunkTokens: Token[]) => [...allTokens, ...chunkTokens], []);
        } else {
            for (const elseIf of chunk.elseIfs) {
                if (this.evaluateCondition(elseIf.condition, elseIf.not)) {
                    return elseIf.thenChunks
                        .map(chunk => chunk.accept(this))
                        .reduce(
                            (allTokens, chunkTokens: Token[]) => [...allTokens, ...chunkTokens],
                            []
                        );
                }
            }
        }

        if (chunk.elseChunks) {
            return chunk.elseChunks
                .map(chunk => chunk.accept(this))
                .reduce((allTokens, chunkTokens: Token[]) => [...allTokens, ...chunkTokens], []);
        }

        return [];
    }

    /**
     * Resolves a token to a JavaScript boolean value, or logs a diagnostic error.
     * @param token the token to resolve to either `true`, `false`, or `undefined`
     * @param not the `not` token in front of the condition. If present, the resolved value is negated
     */
    public evaluateCondition(token: Token, not?: Token): boolean | undefined {
        const value = this.resolveConditionValue(token);
        //a condition that can't be resolved already has a diagnostic, and has no value to negate
        return not && value !== undefined ? !value : value;
    }

    private resolveConditionValue(token: Token): boolean | undefined {
        switch (token.kind) {
            case TokenKind.True:
                return true;
            case TokenKind.False:
                return false;
            case TokenKind.Identifier:
                const nameLower = token.text?.toLowerCase();
                if (this.constants.has(nameLower)) {
                    return !!this.constants.get(nameLower);
                }
                this.addError({
                    ...DiagnosticMessages.referencedConstDoesNotExist(),
                    range: token.range
                });
                break;
            default:
                this.addError({
                    ...DiagnosticMessages.invalidHashIfValue(),
                    range: token.range
                });
        }
    }
}
