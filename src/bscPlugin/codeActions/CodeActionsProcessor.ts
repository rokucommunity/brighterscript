import { CodeActionKind } from 'vscode-languageserver';
import { codeActionUtil } from '../../CodeActionUtil';
import type { DeleteChange, InsertChange, ReplaceChange } from '../../CodeActionUtil';
import type { DiagnosticMessageType } from '../../DiagnosticMessages';
import { DiagnosticCodeMap, isDiagnosticOfType } from '../../DiagnosticMessages';
import type { BrsFile } from '../../files/BrsFile';
import type { BscFile } from '../../files/BscFile';
import type { BsDiagnostic, ProvideCodeActionsEvent } from '../../interfaces';
import { ParseMode } from '../../parser/Parser';
import { util } from '../../util';
import { isBrsFile, isCallExpression, isDottedGetExpression, isFunctionExpression, isLiteralInvalid, isLiteralString, isMethodStatement, isVoidType, isXmlFile } from '../../astUtils/reflection';
import type { CallExpression, DottedGetExpression, FunctionExpression, FunctionParameterExpression } from '../../parser/Expression';
import type { MethodStatement } from '../../parser/Statement';
import { createVisitor, WalkMode } from '../../astUtils/visitors';
import type { Locatable } from '../../lexer/Token';
import { TokenKind } from '../../lexer/TokenKind';
import { SymbolTypeFlag } from '../../SymbolTypeFlag';
import { rangeFromTokenValue } from '../../parser/SGParser';
import type { Position, Range } from 'vscode-languageserver';

export class CodeActionsProcessor {
    public constructor(
        public event: ProvideCodeActionsEvent
    ) {

    }

    /**
     * Processes all diagnostics in the event and emits code actions for each recognized diagnostic code.
     */
    public process() {
        // First pass: individual fixes for each diagnostic at the cursor position
        for (const diagnostic of this.event.diagnostics) {
            if (diagnostic.code === DiagnosticCodeMap.cannotFindName || diagnostic.code === DiagnosticCodeMap.cannotFindFunction) {
                this.suggestCannotFindNameQuickFix(diagnostic as DiagnosticMessageType<'cannotFindName'>);
            } else if (diagnostic.code === DiagnosticCodeMap.voidFunctionMayNotReturnValue) {
                this.suggestVoidFunctionReturnQuickFixes([diagnostic]);
            } else if (diagnostic.code === DiagnosticCodeMap.nonVoidFunctionMustReturnValue) {
                this.suggestNonVoidFunctionReturnQuickFixes([diagnostic]);
            } else if (diagnostic.code === DiagnosticCodeMap.referencedFileDoesNotExist) {
                this.suggestRemoveScriptImportQuickFixes([diagnostic]);
            } else if (diagnostic.code === DiagnosticCodeMap.scriptImportCaseMismatch) {
                this.suggestScriptImportCasingQuickFixes([diagnostic as DiagnosticMessageType<'scriptImportCaseMismatch'>]);
            } else if (diagnostic.code === DiagnosticCodeMap.missingOverrideKeyword) {
                this.suggestMissingOverrideQuickFixes([diagnostic]);
            } else if (diagnostic.code === DiagnosticCodeMap.cannotUseOverrideKeywordOnConstructorFunction) {
                this.suggestRemoveOverrideFromConstructorQuickFixes([diagnostic]);
            } else if (isDiagnosticOfType(diagnostic, 'mismatchedEndingToken')) {
                this.suggestMismatchedEndingTokenQuickFixes([diagnostic]);
            } else if (isDiagnosticOfType(diagnostic, 'typeDesignatorMismatch')) {
                this.suggestTypeDesignatorMismatchQuickFixes([diagnostic]);
            }
        }

        // Second pass: fix-all actions for any code that appeared in the event.
        // Also makes sure that fix-all actions appear after individual fixes
        const eventCodes = new Set(this.event.diagnostics.map(d => d.code));
        const fixAllDiagsByCode = this.collectFixAllDiagnostics(eventCodes);

        // only offer fix-all when there are multiple instances of the same issue in the file
        for (const [code, allInFile] of fixAllDiagsByCode) {
            if (allInFile.length > 1) {
                if (code === DiagnosticCodeMap.voidFunctionMayNotReturnValue) {
                    this.suggestVoidFunctionReturnQuickFixes(allInFile);
                } else if (code === DiagnosticCodeMap.nonVoidFunctionMustReturnValue) {
                    this.suggestNonVoidFunctionReturnQuickFixes(allInFile);
                } else if (code === DiagnosticCodeMap.cannotUseOverrideKeywordOnConstructorFunction) {
                    this.suggestRemoveOverrideFromConstructorQuickFixes(allInFile);
                } else if (code === DiagnosticCodeMap.referencedFileDoesNotExist) {
                    this.suggestRemoveScriptImportQuickFixes(allInFile);
                } else if (code === DiagnosticCodeMap.scriptImportCaseMismatch) {
                    this.suggestScriptImportCasingQuickFixes(allInFile as DiagnosticMessageType<'scriptImportCaseMismatch'>[]);
                } else if (code === DiagnosticCodeMap.missingOverrideKeyword) {
                    this.suggestMissingOverrideQuickFixes(allInFile);
                } else if (code === DiagnosticCodeMap.mismatchedEndingToken) {
                    this.suggestMismatchedEndingTokenQuickFixes(allInFile as DiagnosticMessageType<'mismatchedEndingToken'>[]);
                } else if (code === DiagnosticCodeMap.typeDesignatorMismatch) {
                    this.suggestTypeDesignatorMismatchQuickFixes(allInFile as DiagnosticMessageType<'typeDesignatorMismatch'>[]);
                }
            }
        }

        // Import fix-all aggregates across multiple codes so it runs as its own step
        if (
            eventCodes.has(DiagnosticCodeMap.cannotFindName) ||
            eventCodes.has(DiagnosticCodeMap.cannotFindFunction)
        ) {
            this.suggestMissingImportsFixAllQuickFix();
        }

        // Refactors that don't depend on any diagnostic
        this.suggestCallfuncOperatorRefactor();

        // Suppression actions appear last so real fixes are surfaced first
        for (const diagnostic of this.event.diagnostics) {
            this.suggestDisableDiagnosticQuickFixes(diagnostic);
        }

        this.suggestedImports.clear();
    }

