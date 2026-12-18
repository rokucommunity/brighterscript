import { bscFactory } from '../../factory/BscFactory';
import type { Editor } from '../../astUtils/Editor';
import { isDottedGetExpression, isLiteralExpression, isVariableExpression, isUnaryExpression, isAliasStatement, isCallExpression, isCallfuncExpression, isEnumType, isAssignmentStatement, isBlock, isBody, isDottedSetStatement, isGroupingExpression, isIndexedSetStatement, isAugmentedAssignmentStatement, isNamespaceStatement, isSpreadExpression, isArrayLiteralExpression, isAAIndexedMemberExpression, isAAMemberExpression, isReturnStatement } from '../../astUtils/reflection';
import { createVisitor, InternalWalkMode, WalkMode } from '../../astUtils/visitors';
import type { BrsFile } from '../../files/BrsFile';
import type { OnPrepareFileEvent } from '../../interfaces';
import type { Identifier, Locatable, Token } from '../../lexer/Token';
import { TokenKind } from '../../lexer/TokenKind';
import type { AstNode, Expression, Statement } from '../../parser/AstNode';
import type { AALiteralExpression, NullCoalescingExpression, TernaryExpression } from '../../parser/Expression';
import { ArrayLiteralExpression, BinaryExpression, DottedGetExpression, LiteralExpression, VariableExpression } from '../../parser/Expression';
import { ParseMode } from '../../parser/Parser';
import type { Block, Body, ConstStatement, NamespaceStatement } from '../../parser/Statement';
import { AugmentedAssignmentStatement, ExpressionStatement, ReturnStatement, type AliasStatement, type IfStatement } from '../../parser/Statement';
import type { Scope } from '../../Scope';
import { SymbolTypeFlag } from '../../SymbolTypeFlag';
import util from '../../util';
import { BslibManager } from '../serialize/BslibManager';
import { createExtraSymbolData } from '../../interfaces';

/**
 * When at least this many plain array elements follow a spread, they are appended as one literal
 * (`x.append([1, 2, 3])`) instead of one `x.push(n)` each. Measured with bsbench (`SpreadTrailing*` suites,
 * Roku Express 4K): `push` wins up to 6 elements, the two tie at 8, and `append` pulls ahead from 12 (+6%)
 * to 32 (+44%). AA members are never grouped: `x.a = 1` statements beat `x.append({a: 1, ...})` by 35-70%
 * at every size, target, key kind and value kind tested.
 */
const ARRAY_SPREAD_APPEND_THRESHOLD = 8;

export class BrsFilePreTranspileProcessor {
    public constructor(
        private event: OnPrepareFileEvent<BrsFile>
    ) {
    }

    public process() {
        this.iterateExpressions();
        //apply prefixes to bslib
        if (BslibManager.isBslibPkgPath(this.event.file.pkgPath)) {
            this.applyBslibPrefixesIfMissing(this.event.file, this.event.editor);
        }
    }

    public applyBslibPrefixesIfMissing(file: BrsFile, editor: Editor) {
        file.ast.walk(createVisitor({
            FunctionStatement: (statement) => {
                BslibManager.applyPrefixIfMissing(statement, editor, this.event.program.bslibPrefix);
            }
        }), {
            walkMode: WalkMode.visitAllRecursive
        });
    }

    private iterateExpressions() {
        const scope = this.event.program.getFirstScopeForFile(this.event.file);
        //TODO move away from this loop and use a visitor instead
        // eslint-disable-next-line @typescript-eslint/dot-notation
        for (let expression of this.event.file['_cachedLookups'].expressions) {
            if (expression) {
                if (isUnaryExpression(expression)) {
                    this.processExpression(expression.right, scope);
                } else {
                    this.processExpression(expression, scope);
                }
            }
        }
        //inactive conditional compile branches still ship in the output, so transpile their ternaries to if statements too
        // eslint-disable-next-line no-bitwise
        const walkMode = WalkMode.visitExpressionsRecursive | InternalWalkMode.visitFalseConditionalCompilationBlocks;
        //`??` rewrites move the operands into new statements, but the walk re-links an expression's children to it after the
        //visitor returns. So collect them during the walk and rewrite them afterwards (outermost first, since the walk is pre-order)
        const nullCoalescingExpressions: NullCoalescingExpression[] = [];
        const visitor = createVisitor({
            TernaryExpression: (ternaryExpression) => {
                this.processTernaryExpression(ternaryExpression, visitor, walkMode);
            },
            NullCoalescingExpression: (expression) => {
                nullCoalescingExpressions.push(expression);
            },
            ArrayLiteralExpression: (literal) => {
                this.processSpreadLiteral(literal, visitor, walkMode);
            },
            AALiteralExpression: (literal) => {
                this.processSpreadLiteral(literal, visitor, walkMode);
            }
        });
        this.event.file.ast.walk(visitor, { walkMode: walkMode });
        //rewriting one can surface nested ones (re-collected by the visitor), so drain until there are none left
        while (nullCoalescingExpressions.length > 0) {
            this.processNullCoalescingExpression(nullCoalescingExpressions.shift(), visitor, walkMode);
        }
    }

