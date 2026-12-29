import { isAssignmentStatement, isBrsFile, isCallfuncExpression, isCatchStatement, isClassStatement, isConditionalCompileStatement, isConstStatement, isDottedGetExpression, isEnumMemberStatement, isEnumStatement, isEnumType, isForEachStatement, isForStatement, isFunctionExpression, isFunctionStatement, isInheritableType, isInlineInterfaceIndexSignatureExpression, isInlineInterfaceMemberExpression, isInterfaceIndexSignatureStatement, isInterfaceStatement, isMemberField, isMethodStatement, isNamespaceStatement, isNamespaceType, isNewExpression, isTypedFunctionType, isTypeStatement, isTypeStatementType, isVariableExpression, isXmlFile } from '../../astUtils/reflection';
import type { BrsFile } from '../../files/BrsFile';
import type { XmlFile } from '../../files/XmlFile';
import type { ExtraSymbolData, Hover, ProvideHoverEvent, TypeChainEntry } from '../../interfaces';
import type { Token } from '../../lexer/Token';
import { TokenKind } from '../../lexer/TokenKind';
import { BrsTranspileState } from '../../parser/BrsTranspileState';
import { ParseMode } from '../../parser/Parser';
import util from '../../util';
import { SymbolTypeFlag } from '../../SymbolTypeFlag';
import type { AstNode, Expression } from '../../parser/AstNode';
import type { Scope } from '../../Scope';
import type { FunctionScope } from '../../FunctionScope';
import type { BscType } from '../../types/BscType';
import type { ClassStatement, ConstStatement, EnumStatement, FieldStatement, InterfaceFieldStatement, InterfaceIndexSignatureStatement, InterfaceStatement, ConditionalCompileStatement } from '../../parser/Statement';
import type { FunctionExpression, InlineInterfaceIndexSignatureExpression } from '../../parser/Expression';
import { createVisitor, InternalWalkMode, WalkMode } from '../../astUtils/visitors';

const fence = (code: string) => util.mdFence(code, 'brightscript');


export class HoverProcessor {
    public constructor(
        public event: ProvideHoverEvent
    ) {

    }

    public process() {
        let hover: Hover | undefined;
        if (isBrsFile(this.event.file)) {
            hover = this.getBrsFileHover(this.event.file);
        } else if (isXmlFile(this.event.file)) {
            hover = this.getXmlFileHover(this.event.file);
        }

        //if we got a result, "return" it
        if (hover) {
            //assign the hover to the event
            this.event.hovers.push(hover);
        }
    }

    private buildContentsWithDocsFromDescription(text: string, docs: string) {
        const parts = [text];
        if (docs) {
            parts.push('***', docs);
        }
        return parts.join('\n');
    }

    private buildContentsWithDocsFromExpression(text: string, expression: AstNode) {
        const parts = [text];
        const docs = util.getNodeDocumentation(expression);
        if (docs) {
            parts.push('***', docs);
        }
        return parts.join('\n');
    }

    private isValidTokenForHover(token: Token) {
        let hoverTokenTypes = [
            TokenKind.Identifier,
            TokenKind.Function,
            TokenKind.EndFunction,
            TokenKind.Sub,
            TokenKind.EndSub
        ];

        //throw out invalid tokens and the wrong kind of tokens
        return (token && hoverTokenTypes.includes(token.kind));
    }