    /**
     * For any diagnostic with a code, offers two quick-fix actions:
     *   - "Disable {code} for this line": adds the code to an existing `bs:disable-line` or
     *     `bs:disable-next-line` directive on/above the diagnostic if present, otherwise inserts
     *     a new `bs:disable-next-line: {code}` comment on the line above.
     *   - "Disable {code} for this file": adds the code to an existing header-level `bs:disable`
     *     directive if present, otherwise inserts a new `bs:disable: {code}` at the top of the file.
     *
     * The `inactive-conditional-compile-branch` hint only fades code that is active under other constants, so it gets no quick fixes.
     *
     * Comment placement and the line-vs-next-line preference are centralized here so they can be
     * revisited without touching the directive parser.
     */
    private suggestDisableDiagnosticQuickFixes(diagnostic: BsDiagnostic) {
        const code = diagnostic.code;
        if (code === undefined || code === null || code === DiagnosticCodeMap.inactiveConditionalCompileBranch) {
            return;
        }
        const file = this.event.file;
        if (!isBrsFile(file) && !isXmlFile(file)) {
            return;
        }
        const codeStr = String(code);
        const isXml = isXmlFile(file);
        //existing.forLine: any line/next-line directive on or above the diagnostic line that the line action could extend
        //existing.forFile: any header-level bs:disable that the file action could extend
        const existing = this.findExistingDisableDirectives(file, diagnostic.location?.range.start.line);

        //format helpers wrap the directive body in the right comment syntax (`'` for brs, `<!-- -->` for xml)
        const formatLineDirective = (token: 'line' | 'next-line', codes: string[]) => {
            const body = `bs:disable-${token}: ${codes.join(' ')}`;
            return isXml ? `<!-- ${body} -->` : `' ${body}`;
        };
        const formatBlockDirective = (codes: string[]) => {
            const body = `bs:disable: ${codes.join(' ')}`;
            return isXml ? `<!-- ${body} -->` : `' ${body}`;
        };

        // ---- "disable for this line" ----
        //the two lambdas passed to getDiagnosticSuppressionChange are the "extend existing" and "insert fresh" branches:
        //  1) rebuild the existing directive comment with the new code merged into its code list (preserving line vs next-line)
        //  2) insert a fresh `bs:disable-next-line: {code}` on the line above the diagnostic, matching its indent
        const indent = ' '.repeat(diagnostic.location.range.start.character);
        const lineAction = this.getDiagnosticSuppressionChange(
            existing.forLine,
            codeStr,
            () => formatLineDirective(existing.forLine!.type as 'line' | 'next-line', this.mergeCodes(existing.forLine?.codes, codeStr)),
            () => ({
                position: util.createPosition(diagnostic.location.range.start.line, 0),
                newText: `${indent}${formatLineDirective('next-line', [codeStr])}\n`
            })
        );
        if (lineAction) {
            this.event.codeActions.push(
                codeActionUtil.createCodeAction({
                    title: `Disable ${code} for this line: ${diagnostic.message}`,
                    diagnostics: [diagnostic],
                    kind: CodeActionKind.QuickFix,
                    changes: [lineAction]
                })
            );
        }

        // ---- "disable for this file" ----
        //same pattern as above, but operating on the header-level bs:disable directive:
        //  1) rebuild the existing header directive with the new code appended
        //  2) insert a fresh `bs:disable: {code}` at the file header (top of brs, or after `<?xml ?>` for xml)
        const fileAction = this.getDiagnosticSuppressionChange(
            existing.forFile,
            codeStr,
            () => formatBlockDirective(this.mergeCodes(existing.forFile?.codes, codeStr)),
            () => {
                const headerInsert = this.getDisableFileInsertion(file);
                return {
                    position: headerInsert.position,
                    newText: headerInsert.prefix + formatBlockDirective([codeStr]) + headerInsert.suffix
                };
            }
        );
        if (fileAction) {
            this.event.codeActions.push(
                codeActionUtil.createCodeAction({
                    title: `Disable ${code} for this file: ${diagnostic.message}`,
                    diagnostics: [diagnostic],
                    kind: CodeActionKind.QuickFix,
                    changes: [fileAction]
                })
            );
        }
    }