    /**
     * Lower a `??` that is the entire value of an assignment or return statement into plain statements, instead of the
     * `bslib_coalesce()` call or inline function that `NullCoalescingExpression.transpile` would otherwise produce:
     * - `x = a.b ?? c` -> `x = a.b` then `if x = invalid then x = c`
     * - `m.x = a.b ?? c` -> `__bsc_tmp_coalesce = a.b`, `if __bsc_tmp_coalesce = invalid then __bsc_tmp_coalesce = c`, `m.x = __bsc_tmp_coalesce`
     * - `return a.b ?? c` -> `__bsc_tmp_coalesce = a.b`, `if __bsc_tmp_coalesce = invalid then __bsc_tmp_coalesce = c`, `return __bsc_tmp_coalesce`
     *
     * The temp is used when the target is not a plain local (so the target is written once, and node observers fire once),
     * or when the alternate reads the local being assigned (`x = a.b ?? x`), since assigning first would clobber it.
     */
    private processNullCoalescingExpression(expression: NullCoalescingExpression, visitor: ReturnType<typeof createVisitor>, walkMode: WalkMode) {
        //the `??` (ignoring wrapping parens) must be the entire value of an assignment or return statement
        let valueNode: AstNode = expression;
        while (isGroupingExpression(valueNode.parent)) {
            valueNode = valueNode.parent;
        }
        const statement = valueNode.parent;
        if (
            !(isAssignmentStatement(statement) || isDottedSetStatement(statement) || isIndexedSetStatement(statement) || isAugmentedAssignmentStatement(statement) || isReturnStatement(statement)) ||
            statement.value !== valueNode
        ) {
            return;
        }
        //the statement must live in a statement list so we have somewhere to insert the new statements
        const block = statement.parent as Block | Body;
        if (!isBlock(block) && !isBody(block)) {
            return;
        }
        const index = block.statements.indexOf(statement);
        if (index < 0) {
            return;
        }
        const editor = this.event.editor;
        const locatable = expression.tokens.questionQuestion;

        //`if <name> = invalid then <name> = <alternate> end if`
        const createFallback = (name: string) => bscFactory.ast.brs.createIfStatement({
            condition: new BinaryExpression({
                left: bscFactory.ast.brs.createVariableExpression({ name: bscFactory.ast.brs.createIdentifier(name, locatable) }),
                operator: bscFactory.ast.brs.createToken(TokenKind.Equal, '=', locatable),
                right: bscFactory.ast.brs.createInvalidLiteral('invalid', locatable)
            }),
            thenBranch: bscFactory.ast.brs.createBlock({
                statements: [
                    bscFactory.ast.brs.createAssignmentStatement({ name: bscFactory.ast.brs.createIdentifier(name, locatable), value: expression.alternate })
                ]
            })
        });

        let newStatements: Statement[];
        if (isAssignmentStatement(statement) && !this.expressionReferencesLocal(statement.tokens.name.text, expression.alternate)) {
            //local variable target: assign the consequent directly, then fall back to the alternate
            editor.setProperty(statement, 'value', expression.consequent);
            const fallback = createFallback(statement.tokens.name.text);
            newStatements = [fallback];
            //this statement's trailing comment is stored on the next statement, which the fallback now comes before
            this.moveLeadingComments(block.statements[index + 1], fallback.tokens.if, true);
            editor.arraySplice(block.statements, index + 1, 0, ...newStatements);
        } else {
            const tmpName = '__bsc_tmp_coalesce';
            const tmpNameToken = bscFactory.ast.brs.createIdentifier(tmpName, locatable);
            newStatements = [
                bscFactory.ast.brs.createAssignmentStatement({ name: tmpNameToken, value: expression.consequent }),
                createFallback(tmpName)
            ];
            //this statement's comments (and the previous statement's trailing comment) belong ahead of the temp statements that now come first
            this.moveLeadingComments(statement, tmpNameToken, false);
            editor.setProperty(statement, 'value', bscFactory.ast.brs.createVariableExpression({ name: bscFactory.ast.brs.createIdentifier(tmpName, locatable) }));
            editor.arraySplice(block.statements, index, 0, ...newStatements);
        }

        //link the moved operands into the tree, and walk them for nested rewrites (`??` and ternaries that are now statement-level)
        for (const newStatement of [...newStatements, statement]) {
            newStatement.parent = block;
            newStatement.walk(visitor, { walkMode: walkMode });
        }
    }

