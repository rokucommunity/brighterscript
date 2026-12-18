import { SourceNode } from 'source-map';
import type { Location, Position } from 'vscode-languageserver';
import type { BsConfig } from '../BsConfig';
import { TokenKind } from '../lexer/TokenKind';
import type { Locatable, SourceInfo, Token } from '../lexer/Token';
import type { RangeLike } from '../util';
import { util } from '../util';
import type { TranspileResult } from '../interfaces';

interface TranspileToken {
    startPosition?: number;
    endPosition?: number;
    sourceInfo?: SourceInfo;
    /**
     * Location for tokens that aren't `Locatable` (i.e. SGTokens)
     */
    location?: Location;
    text: string;
    kind?: TokenKind;
    leadingTrivia?: Array<TranspileToken>;
}

/**
 * Anything that can be converted to a SourceNode representing its source code (i.e. an AstNode)
 */
interface SourceNodeProvider {
    toSourceNode(state: TranspileState): SourceNode;
    sourceInfo?: SourceInfo;
    annotations?: SourceNodeProvider[];
}

/**
 * Holds the state of a transpile operation as it works its way through the transpile process
 */
export class TranspileState {
    constructor(
        /**
         * The absolute path to the source location of this file. If sourceRoot is specified,
         * this path will be the full path to the file under sourceRoot instead of rootDir.
         * If the file resides outside of rootDir, then no changes will be made to this path.
         * Used for runtime source literals (SOURCE_FILE_PATH, SOURCE_LOCATION).
         */
        public srcPath: string,
        public options: BsConfig
    ) {
        //if a sourceRoot is specified, swap rootDir for sourceRoot in the path for runtime literals
        if (this.options.sourceRoot) {
            this.srcPath = this.srcPath.replace(
                this.options.rootDir,
                this.options.sourceRoot
            );
        }
    }

    public indentText = '';

    /**
     * If set, every token written by `tokenToSourceNodeWithTrivia` is added to this set
     */
    public writtenTokens?: Set<TranspileToken>;

    /**
     * Append whitespace until we reach the current blockDepth amount
     * @param blockDepthChange - if provided, this will add (or subtract if negative) the value to the block depth BEFORE getting the next indent amount.
     */
    public indent(blockDepthChange = 0) {
        this.blockDepth += blockDepthChange;
        return this.indentText;
    }

    /**
     * The number of active parent blocks for the current location of the state.
     */
    get blockDepth() {
        return this._blockDepth;
    }
    set blockDepth(value: number) {
        this._blockDepth = value;
        this.indentText = value === 0 ? '' : '    '.repeat(value);
    }
    private _blockDepth = 0;

    public newline = '\n';

    /**
     * Cache of uri to source path. Every token is written with its source path, and converting a uri is expensive
     */
    private sourcePathCache = new Map<string, string>();

    private getSource(locatable: RangeLike) {
        const uri = (locatable as Locatable)?.sourceInfo?.uri ?? (locatable as { location: Location })?.location?.uri ?? (locatable as Location)?.uri;
        if (!uri) {
            return this.srcPath;
        }
        let srcPath = this.sourcePathCache.get(uri);
        if (srcPath === undefined) {
            srcPath = util.uriToPath(uri);
            //if a sourceRoot is specified, use that instead of the rootDir
            if (this.options.sourceRoot) {
                srcPath = srcPath.replace(
                    this.options.rootDir,
                    this.options.sourceRoot
                );
            }
            this.sourcePathCache.set(uri, srcPath);
        }
        return srcPath;
    }

    /**
     * Shorthand for creating a new source node
     */
    public sourceNode(locatable: RangeLike, code: string | SourceNode | TranspileResult): SourceNode {
        //source maps only need the start, so skip building a whole `Location` for locatables
        const start = (locatable && 'sourceInfo' in locatable)
            ? this.getLocatableStart(locatable)
            : util.extractRange(locatable)?.start;
        return util.sourceNodeFromTranspileResult(
            //convert 0-based range line to 1-based SourceNode line
            start ? start.line + 1 : null,
            //range and SourceNode character are both 0-based, so no conversion necessary
            start ? start.character : null,
            this.getSource(locatable),
            code
        );
    }