    /**
     * Returns the file change that suppresses `codeStr` via a directive comment, or `null` when no
     * change is needed (the existing directive already covers the code, or already suppresses
     * everything). When `existing` is set, the result is a replace that swaps the directive comment
     * for the text from `buildReplacementText`. When `existing` is null, the result is an insert
     * built from `buildInsert`.
     */
    private getDiagnosticSuppressionChange(
        existing: ExistingDirective | null,
        codeStr: string,
        buildReplacementText: () => string,
        buildInsert: () => { position: ReturnType<typeof util.createPosition>; newText: string }
    ): InsertChange | ReplaceChange | null {
        if (existing) {
            //existing directive without specific codes already suppresses everything; no-op
            if (existing.codes.length === 0) {
                return null;
            }
            //the new code is already in the directive; no-op
            if (existing.codes.some(c => c.toLowerCase() === codeStr.toLowerCase())) {
                return null;
            }
            return {
                type: 'replace',
                filePath: this.event.file.srcPath,
                range: existing.range,
                newText: buildReplacementText()
            };
        }
        const insert = buildInsert();
        return {
            type: 'insert',
            filePath: this.event.file.srcPath,
            position: insert.position,
            newText: insert.newText
        };
    }

    private mergeCodes(existingCodes: string[] | undefined, newCode: string): string[] {
        return [...(existingCodes ?? []), newCode];
    }

    /**
     * Walks the file's tokens and returns existing `bs:disable-{line,next-line}` and header-level
     * `bs:disable` directives that would cover the diagnostic on `diagLine`. Used so the suppression
     * quick fixes can extend an existing directive instead of stacking new ones.
     */
    private findExistingDisableDirectives(file: BscFile, diagLine: number): { forLine: ExistingDirective | null; forFile: ExistingDirective | null } {
        const isXml = isXmlFile(file);
        const tokens: any[] = (file as any).parser?.tokens ?? [];
        let inHeader = true;
        let forLine: ExistingDirective | null = null;
        let forFile: ExistingDirective | null = null;
        for (const token of tokens) {
            const isComment = isXml ? token.tokenType?.name === 'Comment' : token.leadingTrivia?.some(t => t.kind === TokenKind.Comment);
            if (!isComment) {
                if (isXml) {
                    if (token.tokenType?.name === 'OPEN') {
                        inHeader = false;
                    }
                } else if (token.kind !== TokenKind.Newline && token.kind !== TokenKind.Whitespace && token.kind !== TokenKind.Eof) {
                    inHeader = false;
                }
                continue;
            }
            const commentTokens = isXml ? [token] : token.leadingTrivia.filter(t => t.kind === TokenKind.Comment);

            for (const commentToken of commentTokens) {
                //`tokens` is an `any[]` union of brs/xml token shapes (see declaration above)
                //eslint-disable-next-line @typescript-eslint/no-unsafe-argument
                const tokenRange: Range = isXml ? rangeFromTokenValue(commentToken) : util.getLocation(commentToken).range;
                const tokenText: string = isXml ? commentToken.image : commentToken.text;
                const parsed = parseDisableComment(tokenText);
                if (!parsed) {
                    continue;
                }
                const directive: ExistingDirective = { type: parsed.directiveType, codes: parsed.codes, range: tokenRange };
                if (!forLine && parsed.directiveType === 'line' && tokenRange.start.line === diagLine) {
                    forLine = directive;
                } else if (!forLine && parsed.directiveType === 'next-line' && tokenRange.start.line === diagLine - 1) {
                    forLine = directive;
                } else if (!forFile && parsed.directiveType === 'block' && inHeader) {
                    //only header-level `bs:disable` directives are extended for the file-level quick fix
                    forFile = directive;
                }
            }
        }
        return { forLine: forLine, forFile: forFile };
    }

    /**
     * Decides where in the file a header-level `bs:disable` directive should be inserted, returning
     * the position plus any prefix/suffix needed so the directive lands on its own line in
     * the header (before the first executable statement / root XML element).
     */
    private getDisableFileInsertion(file: BscFile): { position: ReturnType<typeof util.createPosition>; prefix: string; suffix: string } {
        if (isXmlFile(file)) {
            //insert after the `<?xml ?>` declaration if present, otherwise at the very top
            const declCloseToken = file.parser.tokens?.find(t => (t as any).tokenType?.name === 'SPECIAL_CLOSE');
            if (declCloseToken) {
                //xml declaration tokens carry chevrotain's positional fields, which aren't on the brs Token type
                const endLine: number = (declCloseToken as any).endLine - 1;
                const endColumn: number = (declCloseToken as any).endColumn;
                return {
                    position: util.createPosition(endLine, endColumn),
                    prefix: '\n',
                    suffix: ''
                };
            }
        }
        return {
            position: util.createPosition(0, 0),
            prefix: '',
            suffix: '\n'
        };
    }