    /**
     * Comments live in the leading trivia of whatever comes after them, including a comment at the end of the previous line (everything
     * up to the first newline). When statements get inserted in front of `node`, move its comments onto `token` (the first token of the
     * inserted statements), so they stay where they were written.
     * @param node the node whose leading comments should move
     * @param token the token to move them onto
     * @param onlySameLine only move the comment at the end of the previous line, leaving the comments above `node` on it
     */
    private moveLeadingComments(node: { leadingTrivia?: Token[] } | undefined, token: Token, onlySameLine: boolean) {
        const trivia = node?.leadingTrivia;
        if (!trivia) {
            return;
        }
        let lastCommentIndex = -1;
        for (let i = 0; i < trivia.length; i++) {
            if (onlySameLine && trivia[i].kind === TokenKind.Newline) {
                break;
            }
            if (trivia[i].kind === TokenKind.Comment) {
                lastCommentIndex = i;
            }
        }
        if (lastCommentIndex < 0) {
            return;
        }
        //include the newline that ends the last comment, but leave the indentation before `node` where it is
        const newlineIndex = trivia.findIndex((x, i) => i > lastCommentIndex && x.kind === TokenKind.Newline);
        const count = newlineIndex < 0 ? trivia.length : newlineIndex + 1;
        token.leadingTrivia = trivia.slice(0, count);
        this.event.editor.arraySplice(trivia, 0, count);
    }

    /**
     * Does the expression read the given local variable?
     */
    private expressionReferencesLocal(name: string, expression: Expression) {
        const lowerName = name.toLowerCase();
        return util.getExpressionInfo(expression, this.event.file).uniqueVarNames.some(varName => varName.toLowerCase() === lowerName);
    }

    /**
     * Lower `x = [a, ...b, c]` into `x = [a]` followed by `x.append(b)` and `x.push(c)` (and the AA equivalents).
     * The literal is built in a local temp first (then assigned to the real target) when the target is not a
     * plain local variable, or when the trailing elements read from the target itself.
     */
    private processSpreadLiteral(literal: ArrayLiteralExpression | AALiteralExpression, visitor: ReturnType<typeof createVisitor>, walkMode: WalkMode) {
        const elements = literal.elements as Expression[];
        const firstSpreadIndex = elements.findIndex(e => isSpreadExpression(e));
        if (firstSpreadIndex < 0) {
            return;
        }
        const statement = util.getSpreadLiteralOwnerStatement(literal);
        if (!statement) {
            //validation already flagged this spread as unsupported
            return;
        }
        //the statement must live in a statement list so we have somewhere to insert the follow-up statements
        const block = statement.parent as Block | Body;
        const index = block.statements.indexOf(statement);
        if (index < 0) {
            return;
        }
        const editor = this.event.editor;
        const isArray = isArrayLiteralExpression(literal);

        //everything from the first spread onward leaves the literal and becomes statements
        const trailing = elements.slice(firstSpreadIndex);
        editor.arraySplice(elements, firstSpreadIndex, trailing.length);

        let statements: Statement[];
        if (!isAssignmentStatement(statement) || this.spreadReferencesLocal(statement.tokens.name.text, trailing)) {
            //Build into a local temp and assign it to the real target at the end. Two reasons:
            // - `m.list = [...]`: every follow-up statement would re-evaluate `m.list`; a local is 10-40% faster (bsbench)
            // - `list = [...list, 4]`: assigning the trimmed literal first would clobber `list` before we read it
            const tmpName = '__bsc_tmp_spread';
            const createTarget = (leadingTrivia?: Token[]) => this.createTargetExpression(tmpName, literal, leadingTrivia);
            statements = [
                bscFactory.ast.brs.createAssignmentStatement({ name: bscFactory.ast.brs.createIdentifier(tmpName, literal), value: literal }),
                ...this.createSpreadStatements(createTarget, trailing, isArray)
            ];
            editor.setProperty(statement, 'value', createTarget());
            editor.arraySplice(block.statements, index, 0, ...statements);
        } else {
            //local variable target: assign the trimmed literal, then append/push/set the rest directly on it
            const createTarget = (leadingTrivia?: Token[]) => this.createTargetExpression(statement.tokens.name.text, statement.tokens.name, leadingTrivia);
            statements = this.createSpreadStatements(createTarget, trailing, isArray);
            editor.arraySplice(block.statements, index + 1, 0, ...statements);
        }

        //new statements were built outside the walk, so link them into the tree and walk them for nested rewrites (e.g. ternaries)
        for (const newStatement of statements) {
            newStatement.parent = block;
            newStatement.walk(visitor, { walkMode: walkMode });
        }
    }

