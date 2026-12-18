import * as path from 'path';
import { DiagnosticTag } from 'vscode-languageserver';
import { isAALiteralExpression, isAliasStatement, isArrayLiteralExpression, isArrayType, isArrayTypeLike, isAssignmentStatement, isAssociativeArrayType, isAssociativeArrayTypeLike, isBinaryExpression, isBooleanTypeLike, isBrsFile, isBuiltInType, isCallableType, isCallExpression, isCallFuncableTypeLike, isCallfuncExpression, isClassStatement, isClassType, isComponentType, isCompoundType, isDottedGetExpression, isDynamicType, isEnumMemberStatement, isEnumMemberType, isEnumType, isFunctionExpression, isFunctionParameterExpression, isIndexedGetExpression, isInterfaceStatement, isInterfaceType, isIterableType, isLiteralExpression, isLiteralString, isNamespaceStatement, isNamespaceType, isNewExpression, isNumberTypeLike, isObjectType, isPrimitiveType, isReferenceType, isReturnStatement, isStringTypeLike, isTypecastStatement, isTypedFunctionType, isTypeExpression, isTypeStatementType, isUnaryExpression, isUnionType, isVariableExpression, isVoidType, isXmlScope } from '../../astUtils/reflection';
import type { DiagnosticInfo } from '../../DiagnosticMessages';
import { DiagnosticMessages } from '../../DiagnosticMessages';
import type { BrsFile } from '../../files/BrsFile';
import type { Program } from '../../Program';
import type { InterfaceInheritanceEntry } from '../../astUtils/CachedLookups';
import type { BsDiagnosticInput, CallableContainer, ExtraSymbolData, GetTypeOptions, IndexSignature, ValidateScopeEvent, TypeChainEntry, TypeChainProcessResult, TypeCompatibilityData } from '../../interfaces';
import { SymbolTypeFlag } from '../../SymbolTypeFlag';
import type { InterfaceIndexSignatureStatement, InterfaceStatement, AssignmentStatement, AugmentedAssignmentStatement, ClassStatement, ConstStatement, DottedSetStatement, IndexedSetStatement, ForEachStatement, ForStatement, IncrementStatement, NamespaceStatement, ReturnStatement, SelectCaseStatement, EnumMemberStatement, EnumStatement } from '../../parser/Statement';
import { util } from '../../util';
import { nodes, components } from '../../roku-types';
import type { BRSComponentData } from '../../roku-types';
import type { Locatable, Token } from '../../lexer/Token';
import { AstNodeKind } from '../../parser/AstNode';
import type { AstNode } from '../../parser/AstNode';
import type { Expression } from '../../parser/AstNode';
import type { InlineInterfaceExpression, TypeExpression, VariableExpression, DottedGetExpression, BinaryExpression, UnaryExpression, NewExpression, LiteralExpression, FunctionExpression, CallfuncExpression, AAIndexedMemberExpression, SpreadExpression } from '../../parser/Expression';
import { CallExpression } from '../../parser/Expression';
import { createVisitor, WalkMode } from '../../astUtils/visitors';
import type { BscType } from '../../types/BscType';
import type { ClassType } from '../../types/ClassType';
import type { BscFile } from '../../files/BscFile';
import { InsideSegmentWalkMode } from '../../AstValidationSegmenter';
import { ReservedSystemFunctionNames, TokenKind } from '../../lexer/TokenKind';
import { ParseMode } from '../../parser/Parser';
import { BsClassValidator } from '../../validators/ClassValidator';
import { globalCallableMap } from '../../globalCallables';
import type { XmlScope } from '../../XmlScope';
import type { SGInterfaceField } from '../../parser/SGTypes';
import { DynamicType } from '../../types/DynamicType';
import { getAllTypesFromCompoundType, isMemberTypeCompatible } from '../../types/helpers';
import { findFieldTypeReplacement, findTypeNotStorableInField } from '../../types/findTypeNotStorableInField';
import { BscTypeKind } from '../../types/BscTypeKind';
import type { BrsDocWithType } from '../../parser/BrightScriptDocParser';
import brsDocParser from '../../parser/BrightScriptDocParser';
import { InvalidType } from '../../types/InvalidType';
import { VoidType } from '../../types/VoidType';
import { LogLevel } from '../../Logger';
import { Stopwatch } from '../../Stopwatch';
import { performance } from 'perf_hooks';
import chalk from 'chalk';
import { IntegerType } from '../../types/IntegerType';
import type { EnumType } from '../../types/EnumType';
import type { Scope } from '../../Scope';
import { createExtraSymbolData } from '../../interfaces';

/**
 * The lower-case names of all platform-included scenegraph nodes
 */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
const platformNodeNames = nodes ? new Set((Object.values(nodes) as { name: string }[]).map(x => x?.name.toLowerCase())) : new Set();
const platformComponentNames = components ? new Set((Object.values(components) as { name: string }[]).map(x => x?.name.toLowerCase())) : new Set();

const enum ScopeValidatorDiagnosticTag {
    Imports = 'ScopeValidatorImports',
    NamespaceCollisions = 'ScopeValidatorNamespaceCollisions',
    DuplicateFunctionDeclaration = 'ScopeValidatorDuplicateFunctionDeclaration',
    FunctionCollisions = 'ScopeValidatorFunctionCollisions',
    Classes = 'ScopeValidatorClasses',
    Interfaces = 'ScopeValidatorInterfaces',
    XMLInterface = 'ScopeValidatorXML',
    ObserverCallbacks = 'ScopeValidatorObserverCallbacks',
    Default = 'ScopeValidator',
    Segment = 'ScopeValidatorSegment'
}

/**
 * A validator that handles all scope validations for a program validation cycle.
 * You should create ONE of these to handle all scope events between beforeValidateProgram and afterValidateProgram,
 * and call reset() before using it again in the next cycle
 */
export class ScopeValidator {

    /**
     * The event currently being processed. This will change multiple times throughout the lifetime of this validator
     */
    private event: ValidateScopeEvent;

    private segmentsMetrics = new Map<string, { segments: number; time: string }>();
    private validationKindsMetrics = new Map<string, { timeMs: number; count: number }>();

    public processEvent(event: ValidateScopeEvent) {
        this.event = event;
        if (this.event.program.globalScope === this.event.scope) {
            return;
        }
        const logger = this.event.program.logger;
        const metrics = {
            fileWalkTime: '',
            flagDuplicateFunctionTime: '',
            classValidationTime: '',
            interfaceValidationTime: '',
            scriptImportValidationTime: '',
            xmlValidationTime: '',
            circularConstTime: ''
        };
        this.segmentsMetrics.clear();
        this.validationKindsMetrics.clear();
        const validationStopwatch = new Stopwatch();

        logger.time(LogLevel.debug, ['Validating scope', this.event.scope.name], () => {
            metrics.fileWalkTime = validationStopwatch.getDurationTextFor(() => {
                this.walkFiles();
            }).durationText;
            this.currentSegmentBeingValidated = null;
            metrics.flagDuplicateFunctionTime = validationStopwatch.getDurationTextFor(() => {
                this.flagDuplicateFunctionDeclarations();
            }).durationText;
            metrics.scriptImportValidationTime = validationStopwatch.getDurationTextFor(() => {
                this.validateScriptImportPaths();
            }).durationText;
            metrics.classValidationTime = validationStopwatch.getDurationTextFor(() => {
                this.validateClasses();
            }).durationText;
            metrics.interfaceValidationTime = validationStopwatch.getDurationTextFor(() => {
                this.validateInterfaces();
            }).durationText;
            metrics.xmlValidationTime = validationStopwatch.getDurationTextFor(() => {
                if (isXmlScope(this.event.scope)) {
                    //validate component interface
                    this.validateXmlInterface(this.event.scope);
                    //validate the function names passed to `observeField`/`observeFieldScoped`
                    this.validateObserverCallbacks(this.event.scope);
                }
            }).durationText;
            metrics.circularConstTime = validationStopwatch.getDurationTextFor(() => {
                this.detectCircularConstReferences();
            }).durationText;
        });
        logger.debug(this.event.scope.name, 'segment metrics:');
        let totalSegments = 0;
        for (const [filePath, metric] of this.segmentsMetrics) {
            this.event.program.logger.debug(' - ', filePath, metric.segments, metric.time);
            totalSegments += metric.segments;
        }
        logger.debug(this.event.scope.name, 'total segments validated', totalSegments);
        this.logValidationMetrics(metrics);
    }

    // eslint-disable-next-line @typescript-eslint/consistent-indexed-object-style
    private logValidationMetrics(metrics: { [key: string]: number | string }) {
        let logs = [] as string[];
        for (let key in metrics) {
            logs.push(`${key}=${chalk.yellow(metrics[key].toString())}`);
        }
        this.event.program.logger.debug(`Validation Metrics (Scope: ${this.event.scope.name}): ${logs.join(', ')}`);
        let kindsLogs = [] as string[];
        const kindsArray = Array.from(this.validationKindsMetrics.keys()).sort();
        for (let key of kindsArray) {
            const timeData = this.validationKindsMetrics.get(key);
            kindsLogs.push(`${key}=${chalk.yellow(timeData.timeMs.toFixed(3).toString()) + 'ms'} (${timeData.count})`);
        }
        this.event.program.logger.debug(`Validation Walk Metrics (Scope: ${this.event.scope.name}): ${kindsLogs.join(', ')}`);
    }

    public reset() {
        this.event = undefined;
        this.indexSignatureCandidates = undefined;
    }

    private walkFiles() {
        const hasChangeInfo = this.event.changedFiles && this.event.changedSymbols;

        //do many per-file checks for every file in this (and parent) scopes
        this.event.scope.enumerateBrsFiles((file) => {
            if (!isBrsFile(file) || file.isTypedef) {
                return;
            }

            const thisFileHasChanges = this.event.changedFiles.includes(file);

            if (thisFileHasChanges || this.doesFileProvideChangedSymbol(file, this.event.changedSymbols)) {
                this.diagnosticDetectFunctionCollisions(file);
            }
        });
        const fileWalkStopWatch = new Stopwatch();

        this.event.scope.enumerateOwnFiles((file) => {
            if (isBrsFile(file)) {

                //typedef files (.d.bs) are ambient declarations only - never validated for diagnostics
                if (file.isTypedef) {
                    return;
                }

                if (this.event.program.diagnostics.canSkipScopeValidationForFile(file)) {
                    return;
                }

                fileWalkStopWatch.reset();
                fileWalkStopWatch.start();

                const fileUri = util.pathToUri(file.srcPath);
                const thisFileHasChanges = this.event.changedFiles.includes(file);

                const hasUnvalidatedSegments = file.validationSegmenter.hasUnvalidatedSegments();

                if (hasChangeInfo && !hasUnvalidatedSegments) {
                    return;
                }

                const validationVisitor = createVisitor({
                    VariableExpression: (varExpr) => {
                        this.addValidationKindMetric('VariableExpression', () => {
                            this.validateVariableAndDottedGetExpressions(file, varExpr);
                        });
                    },
                    DottedGetExpression: (dottedGet) => {
                        this.addValidationKindMetric('DottedGetExpression', () => {
                            this.validateVariableAndDottedGetExpressions(file, dottedGet);
                        });
                    },
                    CallExpression: (functionCall) => {
                        this.addValidationKindMetric('CallExpression', () => {
                            this.validateCallExpression(file, functionCall);
                            this.validateCreateObjectCall(file, functionCall);
                            this.validateComponentMethods(file, functionCall);
                        });
                    },
                    CallfuncExpression: (functionCall) => {
                        this.addValidationKindMetric('CallfuncExpression', () => {
                            this.validateCallFuncExpression(file, functionCall);
                        });
                    },
                    ReturnStatement: (returnStatement) => {
                        this.addValidationKindMetric('ReturnStatement', () => {
                            this.validateReturnStatement(file, returnStatement);
                        });
                    },
                    DottedSetStatement: (dottedSetStmt) => {
                        this.addValidationKindMetric('DottedSetStatement', () => {
                            this.validateDottedSetStatement(file, dottedSetStmt);
                            this.validateNodeFieldAssociativeArrayMemberAssignment(file, dottedSetStmt);
                        });
                    },
                    IndexedSetStatement: (indexedSetStmt) => {
                        this.addValidationKindMetric('IndexedSetStatement', () => {
                            this.validateNodeFieldAssociativeArrayMemberAssignment(file, indexedSetStmt);
                        });
                    },
                    BinaryExpression: (binaryExpr) => {
                        this.addValidationKindMetric('BinaryExpression', () => {
                            this.validateBinaryExpression(file, binaryExpr);
                        });
                    },
                    UnaryExpression: (unaryExpr) => {
                        this.addValidationKindMetric('UnaryExpression', () => {
                            this.validateUnaryExpression(file, unaryExpr);
                        });
                    },
                    SpreadExpression: (spreadExpr) => {
                        this.addValidationKindMetric('SpreadExpression', () => {
                            this.validateSpreadExpression(file, spreadExpr);
                        });
                    },
                    AssignmentStatement: (assignStmt) => {
                        this.addValidationKindMetric('AssignmentStatement', () => {
                            this.validateAssignmentStatement(file, assignStmt);
                            // Note: this also includes For statements
                            this.detectShadowedLocalVar(file, {
                                expr: assignStmt,
                                name: assignStmt.tokens.name.text,
                                type: this.getNodeTypeWrapper(file, assignStmt, { flags: SymbolTypeFlag.runtime }),
                                nameToken: assignStmt.tokens.name
                            });
                        });
                    },
                    AugmentedAssignmentStatement: (binaryExpr) => {
                        this.addValidationKindMetric('AugmentedAssignmentStatement', () => {
                            this.validateBinaryExpression(file, binaryExpr);
                        });
                    },
                    IncrementStatement: (stmt) => {
                        this.addValidationKindMetric('IncrementStatement', () => {
                            this.validateIncrementStatement(file, stmt);
                        });
                    },
                    NewExpression: (newExpr) => {
                        this.addValidationKindMetric('NewExpression', () => {
                            this.validateNewExpression(file, newExpr);
                        });
                    },
                    ForEachStatement: (forEachStmt) => {
                        this.addValidationKindMetric('ForEachStatement', () => {
                            this.detectShadowedLocalVar(file, {
                                expr: forEachStmt,
                                name: forEachStmt.tokens.item.text,
                                type: this.getNodeTypeWrapper(file, forEachStmt, { flags: SymbolTypeFlag.runtime }),
                                nameToken: forEachStmt.tokens.item
                            });
                            this.validateForEachStatement(file, forEachStmt);
                        });
                    },
                    FunctionParameterExpression: (funcParam) => {
                        this.addValidationKindMetric('FunctionParameterExpression', () => {
                            this.detectShadowedLocalVar(file, {
                                expr: funcParam,
                                name: funcParam.tokens.name.text,
                                type: this.getNodeTypeWrapper(file, funcParam, { flags: SymbolTypeFlag.runtime }),
                                nameToken: funcParam.tokens.name
                            });
                        });
                    },
                    FunctionExpression: (func) => {
                        this.addValidationKindMetric('FunctionExpression', () => {
                            this.validateFunctionExpressionForReturn(func);
                        });
                    },
                    ForStatement: (forStmt) => {
                        this.addValidationKindMetric('ForStatement', () => {
                            this.validateForStatement(file, forStmt);
                        });
                    },
                    SelectCaseStatement: (selectCaseStmt) => {
                        this.addValidationKindMetric('SelectCaseStatement', () => {
                            this.validateSelectCaseStatement(file, selectCaseStmt);
                        });
                    },
                    InlineInterfaceExpression: (inlineInterface) => {
                        this.addValidationKindMetric('InlineInterfaceExpression', () => {
                            this.validateInlineInterface(inlineInterface);
                        });
                    },
                    AAIndexedMemberExpression: (member) => {
                        this.addValidationKindMetric('AAIndexedMemberExpression', () => {
                            this.validateAAIndexedMemberExpression(file, member);
                        });
                    },
                    AstNode: (node) => {
                        //check for doc comments
                        if (!node.leadingTrivia?.some(triviaToken => triviaToken.kind === TokenKind.Comment)) {
                            return;
                        }
                        this.addValidationKindMetric('AstNode', () => {
                            this.validateDocComments(node);
                        });
                    }
                });
                // validate only what's needed in the file

                const segmentsToWalkForValidation = thisFileHasChanges
                    ? file.validationSegmenter.getAllUnvalidatedSegments()
                    : file.validationSegmenter.getSegmentsWithChangedSymbols(this.event.changedSymbols);

                let segmentsValidated = 0;

                if (thisFileHasChanges) {
                    // clear all ScopeValidatorSegment diagnostics for this file
                    this.event.program.diagnostics.clearByFilter({ scope: this.event.scope, fileUri: fileUri, tag: ScopeValidatorDiagnosticTag.Segment });
                }


                for (const segment of segmentsToWalkForValidation) {
                    if (!thisFileHasChanges && !file.validationSegmenter.checkIfSegmentNeedsRevalidation(segment, this.event.changedSymbols)) {
                        continue;
                    }
                    this.currentSegmentBeingValidated = segment;
                    if (!thisFileHasChanges) {
                        // just clear the affected diagnostics
                        this.event.program.diagnostics.clearByFilter({ scope: this.event.scope, fileUri: fileUri, segment: segment, tag: ScopeValidatorDiagnosticTag.Segment });
                    }
                    segmentsValidated++;
                    segment.walk(validationVisitor, {
                        walkMode: InsideSegmentWalkMode
                    });
                    if (isTypeExpression(segment)) {
                        this.validateParentTypeExpression(segment);
                    }
                    file.markSegmentAsValidated(segment);
                    this.currentSegmentBeingValidated = null;
                }
                fileWalkStopWatch.stop();
                const timeString = fileWalkStopWatch.getDurationText();
                this.segmentsMetrics.set(file.pkgPath, { segments: segmentsValidated, time: timeString });
            }
        });
    }