    /**
     * Builds a map of diagnostic code → all matching diagnostics in the current file for each
     * code in `eventCodes`. Scope-level codes are not present in `file.getDiagnostics()` so they
     * are sourced from `program.getDiagnostics()` (fetched lazily, only when needed).
     */
    private collectFixAllDiagnostics(eventCodes: Set<number | string>): Map<number | string, BsDiagnostic[]> {
        const fileUri = util.pathToUri(this.event.file.srcPath);
        const fileDiagnostics = this.event.program.getDiagnostics().filter(d => d.location?.uri === fileUri) as BsDiagnostic[];

        const fileDiagsByCode = new Map<number | string, BsDiagnostic[]>();
        for (const d of fileDiagnostics) {
            if (!fileDiagsByCode.has(d.code)) {
                fileDiagsByCode.set(d.code, []);
            }
            fileDiagsByCode.get(d.code).push(d);
        }

        const result = new Map<number | string, BsDiagnostic[]>();
        for (const code of eventCodes) {
            result.set(
                code,
                fileDiagsByCode.get(code) ?? []
            );
        }
        return result;
    }

    private suggestedImports = new Set<string>();

    /**
     * Generic import suggestion function. Shouldn't be called directly from the main loop, but instead called by more specific diagnostic handlers
     */
    private suggestImportQuickFix(diagnostic: BsDiagnostic, key: string, files: BscFile[]) {
        //skip if we already have this suggestion
        if (this.suggestedImports.has(key)) {
            return;
        }

        this.suggestedImports.add(key);
        // eslint-disable-next-line @typescript-eslint/dot-notation
        const importStatements = (this.event.file as BrsFile)['_cachedLookups'].importStatements;
        //find the position of the first import statement, or the top of the file if there is none
        const insertPosition = util.getLocation(importStatements[importStatements.length - 1]?.tokens.import)?.range?.start ?? util.createPosition(0, 0);

        //find all files that reference this function
        for (const file of files) {
            const pkgPath = util.sanitizePkgPath(file.destPath);
            this.event.codeActions.push(
                codeActionUtil.createCodeAction({
                    title: `import "${pkgPath}"`,
                    diagnostics: [diagnostic],
                    isPreferred: false,
                    kind: CodeActionKind.QuickFix,
                    changes: [{
                        type: 'insert',
                        filePath: this.event.file.srcPath,
                        position: insertPosition,
                        newText: `import "${pkgPath}"\n`
                    }]
                })
            );
        }
    }

    /**
     * When the cursor is inside a `node.callfunc("methodName", ...)` call in a BrighterScript file,
     * offers to rewrite it with the callfunc operator: `node@.methodName(...)`.
     * This is a preference, so it's a refactor rather than a diagnostic-driven quick fix.
     */
    private suggestCallfuncOperatorRefactor() {
        const file = this.event.file;
        const position = this.event.range?.start;
        if (!isBrsFile(file) || file.parseMode !== ParseMode.BrighterScript || !position) {
            return;
        }

        //find the innermost `.callfunc(...)` call that contains the cursor
        let call: CallExpression | undefined;
        let node = file.ast.findChildAtPosition(position);
        while (node) {
            if (isCallExpression(node) && isDottedGetExpression(node.callee) && node.callee.tokens.name?.text?.toLowerCase() === 'callfunc') {
                call = node;
                break;
            }
            node = node.parent;
        }
        const dottedGet = call?.callee as DottedGetExpression;
        const [nameArg, ...otherArgs] = call?.args ?? [];
        const openingParen = call?.tokens.openingParen;
        const closingParen = call?.tokens.closingParen;
        if (!dottedGet?.tokens.dot || !openingParen || !closingParen || !isLiteralString(nameArg)) {
            return;
        }

        //the method name must be a plain identifier to be usable after `@.`
        const methodName = nameArg.tokens.value.text.replace(/^"/, '').replace(/"$/, '');
        if (!/^[a-z_][a-z0-9_]*$/i.test(methodName)) {
            return;
        }

        const nameArgRange = nameArg.location.range;
        const closingParenRange = closingParen.location.range;
        let end: Position;
        if (otherArgs.length === 0) {
            end = closingParenRange.start;
        } else if (
            //`legacyCallfuncHandling` re-adds `invalid` to argument-less calls, so dropping a lone `invalid` arg transpiles to identical code.
            //Without that option the `invalid` might be meaningful, so keep it. Also only drop it when everything is on one line so no comments get lost
            this.event.program.options.legacyCallfuncHandling &&
            otherArgs.length === 1 &&
            isLiteralInvalid(otherArgs[0]) &&
            nameArgRange.end.line === closingParenRange.start.line
        ) {
            end = closingParenRange.start;
        } else if (otherArgs[0].location.range.start.line === nameArgRange.end.line) {
            //swallow the comma and whitespace up to the next argument
            end = otherArgs[0].location.range.start;
        } else {
            //the next argument is on another line, so only remove through the comma to keep the formatting (and any comments) intact
            const comma = file.getNextTokenByPredicate(nameArg.tokens.value, t => t.kind === TokenKind.Comma);
            end = comma?.location?.range.end;
            if (!end) {
                return;
            }
        }

        const operator = dottedGet.tokens.dot.kind === TokenKind.QuestionDot ? '?@.' : '@.';
        this.event.codeActions.push(
            codeActionUtil.createCodeAction({
                title: 'Refactor to use callfunc operator',
                kind: CodeActionKind.RefactorRewrite,
                changes: [{
                    type: 'replace',
                    filePath: file.srcPath,
                    newText: `${operator}${methodName}${openingParen.text}`,
                    range: util.createRangeFromPositions(dottedGet.tokens.dot.location.range.start, end)
                }]
            })
        );
    }