    /**
     * Turn the elements that followed the first spread into statements against the target, in order.
     * Spreads become `target.append(source)`. Plain elements become one statement each, except a long run of
     * array elements, which is cheaper as a single `target.append([...])` (see ARRAY_SPREAD_APPEND_THRESHOLD).
     * `createTarget` is called once per statement because each needs its own copy of the target node. It receives the
     * comments that preceded the element so they land on their own line above the statement instead of inside it.
     */
    private createSpreadStatements(createTarget: (leadingTrivia?: Token[]) => Expression, trailing: Expression[], isArray: boolean): Statement[] {
        const statements: Statement[] = [];
        let run: Expression[] = [];
        const flushRun = () => {
            if (isArray && run.length >= ARRAY_SPREAD_APPEND_THRESHOLD) {
                //elements keep their own comments here: inside an array literal they transpile fine on their own lines
                const literal = new ArrayLiteralExpression({ elements: run });
                statements.push(this.createMethodCallStatement(createTarget(), 'append', literal, run[0]));
            } else {
                for (const element of run) {
                    const target = createTarget(this.takeLeadingTrivia(element));
                    statements.push(this.createElementStatement(target, element, isArray));
                }
            }
            run = [];
        };
        for (const element of trailing) {
            if (isSpreadExpression(element)) {
                flushRun();
                const target = createTarget(this.takeLeadingTrivia(element));
                statements.push(this.createMethodCallStatement(target, 'append', element.expression, element));
            } else {
                run.push(element);
            }
        }
        flushRun();
        return statements;
    }

    /**
     * A fresh reference to the variable the follow-up statements operate on, optionally carrying the comments
     * that should be emitted above the statement
     */
    private createTargetExpression(name: string, locatable: Locatable, leadingTrivia?: Token[]) {
        const target = bscFactory.ast.brs.createVariableExpression({ name: bscFactory.ast.brs.createIdentifier(name, locatable) });
        if (leadingTrivia?.length > 0) {
            target.tokens.name.leadingTrivia = leadingTrivia;
        }
        return target;
    }

    /**
     * Detach the trivia (comments, newlines) that precede an element so it can be re-emitted ahead of the statement
     * that replaces it. Left on the element, a comment would transpile inside the generated `push(...)`, dotted set,
     * or indexed set and produce output that does not compile. The removal goes through the editor so the AST is
     * restored after transpile.
     */
    private takeLeadingTrivia(element: Expression): Token[] {
        const trivia = element.leadingTrivia;
        if (!trivia || trivia.length === 0) {
            return [];
        }
        const result = [...trivia];
        this.event.editor.arraySplice(trivia, 0, trivia.length);
        return result;
    }

    /**
     * Statement that adds a single plain (non-spread) element to the target
     */
    private createElementStatement(target: Expression, element: Expression, isArray: boolean): Statement {
        if (isArray) {
            //`target.push(value)`
            return this.createMethodCallStatement(target, 'push', element, element);
        }
        if (isAAIndexedMemberExpression(element)) {
            //`[key]: value` -> `target[key] = value`
            return bscFactory.ast.brs.createIndexedSetStatement({ obj: target, indexes: [element.key], value: element.value });
        }
        if (isAAMemberExpression(element)) {
            if (element.tokens.key.kind === TokenKind.StringLiteral) {
                //`"my-key": value` -> `target["my-key"] = value` (the key may not be a valid identifier)
                return bscFactory.ast.brs.createIndexedSetStatement({
                    obj: target,
                    indexes: [new LiteralExpression({ value: element.tokens.key })],
                    value: element.value
                });
            }
            //`key: value` -> `target.key = value`
            return bscFactory.ast.brs.createDottedSetStatement({ obj: target, name: element.tokens.key as Identifier, value: element.value });
        }
    }

    /**
     * `obj.methodName(arg)` as a standalone statement
     */
    private createMethodCallStatement(obj: Expression, methodName: string, arg: Expression, locatable: Locatable) {
        return new ExpressionStatement({
            expression: bscFactory.ast.brs.createCallExpression({
                callee: new DottedGetExpression({
                    obj: obj,
                    name: bscFactory.ast.brs.createIdentifier(methodName, locatable),
                    dot: bscFactory.ast.brs.createToken(TokenKind.Dot, '.', locatable)
                }),
                args: [arg]
            })
        });
    }

    /**
     * Does any trailing element read the local variable being assigned (e.g. `list = [...list, 1]`)?
     */
    private spreadReferencesLocal(name: string, trailing: Expression[]) {
        return trailing.some(element => this.expressionReferencesLocal(name, element));
    }