    private addValidationKindMetric(name: string, funcToTime: () => void) {
        //this runs for every validated node, so update the entry in place rather than allocating a stopwatch and a new entry each time
        let timeData = this.validationKindsMetrics.get(name);
        if (!timeData) {
            timeData = { timeMs: 0, count: 0 };
            this.validationKindsMetrics.set(name, timeData);
        }
        const start = performance.now();
        funcToTime();
        timeData.timeMs += performance.now() - start;
        timeData.count++;
    }


    /**
     * Interface parents must be interface types (or the `dynamic` keyword itself), and class parents must be classes.
     * Unresolved parents are skipped, since they are already reported as missing.
     * This needs the scope to resolve the parent, and runs with the parent's validation segment so a change to the parent revalidates it
     */
    private validateParentTypeExpression(parentExpression: TypeExpression) {
        const ownerStatement = parentExpression.parent;
        const isInterfaceParent = isInterfaceStatement(ownerStatement) && ownerStatement.parentInterfaceName === parentExpression;
        const isClassParent = isClassStatement(ownerStatement) && ownerStatement.parentClassName === parentExpression;
        if (!isInterfaceParent && !isClassParent) {
            return;
        }
        if (isInterfaceParent && util.isDynamicKeywordTypeExpression((ownerStatement as InterfaceStatement).parentInterfaceName)) {
            return;
        }
        const writtenType = parentExpression.getType({ flags: SymbolTypeFlag.typetime });
        const writtenName = util.getTypeExpressionName(parentExpression, ParseMode.BrighterScript) ?? parentExpression.getName(ParseMode.BrighterScript);
        //an alias of a class does not work as a class parent, so aliases are only followed for interfaces
        const parentType = this.resolveParentType(writtenType, isInterfaceParent);
        if (!parentType) {
            return;
        }
        if (isInterfaceParent) {
            if (isInterfaceType(parentType) || isComponentType(parentType)) {
                return;
            }
            this.addMultiScopeDiagnostic({
                ...DiagnosticMessages.interfaceParentMustBeInterface(writtenName, isDynamicType(parentType) && isTypeStatementType(writtenType)),
                location: parentExpression
            });
        } else if (!isClassType(parentType)) {
            this.addMultiScopeDiagnostic({
                ...DiagnosticMessages.classParentMustBeClass(writtenName),
                location: parentExpression
            });
        }
    }

    /**
     * Follows references (and type aliases when `followAliases` is true) to the type they stand for
     * @returns the type, or undefined if it is not resolved
     */
    private resolveParentType(type: BscType, followAliases: boolean): BscType | undefined {
        const visitedTypes = new Set<BscType>();
        while (type && !visitedTypes.has(type)) {
            visitedTypes.add(type);
            if (isReferenceType(type)) {
                if (!type.isResolvable()) {
                    return undefined;
                }
                type = type.getTarget();
            } else if (followAliases && isTypeStatementType(type)) {
                type = type.wrappedType;
            } else {
                return type;
            }
        }
        return undefined;
    }

    private validateAAIndexedMemberExpression(file: BrsFile, member: AAIndexedMemberExpression) {
        const scope = this.event.scope;
        // Direct string literal (e.g. ["my-key"]) is valid
        if (isLiteralExpression(member.key)) {
            if (member.key.tokens.value.kind !== TokenKind.StringLiteral) {
                this.addMultiScopeDiagnostic({
                    ...DiagnosticMessages.computedAAKeyMustBeStringExpression(),
                    location: member.key
                });
            }
            return;
        }
        const parts = util.getAllDottedGetParts(member.key);
        //getAllDottedGetParts returns undefined for keys that aren't dotted-get / variable
        //chains (e.g. arithmetic expressions like `[1 + 2]: "value"`). Those are not
        //compile-time constants, so the diagnostic still applies.
        if (!parts || parts.length === 0) {
            this.addMultiScopeDiagnostic({
                ...DiagnosticMessages.computedPropertyKeyMustBeConstantExpression(),
                location: member.key
            });
            return;
        }
        const enclosingNamespace = member.key.findAncestor<NamespaceStatement>(isNamespaceStatement)?.getName(ParseMode.BrighterScript)?.toLowerCase();
        const entityName = parts.map(p => p.text.toLowerCase()).join('.');
        // Check enum member
        const memberLink = scope.getEnumMemberFileLink(entityName, enclosingNamespace);
        if (memberLink) {
            const value = memberLink.item.getValue();
            if (!value?.startsWith('"')) {
                this.addMultiScopeDiagnostic({
                    ...DiagnosticMessages.computedAAKeyMustBeStringExpression(),
                    location: member.key
                });
            }
            return;
        }
        // Check const — follow the chain to find the root literal type
        const constLink = scope.getConstFileLink(entityName, enclosingNamespace);
        if (constLink) {
            if (!this.constResolvesToString(constLink.item.value, this.getConstNamespace(constLink.item), scope, constLink.item)) {
                this.addMultiScopeDiagnostic({
                    ...DiagnosticMessages.computedAAKeyMustBeStringExpression(),
                    location: member.key
                });
            }
            return;
        }
        this.addMultiScopeDiagnostic({
            ...DiagnosticMessages.computedPropertyKeyMustBeConstantExpression(),
            location: member.key
        });
    }


    /**
     * Recursively resolve a const/enum reference to determine if its ultimate value is a string.
     * Returns true only if the value is confirmed to be a string.
     * `enclosingNamespace` is the namespace that `value` lives in, and `referencingConst` is the const whose initializer is `value` (if any).
     */
    private constResolvesToString(value: Expression, enclosingNamespace: string, scope: Scope, referencingConst?: ConstStatement, visited = new Set<ConstStatement>()): boolean {
        if (isLiteralExpression(value)) {
            return value.tokens.value.kind === TokenKind.StringLiteral;
        }
        const parts = util.getAllDottedGetParts(value);
        if (parts.length === 0) {
            return false;
        }
        const entityName = parts.map(p => p.text.toLowerCase()).join('.');
        const constLink = scope.getConstFileLink(entityName, enclosingNamespace, referencingConst);
        if (constLink) {
            if (visited.has(constLink.item)) {
                return false; // circular reference — cannot confirm string
            }
            visited.add(constLink.item);
            return this.constResolvesToString(constLink.item.value, this.getConstNamespace(constLink.item), scope, constLink.item, visited);
        }
        const memberLink = scope.getEnumMemberFileLink(entityName, enclosingNamespace);
        if (memberLink) {
            return this.constResolvesToString(memberLink.item.value, enclosingNamespace, scope, undefined, visited);
        }
        return false;
    }


    private getConstNamespace(constStatement: ConstStatement) {
        return constStatement.findAncestor<NamespaceStatement>(isNamespaceStatement)?.getName(ParseMode.BrighterScript);
    }

    private doesFileProvideChangedSymbol(file: BrsFile, changedSymbols: Map<SymbolTypeFlag, Set<string>>) {
        if (!changedSymbols) {
            return true;
        }
        for (const flag of [SymbolTypeFlag.runtime, SymbolTypeFlag.typetime]) {
            const providedSymbolKeysFlag = file.providedSymbols.symbolMap.get(flag).keys();
            const changedSymbolSetForFlag = changedSymbols.get(flag);

            for (let providedKey of providedSymbolKeysFlag) {
                if (changedSymbolSetForFlag.has(providedKey)) {
                    return true;
                }
            }
        }
        return false;
    }

    private currentSegmentBeingValidated: AstNode;


    private isTypeKnown(exprType: BscType) {
        let isKnownType = exprType?.isResolvable();
        return isKnownType;
    }

    private getCircularReference(exprType: BscType) {
        if (exprType?.isResolvable()) {
            return { isCircularReference: false };
        }
        if (isReferenceType(exprType)) {

            const info = exprType.getCircularReferenceInfo();
            return info;
        }
        return { isCircularReference: false };
    }


    /**
     * Is the root of this type chain a local or param whose type could not be resolved?
     * That covers a declared type that does not exist (`obj as Missing`) and a local assigned from an unresolvable expression (`copy = obj`, `x = notDeclared`).
     * The root cause is reported where the type or name is first used, so member accesses on the variable should not add more errors.
     * Unknown roku built-in names (`roSGNode*`) are never reported where they are declared, so they are excluded.
     */
    private isRootDeclaredWithUnresolvedType(typeChain: TypeChainEntry[]) {
        const rootEntry = typeChain[0];
        if (!rootEntry || rootEntry.type?.isResolvable()) {
            return false;
        }
        const rootTypeName = isReferenceType(rootEntry.type) ? rootEntry.type.fullName : rootEntry.type?.toString();
        if (rootTypeName && util.isBuiltInType(rootTypeName)) {
            return false;
        }
        const rootData = rootEntry.data;
        return !!rootData?.isInstance && (isAssignmentStatement(rootData.definingNode) || isFunctionParameterExpression(rootData.definingNode));
    }

    /**
     * If this is the lhs of an assignment, we don't need to flag it as unresolved
     */
    private hasValidDeclaration(expression: Expression, exprType: BscType, definingNode?: AstNode) {
        if (!isVariableExpression(expression)) {
            return false;
        }
        let assignmentAncestor: AssignmentStatement;
        if (isAssignmentStatement(definingNode) && definingNode.tokens.equals.kind === TokenKind.Equal) {
            // this symbol was defined in a "normal" assignment (eg. not a compound assignment)
            assignmentAncestor = definingNode;
            return assignmentAncestor?.tokens.name?.text.toLowerCase() === expression?.tokens.name?.text.toLowerCase();
        } else if (isFunctionParameterExpression(definingNode)) {
            // this symbol was defined in a function param
            return true;
        } else {
            assignmentAncestor = expression?.findAncestor(isAssignmentStatement);
        }
        return assignmentAncestor?.tokens.name === expression?.tokens.name && isUnionType(exprType);
    }