    /**
     * Suggests import statements for an unresolved name (function, class, namespace, or enum).
     */
    private suggestCannotFindNameQuickFix(diagnostic: DiagnosticMessageType<'cannotFindName'>) {
        //skip if not a BrighterScript file
        if (!isBrsFile(this.event.file) || (this.event.file as BrsFile).parseMode !== ParseMode.BrighterScript) {
            return;
        }
        const lowerName = (diagnostic.data.fullName ?? diagnostic.data.name).toLowerCase();

        this.suggestImportQuickFix(
            diagnostic,
            lowerName,
            [
                ...this.event.program.findFilesForFunction(lowerName),
                ...this.event.program.findFilesForClass(lowerName),
                ...this.event.program.findFilesForNamespace(lowerName),
                ...this.event.program.findFilesForEnum(lowerName)
            ]
        );
    }

    /**
     * Scans all import-related diagnostics in the file and emits a single composite
     * "Fix all: Add missing imports" action when 2+ unambiguous imports are needed.
     * Ambiguous names (multiple possible source files) are excluded since we cannot
     * automatically choose one.
     */
    private suggestMissingImportsFixAllQuickFix() {
        if (!isBrsFile(this.event.file) || this.event.file.parseMode !== ParseMode.BrighterScript) {
            return;
        }
        const file = this.event.file;
        // eslint-disable-next-line @typescript-eslint/dot-notation
        const importStatements = file['_cachedLookups'].importStatements;
        const insertPosition = util.getLocation(importStatements[importStatements.length - 1]?.tokens.import)?.range?.start ?? util.createPosition(0, 0);

        const changes: InsertChange[] = [];
        const addedPaths = new Set<string>();

        // cannotFindName/classCouldNotBeFound are scope-level diagnostics, so we must
        // use program.getDiagnostics() (filtered by file) rather than file.getDiagnostics().
        const fileUri = util.pathToUri(file.srcPath);
        const allFileDiagnostics = this.event.program.getDiagnostics().filter(d => d.location?.uri === fileUri);

        for (const diagnostic of allFileDiagnostics) {
            let files: BscFile[] = [];

            if (diagnostic.code === DiagnosticCodeMap.cannotFindName || diagnostic.code === DiagnosticCodeMap.cannotFindFunction) {
                const cannotFindNameDiagnostic = diagnostic as DiagnosticMessageType<'cannotFindName'>;
                const lowerName = (cannotFindNameDiagnostic.data?.fullName ?? cannotFindNameDiagnostic.data?.name)?.toLowerCase();
                if (lowerName) {
                    files = [
                        ...this.event.program.findFilesForFunction(lowerName),
                        ...this.event.program.findFilesForClass(lowerName),
                        ...this.event.program.findFilesForNamespace(lowerName),
                        ...this.event.program.findFilesForEnum(lowerName)
                    ];
                }
            }

            //skip ambiguous names; we can't choose a file automatically
            if (files.length !== 1) {
                continue;
            }

            const pkgPath = util.sanitizePkgPath(files[0].destPath);
            if (!addedPaths.has(pkgPath)) {
                addedPaths.add(pkgPath);
                changes.push({
                    type: 'insert',
                    filePath: file.srcPath,
                    position: insertPosition,
                    newText: `import "${pkgPath}"\n`
                });
            }
        }

        if (changes.length > 1) {
            this.event.codeActions.push(
                codeActionUtil.createCodeAction({
                    title: `Fix all: Auto fixable missing imports`,
                    kind: CodeActionKind.QuickFix,
                    changes: changes
                })
            );
        }
    }

    /**
     * Adds code actions to resolve a `voidFunctionMayNotReturnValue` diagnostic.
     * Offers removing the return value, converting sub→function, or removing an `as void` return type.
     */
    private suggestVoidFunctionReturnQuickFixes(diagnostics: BsDiagnostic[]) {
        const changes = diagnostics.map(d => this.getRemoveReturnValueChange(d));
        this.emitOrFixAll(`Remove return value`, `Fix all: Remove void return values`, changes, diagnostics[0]);

        //contextual BrsFile actions only apply to the individual (single-violation) case
        if (changes.length === 1 && isBrsFile(this.event.file)) {
            const diagnostic = diagnostics[0];
            const expression = this.event.file.getClosestExpression(diagnostic.location.range.start);
            const func = expression.findAncestor<FunctionExpression>(isFunctionExpression);

            //if we're in a sub and we do not have a return type, suggest converting to a function
            if (func.tokens.functionType.kind === TokenKind.Sub && !func.returnTypeExpression) {
                //find the first function in a file that uses the `function` keyword
                const referenceFunction = this.event.file.parser.ast.findChild<FunctionExpression>((node) => {
                    return isFunctionExpression(node) && node.tokens.functionType.kind === TokenKind.Function;
                });
                const functionTypeText = referenceFunction?.tokens.functionType.text ?? 'function';
                const endFunctionTypeText = referenceFunction?.tokens.endFunctionType?.text ?? 'end function';
                this.event.codeActions.push(
                    codeActionUtil.createCodeAction({
                        title: `Convert ${func.tokens.functionType.text} to ${functionTypeText}`,
                        diagnostics: [diagnostic],
                        kind: CodeActionKind.QuickFix,
                        changes: [
                            //function
                            { type: 'replace', filePath: this.event.file.srcPath, range: util.getLocation(func.tokens.functionType).range, newText: functionTypeText },
                            //end function
                            { type: 'replace', filePath: this.event.file.srcPath, range: util.getLocation(func.tokens.endFunctionType).range, newText: endFunctionTypeText }
                        ]
                    })
                );
            }

            //function `as void` return type. Suggest removing the return type
            if (func.tokens.functionType.kind === TokenKind.Function && func.returnTypeExpression && isVoidType(func.returnTypeExpression.getType({ flags: SymbolTypeFlag.typetime }))) {
                this.event.codeActions.push(
                    codeActionUtil.createCodeAction({
                        title: `Remove return type from function declaration`,
                        diagnostics: [diagnostic],
                        kind: CodeActionKind.QuickFix,
                        changes: [this.getRemoveFunctionReturnTypeChange(func)]
                    })
                );
            }
        }
    }