    private processTernaryExpression(ternaryExpression: TernaryExpression, visitor: ReturnType<typeof createVisitor>, walkMode: WalkMode) {
        function getOwnerAndKey(statement: Statement) {
            const parent = statement.parent;
            if (isBlock(parent) || isBody(parent)) {
                let idx = parent.statements.indexOf(statement);
                if (idx > -1) {
                    return { owner: parent.statements, key: idx };
                }
            }
        }

        //if the ternary expression is the value of an assignment or return statement, rewrite it as an `IfStatement`
        let parent = ternaryExpression.findAncestor(x => !isGroupingExpression(x));
        let ifStatement: IfStatement;
        //a missing branch (`a ? : b`) evaluates to `invalid`
        const consequent = ternaryExpression.consequent ?? bscFactory.ast.brs.createInvalidLiteral('invalid', ternaryExpression.tokens.questionMark);
        const alternate = ternaryExpression.alternate ?? bscFactory.ast.brs.createInvalidLiteral('invalid', ternaryExpression.tokens.questionMark);

        if (isAssignmentStatement(parent)) {
            ifStatement = bscFactory.ast.brs.createIfStatement({
                if: bscFactory.ast.brs.createToken(TokenKind.If, 'if', ternaryExpression.tokens.questionMark),
                condition: ternaryExpression.test,
                then: bscFactory.ast.brs.createToken(TokenKind.Then, 'then', ternaryExpression.tokens.questionMark),
                thenBranch: bscFactory.ast.brs.createBlock({
                    statements: [
                        bscFactory.ast.brs.createAssignmentStatement({
                            name: parent.tokens.name,
                            equals: parent.tokens.equals,
                            value: consequent
                        })
                    ]
                }),
                else: bscFactory.ast.brs.createToken(TokenKind.Else, 'else', ternaryExpression.tokens.questionMark),
                elseBranch: bscFactory.ast.brs.createBlock({
                    statements: [
                        bscFactory.ast.brs.createAssignmentStatement({
                            name: util.cloneToken(parent.tokens.name),
                            equals: util.cloneToken(parent.tokens.equals),
                            value: alternate
                        })
                    ]
                }),
                endIf: bscFactory.ast.brs.createToken(TokenKind.EndIf, 'end if', ternaryExpression.tokens.questionMark)
            });
        } else if (isDottedSetStatement(parent)) {
            ifStatement = bscFactory.ast.brs.createIfStatement({
                if: bscFactory.ast.brs.createToken(TokenKind.If, 'if', ternaryExpression.tokens.questionMark),
                condition: ternaryExpression.test,
                then: bscFactory.ast.brs.createToken(TokenKind.Then, 'then', ternaryExpression.tokens.questionMark),
                thenBranch: bscFactory.ast.brs.createBlock({
                    statements: [
                        bscFactory.ast.brs.createDottedSetStatement({
                            obj: parent.obj,
                            name: parent.tokens.name,
                            equals: parent.tokens.equals,
                            value: consequent
                        })
                    ]
                }),
                else: bscFactory.ast.brs.createToken(TokenKind.Else, 'else', ternaryExpression.tokens.questionMark),
                elseBranch: bscFactory.ast.brs.createBlock({
                    statements: [
                        bscFactory.ast.brs.createDottedSetStatement({
                            obj: parent.obj.clone(),
                            name: util.cloneToken(parent.tokens.name),
                            equals: util.cloneToken(parent.tokens.equals),
                            value: alternate
                        })
                    ]
                }),
                endIf: bscFactory.ast.brs.createToken(TokenKind.EndIf, 'end if', ternaryExpression.tokens.questionMark)
            });

            //if this is an indexedSetStatement, and the ternary expression is NOT an index
        } else if (isIndexedSetStatement(parent) && !parent.indexes?.includes(ternaryExpression)) {
            ifStatement = bscFactory.ast.brs.createIfStatement({
                if: bscFactory.ast.brs.createToken(TokenKind.If, 'if', ternaryExpression.tokens.questionMark),
                condition: ternaryExpression.test,
                then: bscFactory.ast.brs.createToken(TokenKind.Then, 'then', ternaryExpression.tokens.questionMark),
                thenBranch: bscFactory.ast.brs.createBlock({
                    statements: [
                        bscFactory.ast.brs.createIndexedSetStatement({
                            obj: parent.obj,
                            openingSquare: parent.tokens.openingSquare,
                            indexes: parent.indexes,
                            closingSquare: parent.tokens.closingSquare,
                            equals: parent.tokens.equals,
                            value: consequent
                        })
                    ]
                }),
                else: bscFactory.ast.brs.createToken(TokenKind.Else, 'else', ternaryExpression.tokens.questionMark),
                elseBranch: bscFactory.ast.brs.createBlock({
                    statements: [
                        bscFactory.ast.brs.createIndexedSetStatement({
                            obj: parent.obj,
                            openingSquare: util.cloneToken(parent.tokens.openingSquare),
                            indexes: parent.indexes?.map(x => x.clone()),
                            closingSquare: util.cloneToken(parent.tokens.closingSquare),
                            equals: util.cloneToken(parent.tokens.equals),
                            value: alternate
                        })
                    ]
                }),
                endIf: bscFactory.ast.brs.createToken(TokenKind.EndIf, 'end if', ternaryExpression.tokens.questionMark)
            });
        } else if (isAugmentedAssignmentStatement(parent)) {
            ifStatement = bscFactory.ast.brs.createIfStatement({
                if: bscFactory.ast.brs.createToken(TokenKind.If, 'if', ternaryExpression.tokens.questionMark),
                condition: ternaryExpression.test,
                then: bscFactory.ast.brs.createToken(TokenKind.Then, 'then', ternaryExpression.tokens.questionMark),
                thenBranch: bscFactory.ast.brs.createBlock({
                    statements: [
                        new AugmentedAssignmentStatement({
                            item: parent.item,
                            operator: parent.tokens.operator,
                            value: consequent
                        })
                    ]
                }),
                else: bscFactory.ast.brs.createToken(TokenKind.Else, 'else', ternaryExpression.tokens.questionMark),
                elseBranch: bscFactory.ast.brs.createBlock({
                    statements: [
                        new AugmentedAssignmentStatement({
                            item: parent.item.clone(),
                            operator: parent.tokens.operator,
                            value: alternate
                        })
                    ]
                }),
                endIf: bscFactory.ast.brs.createToken(TokenKind.EndIf, 'end if', ternaryExpression.tokens.questionMark)
            });
        } else if (isReturnStatement(parent)) {
            ifStatement = bscFactory.ast.brs.createIfStatement({
                if: bscFactory.ast.brs.createToken(TokenKind.If, 'if', ternaryExpression.tokens.questionMark),
                condition: ternaryExpression.test,
                then: bscFactory.ast.brs.createToken(TokenKind.Then, 'then', ternaryExpression.tokens.questionMark),
                thenBranch: bscFactory.ast.brs.createBlock({
                    statements: [
                        new ReturnStatement({
                            return: parent.tokens.return,
                            value: consequent
                        })
                    ]
                }),
                else: bscFactory.ast.brs.createToken(TokenKind.Else, 'else', ternaryExpression.tokens.questionMark),
                elseBranch: bscFactory.ast.brs.createBlock({
                    statements: [
                        new ReturnStatement({
                            return: util.cloneToken(parent.tokens.return),
                            value: alternate
                        })
                    ]
                }),
                endIf: bscFactory.ast.brs.createToken(TokenKind.EndIf, 'end if', ternaryExpression.tokens.questionMark)
            });
        }

        if (ifStatement) {
            let { owner, key } = getOwnerAndKey(parent as Statement) ?? {};
            if (owner && key !== undefined) {
                this.event.editor.setProperty(owner, key, ifStatement);
            }
            //we've injected an ifStatement, so now we need to trigger a walk to handle any nested ternary expressions
            ifStatement.walk(visitor, { walkMode: walkMode });
        }
    }

