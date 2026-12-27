import type { AALiteralExpression, BinaryExpression, CallExpression, CallfuncExpression, DottedGetExpression, FunctionExpression, InlineInterfaceExpression, VariableExpression } from '../parser/Expression';
import type { AliasStatement, AssignmentStatement, AugmentedAssignmentStatement, ClassStatement, ConditionalCompileStatement, ConstStatement, EnumStatement, FunctionStatement, ImportStatement, InterfaceStatement, LibraryStatement, NamespaceStatement, TypecastStatement, TypeStatement } from '../parser/Statement';
import { Cache } from '../Cache';
import { InternalWalkMode, WalkMode, createVisitor } from './visitors';
import type { Expression } from '../parser/AstNode';
import { isAAMemberExpression, isBinaryExpression, isCallExpression, isDottedGetExpression, isFunctionExpression, isGroupingExpression, isIndexedGetExpression, isInlineInterfaceExpression, isLiteralExpression, isMethodStatement, isNamespaceStatement, isNewExpression, isTypeExpression, isVariableExpression } from './reflection';
import type { Parser } from '../parser/Parser';
import { ParseMode } from '../parser/Parser';
import type { Token } from '../lexer/Token';
import { isToken } from '../lexer/Token';
import type { Program } from '../Program';
import util from '../util';


export interface BscFileLike {
    program: Program;
    _parser: Parser;
}

export class CachedLookups {

    private cache = new Cache();

    constructor(private file: BscFileLike) { }

    get namespaceStatements(): NamespaceStatement[] {
        return this.getFromCache<Array<NamespaceStatement>>('namespaceStatements');
    }

    get functionStatements(): FunctionStatement[] {
        return this.getFromCache<Array<FunctionStatement>>('functionStatements');
    }

    get functionStatementMap() {
        return this.cache.getOrAdd('functionStatementMap', () => {
            const funcMap = new Map<string, FunctionStatement>();
            for (const stmt of this.functionStatements) {
                funcMap.set(stmt.getName(ParseMode.BrighterScript).toLowerCase(), stmt);
            }
            return funcMap;
        });
    }

    get functionExpressions(): FunctionExpression[] {
        return this.getFromCache<Array<FunctionExpression>>('functionExpressions');
    }

    get libraryStatements(): LibraryStatement[] {
        return this.getFromCache<Array<LibraryStatement>>('libraryStatements');
    }

    get importStatements(): ImportStatement[] {
        return this.getFromCache<Array<ImportStatement>>('importStatements');
    }

    get typecastStatements(): TypecastStatement[] {
        return this.getFromCache<Array<TypecastStatement>>('typecastStatements');
    }

    get aliasStatements(): AliasStatement[] {
        return this.getFromCache<Array<AliasStatement>>('aliasStatements');
    }

    get typeStatements(): TypeStatement[] {
        return this.getFromCache<Array<TypeStatement>>('typeStatements');
    }

    /**
     * A collection of full expressions. This excludes intermediary expressions.
     *
     * Example 1:
     * `a.b.c` is composed of `a` (variableExpression)  `.b` (DottedGetExpression) `.c` (DottedGetExpression)
     * This will only contain the final `.c` DottedGetExpression because `.b` and `a` can both be derived by walking back from the `.c` DottedGetExpression.
     *
     * Example 2:
     * `name.space.doSomething(a.b.c)` will result in 2 entries in this list. the `CallExpression` for `doSomething`, and the `.c` DottedGetExpression.
     *
     * Example 3:
     * `value = SomeEnum.value > 2 or SomeEnum.otherValue < 10` will result in 4 entries. `SomeEnum.value`, `2`, `SomeEnum.otherValue`, `10`
     */
    get expressions(): Set<Expression> {
        return this.getFromCache<Set<Expression>>('expressions');
    }

    /**
     * Every `#if` statement in the file, including those in inactive branches
     */
    get conditionalCompileStatements(): ConditionalCompileStatement[] {
        return this.getFromCache<Array<ConditionalCompileStatement>>('conditionalCompileStatements');
    }

    /**
     * Read the existing statements without re-evaluating conditional compilation on a cache miss.
     */
    get cachedConditionalCompileStatements(): ConditionalCompileStatement[] | undefined {
        return this.cache.get('conditionalCompileStatements');
    }

    get classStatements(): ClassStatement[] {
        return this.getFromCache<Array<ClassStatement>>('classStatements');
    }

    get classStatementMap() {
        return this.cache.getOrAdd('classStatementMap', () => {
            const activeKeys = new Set<string>();
            const classMap = new Map<string, ClassStatement>();
            for (const stmt of this.classStatements) {
                CachedLookups.setTopCandidate(classMap, activeKeys, stmt.getName(ParseMode.BrighterScript).toLowerCase(), stmt, stmt.isActive !== false);
            }
            return classMap;
        });
    }