    /**
     * Adds code actions to resolve a `nonVoidFunctionMustReturnValue` diagnostic.
     * Offers removing the return type from a sub, adding `as void` to a function, or converting function→sub.
     */
    private suggestNonVoidFunctionReturnQuickFixes(diagnostics: BsDiagnostic[]) {
        if (!isBrsFile(this.event.file)) {
            return;
        }
        const file = this.event.file;

        //find tokens for `as`, `void`, `sub`, `end sub` in the file if possible
        let asText: string;
        let voidText: string;
        let subText: string;
        let endSubText: string;
        for (const token of file.parser.tokens) {
            if (asText && voidText && subText && endSubText) {
                break;
            }
            if (token?.kind === TokenKind.As) {
                asText = token?.text;
            } else if (token?.kind === TokenKind.Void) {
                voidText = token?.text;
            } else if (token?.kind === TokenKind.Sub) {
                subText = token?.text;
            } else if (token?.kind === TokenKind.EndSub) {
                endSubText = token?.text;
            }
        }

        // Build per-fix-type change arrays, deduplicating by enclosing function so that one
        // function with multiple bare returns only contributes one change.
        const removeReturnTypeChanges: DeleteChange[] = [];
        const addVoidChanges: InsertChange[] = [];
        const seenFunctions = new Set<string>();

        for (const d of diagnostics) {
            const expr = file.getClosestExpression(d.location.range.start);
            const fn = expr?.findAncestor<FunctionExpression>(isFunctionExpression);
            if (!fn) {
                continue;
            }
            const fnKey = `${util.getLocation(fn).range.start.line}:${util.getLocation(fn).range.start.character}`;
            if (seenFunctions.has(fnKey)) {
                continue;
            }
            seenFunctions.add(fnKey);

            if (fn.tokens.functionType.kind === TokenKind.Sub && fn.returnTypeExpression && !isVoidType(fn.returnTypeExpression.getType({ flags: SymbolTypeFlag.typetime }))) {
                removeReturnTypeChanges.push(this.getRemoveFunctionReturnTypeChange(fn));
            } else if (fn.tokens.functionType.kind === TokenKind.Function && !fn.returnTypeExpression) {
                addVoidChanges.push({
                    type: 'insert',
                    filePath: this.event.file.srcPath,
                    position: util.getLocation(fn.tokens.rightParen).range.end,
                    newText: ` ${asText ?? 'as'} ${voidText ?? 'void'}`
                });
            }
        }

        this.emitOrFixAll(
            `Remove return type from sub declaration`,
            `Fix all: Remove return type from sub declarations`,
            removeReturnTypeChanges,
            diagnostics[0]
        );

        this.emitOrFixAll(
            `Add void return type to function declaration`,
            `Fix all: Add void return type to function declarations`,
            addVoidChanges,
            diagnostics[0]
        );

        //'Convert function to sub' has no fix-all variant; only add it for the individual case
        if (addVoidChanges.length === 1 && diagnostics.length === 1) {
            const func = file.getClosestExpression(diagnostics[0].location.range.start).findAncestor<FunctionExpression>(isFunctionExpression);
            this.event.codeActions.push(
                codeActionUtil.createCodeAction({
                    title: `Convert function to sub`,
                    diagnostics: [diagnostics[0]],
                    kind: CodeActionKind.QuickFix,
                    changes: [
                        { type: 'replace', filePath: file.srcPath, range: util.getLocation(func.tokens.functionType).range, newText: subText ?? 'sub' },
                        { type: 'replace', filePath: file.srcPath, range: util.getLocation(func.tokens.endFunctionType).range, newText: endSubText ?? 'end sub' }
                    ]
                })
            );
        }
    }

    // ---- script import fixes ----

    /**
     * Adds code actions to delete one or more broken script import lines.
     */
    private suggestRemoveScriptImportQuickFixes(diagnostics: BsDiagnostic[]) {
        const changes = diagnostics.map<DeleteChange>(diagnostic => {
            return {
                type: 'delete',
                filePath: this.event.file.srcPath,
                range: util.createRange(
                    diagnostic.location.range.start.line,
                    0,
                    diagnostic.location.range.start.line + 1,
                    0
                )
            };
        });
        this.emitOrFixAll('Remove script import', 'Fix all: Remove script imports', changes, diagnostics[0]);
    }