    /**
     * Given a string optionally separated by dots, find an enum related to it.
     * For example, all of these would return the enum: `SomeNamespace.SomeEnum.SomeMember`, SomeEnum.SomeMember, `SomeEnum`
     */
    private getEnumInfo(name: string, containingNamespace: string, scope: Scope) {
        //look for the enum directly
        let result = scope?.getEnumFileLink(name, containingNamespace);

        if (result) {
            return {
                enum: result.item
            };
        }
        //assume we've been given the enum.member syntax, so pop the member and try again
        const parts = name.toLowerCase().split('.');
        const memberName = parts.pop();

        result = scope?.getEnumFileLink(parts.join('.'), containingNamespace);
        if (result) {
            const value = result.item.getMemberValue(memberName);
            return {
                enum: result.item,
                value: new LiteralExpression({
                    value: bscFactory.ast.brs.createToken(
                        //just use float literal for now...it will transpile properly with any literal value
                        value?.startsWith('"') ? TokenKind.StringLiteral : TokenKind.FloatLiteral,
                        value
                    )
                })
            };
        }
    }

    /**
     * Given a string optionally separated by dots, find an namespace Member related to it.
     */
    private getNamespaceInfo(name: string, scope: Scope) {
        //look for the namespace directly
        let result = scope?.getNamespace(name);

        if (result) {
            return {
                namespace: result
            };
        }
        //assume we've been given the namespace.member syntax, so pop the member and try again
        const parts = name.toLowerCase().split('.');
        const memberName = parts.pop();

        result = scope?.getNamespace(parts.join('.'));
        if (result) {
            const memberType = result.symbolTable?.getSymbolType(memberName, { flags: SymbolTypeFlag.runtime });
            if (memberType && !isEnumType(memberType)) {
                return {
                    namespace: result,
                    value: new VariableExpression({
                        name: bscFactory.ast.brs.createToken(TokenKind.Identifier, parts.join('_') + '_' + memberName)
                    })
                };
            }
        }
    }