    /**
     * Flag circular references between consts (e.g. const A = B; const B = A, or
     * aggregate cycles like const A = { x: B }; const B = { y: A }). Without this
     * check, the transpile pass silently emits unresolved refs at the cycle break
     * point, producing code that fails at runtime.
     *
     * Mirrors the existing class-hierarchy circular-reference detection: each const
     * starts its own walk, and an N-cycle produces N diagnostics (one rooted at
     * each member of the cycle).
     */
    private detectCircularConstReferences() {
        const scope = this.event.scope;

        const followConstRef = (
            expression: Expression,
            namespace: string | undefined,
            chain: ConstStatement[]
        ) => {
            const parts = util.splitExpression(expression);
            const processedNames: string[] = [];
            for (const part of parts) {
                if (!isVariableExpression(part) && !isDottedGetExpression(part)) {
                    return;
                }
                processedNames.push(part.tokens.name?.text?.toLowerCase());
                const link = scope.getConstFileLink(processedNames.join('.'), namespace, chain[chain.length - 1]);
                if (link) {
                    walkConst(link.item, link.file, chain);
                    return;
                }
            }
        };

        const walkConst = (
            constStatement: ConstStatement,
            file: BrsFile,
            chain: ConstStatement[]
        ) => {
            const cycleStart = chain.indexOf(constStatement);
            if (cycleStart >= 0) {
                const items = chain.slice(cycleStart).map(c => c.fullName).concat(constStatement.fullName);
                this.addMultiScopeDiagnostic({
                    ...DiagnosticMessages.circularReferenceDetected(items),
                    location: constStatement.tokens.name
                });
                return;
            }
            chain.push(constStatement);
            const innerNamespace = this.getConstNamespace(constStatement);
            const value = constStatement.value;
            if (value) {
                if (isVariableExpression(value) || isDottedGetExpression(value)) {
                    followConstRef(value, innerNamespace, chain);
                } else {
                    value.walk(createVisitor({
                        VariableExpression: (varExpr) => {
                            if (isDottedGetExpression(varExpr.parent)) {
                                return;
                            }
                            followConstRef(varExpr, innerNamespace, chain);
                        },
                        DottedGetExpression: (dottedExpr) => {
                            if (isDottedGetExpression(dottedExpr.parent)) {
                                return;
                            }
                            followConstRef(dottedExpr, innerNamespace, chain);
                        }
                    }), { walkMode: WalkMode.visitExpressionsRecursive });
                }
            }
            chain.pop();
        };

        for (const [, link] of scope.getConstMap()) {
            //an inactive const is not compiled, so it can not take part in a cycle
            if (link.item.isActive !== false) {
                walkConst(link.item, link.file, []);
            }
        }
    }