    /**
     * Create a SourceNode from a token. This is more efficient than the above `sourceNode` function
     * because the entire token is passed by reference, instead of the raw string being copied to the parameter,
     * only to then be copied again for the SourceNode constructor
     */
    public tokenToSourceNode(token: TranspileToken, start = this.getTokenStart(token)) {
        return new SourceNode(
            //convert 0-based range line to 1-based SourceNode line
            start ? start.line + 1 : null,
            //range and SourceNode character are both 0-based, so no conversion necessary
            start ? start.character : null,
            this.getSource(token),
            token.text
        );
    }

    /**
     * Create a container SourceNode (one that has no location of its own) from a list of chunks. Empty chunks are ignored.
     */
    public toSourceNode(...chunks: Array<string | SourceNode | undefined>): SourceNode {
        return this.chunksToSourceNode(chunks);
    }

    /**
     * Same as `toSourceNode`, but takes an array. Use this for lists of unknown length (i.e. statements), since spreading a very large
     * array into function arguments overflows the call stack
     */
    private chunksToSourceNode(chunks: Array<string | SourceNode | undefined>): SourceNode {
        const nonEmpty: Array<string | SourceNode> = [];
        for (const chunk of chunks) {
            if (chunk !== undefined && chunk !== null && chunk !== '') {
                nonEmpty.push(chunk);
            }
        }
        return new SourceNode(null, null, null, nonEmpty);
    }

    /**
     * Create a SourceNode from a token, including all of its leading trivia (whitespace, newlines, comments, etc).
     * This is used when rebuilding the original source code from the AST.
     *
     * Tokens created by plugins frequently have no location and no leading trivia, which would cause them to be
     * smashed into the previous token. For those tokens, `defaultLeadingTrivia` is written in place of the missing trivia.
     * @param token the token to convert
     * @param defaultLeadingTrivia text to write before the token when the token has no location and no leading trivia
     */
    public tokenToSourceNodeWithTrivia(token: TranspileToken, defaultLeadingTrivia = ''): SourceNode | undefined {
        if (!token) {
            return undefined;
        }
        const chunks: Array<string | SourceNode> = [];
        if (token.leadingTrivia?.length > 0) {
            for (const trivia of token.leadingTrivia) {
                if (trivia?.text) {
                    chunks.push(this.tokenToSourceNode(trivia));
                }
            }
        } else if (defaultLeadingTrivia && token.text && !this.hasLocation(token)) {
            chunks.push(defaultLeadingTrivia);
        }
        if (token.text) {
            chunks.push(this.tokenToSourceNode(token));
        }
        this.writtenTokens?.add(token);
        return new SourceNode(null, null, null, chunks);
    }

    /**
     * Convert an AstNode to a SourceNode that represents the node's source code, including any annotations attached to it
     * @param node the node to convert
     * @param defaultLeadingTrivia text to write before the node when the node has no location and no leading trivia (i.e. it was created by a plugin)
     */
    public nodeToSourceNode(node: SourceNodeProvider, defaultLeadingTrivia = ''): SourceNode | undefined {
        if (!node) {
            return undefined;
        }
        let result: SourceNode;
        if (node.annotations?.length > 0) {
            const chunks: Array<string | SourceNode> = [];
            for (const annotation of node.annotations) {
                chunks.push(this.nodeToSourceNode(annotation));
            }
            chunks.push(node.toSourceNode(this));
            result = this.chunksToSourceNode(chunks);
        } else {
            //`toSourceNode` always returns a new SourceNode, so there's no need to wrap it
            result = node.toSourceNode(this) ?? new SourceNode(null, null, null, []);
        }
        //nodes without a location (i.e. created by a plugin) might not have any leading trivia, so add the default if it's missing
        if (defaultLeadingTrivia && !this.hasLocation(node) && TranspileState.startsWithNonWhitespace(result)) {
            result.prepend(defaultLeadingTrivia);
        }
        return result;
    }

    /**
     * Convert a list of statements to a SourceNode. Statements added by plugins (i.e. that have no location or leading trivia) are placed on a new line.
     * @param statements the statements to convert
     * @param isFirstStatementOnNewLine should the first statement be placed on a new line when it has no location or leading trivia
     */
    public statementsToSourceNode(statements: SourceNodeProvider[], isFirstStatementOnNewLine = true): SourceNode {
        return this.chunksToSourceNode(
            (statements ?? []).map((statement, i) => {
                return this.nodeToSourceNode(statement, i > 0 || isFirstStatementOnNewLine ? this.newline : '');
            })
        );
    }