    /**
     * Recursively resolve a const or enum value until we get to the final resolved expression
     * Returns an object with the resolved value and a flag indicating if a circular reference was detected.
     * `containingNamespace` is the namespace that `value` lives in, and `referencingConst` is the const whose initializer
     * is `value` (if any), so a const never resolves to itself by its namespace-relative name.
     */
    private resolveConstValue(value: Expression, scope: Scope | undefined, containingNamespace: string | undefined, referencingConst?: ConstStatement, visited = new Set<ConstStatement>()): { value: Expression; isCircular: boolean } {
        // If it's already a literal, return it as-is
        if (isLiteralExpression(value)) {
            return { value: value, isCircular: false };
        }

        //build the entity name for variable expressions (i.e. `SOME_CONST`) and dotted gets (i.e. `namespace.const` or `namespace.enum.member`)
        let entityName: string;
        if (isVariableExpression(value)) {
            entityName = value.tokens.name.text.toLowerCase();
        } else if (isDottedGetExpression(value)) {
            const processedNames: string[] = [];
            for (let part of util.splitExpression(value)) {
                if (isVariableExpression(part) || isDottedGetExpression(part)) {
                    processedNames.push(part?.tokens.name?.text?.toLowerCase());
                } else {
                    return { value: value, isCircular: false }; // Can't resolve further
                }
            }
            entityName = processedNames.join('.');
        } else {
            return { value: value, isCircular: false };
        }

        // Try to resolve as const first
        const constStatement = scope?.getConstFileLink(entityName, containingNamespace, referencingConst)?.item;
        if (constStatement) {
            // Prevent infinite recursion by tracking visited constants
            if (visited.has(constStatement)) {
                return { value: value, isCircular: true }; // Return the original value to avoid an infinite loop
            }
            visited.add(constStatement);
            // Recursively resolve the const value (relative to the const's own namespace)
            return this.resolveConstValue(constStatement.value, scope, this.getConstNamespace(constStatement), constStatement, visited);
        }

        // Try to resolve as enum member
        const enumInfo = this.getEnumInfo(entityName, containingNamespace, scope);
        if (enumInfo?.value) {
            // Enum values are already resolved to literals by getEnumInfo
            return { value: enumInfo.value, isCircular: false };
        }

        // Return the value as-is if we can't resolve it further
        return { value: value, isCircular: false };
    }

    private getConstNamespace(constStatement: ConstStatement) {
        return constStatement.findAncestor<NamespaceStatement>(isNamespaceStatement)?.getName(ParseMode.BrighterScript);
    }

    private processExpression(expression: Expression, scope: Scope | undefined, visitedConsts: Set<ConstStatement> = new Set()) {
        if (expression.findAncestor(isAliasStatement)) {
            // skip any changes in an Alias Statement
            return;
        }
        let containingNamespace = expression.findAncestor<NamespaceStatement>(isNamespaceStatement)?.getName(ParseMode.BrighterScript);

        const parts = util.splitExpression(expression);
        const processedNames: string[] = [];
        let isAlias = false;
        let isCall = isCallExpression(expression) || isCallfuncExpression(expression);
        //the expression's first part and its name, for the shadowing check
        let firstPartToCheck: Expression;
        let firstPartName: string;
        for (let part of parts) {
            let entityName: string;

            let firstPart = part === parts[0];
            let actualNameExpression = firstPart ? this.replaceAlias(part) : part;
            let currentPartIsAlias = actualNameExpression !== part;
            isAlias = isAlias || currentPartIsAlias;

            if (currentPartIsAlias) {
                entityName = util.getAllDottedGetPartsAsString(actualNameExpression);
                processedNames.push(entityName);
                containingNamespace = '';
            } else if (isVariableExpression(part) || isDottedGetExpression(part)) {
                processedNames.push(part?.tokens.name?.text?.toLowerCase());
                entityName = processedNames.join('.');
            } else {
                return;
            }

            if (!currentPartIsAlias && firstPart) {
                firstPartToCheck = part;
                firstPartName = entityName;
            }

            let value: Expression;
            let isCircular = false;

            let constStatement = scope?.getConstFileLink(entityName, containingNamespace)?.item;
            let enumInfo = this.getEnumInfo(entityName, containingNamespace, scope);
            let namespaceInfo = isAlias && this.getNamespaceInfo(entityName, scope);
            if (constStatement) {
                // Recursively resolve the const value to its final form
                const resolved = this.resolveConstValue(constStatement.value, scope, this.getConstNamespace(constStatement), constStatement, new Set([constStatement]));
                value = resolved.value;
                isCircular = resolved.isCircular;
            } else if (enumInfo?.value) {
                //did we find an enum member? transpile that
                value = enumInfo.value;

            } else if (namespaceInfo?.value) {
                // use the transpiled namespace member
                value = namespaceInfo.value;

            } else if (currentPartIsAlias && !(enumInfo || namespaceInfo)) {
                // this was an aliased expression that is NOT am enum  or namespace
                value = actualNameExpression;
            }

            if (value && !isCircular) {
                //only now check for shadowing, since it resolves types and most expressions don't refer to anything we'd replace
                if (firstPartToCheck && util.isVariableShadowingSomething(firstPartName, firstPartToCheck)) {
                    // this expression starts with a variable that has been redefined, so skip it
                    return;
                }
                //If the const's value is a complex expression (e.g. an aa literal containing
                //enum refs), recursively process inner refs so they're inlined too. Without
                //this step, cross-file const usage leaves nested enum/const refs unresolved
                //because the consumer file's pre-transpile pass never visits the inlined
                //value's children (they live in the const's defining file).
                if (constStatement && !isLiteralExpression(value)) {
                    if (visitedConsts.has(constStatement)) {
                        return;
                    }
                    this.processInlinedConstValue(value, scope, constStatement, visitedConsts);
                }

                //override the transpile for this item.
                this.event.editor.setProperty(part, 'transpile', (state) => {

                    if (isLiteralExpression(value) || isCall) {
                        return value.transpile(state);
                    } else {
                        //wrap non-literals with parens to prevent on-device compile errors
                        return ['(', ...value.transpile(state), ')'];
                    }
                });
                //we are finished handling this expression
                return;
            }
        }
    }