    get assignmentStatements(): AssignmentStatement[] {
        return this.getFromCache<Array<AssignmentStatement>>('assignmentStatements');
    }

    get augmentedAssignmentStatements(): AugmentedAssignmentStatement[] {
        return this.getFromCache<Array<AugmentedAssignmentStatement>>('augmentedAssignmentStatements');
    }

    get enumStatements(): EnumStatement[] {
        return this.getFromCache<Array<EnumStatement>>('enumStatements');
    }

    get enumStatementMap() {
        return this.cache.getOrAdd('enumStatementMap', () => {
            const activeKeys = new Set<string>();
            const enumMap = new Map<string, EnumStatement>();
            for (const stmt of this.enumStatements) {
                CachedLookups.setTopCandidate(enumMap, activeKeys, stmt.fullName.toLowerCase(), stmt, stmt.isActive !== false);
            }
            return enumMap;
        });
    }

    get constStatements(): ConstStatement[] {
        return this.getFromCache<Array<ConstStatement>>('constStatements');
    }

    get constStatementMap() {
        return this.cache.getOrAdd('constStatementMap', () => {
            const activeKeys = new Set<string>();
            const constMap = new Map<string, ConstStatement>();
            for (const stmt of this.constStatements) {
                CachedLookups.setTopCandidate(constMap, activeKeys, stmt.fullName.toLowerCase(), stmt, stmt.isActive !== false);
            }
            return constMap;
        });
    }

    get interfaceStatements(): InterfaceStatement[] {
        return this.getFromCache<Array<InterfaceStatement>>('interfaceStatements');
    }

    get interfaceStatementMap() {
        return this.cache.getOrAdd('interfaceStatementMap', () => {
            const activeKeys = new Set<string>();
            const ifaceMap = new Map<string, InterfaceStatement>();
            for (const stmt of this.interfaceStatements) {
                CachedLookups.setTopCandidate(ifaceMap, activeKeys, stmt.fullName.toLowerCase(), stmt, stmt.isActive !== false);
            }
            return ifaceMap;
        });
    }

    /**
     * Does any interface or inline interface type in this file declare an index signature (or get one by extending `dynamic`)?
     */
    get hasIndexSignature(): boolean {
        return this.cache.getOrAdd('hasIndexSignature', () => {
            return this.getFromCache<boolean>('hasInlineInterfaceIndexSignature') || this.interfaceStatements.some(stmt => {
                //the walk does not visit the parent type, so an inline interface written as the parent is found here
                return stmt.indexSignatures.length > 0 || util.isDynamicKeywordTypeExpression(stmt.parentInterfaceName) || !!stmt.parentInterfaceName?.findChild<InlineInterfaceExpression>(node => isInlineInterfaceExpression(node) && node.indexSignatures.length > 0);
            });
        });
    }

    /**
     * How the interfaces in this file name themselves and their parents, for finding the interfaces that might inherit an index signature
     * without resolving any types. Names are the lower case last segment of the written name, so any namespace path is ignored
     */
    get interfaceInheritance(): InterfaceInheritanceLookup {
        return this.cache.getOrAdd('interfaceInheritance', () => {
            const interfaces: InterfaceInheritanceEntry[] = [];
            for (const stmt of this.interfaceStatements) {
                interfaces.push({
                    name: stmt.tokens.name?.text?.toLowerCase() ?? '',
                    parentName: stmt.parentInterfaceName ? CachedLookups.getParentNameLastSegment(stmt.parentInterfaceName.expression) : undefined,
                    hasIndexSignature: stmt.indexSignatures.length > 0 || util.isDynamicKeywordTypeExpression(stmt.parentInterfaceName)
                });
            }
            const aliasNames: string[] = [];
            for (const stmt of this.typeStatements) {
                aliasNames.push(stmt.tokens.name?.text?.toLowerCase() ?? '');
            }
            for (const stmt of this.aliasStatements) {
                aliasNames.push(stmt.tokens.name?.text?.toLowerCase() ?? '');
            }
            return {
                interfaces: interfaces,
                aliasNames: aliasNames
            };
        });
    }

    /**
     * The lower case last segment of a parent name written as a plain or dotted name, or an empty string for anything else
     */
    private static getParentNameLastSegment(expression: Expression): string {
        while (isTypeExpression(expression)) {
            expression = expression.expression;
        }
        if (isVariableExpression(expression) || isDottedGetExpression(expression)) {
            return expression.tokens.name?.text?.toLowerCase() ?? '';
        }
        return '';
    }

    get propertyHints(): Record<string, string> {
        return this.getFromCache<Record<string, string>>('propertyHints');
    }