    /**
     * Convert a list of AstNodes to a SourceNode, writing the separator token found at the same index after each node
     * (i.e. the commas between function call arguments).
     * @param nodes the nodes to convert
     * @param separators the separator tokens, where `separators[i]` is the separator that comes after `nodes[i]`
     * @param defaultSeparator text to write when a separator is missing before a node that has no location (i.e. was added by a plugin)
     */
    public nodesToSourceNode(nodes: SourceNodeProvider[], separators?: TranspileToken[], defaultSeparator?: string): SourceNode {
        const nodeSourceNodes = (nodes ?? []).map(x => this.nodeToSourceNode(x));
        const chunks: Array<string | SourceNode> = [];
        for (let i = 0; i < nodeSourceNodes.length; i++) {
            chunks.push(nodeSourceNodes[i]);
            if (separators?.[i]) {
                chunks.push(this.tokenToSourceNodeWithTrivia(separators[i]));
                //the next node has no location and no leading trivia (i.e. it was added by a plugin), so add the default separator
            } else if (defaultSeparator && i < nodes.length - 1 && !this.hasLocation(nodes[i + 1]) && !TranspileState.startsWithWhitespace(nodeSourceNodes[i + 1])) {
                chunks.push(defaultSeparator);
            }
        }
        return this.chunksToSourceNode(chunks);
    }

    /**
     * Get the first character of a SourceNode without building its whole string (which would be O(n) per check)
     */
    private static getFirstCharacter(node: SourceNode | string): string | undefined {
        if (typeof node === 'string') {
            return node.length > 0 ? node[0] : undefined;
        }
        for (const child of node?.children ?? []) {
            const char = TranspileState.getFirstCharacter(child);
            if (char !== undefined) {
                return char;
            }
        }
        return undefined;
    }

    /**
     * Does this SourceNode start with a whitespace character?
     */
    public static startsWithWhitespace(node: SourceNode | string): boolean {
        const char = TranspileState.getFirstCharacter(node);
        return char !== undefined && /\s/.test(char);
    }

    /**
     * Does this SourceNode start with a non-whitespace character?
     */
    public static startsWithNonWhitespace(node: SourceNode | string): boolean {
        const char = TranspileState.getFirstCharacter(node);
        return char !== undefined && !/\s/.test(char);
    }

    /**
     * Was this token or node parsed from source code? Tokens and nodes created by plugins usually have no location
     */
    private hasLocation(item: { sourceInfo?: SourceInfo; location?: Location }) {
        //SGTokens only have a `location`. Read it only when there's no sourceInfo, since it's computed on every read for tokens and AstNodes
        return !!(item?.sourceInfo ?? item?.location);
    }

    /**
     * Get the start position of a token. Source maps only need the start, so this skips building a whole `Location`
     */
    private getTokenStart(token: TranspileToken): Position | undefined {
        return token?.sourceInfo
            ? this.getLocatableStart(token as Locatable)
            : token?.location?.range?.start;
    }

    /**
     * Get the start position of a locatable for a source map. Code parsed from a snippet has a position but no uri, so there's no file
     * that position belongs to. Mapping it would point at the same lines of whatever file is being transpiled, so leave it unmapped instead
     */
    private getLocatableStart(locatable: Locatable): Position | undefined {
        return locatable.sourceInfo?.uri ? util.getStartPosition(locatable) : undefined;
    }

    /**
     * Does this token span more than one line? (a trailing newline doesn't count)
     */
    private isMultiLine(token: TranspileToken, start: Position) {
        if (token.sourceInfo) {
            const nextLineStart = token.sourceInfo.linePositions[start.line + 1];
            return nextLineStart !== undefined && nextLineStart <= util.getContentEnd(token as Locatable);
        }
        return token.location?.range?.end?.line > start.line;
    }

    public transpileLeadingCommentsForAstNode(node: { leadingTrivia?: Token[] }) {
        const leadingTrivia = node?.leadingTrivia ?? [];
        if (!leadingTrivia || leadingTrivia.length === 0) {
            return [];
        }
        const leadingCommentsSourceNodes = this.transpileComments(leadingTrivia);
        if (leadingCommentsSourceNodes.length > 0) {
            // indent in preparation for next text
            leadingCommentsSourceNodes.push(this.indent());
        }

        return leadingCommentsSourceNodes;
    }