    private processInlinedConstValue(value: Expression, scope: Scope | undefined, constStatement: ConstStatement, visitedConsts: Set<ConstStatement>) {
        //skip if we've already walked this const's value during the current outer
        //inline. Guards against unbounded recursion for circular aggregate references
        //(const A = { x: B }; const B = { y: A }) and avoids redundant work for
        //diamond reference graphs.
        if (visitedConsts.has(constStatement)) {
            return;
        }
        visitedConsts.add(constStatement);
        const innerNamespace = this.getConstNamespace(constStatement);
        value.walk(createVisitor({
            VariableExpression: (varExpr) => {
                if (isDottedGetExpression(varExpr.parent)) {
                    return;
                }
                this.processExpressionForInlinedValue(varExpr, scope, innerNamespace, visitedConsts, constStatement);
            },
            DottedGetExpression: (dottedExpr) => {
                if (isDottedGetExpression(dottedExpr.parent)) {
                    return;
                }
                this.processExpressionForInlinedValue(dottedExpr, scope, innerNamespace, visitedConsts, constStatement);
            }
        }), { walkMode: WalkMode.visitExpressionsRecursive });
    }

    /**
     * Mirrors processExpression but treats `containingNamespace` as the namespace of the
     * const that produced this inlined value (not the consumer file's namespace), since
     * the expression we're rewriting was authored in the const's file. `referencingConst` is the const whose initializer contains `expression`.
     */
    private processExpressionForInlinedValue(expression: Expression, scope: Scope | undefined, containingNamespace: string | undefined, visitedConsts: Set<ConstStatement>, referencingConst?: ConstStatement) {
        const parts = util.splitExpression(expression);
        const processedNames: string[] = [];
        for (let part of parts) {
            let entityName: string;
            if (isVariableExpression(part) || isDottedGetExpression(part)) {
                processedNames.push(part?.tokens.name?.text?.toLowerCase());
                entityName = processedNames.join('.');
            } else {
                return;
            }

            let value: Expression;
            let isCircular = false;
            const constStatement = scope?.getConstFileLink(entityName, containingNamespace, referencingConst)?.item;
            if (constStatement) {
                const resolved = this.resolveConstValue(constStatement.value, scope, this.getConstNamespace(constStatement), constStatement, new Set([constStatement]));
                value = resolved.value;
                isCircular = resolved.isCircular;
            } else {
                const enumInfo = this.getEnumInfo(entityName, containingNamespace, scope);
                if (enumInfo?.value) {
                    value = enumInfo.value;
                }
            }

            if (value && !isCircular) {
                if (constStatement && !isLiteralExpression(value)) {
                    if (visitedConsts.has(constStatement)) {
                        return;
                    }
                    this.processInlinedConstValue(value, scope, constStatement, visitedConsts);
                }
                this.event.editor.setProperty(part, 'transpile', (state) => {
                    if (isLiteralExpression(value)) {
                        return value.transpile(state);
                    }
                    return ['(', ...value.transpile(state), ')'];
                });
                return;
            }
        }
    }


    private replaceAlias(expression: Expression) {
        let alias: AliasStatement;
        let potentiallyAliased = expression;
        // eslint-disable-next-line @typescript-eslint/dot-notation
        const fileAliasStatements = this.event.file['_cachedLookups'].aliasStatements;

        if (fileAliasStatements.length === 0) {
            return expression;
        }
        // eslint-disable-next-line @typescript-eslint/dot-notation
        let potentialAliasedTextsLower = fileAliasStatements.map(stmt => stmt.tokens.name.text.toLowerCase());

        if (isVariableExpression(potentiallyAliased) && potentialAliasedTextsLower.includes(potentiallyAliased.getName().toLowerCase())) {
            //check if it is an alias
            let data = createExtraSymbolData();

            potentiallyAliased.getSymbolTable().getSymbolType(potentiallyAliased.getName(), {
                data: data,
                // eslint-disable-next-line no-bitwise
                flags: SymbolTypeFlag.runtime | SymbolTypeFlag.typetime
            });

            if (data.isAlias && isAliasStatement(data.definingNode)) {
                alias = data.definingNode;

            }
        }

        if (alias && isVariableExpression(potentiallyAliased)) {
            return alias.value;
        }
        return expression;
    }
}