    private getConstHover(token: Token, file: BrsFile, scope: Scope, expression: Expression) {
        let containingNamespace = file.getNamespaceStatementForPosition(util.getLocation(expression)?.range?.start)?.getName(ParseMode.BrighterScript);
        const fullName = util.getAllDottedGetParts(expression)?.map(x => x.text).join('.');

        //find a constant with this name
        const referencingConst = expression.findAncestor<ConstStatement>(isConstStatement);
        const constant = scope?.getConstFileLink(fullName, containingNamespace, referencingConst);
        //inactive code only resolves declarations outside of any `#if`
        if (constant && (expression.isActive !== false || !constant.item.findAncestor(isConditionalCompileStatement))) {
            const constantValue = util.sourceNodeFromTranspileResult(null, null, null, constant.item.value.transpile(new BrsTranspileState(file))).toString();
            const constantType = constant.item.getType({ flags: SymbolTypeFlag.runtime });
            return this.buildContentsWithDocsFromExpression(fence(`const ${constant.item.fullName} = ${constantValue} as ${constantType.toString()}`), constant.item);
        }
    }

    /**
     * Does inactive code declare or assign the variable this expression reads, earlier in the same function?
     */
    private isSetByInactiveCode(expression: AstNode) {
        let root = expression as AstNode & Record<string, any>;
        while (root.obj ?? root.callee) {
            root = root.obj ?? root.callee;
        }
        const func = expression.findAncestor<FunctionExpression>(isFunctionExpression);
        if (!func || !isVariableExpression(root) || util.isInTypeExpression(expression)) {
            return false;
        }
        const name = root.tokens.name.text.toLowerCase();
        let result = false;
        const check = (node: AstNode & Record<string, any>) => {
            const target = node.tokens?.name ?? node.tokens?.item ?? (node.item ?? node.value ?? node.exceptionVariableExpression)?.tokens?.name;
            //loop and error variables exist from the start of their block
            const position = isForEachStatement(node) || isCatchStatement(node) ? node.startPosition : node.endPosition;
            result ||= node.isActive === false &&
                target?.text.toLowerCase() === name &&
                position <= expression.startPosition &&
                node.findAncestor(isFunctionExpression) === func &&
                //the other branches of an `#if` never run together with this one
                !node.findAncestor(x => isConditionalCompileStatement(x.parent) && x === x.parent.thenBranch && !!expression.findAncestor(y => y === (x.parent as ConditionalCompileStatement).elseBranch));
        };
        func.walk(createVisitor({
            AssignmentStatement: check,
            FunctionParameterExpression: check,
            DimStatement: check,
            ForEachStatement: check,
            AugmentedAssignmentStatement: check,
            IncrementStatement: check,
            CatchStatement: check
        }), {
            // eslint-disable-next-line no-bitwise
            walkMode: WalkMode.visitAllRecursive | InternalWalkMode.visitFalseConditionalCompilationBlocks
        });
        return result;
    }

    private getLabelHover(token: Token, functionScope: FunctionScope) {
        let lowerTokenText = token.text.toLowerCase();
        for (const labelStatement of functionScope.labelStatements) {
            if (labelStatement.name.toLocaleLowerCase() === lowerTokenText) {
                return fence(`${labelStatement.name}: label`);
            }
        }
    }

    private getCustomTypeHover(expressionType: BscType, extraData: ExtraSymbolData) {
        let declarationText = '';
        let exprTypeString = expressionType.toString();
        let firstToken: Token;
        if (extraData?.definingNode) {
            if (isClassStatement(extraData.definingNode)) {
                firstToken = extraData.definingNode.tokens.class;
                declarationText = firstToken?.text ?? TokenKind.Class;
            } else if (isInterfaceStatement(extraData.definingNode)) {
                firstToken = extraData.definingNode.tokens.interface;
                declarationText = firstToken?.text ?? TokenKind.Interface;
            } else if (isNamespaceStatement(extraData.definingNode)) {
                firstToken = extraData.definingNode.tokens.namespace;
                exprTypeString = extraData.definingNode.getName(ParseMode.BrighterScript);
                declarationText = firstToken?.text ?? TokenKind.Namespace;
            } else if (isEnumStatement(extraData.definingNode)) {
                firstToken = extraData.definingNode.tokens.enum;
                exprTypeString = extraData.definingNode.fullName;
                declarationText = firstToken?.text ?? TokenKind.Enum;
            } else if (isTypeStatementType(expressionType) && isTypeStatement(extraData.definingNode)) {
                firstToken = extraData.definingNode.tokens.type;
                declarationText = (firstToken?.text ?? 'type');
                exprTypeString = expressionType.toString();
            }
        }
        const innerText = `${declarationText} ${exprTypeString}`.trim();
        let result = fence(innerText);
        return result;
    }