    public transpileLeadingComments(token: TranspileToken) {
        const leadingTrivia = token?.leadingTrivia ?? [];
        if (!leadingTrivia || leadingTrivia.length === 0) {
            return [];
        }
        const leadingCommentsSourceNodes = this.transpileComments(leadingTrivia);
        if (leadingCommentsSourceNodes.length > 0 && token.text) {
            // indent in preparation for next text
            leadingCommentsSourceNodes.push(this.indent());
        }

        return leadingCommentsSourceNodes;
    }

    public transpileComments(tokens: TranspileToken[], prepNextLine = false): Array<string | SourceNode> {
        const leadingCommentsSourceNodes = [];
        if (!tokens) {
            return leadingCommentsSourceNodes;
        }
        const justComments = tokens.filter(t => t.kind === TokenKind.Comment || t.kind === TokenKind.Newline);
        let newLinesSinceComment = 0;

        let transpiledCommentAlready = false;
        for (const commentToken of justComments) {
            if (commentToken.kind === TokenKind.Newline && !transpiledCommentAlready) {
                continue;
            }
            if (commentToken.kind === TokenKind.Comment) {
                if (leadingCommentsSourceNodes.length > 0) {
                    leadingCommentsSourceNodes.push(this.indent());
                }
                leadingCommentsSourceNodes.push(this.tokenToSourceNode(commentToken));
                newLinesSinceComment = 0;
            } else {
                newLinesSinceComment++;
            }

            if (newLinesSinceComment === 1 || newLinesSinceComment === 2) {
                //new line that is not touching a previous new line
                leadingCommentsSourceNodes.push(this.newline);
            }
            transpiledCommentAlready = true;
        }
        //if we should prepare for the next line, add an indent (only if applicable)
        if (prepNextLine && transpiledCommentAlready) {
            leadingCommentsSourceNodes.push(this.indent());
        }
        return leadingCommentsSourceNodes;
    }

    /**
     * Create a SourceNode from a token, accounting for missing range and multi-line text
     * Adds all leading trivia for the token
     */
    public transpileToken(token: TranspileToken, defaultValue?: string, commentOut = false, skipLeadingComments = false): TranspileResult {
        const leadingCommentsSourceNodes = skipLeadingComments ? [] : this.transpileLeadingComments(token);
        const commentIfCommentedOut = commentOut ? `'` : '';

        if (!token?.text && defaultValue !== undefined) {
            return [new SourceNode(null, null, null, [...leadingCommentsSourceNodes, commentIfCommentedOut, defaultValue])];
        }

        const start = this.getTokenStart(token);
        if (!start) {
            return [new SourceNode(null, null, null, [...leadingCommentsSourceNodes, commentIfCommentedOut, token.text])];
        }
        //split multi-line text
        if (this.isMultiLine(token, start)) {
            const lines = token.text.split(/\r?\n/g);
            const code = [
                this.sourceNode(token, [...leadingCommentsSourceNodes, commentIfCommentedOut, lines[0]])
            ] as Array<string | SourceNode>;
            for (let i = 1; i < lines.length; i++) {
                code.push(
                    this.newline,
                    commentIfCommentedOut,
                    new SourceNode(
                        //convert 0-based range line to 1-based SourceNode line
                        start.line + i + 1,
                        //SourceNode column is 0-based, and this starts at the beginning of the line
                        0,
                        this.getSource(token),
                        lines[i]
                    )
                );
            }
            return [new SourceNode(null, null, null, code)];
        } else {
            return [...leadingCommentsSourceNodes, commentIfCommentedOut, this.tokenToSourceNode(token, start)];
        }
    }

    public transpileEndBlockToken(previousLocatable: RangeLike, endToken: Token, defaultValue: string, alwaysAddNewlineBeforeEndToken = true): TranspileResult {
        const result: TranspileResult = [];

        if (util.hasLeadingComments(endToken)) {
            // add comments before `end token` - they should be indented
            if (util.isLeadingCommentOnSameLine(previousLocatable, endToken)) {
                this.blockDepth++;
                result.push(' ');
            } else {
                result.push(this.newline);
                result.push(this.indent(1));
            }
            result.push(...this.transpileToken({ ...endToken, text: '' }));
            this.blockDepth--;
            result.push(this.indent());
        } else if (alwaysAddNewlineBeforeEndToken) {
            result.push(this.newline, this.indent());
        }
        result.push(this.transpileToken({ ...endToken, leadingTrivia: [] }, defaultValue));
        return result;
    }
}