    /**
     * Adds code actions to correct the casing of script import paths to match the actual file name on disk.
     */
    private suggestScriptImportCasingQuickFixes(diagnostics: DiagnosticMessageType<'scriptImportCaseMismatch'>[]) {
        const changes: ReplaceChange[] = [];
        for (const diagnostic of diagnostics) {
            const correctFilePath = diagnostic.data?.correctFilePath;
            if (!correctFilePath) {
                continue;
            }
            changes.push({
                type: 'replace',
                filePath: this.event.file.srcPath,
                range: diagnostic.location.range,
                newText: correctFilePath
            });
        }
        this.emitOrFixAll(
            'Fix script import path casing',
            'Fix all: Fix script import path casing',
            changes,
            diagnostics[0]
        );
    }

    // ---- override keyword fixes ----

    /**
     * Adds code actions to insert the missing `override` keyword before a method declaration.
     */
    private suggestMissingOverrideQuickFixes(diagnostics: BsDiagnostic[]) {
        if (!isBrsFile(this.event.file)) {
            return;
        }
        const file = this.event.file;
        const changes: InsertChange[] = [];

        for (const diagnostic of diagnostics) {
            let insertPosition: { line: number; character: number } | undefined;
            file.ast.walk((node) => {
                if (
                    isMethodStatement(node) &&
                    util.getLocation(node)?.range?.start?.line === diagnostic.location.range.start.line &&
                    util.getLocation(node)?.range?.start?.character === diagnostic.location.range.start.character
                ) {
                    insertPosition = util.getLocation((node as MethodStatement).func.tokens.functionType)?.range?.start;
                }
            }, { walkMode: WalkMode.visitStatementsRecursive });

            if (insertPosition) {
                changes.push({
                    type: 'insert',
                    filePath: file.srcPath,
                    position: insertPosition,
                    newText: 'override '
                });
            }
        }

        this.emitOrFixAll(
            `Add missing 'override' keyword`,
            `Fix all: Add missing 'override' keywords`,
            changes,
            diagnostics[0]
        );
    }

    /**
     * Adds one code action per legal terminator. The first entry of `expected` is marked
     * `isPreferred`, matching the parser's convention of listing the canonical terminator first.
     */
    private suggestMismatchedEndingTokenQuickFixes(diagnostics: DiagnosticMessageType<'mismatchedEndingToken'>[]) {
        const { expected, found } = diagnostics[0].data;
        for (let index = 0; index < expected.length; index++) {
            const replacement = expected[index];
            const changes = diagnostics.map<ReplaceChange>(diagnostic => ({
                type: 'replace',
                filePath: this.event.file.srcPath,
                range: diagnostic.location.range,
                newText: replacement
            }));
            this.emitOrFixAll(
                `Convert '${found}' to '${replacement}'`,
                `Fix all: Convert '${found}' to '${replacement}'`,
                changes,
                diagnostics[0],
                index === 0
            );
        }
    }

    // ---- type designator fixes ----

    /**
     * Adds code actions to resolve a `typeDesignatorMismatch` diagnostic (i.e. `name$ as integer`):
     *   - change the `as` type to the designator's type (`name$ as string`)
     *   - remove the ` as <type>` clause entirely (`name$`), leaving the designator to determine the type
     */
    private suggestTypeDesignatorMismatchQuickFixes(diagnostics: DiagnosticMessageType<'typeDesignatorMismatch'>[]) {
        if (!isBrsFile(this.event.file)) {
            return;
        }
        const file = this.event.file;
        //the diagnostic spans the whole parameter, so index the file's parameters by their range to find each one
        const paramsByRange = new Map<string, FunctionParameterExpression>();
        file.ast.walk(createVisitor({
            FunctionParameterExpression: (param) => {
                const range = util.getLocation(param)?.range;
                if (range) {
                    paramsByRange.set(util.rangeToString(range), param);
                }
            }
        }), { walkMode: WalkMode.visitAllRecursive });

        const changeTypeChanges: ReplaceChange[] = [];
        const removeAsChanges: DeleteChange[] = [];
        for (const diagnostic of diagnostics) {
            const param = diagnostic.location?.range && paramsByRange.get(util.rangeToString(diagnostic.location.range));
            const typeRange = util.getLocation(param?.typeExpression)?.range;
            if (!typeRange || !diagnostic.data?.designatorType) {
                continue;
            }
            changeTypeChanges.push({
                type: 'replace',
                filePath: file.srcPath,
                range: typeRange,
                newText: diagnostic.data.designatorType
            });
            //the ` as <type>` clause starts right after whatever precedes the `as` (the default value, or else the name)
            const asClauseStart = util.getLocation(util.firstLocatable<Locatable>(param.defaultValue, param.tokens.name))?.range.end;
            if (asClauseStart) {
                removeAsChanges.push({
                    type: 'delete',
                    filePath: file.srcPath,
                    range: util.createRangeFromPositions(asClauseStart, typeRange.end)
                });
            }
        }
        const { designatorType, declaredType } = diagnostics[0]?.data ?? {};
        this.emitOrFixAll(
            `Change type to '${designatorType}'`,
            `Fix all: Change types to match their type designators`,
            changeTypeChanges,
            diagnostics[0]
        );
        this.emitOrFixAll(
            `Remove 'as ${declaredType}'`,
            `Fix all: Remove 'as' types that conflict with their type designators`,
            removeAsChanges,
            diagnostics[0]
        );
    }