    private getMemberHover(memberExpression: FieldStatement | InterfaceFieldStatement, expressionType: BscType) {
        let nameText = `${(memberExpression.parent as ClassStatement | InterfaceStatement)?.getName(ParseMode.BrighterScript)}.${memberExpression.tokens.name.text}`;
        let exprTypeString = expressionType.isResolvable() ? expressionType.toString() : 'invalid';
        const innerText = `${nameText} as ${exprTypeString}`.trim();
        let result = fence(innerText);
        return result;
    }

    private getIndexSignatureHover(signature: InterfaceIndexSignatureStatement | InlineInterfaceIndexSignatureExpression) {
        const keyType = signature.keyTypeExpression?.getType({ flags: SymbolTypeFlag.typetime });
        const valueType = signature.getType({ flags: SymbolTypeFlag.typetime });
        return fence(`[${signature.tokens.keyName.text} as ${keyType?.toString() ?? 'string'}] as ${valueType.toString()}`);
    }

    private getBrsFileHover(file: BrsFile): Hover {
        //get the token at the position
        let token = file.getTokenAt(this.event.position);

        if (!this.isValidTokenForHover(token)) {
            return null;
        }
        const expression = file.getClosestExpression(this.event.position);
        if (!expression) {
            return null;
        }
        const hoverContents: string[] = [];
        for (let scope of this.event.scopes) {
            try {
                scope.linkSymbolTable();
                if (expression.isActive === false && this.isSetByInactiveCode(expression)) {
                    hoverContents.push(fence(`${token.text} as dynamic`));
                    continue;
                }
                const constHover = this.getConstHover(token, file, scope, expression);
                if (constHover) {
                    hoverContents.push(constHover);
                    continue;
                }
                //get the function scope for this position (if exists)
                let functionScope = file.getFunctionScopeAtPosition(this.event.position);
                if (functionScope) {
                    const labelHover = this.getLabelHover(token, functionScope);
                    if (labelHover) {
                        hoverContents.push(labelHover);
                        continue;
                    }
                }
                const isInTypeExpression = util.isInTypeExpression(expression);
                const typeFlag = isInTypeExpression ? SymbolTypeFlag.typetime : SymbolTypeFlag.runtime;
                const typeChain: TypeChainEntry[] = [];
                const extraData = {} as ExtraSymbolData;
                let exprType: BscType;

                if (isAssignmentStatement(expression) && token === expression.tokens.name) {
                    if (isForStatement(expression.parent) && expression.parent.counterDeclaration === expression) {
                        // for loop counter variable - its type is always integer
                        exprType = expression.value.getType({ flags: typeFlag, typeChain: typeChain, data: extraData, statementIndex: expression.statementIndex });
                    } else {
                        // if this is an assignment, but we're really interested in the value AFTER the assignment
                        exprType = expression.getSymbolTable().getSymbolType(expression.tokens.name.text, { flags: typeFlag, typeChain: typeChain, data: extraData, statementIndex: expression.statementIndex + 1 });
                    }
                } else {
                    exprType = expression.getType({ flags: typeFlag, typeChain: typeChain, data: extraData, ignoreCall: isCallfuncExpression(expression) });
                }

                //what inactive code assigns, and anything not declared outside of any `#if`, is `dynamic` there
                if (expression.isActive === false && (
                    !exprType?.isResolvable() ||
                    (isAssignmentStatement(expression) && !isForStatement(expression.parent)) ||
                    extraData.definingNode?.findAncestor(isConditionalCompileStatement)
                )) {
                    hoverContents.push(fence(`${token.text} as dynamic`));
                    continue;
                }

                if (!exprType) {
                    continue;
                }

                const processedTypeChain = util.processTypeChain(typeChain);
                const fullName = processedTypeChain.fullNameOfItem || token.text;
                // if the type chain has dynamic in it, then just say the token text
                let exprNameString = !processedTypeChain.containsDynamic ? fullName : token.text;
                if (isTypedFunctionType(exprType)) {
                    exprNameString = processedTypeChain.fullNameOfItem;
                }
                const useCustomTypeHover = isInTypeExpression || expression?.findAncestor(isNewExpression);
                let hoverContent = '';
                let descriptionNode: AstNode | undefined;
                if (useCustomTypeHover && (isInheritableType(exprType) || isTypeStatementType(exprType))) {
                    hoverContent = this.getCustomTypeHover(exprType, extraData);
                } else if (isMemberField(expression)) {
                    hoverContent = this.getMemberHover(expression, exprType);
                    descriptionNode = expression;
                } else if (isInterfaceIndexSignatureStatement(expression) || isInlineInterfaceIndexSignatureExpression(expression)) {
                    hoverContent = this.getIndexSignatureHover(expression);
                    descriptionNode = expression;
                } else if (isInlineInterfaceMemberExpression(expression)) {
                    hoverContent = fence(`${expression.tokens.name.text} as ${exprType.isResolvable() ? exprType.toString() : 'invalid'}`);
                    descriptionNode = expression;
                } else if (isEnumMemberStatement(expression)) {
                    hoverContent = fence(`${(expression.parent as EnumStatement)?.name}.${expression.tokens.name.text} as ${exprType.toString()}`.trim());
                    descriptionNode = expression;
                } else if (isNamespaceType(exprType) ||
                    isEnumType(expression.getType({ flags: SymbolTypeFlag.typetime }))) {
                    hoverContent = this.getCustomTypeHover(exprType, extraData);
                } else {
                    const variableName = !isTypedFunctionType(exprType) ? `${exprNameString} as ` : '';
                    if (isTypedFunctionType(exprType)) {
                        exprType.setName(exprNameString);
                    }
                    let exprTypeString = exprType.toString();
                    if (!exprType.isResolvable()) {
                        if (isDottedGetExpression(expression)) {
                            exprTypeString = 'invalid';
                        }
                    }
                    hoverContent = fence(`${variableName}${exprTypeString}`);
                    // hovering a function's own declaration: use its doc comment
                    if (isFunctionStatement(expression.parent) || isMethodStatement(expression.parent)) {
                        descriptionNode = expression.parent;
                    }
                }
                const modifiers = [];
                // eslint-disable-next-line no-bitwise
                if (extraData?.flags && extraData?.flags & SymbolTypeFlag.optional) {
                    modifiers.push(TokenKind.Optional);
                }
                if (extraData?.isFromIndexSignature) {
                    modifiers.push('index signature');
                }
                if (modifiers.length > 0) {
                    hoverContent += `\n * (${modifiers.join(', ').toLowerCase()})* `;
                }

                if (descriptionNode) {
                    hoverContent = this.buildContentsWithDocsFromExpression(hoverContent, descriptionNode);
                } else if (extraData.description) {
                    hoverContent = this.buildContentsWithDocsFromDescription(hoverContent, extraData.description);
                } else if (extraData.definingNode) {
                    hoverContent = this.buildContentsWithDocsFromExpression(hoverContent, extraData.definingNode);
                }
                hoverContents.push(hoverContent);

            } finally {
                scope?.unlinkSymbolTable();
            }
        }
        return {
            range: util.getLocation(token).range,
            contents: hoverContents
        };
    }

    /**
     * @param file the file
     */
    private getXmlFileHover(file: XmlFile) {
        //TODO add xml hovers
        return undefined;
    }
}