    /**
     * Validate every function call to `CreateObject`.
     * Ideally we would create better type checking/handling for this, but in the mean time, we know exactly
     * what these calls are supposed to look like, and this is a very common thing for brs devs to do, so just
     * do this manually for now.
     */
    protected validateCreateObjectCall(file: BrsFile, call: CallExpression) {

        //skip non CreateObject function calls
        if (!isVariableExpression(call.callee)) {
            return;
        }
        const callName = call.callee.tokens.name?.text?.toLowerCase();
        if (callName !== 'createobject' || !isLiteralExpression(call?.args[0])) {
            return;
        }
        const firstParamToken = (call?.args[0] as LiteralExpression)?.tokens?.value;
        const firstParamStringValue = firstParamToken?.text?.replace(/"/g, '');
        if (!firstParamStringValue) {
            return;
        }
        const firstParamStringValueLower = firstParamStringValue.toLowerCase();

        //if this is a `createObject('roSGNode'` call, only support known sg node types
        if (firstParamStringValueLower === 'rosgnode' && isLiteralExpression(call?.args[1])) {
            const componentName: Token = call?.args[1]?.tokens.value;
            this.checkComponentName(componentName);
            if (call?.args.length !== 2) {
                // roSgNode should only ever have 2 args in `createObject`
                this.addDiagnostic({
                    ...DiagnosticMessages.mismatchCreateObjectArgumentCount(firstParamStringValue, [2], call?.args.length),
                    location: call
                });
            }
        } else if (!platformComponentNames.has(firstParamStringValueLower)) {
            this.addDiagnostic({
                ...DiagnosticMessages.unknownBrightScriptComponent(firstParamStringValue),
                location: firstParamToken
            });
        } else {
            // This is valid brightscript component
            // Test for invalid arg counts
            const brightScriptComponent: BRSComponentData = components[firstParamStringValueLower];
            // Valid arg counts for createObject are 1+ number of args for constructor
            let validArgCounts = brightScriptComponent?.constructors.map(cnstr => cnstr.params.length + 1);
            if (validArgCounts.length === 0) {
                // no constructors for this component, so createObject only takes 1 arg
                validArgCounts = [1];
            }
            if (!validArgCounts.includes(call?.args.length)) {
                // Incorrect number of arguments included in `createObject()`
                this.addDiagnostic({
                    ...DiagnosticMessages.mismatchCreateObjectArgumentCount(firstParamStringValue, validArgCounts, call?.args.length),
                    location: call
                });
            }

            // Test for deprecation
            if (brightScriptComponent?.isDeprecated) {
                this.addDiagnostic({
                    ...DiagnosticMessages.itemIsDeprecated(firstParamStringValue, brightScriptComponent.deprecatedDescription),
                    location: call
                });
            }
        }

    }

    private checkComponentName(componentName: Token) {
        //don't validate any components with a colon in their name (probably component libraries, but regular components can have them too).
        if (!componentName || componentName?.text?.includes(':')) {
            return;
        }
        //add diagnostic for unknown components
        const unquotedComponentName = componentName?.text?.replace(/"/g, '');
        if (unquotedComponentName && !platformNodeNames.has(unquotedComponentName.toLowerCase()) && !this.event.program.getComponent(unquotedComponentName)) {
            this.addDiagnostic({
                ...DiagnosticMessages.unknownRoSGNode(unquotedComponentName),
                location: componentName
            });
        }
    }

    /**
     * Validate every method call to `component.callfunc()`, `component.createChild()`, etc.
     */
    protected validateComponentMethods(file: BrsFile, call: CallExpression) {
        const lowerMethodNamesChecked = ['callfunc', 'createchild'];
        if (!isDottedGetExpression(call.callee)) {
            return;
        }

        const callName = call.callee.tokens?.name?.text?.toLowerCase();
        if (!callName || !lowerMethodNamesChecked.includes(callName) || !isLiteralExpression(call?.args[0])) {
            return;
        }

        const callerType = call.callee.obj?.getType({ flags: SymbolTypeFlag.runtime });
        if (!isCallFuncableTypeLike(callerType)) {
            return;
        }
        const firstArgToken = call?.args[0]?.tokens.value;
        if (callName === 'createchild') {
            this.checkComponentName(firstArgToken);
        } else if (callName === 'callfunc' && (!util.isGenericNodeType(callerType, true) || this.event.program.options.strictCallFunc)) {
            const funcType = util.getCallFuncType(call, firstArgToken, { flags: SymbolTypeFlag.runtime, ignoreCall: true });
            if (!funcType?.isResolvable()) {
                const functionName = firstArgToken.text.replace(/"/g, '');
                const functionFullname = `${callerType.toString()}@.${functionName}`;
                this.addMultiScopeDiagnostic({
                    ...DiagnosticMessages.cannotFindCallFuncFunction(functionName, functionFullname, callerType.toString()),
                    location: firstArgToken
                });
            } else {
                this.validateFunctionCall(file, call, funcType, firstArgToken, call.args, 1);
            }
        }
    }


    private validateCallExpression(file: BrsFile, expression: CallExpression) {
        const getTypeOptions = { flags: SymbolTypeFlag.runtime, data: createExtraSymbolData() };
        let funcType = this.getNodeTypeWrapper(file, expression?.callee, getTypeOptions);
        if (funcType?.isResolvable() && isClassType(funcType)) {
            // We're calling a class - get the constructor
            funcType = funcType.getMemberType('new', getTypeOptions);
        }
        const callErrorLocatable = expression?.callee;
        return this.validateFunctionCall(file, expression.callee, funcType, callErrorLocatable, expression.args);

    }

    private validateCallFuncExpression(file: BrsFile, expression: CallfuncExpression) {
        const callerType = expression.callee?.getType({ flags: SymbolTypeFlag.runtime });
        if (isDynamicType(callerType)) {
            return;
        }
        const methodToken = expression.tokens.methodName;
        const methodName = methodToken?.text ?? '';
        if (!methodName) {
            return;
        }
        const functionFullname = `${callerType.toString()}@.${methodName}`;
        const callErrorLocatable = expression;
        if ((util.isGenericNodeType(callerType, true) && !this.event.program.options.strictCallFunc) || isObjectType(callerType) || isDynamicType(callerType)) {
            // ignore "general" node
            return;
        }

        const funcType = util.getCallFuncType(expression, methodToken, { flags: SymbolTypeFlag.runtime, ignoreCall: true });
        if (!funcType?.isResolvable()) {
            this.addMultiScopeDiagnostic({
                ...DiagnosticMessages.cannotFindCallFuncFunction(methodName, functionFullname, callerType.toString()),
                location: callErrorLocatable
            });
        }

        return this.validateFunctionCall(file, expression, funcType, callErrorLocatable, expression.args);
    }

    /**
     * Detect calls to functions with the incorrect number of parameters, or wrong types of arguments
     */
    private validateFunctionCall(file: BrsFile, callee: Expression, funcType: BscType, callErrorLocatable: Locatable, args: Expression[], argOffset = 0) {
        while (isTypeStatementType(funcType)) {
            funcType = funcType.wrappedType;
        }
        let _funcName: string;
        // Only get the function name if we need it for a diagnostic, since it can be expensive to calculate for complex expressions
        function getFuncName() {
            if (_funcName) {
                return _funcName;
            }
            _funcName = util.getAllDottedGetPartsAsString(callee, ParseMode.BrighterScript, isCallfuncExpression(callee) ? '@.' : '.');
            return _funcName;
        }
        if (!funcType?.isResolvable() || !isCallableType(funcType) || isCompoundType(funcType)) {
            if (isUnionType(funcType)) {
                if (!util.isUnionOfFunctions(funcType) && !isCallfuncExpression(callee)) {
                    // union of func and non func. not callable
                    this.addMultiScopeDiagnostic({
                        ...DiagnosticMessages.notCallable(getFuncName()),
                        location: callErrorLocatable
                    });
                    return;
                }
                const callablesInUnion = funcType.types.filter(isCallableType);
                const funcsInUnion = callablesInUnion.filter(isTypedFunctionType);
                if (funcsInUnion.length < callablesInUnion.length) {
                    // potentially a non-typed func in union
                    // cannot validate
                    return;
                }
                // check all funcs to see if they work
                for (let i = 1; i < funcsInUnion.length; i++) {
                    const compatibilityData: TypeCompatibilityData = {};
                    if (!funcsInUnion[0].isTypeCompatible(funcsInUnion[i], compatibilityData)) {
                        if (!compatibilityData.returnTypeMismatch) {
                            // param differences!
                            this.addMultiScopeDiagnostic({
                                ...DiagnosticMessages.incompatibleSymbolDefinition(
                                    getFuncName(),
                                    { isUnion: true, data: compatibilityData }),
                                location: callErrorLocatable
                            });
                            return;
                        }
                    }
                }
                // The only thing different was return type
                funcType = util.getFunctionTypeFromUnion(funcType);

            }
            if (funcType && !isCallableType(funcType) && !isReferenceType(funcType)) {
                const globalFuncWithVarName = globalCallableMap.get(getFuncName().toLowerCase());
                if (globalFuncWithVarName) {
                    funcType = globalFuncWithVarName.type;
                } else {
                    this.addMultiScopeDiagnostic({
                        ...DiagnosticMessages.notCallable(getFuncName()),
                        location: callErrorLocatable
                    });
                    return;
                }
            }
        }

        if (!isTypedFunctionType(funcType)) {
            // non typed function. nothing to check
            return;
        }

        //get min/max parameter count for callable
        let minParams = 0;
        let maxParams = 0;
        for (let param of funcType.params) {
            maxParams++;
            //optional parameters must come last, so we can assume that minParams won't increase once we hit
            //the first isOptional
            if (param.isOptional !== true) {
                minParams++;
            }
        }
        if (funcType.isVariadic) {
            // function accepts variable number of arguments
            maxParams = CallExpression.MaximumArguments;
        }
        const argsForCall = argOffset < 1 ? args : args.slice(argOffset);

        let expCallArgCount = argsForCall.length;
        if (expCallArgCount > maxParams || expCallArgCount < minParams) {
            let minMaxParamsText = minParams === maxParams ? maxParams + argOffset : `${minParams + argOffset}-${maxParams + argOffset}`;
            this.addMultiScopeDiagnostic({
                ...DiagnosticMessages.mismatchArgumentCount(minMaxParamsText, expCallArgCount + argOffset),
                location: callErrorLocatable
            });
        }
        let paramIndex = 0;
        for (let arg of argsForCall) {
            const paramType = funcType.params[paramIndex]?.type;
            if (!paramType) {
                // unable to find a paramType -- maybe there are more args than params
                break;
            }
            const data = createExtraSymbolData();
            let argType = this.getNodeTypeWrapper(file, arg, { flags: SymbolTypeFlag.runtime, data: data });
            if (isCallableType(paramType) && isClassType(argType) && isClassStatement(data.definingNode)) {
                argType = data.definingNode.getConstructorType();
            }

            const compatibilityData: TypeCompatibilityData = {};
            const isAllowedArgConversion = this.checkAllowedArgConversions(paramType, argType);
            if (!isAllowedArgConversion && !paramType?.isTypeCompatible(argType, compatibilityData)) {
                this.addMultiScopeDiagnostic({
                    ...DiagnosticMessages.argumentTypeMismatch(argType?.toString() ?? 'unknown', paramType?.toString() ?? 'unknown', compatibilityData),
                    location: arg
                });
            }
            paramIndex++;
        }
    }

    private checkAllowedArgConversions(paramType: BscType, argType: BscType): boolean {
        if (isNumberTypeLike(argType) && isBooleanTypeLike(paramType)) {
            return true;
        }
        return false;
    }


    /**
     * Detect return statements with incompatible types vs. declared return type
     */
    private validateReturnStatement(file: BrsFile, returnStmt: ReturnStatement) {
        const data: ExtraSymbolData = {};
        const getTypeOptions = { flags: SymbolTypeFlag.runtime, data: data };
        let funcType = returnStmt.findAncestor(isFunctionExpression)?.getType({ flags: SymbolTypeFlag.typetime });
        if (isTypedFunctionType(funcType)) {
            let actualReturnType = returnStmt?.value
                ? this.getNodeTypeWrapper(file, returnStmt?.value, getTypeOptions)
                : VoidType.instance;
            if (!actualReturnType) {
                // the type of the returned value could not be determined. A separate diagnostic
                // (ie. `cannot-find-name`) will have already been raised for that expression
                return;
            }
            const compatibilityData: TypeCompatibilityData = {};

            // `return` statement by itself in non-built-in function will actually result in `invalid`
            const valueReturnType = isVoidType(actualReturnType) ? InvalidType.instance : actualReturnType;

            if (funcType.returnType.isResolvable()) {
                if (!returnStmt?.value && isVoidType(funcType.returnType)) {
                    // allow empty return when function is return `as void`
                    // eslint-disable-next-line no-useless-return
                    return;
                } else if (!funcType.returnType.isTypeCompatible(valueReturnType, compatibilityData)) {
                    this.addMultiScopeDiagnostic({
                        ...DiagnosticMessages.returnTypeMismatch(actualReturnType.toString(), funcType.returnType.toString(), compatibilityData),
                        location: util.firstLocatable(returnStmt.value, returnStmt)
                    });
                }
            }
        }
    }

    /**
     * Detect assigned type different from expected member type
     */
    private validateDottedSetStatement(file: BrsFile, dottedSetStmt: DottedSetStatement) {
        const typeChainExpectedLHS = [] as TypeChainEntry[];
        const getTypeOpts = { flags: SymbolTypeFlag.runtime };

        const expectedLHSType = this.getNodeTypeWrapper(file, dottedSetStmt, { ...getTypeOpts, data: createExtraSymbolData(), typeChain: typeChainExpectedLHS });
        const actualRHSType = this.getNodeTypeWrapper(file, dottedSetStmt?.value, getTypeOpts);
        const compatibilityData: TypeCompatibilityData = {};
        // check if anything in typeChain is an AA - if so, just allow it
        if (typeChainExpectedLHS.find(typeChainItem => isAssociativeArrayType(typeChainItem.type))) {
            // something in the chain is an AA
            // treat members as dynamic - they could have been set without the type system's knowledge
            return;
        }
        if (!expectedLHSType || !expectedLHSType?.isResolvable()) {
            if (this.isRootDeclaredWithUnresolvedType(typeChainExpectedLHS)) {
                return;
            }
            const typeChainScan = util.processTypeChain(typeChainExpectedLHS);
            this.addMultiScopeDiagnostic({
                ...DiagnosticMessages.cannotFindName(typeChainScan.itemName, typeChainScan.fullNameOfItem, typeChainScan.itemParentTypeName, this.getParentTypeDescriptor(typeChainScan)),
                location: typeChainScan?.locatable
            });
            return;
        }

        let accessibilityIsOk = this.checkMemberAccessibility(file, dottedSetStmt, typeChainExpectedLHS);

        //Most Component fields can be set with strings
        //TODO: be more precise about which fields can actually accept strings
        //TODO: if RHS is a string literal, we can do more validation to make sure it's the correct type
        if (isComponentType(dottedSetStmt.obj?.getType({ flags: SymbolTypeFlag.runtime }))) {
            if (isStringTypeLike(actualRHSType)) {
                return;
            }
        }

        if (accessibilityIsOk && !expectedLHSType?.isTypeCompatible(actualRHSType, compatibilityData)) {
            this.addMultiScopeDiagnostic({
                ...DiagnosticMessages.assignmentTypeMismatch(actualRHSType?.toString() ?? 'unknown', expectedLHSType?.toString() ?? 'unknown', compatibilityData),
                location: dottedSetStmt
            });
        }
    }

    /**
     * Detect assignments to a member of an associative array that was read from a node field (i.e. `m.top.metadata.a = 1`).
     * Reading an AA field from a node returns a copy, so the assignment is discarded at runtime.
     * This applies anywhere in the chain (i.e. `m.config.someNode.metadata.title.text = "x"`)
     */
    private validateNodeFieldAssociativeArrayMemberAssignment(file: BrsFile, setStmt: DottedSetStatement | IndexedSetStatement) {
        const getTypeOpts = { flags: SymbolTypeFlag.runtime };
        let expr = setStmt.obj;
        while (isDottedGetExpression(expr) || isIndexedGetExpression(expr)) {
            if (isDottedGetExpression(expr) &&
                //checks the type the field is stored as, so custom field types (i.e. interfaces) are included
                this.getNodeTypeWrapper(file, expr, getTypeOpts).toSceneGraphTypeString() === 'assocarray' &&
                isComponentType(this.getNodeTypeWrapper(file, expr.obj, getTypeOpts))
            ) {
                this.addMultiScopeDiagnostic({
                    ...DiagnosticMessages.nodeFieldAssociativeArrayMemberAssignmentHasNoEffect(expr.tokens.name.text),
                    location: setStmt.location
                });
                return;
            }
            expr = expr.obj;
        }
    }

    /**
     * Detect when declared type does not match rhs type
     */
    private validateAssignmentStatement(file: BrsFile, assignStmt: AssignmentStatement) {
        if (!assignStmt?.typeExpression) {
            // nothing to check
            return;
        }

        const typeChainExpectedLHS = [];
        const getTypeOpts = { flags: SymbolTypeFlag.runtime };
        const expectedLHSType = this.getNodeTypeWrapper(file, assignStmt.typeExpression, { ...getTypeOpts, data: createExtraSymbolData(), typeChain: typeChainExpectedLHS });
        const actualRHSType = this.getNodeTypeWrapper(file, assignStmt.value, getTypeOpts);
        const compatibilityData: TypeCompatibilityData = {};
        if (!expectedLHSType || !expectedLHSType.isResolvable()) {
            // LHS is not resolvable... handled elsewhere
        } else if (!expectedLHSType?.isTypeCompatible(actualRHSType, compatibilityData)) {
            this.addMultiScopeDiagnostic({
                ...DiagnosticMessages.assignmentTypeMismatch(actualRHSType.toString(), expectedLHSType.toString(), compatibilityData),
                location: assignStmt
            });
        }
    }

    /**
     * Detect invalid use of a binary operator
     */
    private validateBinaryExpression(file: BrsFile, binaryExpr: BinaryExpression | AugmentedAssignmentStatement) {
        const getTypeOpts = { flags: SymbolTypeFlag.runtime };

        if (util.isInTypeExpression(binaryExpr)) {
            return;
        }

        let leftType = isBinaryExpression(binaryExpr)
            ? this.getNodeTypeWrapper(file, binaryExpr.left, getTypeOpts)
            : this.getNodeTypeWrapper(file, binaryExpr.item, getTypeOpts);
        let rightType = isBinaryExpression(binaryExpr)
            ? this.getNodeTypeWrapper(file, binaryExpr.right, getTypeOpts)
            : this.getNodeTypeWrapper(file, binaryExpr.value, getTypeOpts);

        if (!leftType || !rightType || !leftType.isResolvable() || !rightType.isResolvable()) {
            // Can not find the type. error handled elsewhere
            return;
        }

        let leftTypeToTest = leftType;
        let rightTypeToTest = rightType;

        if (isEnumMemberType(leftType) || isEnumType(leftType)) {
            leftTypeToTest = leftType.underlyingType;
        }
        if (isEnumMemberType(rightType) || isEnumType(rightType)) {
            rightTypeToTest = rightType.underlyingType;
        }

        if (isUnionType(leftTypeToTest) || isUnionType(rightTypeToTest)) {
            // validate every combination of the union's inner types - if any combination is invalid,
            // then it's possible for this operation to fail at runtime, so flag it
            const leftTypesToTest = isUnionType(leftTypeToTest) ? getAllTypesFromCompoundType(leftTypeToTest) : [leftTypeToTest];
            const rightTypesToTest = isUnionType(rightTypeToTest) ? getAllTypesFromCompoundType(rightTypeToTest) : [rightTypeToTest];

            for (let leftInnerType of leftTypesToTest) {
                if (isEnumMemberType(leftInnerType) || isEnumType(leftInnerType)) {
                    leftInnerType = leftInnerType.underlyingType;
                }
                for (let rightInnerType of rightTypesToTest) {
                    if (isEnumMemberType(rightInnerType) || isEnumType(rightInnerType)) {
                        rightInnerType = rightInnerType.underlyingType;
                    }
                    if (!util.binaryOperatorResultType(leftInnerType, binaryExpr.tokens.operator, rightInnerType)) {
                        this.addMultiScopeDiagnostic({
                            ...DiagnosticMessages.operatorTypeMismatch(binaryExpr.tokens.operator.text, leftType.toString(), rightType.toString()),
                            location: binaryExpr
                        });
                        return;
                    }
                }
            }
            return;
        }
        const opResult = util.binaryOperatorResultType(leftTypeToTest, binaryExpr.tokens.operator, rightTypeToTest);

        if (!opResult) {
            // if the result was dynamic or void, that means there wasn't a valid operation
            this.addMultiScopeDiagnostic({
                ...DiagnosticMessages.operatorTypeMismatch(binaryExpr.tokens.operator.text, leftType.toString(), rightType.toString()),
                location: binaryExpr
            });
        }
    }

    /**
     * Detect invalid use of a Unary operator
     */
    /**
     * Flag a spread whose value is known to be something `.append()` cannot take: an array literal needs an
     * array-like value and an AA literal needs an AA-like value. Unknown, unresolvable, `dynamic` and `object`
     * values are left alone.
     */
    private validateSpreadExpression(file: BrsFile, spreadExpr: SpreadExpression) {
        const literal = spreadExpr.parent;
        const isArray = isArrayLiteralExpression(literal);
        if (!isArray && !isAALiteralExpression(literal)) {
            return;
        }
        if (!util.getSpreadLiteralOwnerStatement(literal)) {
            //the spread is in an unsupported position, which is already reported; don't stack a type error on it
            return;
        }
        const valueType = this.getNodeTypeWrapper(file, spreadExpr.expression, { flags: SymbolTypeFlag.runtime });
        if (!valueType?.isResolvable()) {
            return;
        }
        const isAllowed = isArray ? this.canSpreadIntoArray(valueType) : this.canSpreadIntoAA(valueType);
        if (!isAllowed) {
            this.addMultiScopeDiagnostic({
                ...DiagnosticMessages.spreadValueTypeMismatch(valueType.toString(), isArray ? 'array' : 'associative array'),
                location: spreadExpr
            });
        }
    }

    private canSpreadIntoArray(type: BscType): boolean {
        return this.isSpreadTypeAllowed(type, t => isArrayTypeLike(t) || isBuiltInType(t, 'roList'));
    }

    private canSpreadIntoAA(type: BscType): boolean {
        return this.isSpreadTypeAllowed(type, t => {
            //user-defined interfaces and classes are AAs at runtime; built-in interfaces (roSGNode, roArray, ...) are not
            return isAssociativeArrayTypeLike(t) || (isInterfaceType(t) && !t.isBuiltIn) || isClassType(t);
        });
    }

    private isSpreadTypeAllowed(type: BscType, isAllowedConcreteType: (t: BscType) => boolean): boolean {
        while (isTypeStatementType(type)) {
            type = type.wrappedType;
        }
        if (!type || !type.isResolvable() || isDynamicType(type) || isObjectType(type)) {
            return true;
        }
        if (isCallableType(type)) {
            //an AA member that shares a name with a built-in method (`m.items`, `m.count`) resolves to that method's
            //type even though it is almost certainly a field, so a function type is not evidence of a bad spread
            return true;
        }
        if (isUnionType(type)) {
            //a union is fine as long as it could hold an allowed value
            return type.types.some(t => this.isSpreadTypeAllowed(t, isAllowedConcreteType));
        }
        return isAllowedConcreteType(type);
    }

    private validateUnaryExpression(file: BrsFile, unaryExpr: UnaryExpression) {
        const getTypeOpts = { flags: SymbolTypeFlag.runtime };

        let rightType = this.getNodeTypeWrapper(file, unaryExpr.right, getTypeOpts);

        if (!rightType.isResolvable()) {
            // Can not find the type. error handled elsewhere
            return;
        }
        let rightTypeToTest = rightType;
        if (isEnumMemberType(rightType)) {
            rightTypeToTest = rightType.underlyingType;
        }

        if (isUnionType(rightTypeToTest)) {
            // TODO: it is possible to validate based on innerTypes, but more complicated
            // Because you need to verify each combination of types

        } else if (isDynamicType(rightTypeToTest) || isObjectType(rightTypeToTest)) {
            // operand is basically "any" type... ignore;

        } else if (isPrimitiveType(rightType)) {
            const opResult = util.unaryOperatorResultType(unaryExpr.tokens.operator, rightTypeToTest);
            if (!opResult) {
                this.addMultiScopeDiagnostic({
                    ...DiagnosticMessages.operatorTypeMismatch(unaryExpr.tokens.operator.text, rightType.toString()),
                    location: unaryExpr
                });
            }
        } else {
            // rhs is not a primitive, so no binary operator is allowed
            this.addMultiScopeDiagnostic({
                ...DiagnosticMessages.operatorTypeMismatch(unaryExpr.tokens.operator.text, rightType.toString()),
                location: unaryExpr
            });
        }
    }

    private validateIncrementStatement(file: BrsFile, incStmt: IncrementStatement) {
        const getTypeOpts = { flags: SymbolTypeFlag.runtime };

        let rightType = this.getNodeTypeWrapper(file, incStmt.value, getTypeOpts);

        if (!rightType.isResolvable()) {
            // Can not find the type. error handled elsewhere
            return;
        }

        if (isUnionType(rightType)) {
            // TODO: it is possible to validate based on innerTypes, but more complicated
            // because you need to verify each combination of types
        } else if (isDynamicType(rightType) || isObjectType(rightType)) {
            // operand is basically "any" type... ignore
        } else if (isNumberTypeLike(rightType)) {
            // operand is a number.. this is ok
        } else {
            // rhs is not a number, so no increment operator is not allowed
            this.addMultiScopeDiagnostic({
                ...DiagnosticMessages.operatorTypeMismatch(incStmt.tokens.operator.text, rightType.toString()),
                location: incStmt
            });
        }
    }


    validateVariableAndDottedGetExpressions(file: BrsFile, expression: VariableExpression | DottedGetExpression) {
        if (isDottedGetExpression(expression.parent)) {
            // We validate dottedGetExpressions at the top-most level
            return;
        }
        if (isTypecastStatement(expression.parent?.parent) && util.isMTopExpression(expression)) {
            // `typecast m.top as <type>` declares the type of `m.top`, so there's nothing to look up
            return;
        }
        if (isVariableExpression(expression)) {
            if (isAssignmentStatement(expression.parent) && expression.parent.tokens.name === expression.tokens.name) {
                // Don't validate LHS of assignments
                return;
            } else if (isNamespaceStatement(expression.parent)) {
                return;
            }
        }

        let symbolType = SymbolTypeFlag.runtime;
        let oppositeSymbolType = SymbolTypeFlag.typetime;
        const isUsedAsType = util.isInTypeExpression(expression);
        if (isUsedAsType) {
            // This is used in a TypeExpression - only look up types from SymbolTable
            symbolType = SymbolTypeFlag.typetime;
            oppositeSymbolType = SymbolTypeFlag.runtime;

            //roku built-in type names (rosgnode*, ifArray, etc.) aren't tracked in any
            //symbol table; skip cannot-find-name validation when used as a type.
            if (isVariableExpression(expression) && util.isBuiltInType(expression.tokens.name.text)) {
                return;
            }
        }

        // Do a complete type check on all DottedGet and Variable expressions
        // this will create a diagnostic if an invalid member is accessed
        const typeChain: TypeChainEntry[] = [];
        const typeData = createExtraSymbolData();
        let exprType = this.getNodeTypeWrapper(file, expression, {
            flags: symbolType,
            typeChain: typeChain,
            data: typeData
        });

        const hasValidDeclaration = this.hasValidDeclaration(expression, exprType, typeData?.definingNode);

        //include a hint diagnostic if this type is marked as deprecated
        if (typeData.flags & SymbolTypeFlag.deprecated) { // eslint-disable-line no-bitwise
            this.addMultiScopeDiagnostic({
                ...DiagnosticMessages.itemIsDeprecated(),
                location: expression.tokens.name,
                tags: [DiagnosticTag.Deprecated]
            });
        }

        if (!this.isTypeKnown(exprType) && !hasValidDeclaration && !this.isRootDeclaredWithUnresolvedType(typeChain)) {
            if (this.getNodeTypeWrapper(file, expression, { flags: oppositeSymbolType, isExistenceTest: true })?.isResolvable()) {
                const oppoSiteTypeChain: TypeChainEntry[] = [];
                const invalidlyUsedResolvedType = this.getNodeTypeWrapper(file, expression, { flags: oppositeSymbolType, typeChain: oppoSiteTypeChain, isExistenceTest: true });
                const typeChainScan = util.processTypeChain(oppoSiteTypeChain);
                if (isUsedAsType) {
                    this.addMultiScopeDiagnostic({
                        ...DiagnosticMessages.itemCannotBeUsedAsType(typeChainScan.fullChainName),
                        location: expression
                    });
                } else if (invalidlyUsedResolvedType && !isReferenceType(invalidlyUsedResolvedType)) {
                    if (!isAliasStatement(expression.parent)) {
                        // alias rhs CAN be a type!
                        this.addMultiScopeDiagnostic({
                            ...DiagnosticMessages.itemCannotBeUsedAsVariable(invalidlyUsedResolvedType.toString()),
                            location: expression
                        });
                    }
                } else {
                    const typeChainScan = util.processTypeChain(typeChain);
                    //if this is a function call, provide a different diagnostic code
                    if (isCallExpression(typeChainScan.astNode.parent) && typeChainScan.astNode.parent.callee === expression) {
                        this.addMultiScopeDiagnostic({
                            ...DiagnosticMessages.cannotFindFunction(typeChainScan.itemName, typeChainScan.fullNameOfItem, typeChainScan.itemParentTypeName, this.getParentTypeDescriptor(typeChainScan)),
                            location: typeChainScan?.locatable
                        });
                    } else {
                        this.addMultiScopeDiagnostic({
                            ...DiagnosticMessages.cannotFindName(typeChainScan.itemName, typeChainScan.fullNameOfItem, typeChainScan.itemParentTypeName, this.getParentTypeDescriptor(typeChainScan)),
                            location: typeChainScan?.locatable
                        });
                    }
                }

            } else if (!(typeData?.isFromDocComment)) {
                // only show "cannot find... " errors if the type is not defined from a doc comment
                const typeChainScan = util.processTypeChain(typeChain);
                const circularReferenceInfo = this.getCircularReference(exprType);
                if (isCallExpression(typeChainScan.astNode.parent) && typeChainScan.astNode.parent.callee === expression) {
                    this.addMultiScopeDiagnostic({
                        ...DiagnosticMessages.cannotFindFunction(typeChainScan.itemName, typeChainScan.fullNameOfItem, typeChainScan.itemParentTypeName, this.getParentTypeDescriptor(typeChainScan)),
                        location: typeChainScan?.locatable
                    });
                } else if (circularReferenceInfo?.isCircularReference) {
                    let diagnosticDetail = util.getCircularReferenceDiagnosticDetail(circularReferenceInfo, typeChainScan.fullNameOfItem);
                    this.addMultiScopeDiagnostic({
                        ...DiagnosticMessages.circularReferenceDetected(diagnosticDetail),
                        location: typeChainScan?.locatable
                    });
                } else {
                    this.addMultiScopeDiagnostic({
                        ...DiagnosticMessages.cannotFindName(typeChainScan.itemName, typeChainScan.fullNameOfItem, typeChainScan.itemParentTypeName, this.getParentTypeDescriptor(typeChainScan)),
                        location: typeChainScan?.locatable
                    });
                }

            }
        }
        if (isUsedAsType) {
            return;
        }

        const containingNamespace = expression.findAncestor<NamespaceStatement>(isNamespaceStatement);
        const containingNamespaceName = containingNamespace?.getName(ParseMode.BrighterScript);

        if (!(isCallExpression(expression.parent) && isNewExpression(expression.parent?.parent))) {
            const classUsedAsVarEntry = this.checkTypeChainForClassUsedAsVar(typeChain, containingNamespaceName);
            const isClassInNamespace = containingNamespace?.getSymbolTable().hasSymbol(typeChain[0].name, SymbolTypeFlag.runtime);
            if (classUsedAsVarEntry && !isClassInNamespace) {

                this.addMultiScopeDiagnostic({
                    ...DiagnosticMessages.itemCannotBeUsedAsVariable(classUsedAsVarEntry.toString()),
                    location: expression
                });
                return;
            }
        }

        const lastTypeInfo = typeChain[typeChain.length - 1];
        const parentTypeInfo = typeChain[typeChain.length - 2];

        this.checkMemberAccessibility(file, expression, typeChain);

        if (isNamespaceType(exprType) && !isAliasStatement(expression.parent)) {
            this.addMultiScopeDiagnostic({
                ...DiagnosticMessages.itemCannotBeUsedAsVariable('namespace'),
                location: expression
            });
        } else if (isEnumType(exprType) && !isAliasStatement(expression.parent)) {
            const enumStatement = this.event.scope.getEnum(util.getAllDottedGetPartsAsString(expression));
            if (enumStatement) {
                // there's an enum with this name
                this.addMultiScopeDiagnostic({
                    ...DiagnosticMessages.itemCannotBeUsedAsVariable('enum'),
                    location: expression
                });
            }
        } else if (isDynamicType(exprType) && isEnumType(parentTypeInfo?.type) && isDottedGetExpression(expression)) {
            const enumFileLink = this.event.scope.getEnumFileLink(util.getAllDottedGetPartsAsString(expression.obj));
            if (enumFileLink) {
                const typeChainScanForItem = util.processTypeChain(typeChain);
                const typeChainScanForParent = util.processTypeChain(typeChain.slice(0, -1));
                this.addMultiScopeDiagnostic({
                    ...DiagnosticMessages.cannotFindName(lastTypeInfo?.name, typeChainScanForItem.fullChainName, typeChainScanForParent.fullNameOfItem, 'enum'),
                    location: lastTypeInfo?.locatable,
                    relatedInformation: [{
                        message: 'Enum declared here',
                        location: enumFileLink?.item?.tokens.name
                    }]
                });
            }
        }
    }

    private checkTypeChainForClassUsedAsVar(typeChain: TypeChainEntry[], containingNamespaceName: string) {
        const ignoreKinds = [AstNodeKind.TypecastExpression, AstNodeKind.NewExpression];
        let lowerNameSoFar = '';
        let classUsedAsVar: ClassType | undefined;
        let isFirst = true;
        for (let i = 0; i < typeChain.length - 1; i++) { // do not look at final entry - we CAN use the constructor as a variable
            const tce = typeChain[i];
            lowerNameSoFar += `${lowerNameSoFar ? '.' : ''}${tce.name.toLowerCase()}`;
            if (!isNamespaceType(tce.type)) {
                if (isFirst && containingNamespaceName) {
                    lowerNameSoFar = `${containingNamespaceName.toLowerCase()}.${lowerNameSoFar}`;
                }
                if (!tce.astNode || ignoreKinds.includes(tce.astNode.kind)) {
                    break;
                } else if (isClassType(tce.type) && lowerNameSoFar.toLowerCase() === tce.type.name.toLowerCase()) {
                    classUsedAsVar = tce.type;
                }
                break;
            }
            isFirst = false;
        }

        return classUsedAsVar;
    }

    /**
     * Adds diagnostics for accibility mismatches
     *
     * @param file file
     * @param expression containing expression
     * @param typeChain type chain to check
     * @returns true if member accesiibility is okay
     */
    private checkMemberAccessibility(file: BscFile, expression: Expression, typeChain: TypeChainEntry[]) {
        for (let i = 0; i < typeChain.length - 1; i++) {
            const parentChainItem = typeChain[i];
            const childChainItem = typeChain[i + 1];
            if (isClassType(parentChainItem.type)) {
                const containingClassStmt = expression.findAncestor<ClassStatement>(isClassStatement);
                const classStmtThatDefinesChildMember = childChainItem.data?.definingNode?.findAncestor<ClassStatement>(isClassStatement);
                if (classStmtThatDefinesChildMember) {
                    const definingClassName = classStmtThatDefinesChildMember.getName(ParseMode.BrighterScript);
                    const inMatchingClassStmt = containingClassStmt?.getName(ParseMode.BrighterScript).toLowerCase() === parentChainItem.type.name.toLowerCase();
                    // eslint-disable-next-line no-bitwise
                    if (childChainItem.data.flags & SymbolTypeFlag.private) {
                        if (!inMatchingClassStmt || childChainItem.data.memberOfAncestor) {
                            this.addMultiScopeDiagnostic({
                                ...DiagnosticMessages.memberAccessibilityMismatch(childChainItem.name, childChainItem.data.flags, definingClassName),
                                location: expression
                            });
                            // there's an error... don't worry about the rest of the chain
                            return false;
                        }
                    }

                    // eslint-disable-next-line no-bitwise
                    if (childChainItem.data.flags & SymbolTypeFlag.protected) {
                        const containingClassName = containingClassStmt?.getName(ParseMode.BrighterScript);
                        const containingNamespaceName = expression.findAncestor<NamespaceStatement>(isNamespaceStatement)?.getName(ParseMode.BrighterScript);
                        const ancestorClasses = this.event.scope.getClassHierarchy(containingClassName, containingNamespaceName).map(link => link.item);
                        const isSubClassOfDefiningClass = ancestorClasses.includes(classStmtThatDefinesChildMember);

                        if (!isSubClassOfDefiningClass) {
                            this.addMultiScopeDiagnostic({
                                ...DiagnosticMessages.memberAccessibilityMismatch(childChainItem.name, childChainItem.data.flags, definingClassName),
                                location: expression
                            });
                            // there's an error... don't worry about the rest of the chain
                            return false;
                        }
                    }
                }

            }
        }
        return true;
    }

    /**
     * Find all "new" statements in the program,
     * and make sure we can find a class with that name
     */
    private validateNewExpression(file: BrsFile, newExpression: NewExpression) {
        const newExprType = this.getNodeTypeWrapper(file, newExpression, { flags: SymbolTypeFlag.typetime });
        if (isClassType(newExprType)) {
            return;
        }

        let potentialClassName = newExpression.className.getName(ParseMode.BrighterScript);
        const namespaceName = newExpression.findAncestor<NamespaceStatement>(isNamespaceStatement)?.getName(ParseMode.BrighterScript);
        let newableClass = this.event.scope.getClass(potentialClassName, namespaceName);

        if (!newableClass) {
            //try and find functions with this name.
            let fullName = util.getFullyQualifiedClassName(potentialClassName, namespaceName);

            this.addMultiScopeDiagnostic({
                ...DiagnosticMessages.expressionIsNotConstructable(fullName),
                location: newExpression.className
            });

        }
    }

    private validateFunctionExpressionForReturn(func: FunctionExpression) {
        const returnType = func?.returnTypeExpression?.getType({ flags: SymbolTypeFlag.typetime });

        if (!returnType || !returnType.isResolvable() || isVoidType(returnType) || isDynamicType(returnType)) {
            return;
        }
        const returns = func.body?.findChild<ReturnStatement>(isReturnStatement, { walkMode: WalkMode.visitAll });
        if (!returns && isStringTypeLike(returnType)) {
            this.addMultiScopeDiagnostic({
                ...DiagnosticMessages.returnTypeCoercionMismatch(returnType.toString()),
                location: func
            });
        }
    }

    /**
     * Create diagnostics for any duplicate function declarations
     */
    private flagDuplicateFunctionDeclarations() {
        this.event.program.diagnostics.clearByFilter({ scope: this.event.scope, tag: ScopeValidatorDiagnosticTag.DuplicateFunctionDeclaration });

        //for each list of callables with the same name
        for (let [lowerName, callableContainers] of this.event.scope.getCallableContainerMap()) {

            let globalCallables = [] as CallableContainer[];
            let nonGlobalCallables = [] as CallableContainer[];
            let ownCallables = [] as CallableContainer[];
            let ancestorNonGlobalCallables = [] as CallableContainer[];


            for (let container of callableContainers) {
                if (container.scope === this.event.program.globalScope) {
                    globalCallables.push(container);
                } else {
                    nonGlobalCallables.push(container);
                    if (container.scope === this.event.scope) {
                        ownCallables.push(container);
                    } else {
                        ancestorNonGlobalCallables.push(container);
                    }
                }
            }

            //add info diagnostics about child shadowing parent functions
            if (ownCallables.length > 0 && ancestorNonGlobalCallables.length > 0) {
                for (let container of ownCallables) {
                    //skip the init function (because every component will have one of those){
                    if (lowerName !== 'init') {
                        let shadowedCallable = ancestorNonGlobalCallables[ancestorNonGlobalCallables.length - 1];
                        if (!!shadowedCallable && shadowedCallable.callable.file === container.callable.file) {
                            //same file: skip redundant imports
                            continue;
                        }
                        this.addMultiScopeDiagnostic({
                            ...DiagnosticMessages.overridesAncestorFunction(
                                container.callable.name,
                                container.scope.name,
                                shadowedCallable.callable.file.destPath,
                                //grab the last item in the list, which should be the closest ancestor's version
                                shadowedCallable.scope.name
                            ),
                            location: util.createLocationFromFileRange(container.callable.file, container.callable.nameRange)
                        }, ScopeValidatorDiagnosticTag.DuplicateFunctionDeclaration);
                    }
                }
            }

            //add error diagnostics about duplicate functions in the same scope
            if (ownCallables.length > 1) {

                for (let callableContainer of ownCallables) {
                    let callable = callableContainer.callable;
                    const related = [];
                    for (const ownCallable of ownCallables) {
                        const thatNameRange = ownCallable.callable.nameRange;
                        //skip the callable itself. Compare the callables rather than their ranges, which aren't guaranteed to be the same object
                        if (ownCallable.callable !== callable) {
                            related.push({
                                message: `Function declared here`,
                                location: util.createLocationFromRange(
                                    util.pathToUri(ownCallable.callable.file?.srcPath),
                                    thatNameRange
                                )
                            });
                        }
                    }

                    this.addMultiScopeDiagnostic({
                        ...DiagnosticMessages.duplicateFunctionImplementation(callable.name),
                        location: util.createLocationFromFileRange(callable.file, callable.nameRange),
                        relatedInformation: related
                    }, ScopeValidatorDiagnosticTag.DuplicateFunctionDeclaration);
                }
            }
        }
    }

    /**
     * Verify that all of the scripts imported by each file in this scope actually exist, and have the correct case
     */
    private validateScriptImportPaths() {
        this.event.program.diagnostics.clearByFilter({ scope: this.event.scope, tag: ScopeValidatorDiagnosticTag.Imports });

        let scriptImports = this.event.scope.getOwnScriptImports();
        //verify every script import
        for (let scriptImport of scriptImports) {
            let referencedFile = this.event.scope.getFileByRelativePath(scriptImport.destPath);
            //if we can't find the file
            if (!referencedFile) {
                //skip the default bslib file, it will exist at transpile time but should not show up in the program during validation cycle
                if (scriptImport.destPath === this.event.program.bslibPkgPath) {
                    continue;
                }
                let dInfo: DiagnosticInfo;
                if (scriptImport.text.trim().length === 0) {
                    dInfo = DiagnosticMessages.scriptSrcCannotBeEmpty();
                } else {
                    dInfo = DiagnosticMessages.referencedFileDoesNotExist();
                }

                this.addMultiScopeDiagnostic({
                    ...dInfo,
                    location: util.createLocationFromFileRange(scriptImport.sourceFile, scriptImport.filePathRange)
                }, ScopeValidatorDiagnosticTag.Imports);
                //if the character casing of the script import path does not match that of the actual path
            } else if (scriptImport.destPath !== referencedFile.destPath) {
                //preserve the original import shape (pkg:/... vs relative) when reporting the
                //correct path so the quick-fix replacement matches what the user authored.
                const correctUri = scriptImport.text.startsWith('pkg:/')
                    ? util.sanitizePkgPath(referencedFile.destPath)
                    : path.posix.relative(
                        path.dirname(scriptImport.sourceFile.destPath).replace(/\\/g, '/'),
                        referencedFile.destPath.replace(/\\/g, '/')
                    );
                this.addMultiScopeDiagnostic({
                    ...DiagnosticMessages.scriptImportCaseMismatch(referencedFile.destPath, correctUri),
                    location: util.createLocationFromFileRange(scriptImport.sourceFile, scriptImport.filePathRange)
                }, ScopeValidatorDiagnosticTag.Imports);
            }
        }
    }

    /**
     * Validate all classes defined in this scope
     */
    private validateClasses() {
        this.event.program.diagnostics.clearByFilter({ scope: this.event.scope, tag: ScopeValidatorDiagnosticTag.Classes });

        let validator = new BsClassValidator(this.event.scope);
        validator.validate();
        for (const diagnostic of validator.diagnostics) {
            this.addMultiScopeDiagnostic({
                ...diagnostic
            }, ScopeValidatorDiagnosticTag.Classes);
        }
    }

    /**
     * Validate the index signatures of every interface declared in this scope's own files, including how the interface's
     * own and inherited members fit the signature that applies to it. This runs for the whole scope (not per segment)
     * because the result depends on the parent interfaces, which can be declared in other files
     */
    private validateInterfaces() {
        this.event.program.diagnostics.clearByFilter({ scope: this.event.scope, tag: ScopeValidatorDiagnosticTag.Interfaces });

        if (!this.hasIndexSignatureInScope()) {
            return;
        }
        //Each step below runs for every interface before the next one starts. Building a type adds symbols, and adding any symbol
        //invalidates every cached type resolution (and inherited signature), so the steps that walk up parent chains are kept
        //apart from the steps that add symbols, and can use those caches
        const interfacesToValidate: InterfaceToValidate[] = [];
        const signatureCandidates = this.getIndexSignatureCandidates();
        this.event.scope.enumerateOwnFiles((file) => {
            if (!isBrsFile(file) || file.isTypedef || !this.hasIndexSignatureCandidate(file, signatureCandidates)) {
                return;
            }
            const getTypeOptions: GetTypeOptions = { flags: SymbolTypeFlag.typetime, changeUnknownNodeMemberToDynamic: file.parseMode === ParseMode.BrightScript || !this.event.program.options.strictNodeMembers };
            // eslint-disable-next-line @typescript-eslint/dot-notation
            for (const interfaceStatement of file['_cachedLookups'].interfaceStatements) {
                if (interfaceStatement.isActive === false) {
                    continue;
                }
                const ownSignatureStatement = interfaceStatement.indexSignatures[0];
                //without its own signature, a signature can only come from the parent chain
                if (ownSignatureStatement || util.isDynamicKeywordTypeExpression(interfaceStatement.parentInterfaceName) || (
                    signatureCandidates.names.has(interfaceStatement.tokens.name?.text?.toLowerCase() ?? '') &&
                    interfaceStatement.parentInterfaceName?.getType({ ...getTypeOptions })?.getIndexSignature?.()
                )) {
                    interfacesToValidate.push({
                        file: file,
                        interfaceStatement: interfaceStatement,
                        ownSignatureStatement: ownSignatureStatement
                    });
                }
            }
        });
        for (const interfaceToValidate of interfacesToValidate) {
            interfaceToValidate.interfaceType = this.getNodeTypeWrapper(interfaceToValidate.file, interfaceToValidate.interfaceStatement, { flags: SymbolTypeFlag.typetime });
        }
        for (const interfaceToValidate of interfacesToValidate) {
            if (isInterfaceType(interfaceToValidate.interfaceType)) {
                interfaceToValidate.indexSignature = interfaceToValidate.interfaceType.getIndexSignature();
            }
        }
        for (const interfaceToValidate of interfacesToValidate) {
            if (interfaceToValidate.indexSignature && this.isTypeResolved(interfaceToValidate.indexSignature.valueType)) {
                interfaceToValidate.ownMemberTypes = new Map<string, BscType>();
                for (const symbol of interfaceToValidate.interfaceType.getMemberTable().getOwnSymbols(SymbolTypeFlag.runtime)) {
                    interfaceToValidate.ownMemberTypes.set(symbol.name.toLowerCase(), symbol.type);
                }
            }
        }

        try {
            for (const interfaceToValidate of interfacesToValidate) {
                this.validateInterfaceStatement(interfaceToValidate);
            }
        } finally {
            this.cyclicInheritanceByType.clear();
            this.memberIncompatibilityByValueType.clear();
        }
    }

    /**
     * The names of the interfaces in the program that might have an index signature, for skipping the parent type resolution of the rest.
     * Built by name alone, so it only needs to be a superset of the interfaces that really have one:
     * - names are the lower case last segment, so namespaces, aliased namespaces and shadowing only add extra names
     * - `type` and `alias` statement names count as having a signature, since they can stand in for any type, including inline interfaces
     * - an interface whose parent name matches no interface, or is not a plain or dotted name, counts as having a signature,
     *   since its parent could be a type this lookup does not know about
     * - every interface whose parent name is in the set is added to it, following the inheritance chain down
     * Files do not change during a validation cycle, so the set is built once per cycle from every file in the program
     */
    private getIndexSignatureCandidates() {
        if (this.indexSignatureCandidates?.program === this.event.program) {
            return this.indexSignatureCandidates;
        }
        const childNamesByParentName = new Map<string, string[]>();
        const interfaceNames = new Set<string>();
        const names = new Set<string>();
        const entriesWithParent: InterfaceInheritanceEntry[] = [];
        for (const file of Object.values(this.event.program.files)) {
            if (!isBrsFile(file)) {
                continue;
            }
            // eslint-disable-next-line @typescript-eslint/dot-notation
            const { interfaces, aliasNames } = file['_cachedLookups'].interfaceInheritance;
            for (const aliasName of aliasNames) {
                names.add(aliasName);
            }
            for (const entry of interfaces) {
                interfaceNames.add(entry.name);
                if (entry.hasIndexSignature) {
                    names.add(entry.name);
                }
                if (entry.parentName !== undefined) {
                    entriesWithParent.push(entry);
                    let childNames = childNamesByParentName.get(entry.parentName);
                    if (!childNames) {
                        childNames = [];
                        childNamesByParentName.set(entry.parentName, childNames);
                    }
                    childNames.push(entry.name);
                }
            }
        }
        for (const entry of entriesWithParent) {
            if (entry.parentName === '' || !interfaceNames.has(entry.parentName)) {
                names.add(entry.name);
            }
        }
        const namesToVisit = [...names];
        while (namesToVisit.length > 0) {
            for (const childName of childNamesByParentName.get(namesToVisit.pop()) ?? []) {
                if (!names.has(childName)) {
                    names.add(childName);
                    namesToVisit.push(childName);
                }
            }
        }
        this.indexSignatureCandidates = {
            program: this.event.program,
            names: names,
            hasCandidateByFile: new Map<BrsFile, boolean>()
        };
        return this.indexSignatureCandidates;
    }

    private indexSignatureCandidates: IndexSignatureCandidates;

    /**
     * Does the file declare any interface named in the candidates? Files are shared by many scopes, so the answer is kept with the candidates
     */
    private hasIndexSignatureCandidate(file: BrsFile, candidates: IndexSignatureCandidates) {
        let hasCandidate = candidates.hasCandidateByFile.get(file);
        if (hasCandidate === undefined) {
            // eslint-disable-next-line @typescript-eslint/dot-notation
            hasCandidate = file['_cachedLookups'].interfaceInheritance.interfaces.some(entry => candidates.names.has(entry.name));
            candidates.hasCandidateByFile.set(file, hasCandidate);
        }
        return hasCandidate;
    }

    /**
     * Results of `hasCyclicInheritance()` for the interface types seen while validating the interfaces of the current scope
     */
    private cyclicInheritanceByType = new Map<BscType, boolean>();

    /**
     * Results of `isMemberIncompatibleWithIndexSignature()` while validating the interfaces of the current scope, by signature value type
     * then member type. Interfaces that inherit their signature share its value type, so they share these results
     */
    private memberIncompatibilityByValueType = new Map<BscType, Map<BscType, boolean>>();

    /**
     * Does any interface or inline interface type in the files visible to this scope declare an index signature?
     * Every signature that can apply to an interface is declared by it, by a parent interface, or by an inline interface used as a parent
     * (directly or through type aliases), and all of these are visible to the scope, so without one there is nothing to validate
     * and no interface types need to be built.
     */
    private hasIndexSignatureInScope() {
        let hasIndexSignature = false;
        this.event.scope.enumerateBrsFilesWithBreak((file) => {
            // eslint-disable-next-line @typescript-eslint/dot-notation
            hasIndexSignature = file['_cachedLookups'].hasIndexSignature;
            return hasIndexSignature;
        });
        return hasIndexSignature;
    }

    private validateInterfaceStatement(interfaceToValidate: InterfaceToValidate) {
        const { interfaceStatement, ownSignatureStatement, interfaceType, indexSignature: signature, ownMemberTypes } = interfaceToValidate;
        const tag = ScopeValidatorDiagnosticTag.Interfaces;
        if (ownSignatureStatement) {
            this.validateIndexSignatureKeyType(ownSignatureStatement.keyTypeExpression, tag);
        }

        if (!isInterfaceType(interfaceType) || !ownMemberTypes) {
            //not an interface, no signature applies, or the signature's value type is unresolved
            return;
        }

        if (ownSignatureStatement) {
            const parentSignature = interfaceType.superInterface?.getIndexSignature?.();
            if (parentSignature && this.isTypeResolved(parentSignature.valueType) && !isMemberTypeCompatible(parentSignature.valueType, signature.valueType, 0)) {
                const declaringInterfaceName = parentSignature.definingNode?.findAncestor<InterfaceStatement>(isInterfaceStatement)?.getName(ParseMode.BrighterScript);
                this.addMultiScopeDiagnostic({
                    ...DiagnosticMessages.indexSignatureIncompatibleWithParent(signature.valueType.toString(), parentSignature.valueType.toString(), declaringInterfaceName),
                    location: util.getLocation(ownSignatureStatement)
                }, tag);
            }
        }

        //many members share a type (often a built-in one), so each distinct type is only checked once
        let incompatibilityByMemberType = this.memberIncompatibilityByValueType.get(signature.valueType);
        if (!incompatibilityByMemberType) {
            incompatibilityByMemberType = new Map<BscType, boolean>();
            this.memberIncompatibilityByValueType.set(signature.valueType, incompatibilityByMemberType);
        }
        for (const member of [...interfaceStatement.fields, ...interfaceStatement.methods]) {
            const memberName = member.tokens.name?.text;
            if (memberName) {
                this.validateMemberAgainstIndexSignature(memberName, ownMemberTypes.get(memberName.toLowerCase()), signature.valueType, member.tokens.name, tag, undefined, incompatibilityByMemberType);
            }
        }

        if (ownSignatureStatement && !this.hasCyclicInheritance(interfaceType)) {
            //the own members are skipped below, so only the parent's table needs collecting (the parent table's circular reference check is cached, unlike the check on the new interface type's member table)
            const inheritedSymbols = interfaceType.getMemberTable().parent?.getAllSymbols(SymbolTypeFlag.runtime) ?? [];
            for (const symbol of inheritedSymbols) {
                if (symbol.data?.isBuiltIn || ownMemberTypes.has(symbol.name.toLowerCase())) {
                    continue;
                }
                if (!this.isMemberIncompatibleWithIndexSignature(symbol.type, signature.valueType, incompatibilityByMemberType)) {
                    continue;
                }
                const declaringType = symbol.data?.definingNode?.findAncestor<InterfaceStatement | ClassStatement>(node => isInterfaceStatement(node) || isClassStatement(node));
                const declaringTypeName = declaringType?.getName(ParseMode.BrighterScript);
                if (declaringTypeName) {
                    this.validateMemberAgainstIndexSignature(symbol.name, symbol.type, signature.valueType, ownSignatureStatement, tag, declaringTypeName, incompatibilityByMemberType);
                }
            }
        }
    }

    /**
     * Does the chain of parent interfaces of this type loop back onto itself?
     */
    private hasCyclicInheritance(interfaceType: BscType) {
        const visitedTypes = new Set<BscType>();
        let currentType = interfaceType;
        let hasCycle = false;
        while (isInterfaceType(currentType) || isReferenceType(currentType)) {
            currentType = (currentType as { getTarget?: () => BscType }).getTarget?.() ?? currentType;
            const knownResult = this.cyclicInheritanceByType.get(currentType);
            if (knownResult !== undefined) {
                hasCycle = knownResult;
                break;
            }
            if (visitedTypes.has(currentType)) {
                hasCycle = true;
                break;
            }
            visitedTypes.add(currentType);
            currentType = (currentType as { superInterface?: BscType }).superInterface;
        }
        //every type on this walk continues along the same chain, so it gets the same answer
        for (const visitedType of visitedTypes) {
            this.cyclicInheritanceByType.set(visitedType, hasCycle);
        }
        return hasCycle;
    }

    /**
     * Validate the index signature and members of an inline interface type
     */
    private validateInlineInterface(inlineInterface: InlineInterfaceExpression) {
        const signatureExpression = inlineInterface.indexSignatures[0];
        if (!signatureExpression) {
            return;
        }
        this.validateIndexSignatureKeyType(signatureExpression.keyTypeExpression);

        const valueType = signatureExpression.getType({ flags: SymbolTypeFlag.typetime });
        if (!this.isTypeResolved(valueType)) {
            return;
        }
        for (const member of inlineInterface.members) {
            const memberName = member.tokens.name?.text;
            if (memberName) {
                this.validateMemberAgainstIndexSignature(memberName, member.getType({ flags: SymbolTypeFlag.typetime }), valueType, member.tokens.name);
            }
        }
    }

    /**
     * Index signature keys must be strings
     */
    private validateIndexSignatureKeyType(keyTypeExpression: TypeExpression | undefined, diagnosticTag?: string) {
        let keyType = keyTypeExpression?.getType({ flags: SymbolTypeFlag.typetime });
        while (isTypeStatementType(keyType)) {
            keyType = keyType.wrappedType;
        }
        if (keyType && this.isTypeResolved(keyType) && !isStringTypeLike(keyType)) {
            this.addMultiScopeDiagnostic({
                ...DiagnosticMessages.indexSignatureKeyTypeNotSupported(keyType.toString()),
                location: util.getLocation(keyTypeExpression)
            }, diagnosticTag);
        }
    }

    private validateMemberAgainstIndexSignature(memberName: string, memberType: BscType, valueType: BscType, location: Locatable, diagnosticTag?: string, declaringInterfaceName?: string, incompatibilityByMemberType?: Map<BscType, boolean>) {
        if (!this.isMemberIncompatibleWithIndexSignature(memberType, valueType, incompatibilityByMemberType)) {
            return;
        }
        this.addMultiScopeDiagnostic({
            ...DiagnosticMessages.memberIncompatibleWithIndexSignature(memberName, memberType.toString(), valueType.toString(), declaringInterfaceName),
            location: location
        }, diagnosticTag);
    }

    /**
     * Is a resolved member type unable to hold a value of the signature's value type?
     * `incompatibilityByMemberType` holds the earlier results for the same value type, by member type
     */
    private isMemberIncompatibleWithIndexSignature(memberType: BscType, valueType: BscType, incompatibilityByMemberType?: Map<BscType, boolean>) {
        if (!memberType) {
            return false;
        }
        let isIncompatible = incompatibilityByMemberType?.get(memberType);
        if (isIncompatible === undefined) {
            isIncompatible = this.isTypeResolved(memberType) && !isMemberTypeCompatible(valueType, memberType, 0);
            incompatibilityByMemberType?.set(memberType, isIncompatible);
        }
        return isIncompatible;
    }

    private isTypeResolved(type: BscType) {
        return !isReferenceType(type) || type.isResolvable();
    }


    /**
     * Find various function collisions
     */
    private diagnosticDetectFunctionCollisions(file: BrsFile) {
        const fileUri = util.pathToUri(file.srcPath);
        this.event.program.diagnostics.clearByFilter({ scope: this.event.scope, fileUri: fileUri, tag: ScopeValidatorDiagnosticTag.FunctionCollisions });
        for (let func of file.callables) {
            const funcName = func.getName(ParseMode.BrighterScript);
            const lowerFuncName = funcName?.toLowerCase();
            if (lowerFuncName) {

                //find function declarations with the same name as a stdlib function
                if (globalCallableMap.has(lowerFuncName)) {
                    this.addMultiScopeDiagnostic({
                        ...DiagnosticMessages.scopeFunctionShadowedByBuiltInFunction(),
                        location: util.createLocationFromRange(fileUri, func.nameRange)

                    });
                }

                //find function declarations that use a name reserved by the Roku OS
                if (ReservedSystemFunctionNames.has(lowerFuncName)) {
                    this.addMultiScopeDiagnostic({
                        ...DiagnosticMessages.reservedFunctionName(funcName),
                        location: util.createLocationFromRange(fileUri, func.nameRange)
                    });
                }
            }
        }
    }

    /**
     * Detect a local variable that shadows a function or class. `varDeclaration.nameToken` is only resolved into a range when a diagnostic is actually added
     */
    public detectShadowedLocalVar(file: BrsFile, varDeclaration: { expr: AstNode; name: string; type: BscType; nameToken: Locatable }) {
        const varName = varDeclaration.name;
        const lowerVarName = varName.toLowerCase();
        const callableContainerMap = this.event.scope.getCallableContainerMap();
        const containingNamespace = varDeclaration.expr?.findAncestor<NamespaceStatement>(isNamespaceStatement);
        const localVarIsInNamespace = util.isVariableMemberOfNamespace(varDeclaration.name, varDeclaration.expr, containingNamespace);

        const varIsFunction = () => {
            return isCallableType(varDeclaration.type) && !isDynamicType(varDeclaration.type);
        };

        if (
            //has same name as stdlib
            globalCallableMap.has(lowerVarName)
        ) {
            //local var function with same name as stdlib function
            if (varIsFunction()) {
                this.addMultiScopeDiagnostic({
                    ...DiagnosticMessages.localVarFunctionShadowsParentFunction('stdlib'),
                    location: varDeclaration.nameToken
                });
            }
        } else if (callableContainerMap.has(lowerVarName) && !localVarIsInNamespace) {
            const callable = callableContainerMap.get(lowerVarName);
            //is same name as a callable
            if (varIsFunction()) {
                this.addMultiScopeDiagnostic({
                    ...DiagnosticMessages.localVarFunctionShadowsParentFunction('scope'),
                    location: varDeclaration.nameToken,
                    relatedInformation: [{
                        message: 'Function declared here',
                        location: util.createLocationFromFileRange(
                            callable[0].callable.file,
                            callable[0].callable.nameRange
                        )
                    }]
                });
            } else {
                this.addMultiScopeDiagnostic({
                    ...DiagnosticMessages.localVarShadowedByScopedFunction(),
                    location: varDeclaration.nameToken,
                    relatedInformation: [{
                        message: 'Function declared here',
                        location: util.createLocationFromRange(
                            util.pathToUri(callable[0].callable.file.srcPath),
                            callable[0].callable.nameRange
                        )
                    }]
                });
            }
            //has the same name as an in-scope class
        } else if (!localVarIsInNamespace) {
            const classStmtLink = this.event.scope.getClassFileLink(lowerVarName);
            //an inactive class is not compiled, so it can not be shadowed
            if (classStmtLink && classStmtLink.item.isActive !== false) {
                this.addMultiScopeDiagnostic({
                    ...DiagnosticMessages.localVarShadowedByScopedFunction(),
                    location: varDeclaration.nameToken,
                    relatedInformation: [{
                        message: 'Class declared here',
                        location: classStmtLink?.item.tokens.name
                    }]
                });
            }
        }
    }

    private validateForStatement(file: BrsFile, forStmt: ForStatement) {
        const assignStmt = forStmt.counterDeclaration;
        const assignValueType = this.getNodeTypeWrapper(file, assignStmt.value, { flags: SymbolTypeFlag.runtime, statementIndex: forStmt.statementIndex });
        if (!IntegerType.instance.isTypeCompatible(assignValueType)) {
            this.addMultiScopeDiagnostic({
                ...DiagnosticMessages.assignmentTypeMismatch(assignValueType.toString(), 'integer'),
                location: assignStmt
            });
        }
        if (forStmt.increment) {
            const incrementValueType = this.getNodeTypeWrapper(file, forStmt.increment, { flags: SymbolTypeFlag.runtime, statementIndex: forStmt.statementIndex });
            if (!IntegerType.instance.isTypeCompatible(incrementValueType)) {
                this.addMultiScopeDiagnostic({
                    ...DiagnosticMessages.assignmentTypeMismatch(incrementValueType.toString(), 'integer'),
                    location: forStmt.increment
                });
            }
        }
        const finalValueType = this.getNodeTypeWrapper(file, forStmt.finalValue, { flags: SymbolTypeFlag.runtime, statementIndex: forStmt.statementIndex });
        if (!IntegerType.instance.isTypeCompatible(finalValueType)) {
            this.addMultiScopeDiagnostic({
                ...DiagnosticMessages.assignmentTypeMismatch(finalValueType.toString(), 'integer'),
                location: forStmt.finalValue
            });
        }
    }

    private validateForEachStatement(file: BrsFile, forEachStmt: ForEachStatement) {
        const targetType = this.getNodeTypeWrapper(file, forEachStmt.target, { flags: SymbolTypeFlag.runtime, statementIndex: forEachStmt.statementIndex });
        if (isDynamicType(targetType) || isObjectType(targetType)) {
            // unable to determine type, skip further validation
            return;
        }

        let targetItemType: BscType;

        if (!isArrayType(targetType)) {
            if (isIterableType(targetType)) {
                // this is enumerable
                targetItemType = util.getIteratorDefaultType(targetType);
            } else {
                // target is not an array nor enumerable
                this.addMultiScopeDiagnostic({
                    ...DiagnosticMessages.notIterable(targetType.toString()),
                    location: forEachStmt.target
                });
                return;
            }
        } else {
            targetItemType = targetType.defaultType;
        }

        const loopType = forEachStmt.getLoopVariableType({ flags: SymbolTypeFlag.runtime, statementIndex: forEachStmt.statementIndex });
        if (forEachStmt.typeExpression && loopType?.isResolvable()) {

            const data: TypeCompatibilityData = {};
            if (!loopType.isTypeCompatible(targetItemType, data)) {
                this.addMultiScopeDiagnostic({
                    ...DiagnosticMessages.assignmentTypeMismatch(targetItemType.toString(), loopType.toString(), data),
                    location: forEachStmt.typeExpression
                });
            }
        }
    }

    /**
     * Check that a `select case` handles every value it can receive. When the subject is an enum, covering every
     * member is enough. Otherwise, there must be a `case else`
     */
    private validateSelectCaseStatement(file: BrsFile, selectCaseStmt: SelectCaseStatement) {
        //an empty `select case` is flagged separately by the BrsFileValidator
        if (selectCaseStmt.cases.length === 0) {
            return;
        }
        const typeOptions = { flags: SymbolTypeFlag.runtime, statementIndex: selectCaseStmt.statementIndex };
        const subjectType = selectCaseStmt.subject ? this.getNodeTypeWrapper(file, selectCaseStmt.subject, typeOptions) : undefined;
        const { enumType, members: enumMembers } = this.getPossibleEnumMembers(subjectType) ?? {};

        //values from a different enum than the subject are almost always a mistake
        if (enumMembers) {
            for (const caseStatement of selectCaseStmt.cases) {
                for (const value of caseStatement.values) {
                    const valueType = this.getNodeTypeWrapper(file, value, typeOptions);
                    if (isEnumMemberType(valueType) && valueType.enumName?.toLowerCase() !== enumType.name.toLowerCase()) {
                        this.addMultiScopeDiagnostic({
                            ...DiagnosticMessages.caseValueEnumMismatch(valueType.enumName, enumType.name),
                            location: value
                        });
                    }
                }
            }
        }

        if (selectCaseStmt.elseCase) {
            return;
        }
        //the `select case` keywords, without the subject
        const header = util.setBounds({} as Locatable, selectCaseStmt.tokens.select, selectCaseStmt.tokens.case);
        if (!enumMembers) {
            this.addMultiScopeDiagnostic({
                ...DiagnosticMessages.selectCaseMissingCaseElse(),
                location: header
            });
            return;
        }

        const missingMembers = enumMembers.filter(member => {
            return !selectCaseStmt.cases.some(caseStatement => caseStatement.values.some(value => {
                return this.isCaseValueForEnumMember(file, value, member, enumType.name, typeOptions);
            }));
        });
        if (missingMembers.length > 0) {
            this.addMultiScopeDiagnostic({
                ...DiagnosticMessages.selectCaseMissingEnumMembers(enumType.name, missingMembers.map(x => x.tokens.name.text)),
                location: header
            });
        }
    }

    /**
     * Get the enum members that a value of this type could hold, in the order they were declared. An enum type could hold
     * any of its members, but the type of a local variable is often narrowed down to specific members (i.e. `RemoteDirection.up or RemoteDirection.down`).
     * Returns undefined when the type isn't limited to the members of a single enum
     */
    private getPossibleEnumMembers(type: BscType): { enumType: EnumType; members: EnumMemberStatement[] } | undefined {
        let enumType: EnumType;
        //undefined means every member
        let memberNames = new Set<string>();
        for (const innerType of isUnionType(type) ? type.types : [type]) {
            let innerEnumType: BscType;
            if (isEnumMemberType(innerType)) {
                innerEnumType = innerType.parentEnumType;
                //the default member type stands in for "some member of this enum"
                memberNames?.add(innerType === innerType.parentEnumType?.defaultMemberType ? undefined : innerType.memberName?.toLowerCase());
            } else {
                innerEnumType = innerType;
                memberNames = undefined;
            }
            if (!isEnumType(innerEnumType) || (enumType && enumType.name.toLowerCase() !== innerEnumType.name.toLowerCase())) {
                return undefined;
            }
            enumType = innerEnumType;
        }
        if (memberNames?.has(undefined)) {
            memberNames = undefined;
        }
        const members = enumType?.getMemberTable().getOwnSymbols(SymbolTypeFlag.runtime)
            .map(symbol => symbol.data?.definingNode)
            .filter(node => isEnumMemberStatement(node) && (!memberNames || memberNames.has(node.name.toLowerCase()))) as EnumMemberStatement[];
        if (members?.length > 0) {
            return { enumType: enumType, members: members };
        }
    }

    /**
     * Does this case value match the given enum member, either as a reference to it (`Direction.up`) or as its literal value (`"up"`)
     */
    private isCaseValueForEnumMember(file: BrsFile, value: Expression, member: EnumMemberStatement, enumName: string, typeOptions: GetTypeOptions) {
        const valueType = this.getNodeTypeWrapper(file, value, typeOptions);
        if (isEnumMemberType(valueType)) {
            return valueType.enumName?.toLowerCase() === enumName.toLowerCase() &&
                valueType.memberName?.toLowerCase() === member.name.toLowerCase();
        }
        let literalText: string;
        if (isLiteralExpression(value)) {
            literalText = value.tokens.value.text;
        } else if (isUnaryExpression(value) && value.tokens.operator.kind === TokenKind.Minus && isLiteralExpression(value.right)) {
            literalText = '-' + value.right.tokens.value.text;
        } else {
            return false;
        }
        const memberValue = (member.parent as EnumStatement)?.getMemberValue(member.name);
        //string comparisons are case sensitive, but everything else (`&HFF`, etc) is not
        return isLiteralString(value) ? literalText === memberValue : literalText.toLowerCase() === memberValue?.toLowerCase();
    }

    /**
     * Flag string callbacks passed to `observeField`/`observeFieldScoped` that don't exist in this component.
     *
     * This runs over the whole scope on every validation (rather than per-segment) because the callback is a string, not a symbol reference,
     * so adding or removing the function in another file wouldn't otherwise trigger revalidation of the call.
     */
    private validateObserverCallbacks(scope: XmlScope) {
        this.event.program.diagnostics.clearByFilter({ scope: scope, tag: ScopeValidatorDiagnosticTag.ObserverCallbacks });

        //the names functions actually have at runtime (i.e. `alpha_onChange`), mapped to how they are written in BrighterScript (i.e. `alpha.onChange`)
        let functionNames: Map<string, string>;
        const getFunctionNames = () => {
            if (!functionNames) {
                functionNames = new Map();
                for (const { callable } of scope.getAllCallables()) {
                    //only functions declared in code can be callbacks (not built-in global functions)
                    if (callable.functionStatement) {
                        functionNames.set(callable.getName(ParseMode.BrightScript).toLowerCase(), callable.getName(ParseMode.BrighterScript).toLowerCase());
                    }
                }
            }
            return functionNames;
        };

        for (const file of scope.getOwnFiles()) {
            if (!isBrsFile(file)) {
                continue;
            }
            // eslint-disable-next-line @typescript-eslint/dot-notation
            for (const expression of file['_cachedLookups'].expressions) {
                if (!isCallExpression(expression) || !this.isObserverCallWithStringCallback(expression)) {
                    continue;
                }
                const callbackArg = expression.args[1] as LiteralExpression;
                const callbackName = callbackArg.tokens.value.text.replace(/^"|"$/g, '');
                const lowerCallbackName = callbackName.toLowerCase();
                if (!callbackName || getFunctionNames().has(lowerCallbackName)) {
                    continue;
                }
                //if it was written with its BrighterScript name (`alpha.onChange`), suggest the name it actually has at runtime
                const isBrighterScriptName = [...getFunctionNames().values()].includes(lowerCallbackName);
                const suggestedName = isBrighterScriptName ? callbackName.replace(/\./g, '_') : undefined;
                this.addMultiScopeDiagnostic({
                    ...DiagnosticMessages.observerCallbackNotFound(callbackName, scope.xmlFile.componentName?.text, suggestedName),
                    location: callbackArg
                }, ScopeValidatorDiagnosticTag.ObserverCallbacks);
            }
        }
    }

    /**
     * Is this a call like `node.observeField("field", "callbackName")` on something we know is a node?
     * The receiver must be `m.top` (always the component's node) or have a node type, so look-alike methods on
     * other objects (i.e. a custom AA with its own `observeFieldScoped` method) are never checked.
     */
    private isObserverCallWithStringCallback(call: CallExpression) {
        if (!isDottedGetExpression(call.callee) || !isLiteralString(call.args[1])) {
            return false;
        }
        const methodName = call.callee.tokens.name?.text?.toLowerCase();
        if (methodName !== 'observefield' && methodName !== 'observefieldscoped') {
            return false;
        }
        const receiver = call.callee.obj;
        const isMTop = isDottedGetExpression(receiver) &&
            receiver.tokens.name?.text?.toLowerCase() === 'top' &&
            isVariableExpression(receiver.obj) &&
            receiver.obj.tokens.name?.text?.toLowerCase() === 'm';
        return isMTop || isCallFuncableTypeLike(receiver.getType({ flags: SymbolTypeFlag.runtime }));
    }

    private validateXmlInterface(scope: XmlScope) {
        if (!scope.xmlFile.parser.ast?.componentElement?.interfaceElement) {
            return;
        }
        //these diagnostics aren't registered with a scope, but an xml file is only in its own scope, so clear them by file
        this.event.program.diagnostics.clearByFilter({ fileUri: util.pathToUri(scope.xmlFile?.srcPath), tag: ScopeValidatorDiagnosticTag.XMLInterface });

        const iface = scope.xmlFile.parser.ast.componentElement.interfaceElement;
        const callableContainerMap = scope.getCallableContainerMap();
        //validate functions
        for (const func of iface.functions) {
            const name = func.name;
            if (!name) {
                this.addDiagnostic({
                    ...DiagnosticMessages.xmlTagMissingAttribute(func.tokens.startTagName.text, 'name'),
                    location: func.tokens.startTagName.location
                }, ScopeValidatorDiagnosticTag.XMLInterface);
            } else if (!callableContainerMap.has(name.toLowerCase())) {
                this.addDiagnostic({
                    ...DiagnosticMessages.xmlFunctionNotFound(name),
                    location: func.getAttribute('name')?.tokens.value.location
                }, ScopeValidatorDiagnosticTag.XMLInterface);
            }
        }
        //validate fields
        for (const field of iface.fields) {
            const { id, type, onChange } = field;
            if (!id) {
                this.addDiagnostic({
                    ...DiagnosticMessages.xmlTagMissingAttribute(field.tokens.startTagName.text, 'id'),
                    location: field.tokens.startTagName.location
                }, ScopeValidatorDiagnosticTag.XMLInterface);
            }
            if (!type) {
                if (!field.alias) {
                    this.addDiagnostic({
                        ...DiagnosticMessages.xmlTagMissingAttribute(field.tokens.startTagName.text, 'type'),
                        location: field.tokens.startTagName.location
                    }, ScopeValidatorDiagnosticTag.XMLInterface);
                }
            } else if (field.typeExpression) {
                //custom types are only allowed in BrighterScript projects, since they're transpiled to SceneGraph field types
                if (!this.event.program.isBrighterScriptProject || !this.isFieldTypeResolvable(scope, field)) {
                    this.addDiagnostic({
                        ...DiagnosticMessages.xmlInvalidFieldType(type),
                        location: field.getAttribute('type')?.tokens.value.location
                    }, ScopeValidatorDiagnosticTag.XMLInterface);
                } else {
                    const fieldType = scope.getFieldType(field);
                    const sceneGraphType = fieldType.toSceneGraphTypeString();
                    //a function or class deeper inside the type (i.e. a member of a member) can't be stored in the field either
                    const notStorable = sceneGraphType ? findTypeNotStorableInField(fieldType, field.id) : undefined;
                    if (!sceneGraphType || notStorable) {
                        //a built-in interface like `ifAssociativeArray` has a type to suggest in its place
                        const replacement = sceneGraphType ? undefined : findFieldTypeReplacement(fieldType);
                        this.addDiagnostic({
                            ...DiagnosticMessages.xmlFieldTypeNotSupported(type, notStorable, replacement),
                            location: field.getAttribute('type')?.tokens.value.location
                        }, ScopeValidatorDiagnosticTag.XMLInterface);
                    }
                }
            }
            if (onChange) {
                if (!callableContainerMap.has(onChange.toLowerCase())) {
                    this.addDiagnostic({
                        ...DiagnosticMessages.xmlFunctionNotFound(onChange),
                        location: field.getAttribute('onchange')?.tokens.value.location
                    }, ScopeValidatorDiagnosticTag.XMLInterface);
                }
            }
        }
    }

    private validateDocComments(node: AstNode) {
        const doc = brsDocParser.parseNode(node);
        for (const docTag of doc.tags) {
            const docTypeTag = docTag as BrsDocWithType;
            if (!docTypeTag.typeExpression || !docTypeTag.location) {
                continue;
            }
            const foundType = docTypeTag.typeExpression?.getType({ flags: SymbolTypeFlag.typetime });
            if (!foundType?.isResolvable()) {
                this.addMultiScopeDiagnostic({
                    ...DiagnosticMessages.cannotFindName(docTypeTag.typeString),
                    location: brsDocParser.getTypeLocationFromToken(docTypeTag.token) ?? docTypeTag.location
                });
            }
        }
    }

    /**
     * Can every type in a field's custom `type` (i.e. `MyInterface`, `MyInterface[]`) be found in this scope?
     */
    private isFieldTypeResolvable(scope: XmlScope, field: SGInterfaceField) {
        if (!scope.getFieldType(field).isResolvable()) {
            return false;
        }
        //some compound types (like arrays) don't check their inner types, so check each type name directly
        return field.getTypeNameExpressions().every(typeName => typeName.getType({ flags: SymbolTypeFlag.typetime }).isResolvable());
    }

    /**
     * Wraps the AstNode.getType() method, so that we can do extra processing on the result based on the current file
     * In particular, since BrightScript does not support Unions, and there's no way to cast them to something else
     * if the result of .getType() is a union, and we're in a .brs (brightScript) file, treat the result as Dynamic
     *
     * Also, for BrightScript parse-mode, if .getType() returns a node type, do not validate unknown members.
     *
     * In most cases, this returns the result of node.getType()
     *
     * @param file the current file being processed
     * @param node the node to get the type of
     * @param getTypeOpts any options to pass to node.getType()
     * @returns the processed result type
     */
    private getNodeTypeWrapper(file: BrsFile, node: AstNode, getTypeOpts: GetTypeOptions) {
        const isBrightScriptMode = file.parseMode === ParseMode.BrightScript;

        const type = node?.getType({ ...getTypeOpts, changeUnknownNodeMemberToDynamic: isBrightScriptMode || !this.event.program.options.strictNodeMembers });

        if (file.parseMode === ParseMode.BrightScript) {
            // this is a brightscript file
            const typeChain = getTypeOpts.typeChain;
            if (typeChain) {
                const hasUnion = typeChain.reduce((hasUnion, tce) => {
                    return hasUnion || isUnionType(tce.type);
                }, false);
                if (hasUnion) {
                    // there was a union somewhere in the typechain
                    return DynamicType.instance;
                }
            }
            if (isUnionType(type)) {
                //this is a union
                return DynamicType.instance;
            }
        }

        // by default return the result of node.getType()
        return type;
    }

    private getParentTypeDescriptor(typeChainResult: TypeChainProcessResult) {
        if (typeChainResult.itemParentTypeKind === BscTypeKind.NamespaceType) {
            return 'namespace';
        }
        return 'type';
    }

    private addDiagnostic(diagnostic: BsDiagnosticInput, diagnosticTag?: string) {
        diagnosticTag = diagnosticTag ?? (this.currentSegmentBeingValidated ? ScopeValidatorDiagnosticTag.Segment : ScopeValidatorDiagnosticTag.Default);
        this.event.program.diagnostics.register(diagnostic, {
            tags: [diagnosticTag],
            segment: this.currentSegmentBeingValidated
        });
    }

    /**
     * Add a diagnostic (to the first scope) that will have `relatedInformation` for each affected scope
     */
    private addMultiScopeDiagnostic(diagnostic: BsDiagnosticInput, diagnosticTag?: string) {
        diagnosticTag = diagnosticTag ?? (this.currentSegmentBeingValidated ? ScopeValidatorDiagnosticTag.Segment : ScopeValidatorDiagnosticTag.Default);
        this.event.program.diagnostics.register(diagnostic, {
            tags: [diagnosticTag],
            segment: this.currentSegmentBeingValidated,
            scope: this.event.scope
        });
    }
}

interface IndexSignatureCandidates {
    program: Program;
    /**
     * Lower case interface names, without namespaces, that might have an index signature
     */
    names: Set<string>;
    hasCandidateByFile: Map<BrsFile, boolean>;
}

interface InterfaceToValidate {
    file: BrsFile;
    interfaceStatement: InterfaceStatement;
    ownSignatureStatement: InterfaceIndexSignatureStatement | undefined;
    interfaceType?: BscType;
    /**
     * The signature that applies to the interface, declared or inherited
     */
    indexSignature?: IndexSignature;
    /**
     * The types of the interface's own runtime members by lower case name. Only set when a signature with a resolved value type applies
     */
    ownMemberTypes?: Map<string, BscType>;
}