    /**
     * Add a candidate to a name map where an active candidate always replaces an inactive one and is never replaced by an inactive one.
     * Among candidates of the same activity the last one wins.
     * `activeKeys` tracks the keys that already hold an active candidate and is updated as active candidates are added.
     */
    public static setTopCandidate<T>(map: Map<string, T>, activeKeys: Set<string>, key: string, value: T, isActive: boolean) {
        if (isActive) {
            activeKeys.add(key);
            map.set(key, value);
        } else if (!activeKeys.has(key)) {
            map.set(key, value);
        }
    }

    invalidate() {
        this.cache.clear();
    }

    private getFromCache<T>(cacheKey: string): T {
        if (!this.cache.has(cacheKey)) {
            this.rehydrate();
        }
        if (!this.cache.has(cacheKey)) {
            this.file.program.logger.info('Unable to get cached lookup', cacheKey);
        }
        return this.cache.get(cacheKey);
    }

    /**
     * Walk the file and rebuild every lookup
     */
    public rehydrate() {
        const expressions = new Set<Expression>();
        const classStatements: ClassStatement[] = [];
        const namespaceStatements: NamespaceStatement[] = [];
        const enumStatements: EnumStatement[] = [];
        const constStatements: ConstStatement[] = [];
        const interfaceStatements: InterfaceStatement[] = [];
        const assignmentStatements: AssignmentStatement[] = [];
        const libraryStatements: LibraryStatement[] = [];
        const importStatements: ImportStatement[] = [];
        const typecastStatements: TypecastStatement[] = [];
        const aliasStatements: AliasStatement[] = [];
        const typeStatements: TypeStatement[] = [];
        const functionExpressions: FunctionExpression[] = [];
        let hasInlineInterfaceIndexSignature = false;

        const augmentedAssignmentStatements: AugmentedAssignmentStatement[] = [];

        const propertyHints: Record<string, string> = {};
        const addPropertyHints = (item: Token | AALiteralExpression) => {
            if (isToken(item)) {
                const name = item.text;
                propertyHints[name.toLowerCase()] = name;
            } else {
                for (const member of item.elements) {
                    if (!isAAMemberExpression(member)) {
                        continue;
                    }
                    const name = member.tokens.key.text;
                    if (!name.startsWith('"')) {
                        propertyHints[name.toLowerCase()] = name;
                    }

                }
            }
        };

        //inactive branches are walked and still transpiled, so their declarations stay in the lookups. Callables are active-only.
        const conditionalCompileStatements: ConditionalCompileStatement[] = [];
        const functionStatements: FunctionStatement[] = [];

        const excludedExpressions = new Set<Expression>();

        const visitBinaryExpression = (e: BinaryExpression) => {
            //walk the chain of binary expressions and add each one to the list of expressions
            const expressionsParts: Expression[] = [e];
            let expression: Expression;
            while ((expression = expressionsParts.pop())) {
                if (isBinaryExpression(expression)) {
                    expressionsParts.push(expression.left, expression.right);
                } else {
                    expressions.add(expression);
                }
            }
        };

        const visitCallExpression = (e: CallExpression | CallfuncExpression) => {
            for (const p of e.args) {
                expressions.add(p);
            }
            //add calls that were not excluded (from loop below)
            if (!excludedExpressions.has(e)) {
                expressions.add(e);
            }

            //if this call is part of a longer expression that includes a call higher up, find that higher one and remove it
            if (e.callee) {
                let node: Expression = e.callee;
                while (node) {
                    //the primary goal for this loop. If we found a parent call expression, remove it from `references`
                    if (isCallExpression(node)) {
                        expressions.delete(node);
                        excludedExpressions.add(node);
                        //stop here. even if there are multiple calls in the chain, each child will find and remove its closest parent, so that reduces excess walking.
                        break;

                        //when we hit a variable expression, we're definitely at the leftmost expression so stop
                    } else if (isVariableExpression(node) || isLiteralExpression(node) || isGroupingExpression(node)) {
                        break;
                    } else if (isDottedGetExpression(node) || isIndexedGetExpression(node)) {
                        node = node.obj;
                    } else {
                        //some expression we don't understand. log it and quit the loop
                        this.file.program.logger.debug('Encountered unknown expression while calculating function expression chain', node.kind, util.getLocation(node));
                        break;
                    }
                }
            }
        };
        const visitVariableNameExpression = (e: VariableExpression | DottedGetExpression) => {
            if (!isDottedGetExpression(e.parent) && // not last expression in a dotted-get chain
                !isFunctionExpression(e) && // don't include function expressions
                !isNamespaceStatement(e.parent) && // don't include the name of namespace
                !isNewExpression(e.parent) && // don't include the inside of a new expression
                !(isCallExpression(e.parent) && e.parent?.callee === e) && // don't include the callee
                !util.isInTypeExpression(e)) {
                expressions.add(e);
            }
        };

        // eslint-disable-next-line @typescript-eslint/dot-notation
        this.file['_parser']?.ast.walk(createVisitor({
            AssignmentStatement: s => {
                assignmentStatements.push(s);
                expressions.add(s.value);
            },
            ClassStatement: s => {
                classStatements.push(s);
            },
            InterfaceStatement: s => {
                interfaceStatements.push(s);
            },
            ConditionalCompileStatement: s => {
                conditionalCompileStatements.push(s);
            },
            FieldStatement: s => {
                if (s.initialValue) {
                    expressions.add(s.initialValue);
                }
            },
            NamespaceStatement: s => {
                namespaceStatements.push(s);
            },
            FunctionStatement: s => {
                if (s.isActive !== false) {
                    functionStatements.push(s);
                }
            },
            ImportStatement: s => {
                importStatements.push(s);
            },
            TypecastStatement: s => {
                typecastStatements.push(s);
            },
            LibraryStatement: s => {
                libraryStatements.push(s);
            },
            AliasStatement: s => {
                aliasStatements.push(s);
            },
            TypeStatement: s => {
                typeStatements.push(s);
            },
            FunctionExpression: (expression, parent) => {
                if (!isMethodStatement(parent)) {
                    functionExpressions.push(expression);
                }
            },
            ExpressionStatement: s => {
                expressions.add(s.expression);
            },
            CallfuncExpression: e => {
                visitCallExpression(e);
            },
            CallExpression: e => {
                visitCallExpression(e);
            },
            AALiteralExpression: e => {
                addPropertyHints(e);
                expressions.add(e);
                for (const member of e.elements) {
                    if (isAAMemberExpression(member)) {
                        expressions.add(member.value);
                    }
                }
            },
            BinaryExpression: (e, parent) => {
                visitBinaryExpression(e);
            },
            ArrayLiteralExpression: e => {
                for (const element of e.elements) {
                    //keep everything except comments
                    expressions.add(element);
                }
            },
            DottedGetExpression: e => {
                visitVariableNameExpression(e);
                addPropertyHints(e.tokens.name);
            },
            DottedSetStatement: e => {
                addPropertyHints(e.tokens.name);
            },
            EnumStatement: e => {
                enumStatements.push(e);
            },
            ConstStatement: s => {
                constStatements.push(s);
            },
            UnaryExpression: e => {
                expressions.add(e);
            },
            IncrementStatement: e => {
                expressions.add(e);
            },
            VariableExpression: e => {
                visitVariableNameExpression(e);
            },
            AugmentedAssignmentStatement: e => {
                augmentedAssignmentStatements.push(e);
            },
            InlineInterfaceExpression: e => {
                if (e.indexSignatures.length > 0) {
                    hasInlineInterfaceIndexSignature = true;
                }
            }
        }), {
            // eslint-disable-next-line no-bitwise
            walkMode: WalkMode.visitAllRecursive | InternalWalkMode.visitFalseConditionalCompilationBlocks
        });

        this.cache.set('expressions', expressions);
        this.cache.set('functionStatements', functionStatements);
        this.cache.set('conditionalCompileStatements', conditionalCompileStatements);
        this.cache.set('classStatements', classStatements);
        this.cache.set('namespaceStatements', namespaceStatements);
        this.cache.set('enumStatements', enumStatements);
        this.cache.set('constStatements', constStatements);
        this.cache.set('interfaceStatements', interfaceStatements);
        this.cache.set('assignmentStatements', assignmentStatements);
        this.cache.set('libraryStatements', libraryStatements);
        this.cache.set('importStatements', importStatements);
        this.cache.set('typecastStatements', typecastStatements);
        this.cache.set('aliasStatements', aliasStatements);
        this.cache.set('typeStatements', typeStatements);
        this.cache.set('functionExpressions', functionExpressions);
        this.cache.set('propertyHints', propertyHints);
        this.cache.set('augmentedAssignmentStatements', augmentedAssignmentStatements);
        this.cache.set('hasInlineInterfaceIndexSignature', hasInlineInterfaceIndexSignature);
    }
}

export interface InterfaceInheritanceLookup {
    interfaces: InterfaceInheritanceEntry[];
    /**
     * The lower case names of the `type` and `alias` statements in the file, which can stand in for a parent interface
     */
    aliasNames: string[];
}

export interface InterfaceInheritanceEntry {
    /**
     * The lower case name of the interface, without its namespace
     */
    name: string;
    /**
     * The lower case last segment of the parent name, an empty string when the parent is not written as a plain or dotted name,
     * or undefined when the interface has no parent
     */
    parentName: string | undefined;
    hasIndexSignature: boolean;
}
