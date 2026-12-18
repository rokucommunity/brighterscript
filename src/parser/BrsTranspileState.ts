import type { Locatable } from '../lexer/Token';
import { Editor } from '../astUtils/Editor';
import type { BrsFile } from '../files/BrsFile';
import type { FirmwareCapabilities } from '../RokuConstants';
import type { ClassStatement, ConditionalCompileStatement } from './Statement';
import { TranspileState } from './TranspileState';
import type { AstNode, Statement } from './AstNode';
import type { Token } from '../lexer/Token';
import { TokenKind } from '../lexer/TokenKind';
import type { TranspileResult } from '../interfaces';

export class BrsTranspileState extends TranspileState {
    public constructor(
        public file: BrsFile
    ) {
        super(file.srcPath, file.program.options);
        this.bslibPrefix = this.file.program.bslibPrefix;
        this.firmwareCapabilities = this.file.program.firmwareCapabilities;
    }

    /**
     * The prefix to use in front of all bslib functions
     */
    public bslibPrefix: string;

    /**
     * the tree of parents, with the first index being direct parent, and the last index being the furthest removed ancestor.
     * Used to assist blocks in knowing when to add a comment statement to the same line as the first line of the parent
     */
    lineage = [] as Array<Locatable>;

    /**
     * Used by ClassMethodStatements to determine information about their enclosing class
     */
    public classStatement?: ClassStatement;

    /**
     * An AST editor that can be used by the AST nodes to do various transformations to the AST which will be reverted at the end of the transpile cycle
     * TODO remove this before file_api is merged
     */
    public editor = new Editor();

    /**
     * Used by ConditionalCompileStatement to determine if there's already an conditional compile going on
     */
    public conditionalCompileStatement?: ConditionalCompileStatement;

    /**
     * Do not transpile leading comments
     */
    public skipLeadingComments = false;

    /**
     * Transpile all leading trivia for a given statement, including comments mixed between annotations
     */
    public transpileAnnotations(node: Statement) {
        return (node?.annotations ?? []).map(x => {
            return x.transpile(this);
        });
    }
    /**
     * What the target firmware natively understands. Captured once when the state is created —
     * capabilities are derived from config and cannot change partway through a transpile.
     */
    public readonly firmwareCapabilities: FirmwareCapabilities;

    /**
     * Stack of loop-label trackers, one per enclosing loop currently being transpiled. Only used
     * when `continue` must be rewritten as a `goto` for firmware older than
     * CONTINUE_MIN_FIRMWARE_VERSION.
     */
    private loopLabels = [] as Array<{ label: string; wasAccessed: boolean; blockDepth: number }>;

    private loopLabelSequence = 0;

    /**
     * Labels for the end of each `select case` that has an `exit select` which must be rewritten as a `goto`
     */
    private exitSelectLabels = new Map<AstNode, string>();

    private exitSelectLabelSequence = 0;

    /**
     * Get the label that marks the end of the given `select case` (allocating it on first request). The `select case` emits
     * the label after its generated `end if` whenever one was requested while transpiling its cases
     */
    public getExitSelectLabel(selectCase: AstNode) {
        let label = this.exitSelectLabels.get(selectCase);
        if (!label) {
            label = `BRIGHTERSCRIPT_EXIT_SELECT_${this.exitSelectLabelSequence++}`;
            this.exitSelectLabels.set(selectCase, label);
        }
        return label;
    }

    /**
     * Get the end label for the given `select case`, but only if something already asked for it
     */
    public peekExitSelectLabel(selectCase: AstNode) {
        return this.exitSelectLabels.get(selectCase);
    }

    /**
     * Begin tracking a loop label for the loop about to be transpiled. The label is allocated
     * eagerly but only emitted if a nested `continue` actually asks for it via `getLoopLabel()`.
     * `blockDepth` records the depth the loop's own body block will occupy, so the block that
     * emits the label can tell whether the label belongs to it or to a nested loop.
     */
    public pushLoopLabel() {
        this.loopLabels.push({
            label: `BRIGHTERSCRIPT_CONTINUE_${this.loopLabelSequence++}`,
            wasAccessed: false,
            //the loop body block increments blockDepth before emitting its statements
            blockDepth: this.blockDepth + 1
        });
    }

    /**
     * Look at the innermost loop label without removing it. Used by Block.transpile to decide
     * whether it owns the pending label.
     */
    public peekLoopLabel() {
        return this.loopLabels[this.loopLabels.length - 1];
    }

    /**
     * Stop tracking the innermost loop label. Returns the tracker so the loop can decide whether
     * it needs to emit the end-of-body label (i.e. when `wasAccessed` is true).
     */
    public popLoopLabel() {
        return this.loopLabels.pop();
    }

    /**
     * Get the label marking the end of the innermost loop body, flagging it as needed so the
     * enclosing loop knows to emit the label itself. Returns undefined when there is no enclosing
     * loop (a `continue` outside a loop, which validation already flags as an error).
     */
    public getLoopLabel() {
        const loopLabel = this.loopLabels[this.loopLabels.length - 1];
        if (!loopLabel) {
            return undefined;
        }
        loopLabel.wasAccessed = true;
        return loopLabel.label;
    }

    /**
     * Get the typedef for the leading comments and annotations of a statement, in the order they appear in the source code.
     * Comments above an annotation are part of that annotation's leading trivia (not the statement's), so they are written with the annotation.
     * @param statement the statement to get the leading comments and annotations for
     * @param includeAnnotations should the annotations themselves be written (comments above them are always written)
     */
    public getTypedefLeadingCommentsAndAnnotations(statement: Statement, includeAnnotations = true): TranspileResult {
        const result: TranspileResult = [];
        const writeComments = (trivia: Token[]) => {
            for (const comment of trivia ?? []) {
                if (comment?.kind === TokenKind.Comment) {
                    result.push(comment.text, this.newline, this.indent());
                }
            }
        };
        for (const annotation of statement.annotations ?? []) {
            writeComments(annotation.leadingTrivia);
            if (includeAnnotations) {
                result.push(...annotation.getTypedef(this), this.newline, this.indent());
            }
        }
        writeComments(statement.leadingTrivia);
        return result;
    }
}