    /**
     * Adds code actions to remove the invalid `override` keyword from a constructor method.
     */
    private suggestRemoveOverrideFromConstructorQuickFixes(diagnostics: BsDiagnostic[]) {
        const changes: DeleteChange[] = diagnostics.map(d => ({
            type: 'delete' as const,
            filePath: this.event.file.srcPath,
            // delete "override " (the keyword token plus the trailing space before function/sub)
            range: util.createRange(
                d.location.range.start.line,
                d.location.range.start.character,
                d.location.range.end.line,
                d.location.range.end.character + 1
            )
        }));
        this.emitOrFixAll(
            `Remove 'override' from constructor`,
            `Fix all: Remove 'override' from constructors`,
            changes,
            diagnostics[0]
        );
    }

    // ---- change helpers ----

    /**
     * Builds a delete change that removes the return value from a `return <expr>` statement,
     * leaving just a bare `return`.
     */
    private getRemoveReturnValueChange(diagnostic: BsDiagnostic): DeleteChange {
        return {
            type: 'delete',
            filePath: this.event.file.srcPath,
            range: util.createRange(
                diagnostic.location.range.start.line,
                diagnostic.location.range.start.character + 'return'.length,
                diagnostic.location.range.end.line,
                diagnostic.location.range.end.character
            )
        };
    }

    /**
     * Builds the change that deletes `) as <type>` from a function/sub declaration.
     * Used for both `as void` on a function and any return type on a sub.
     */
    private getRemoveFunctionReturnTypeChange(func: FunctionExpression): DeleteChange {
        return {
            type: 'delete',
            filePath: this.event.file.srcPath,
            // )| as <type>|
            range: util.createRange(
                util.getLocation(func.tokens.rightParen).range.start.line,
                util.getLocation(func.tokens.rightParen).range.start.character + 1,
                util.getLocation(func.returnTypeExpression).range.end.line,
                util.getLocation(func.returnTypeExpression).range.end.character
            )
        };
    }

    /**
     * Emits a single code action when there is exactly one change, or a "fix all" composite
     * action when there are multiple changes (same pattern as ESLint's "Fix all X problems").
     * Does nothing when the changes array is empty.
     */
    private emitOrFixAll(
        singleTitle: string,
        fixAllTitle: string,
        changes: Array<InsertChange | DeleteChange | ReplaceChange>,
        diagnostic: BsDiagnostic,
        isPreferred?: boolean
    ) {
        if (changes.length === 0) {
            return;
        }
        if (changes.length === 1) {
            this.event.codeActions.push(
                codeActionUtil.createCodeAction({
                    title: singleTitle,
                    diagnostics: [diagnostic],
                    ...(isPreferred ? { isPreferred: true } : {}),
                    kind: CodeActionKind.QuickFix,
                    changes: changes
                })
            );
        } else {
            this.event.codeActions.push(
                codeActionUtil.createCodeAction({
                    title: fixAllTitle,
                    ...(isPreferred ? { isPreferred: true } : {}),
                    kind: CodeActionKind.QuickFix,
                    changes: changes
                })
            );
        }
    }
}

interface ExistingDirective {
    type: 'line' | 'next-line' | 'block';
    codes: string[];
    range: Range;
}

/**
 * Parses a comment's text and returns the directive details if it is one. Recognizes
 * `'`, `rem`, and `<!-- -->` comment styles. Returns `null` for comments that aren't directives.
 * `block` covers `bs:disable`. The `bs:enable` partner isn't surfaced since the quick fix only
 * extends `bs:disable` directives.
 */
function parseDisableComment(text: string): { directiveType: 'line' | 'next-line' | 'block'; codes: string[] } | null {
    let inner = text;
    if (inner.startsWith('<!--')) {
        inner = inner.slice('<!--'.length);
        if (inner.endsWith('-->')) {
            inner = inner.slice(0, -('-->'.length));
        }
    } else if (inner.startsWith(`'`)) {
        inner = inner.slice(1);
    } else if (/^rem\b/i.test(inner)) {
        inner = inner.slice('rem'.length);
    }
    inner = inner.trimStart();
    const lower = inner.toLowerCase();
    //match longest-prefix first so `bs:disable-line` doesn't get parsed as `bs:disable`
    let directiveType: 'line' | 'next-line' | 'block';
    let prefixLength: number;
    if (lower.startsWith('bs:disable-next-line')) {
        directiveType = 'next-line';
        prefixLength = 'bs:disable-next-line'.length;
    } else if (lower.startsWith('bs:disable-line')) {
        directiveType = 'line';
        prefixLength = 'bs:disable-line'.length;
    } else if (lower.startsWith('bs:disable')) {
        directiveType = 'block';
        prefixLength = 'bs:disable'.length;
    } else {
        return null;
    }
    inner = inner.slice(prefixLength);
    if (inner.startsWith(':')) {
        inner = inner.slice(1);
    }
    const codes = inner.trim().length === 0 ? [] : inner.trim().split(/\s+/);
    return { directiveType: directiveType, codes: codes };
}
