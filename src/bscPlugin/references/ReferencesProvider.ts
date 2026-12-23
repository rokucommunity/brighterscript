import type { BrsFile } from '../../files/BrsFile';
import type { ProvideReferencesEvent } from '../../interfaces';
import type { Location, Range } from 'vscode-languageserver-protocol';
import util from '../../util';
import { WalkMode, createVisitor } from '../../astUtils/visitors';
import type { XmlFile } from '../../files/XmlFile';
import { isBrsFile, isCallfuncExpression, isClassStatement, isConstStatement, isDottedGetExpression, isDottedSetStatement, isEnumMemberStatement, isEnumStatement, isFieldStatement, isFunctionStatement, isInterfaceFieldStatement, isInterfaceMethodStatement, isInterfaceStatement, isMethodStatement, isNamespaceStatement, isVariableExpression, isXmlFile, isXmlScope } from '../../astUtils/reflection';
import type { AstNode, Expression } from '../../parser/AstNode';
import type { ClassStatement, ConstStatement, EnumMemberStatement, EnumStatement, FieldStatement, FunctionStatement, InterfaceFieldStatement, InterfaceMethodStatement, InterfaceStatement, MethodStatement, NamespaceStatement } from '../../parser/Statement';
import type { DottedGetExpression, TypeExpression, VariableExpression } from '../../parser/Expression';
import type { ExtraSymbolData } from '../../interfaces';
import { SymbolTypeFlag } from '../../SymbolTypeFlag';
import type { Scope } from '../../Scope';
import type { Token } from '../../lexer/Token';
import { ParseMode } from '../../parser/Parser';

/**
 * A member of a class or interface, which is found through the type of the object it's accessed on
 */
type MemberDeclaration = MethodStatement | FieldStatement | InterfaceMethodStatement | InterfaceFieldStatement;

/**
 * A named statement that other code can refer to
 */
type Declaration = FunctionStatement | ClassStatement | InterfaceStatement | EnumStatement | EnumMemberStatement | ConstStatement | MemberDeclaration;

function isMemberDeclaration(node: AstNode): node is MemberDeclaration {
    return isMethodStatement(node) ||
        isFieldStatement(node) ||
        isInterfaceMethodStatement(node) ||
        isInterfaceFieldStatement(node);
}

function isDeclaration(node: AstNode): node is Declaration {
    return isFunctionStatement(node) ||
        isClassStatement(node) ||
        isInterfaceStatement(node) ||
        isEnumStatement(node) ||
        isEnumMemberStatement(node) ||
        isConstStatement(node) ||
        isMemberDeclaration(node);
}

export class ReferencesProvider {
    constructor(
        private event: ProvideReferencesEvent
    ) { }

    public process(): Location[] {
        if (isBrsFile(this.event.file)) {
            this.brsFileGetReferences(this.event.file);
        } else if (isXmlFile(this.event.file)) {
            this.xmlFileGetReferences(this.event.file);
        }
        return this.event.references;
    }

    /**
     * Keys of every location this provider has added, so the same location is never added twice
     */
    private addedLocations = new Set<string>();

    private addLocation(srcPath: string, range: Range) {
        if (!range) {
            return;
        }
        const key = `${srcPath.toLowerCase()}:${range.start.line}:${range.start.character}-${range.end.line}:${range.end.character}`;
        if (!this.addedLocations.has(key)) {
            this.addedLocations.add(key);
            this.event.references.push(util.createLocationFromRange(util.pathToUri(srcPath), range));
        }
    }

    /**
     * For a position in a BrsFile, find every reference to the symbol at that position
     */
    private brsFileGetReferences(file: BrsFile): void {

        const callSiteToken = file.getTokenAt(this.event.position);

        //there's no token at this position (i.e. the cursor is past the end of a line), so there's nothing to search for
        if (!callSiteToken) {
            return;
        }

        //functions, classes, interfaces, enums, enum members, and consts are resolved through the scope, the same way go-to-definition resolves them
        const declarations = this.getDeclarationsAt(file, callSiteToken);
        if (declarations.size > 0) {
            this.findDeclarationReferences(declarations);
            return;
        }

        //everything else (i.e. local variables) is matched by name
        const searchFor = callSiteToken.text.toLowerCase();

        const scopes = this.event.program.getScopesForFile(file);

        //track processed files across all scopes. A file's references are the same no matter which
        //scope it was reached through, so walking it once per scope would emit duplicate results
        const processedFiles = new Set<BrsFile>();

        for (const scope of scopes) {
            for (const file of scope.getAllFiles()) {
                if (!isBrsFile(file) || processedFiles.has(file)) {
                    continue;
                }
                processedFiles.add(file);
                file.ast.walk(createVisitor({
                    AssignmentStatement: (s) => {
                        if (s.tokens.name?.text?.toLowerCase() === searchFor) {
                            this.event.references.push(util.createLocationFromRange(util.pathToUri(file.srcPath), util.getLocation(s.tokens.name)?.range));
                        }
                    },
                    VariableExpression: (e) => {
                        if (e.tokens.name.text.toLowerCase() === searchFor) {
                            this.event.references.push(util.createLocationFromRange(util.pathToUri(file.srcPath), util.getLocation(e)?.range));
                        }
                    }
                }), {
                    walkMode: WalkMode.visitAllRecursive
                });
            }
        }
    }

    /**
     * Find the declarations the token refers to: the declaration itself when the token is its name, otherwise whatever
     * the surrounding expression resolves to. A file can be in several scopes, and each scope may resolve the name differently.
     * @returns a map of each declaration to the file it lives in
     */
    private getDeclarationsAt(file: BrsFile, token: Token) {
        const result = new Map<Declaration, BrsFile>();
        const node = file.getClosestExpression(this.event.position);

        //is the token the name of a declaration?
        for (let current = node; current; current = current.parent) {
            if (isDeclaration(current) && current.tokens.name === token) {
                result.set(current, file);
                return result;
            }
        }

        //a callfunc method name refers to the function exported by a component's interface
        if (isCallfuncExpression(node) && node.tokens.methodName === token) {
            return this.getInterfaceFunctions(token.text);
        }

        if ((isVariableExpression(node) || isDottedGetExpression(node)) && node.tokens.name === token) {
            for (const scope of this.event.program.getScopesForFile(file)) {
                const link = this.resolve(node, scope, file);
                if (link) {
                    result.set(link.item, link.file);
                }
            }
        }

        //anything else after a dot may be a class or interface member, which is found through the type of the object
        if (result.size === 0 && (isDottedGetExpression(node) || isDottedSetStatement(node)) && node.tokens.name === token) {
            for (const scope of this.event.program.getScopesForFile(file)) {
                this.withLinkedScope(scope, () => {
                    const member = this.resolveMember(node.obj, token.text);
                    const memberFile = member ? this.getFileForNode(scope, member) : undefined;
                    if (memberFile) {
                        result.set(member, memberFile);
                    }
                });
            }
        }
        return result;
    }

    /**
     * Run the callback with the scope's symbol table linked, which is needed to resolve types
     */
    private withLinkedScope(scope: Scope, callback: () => void) {
        scope.linkSymbolTable();
        try {
            callback();
        } finally {
            scope.unlinkSymbolTable();
        }
    }

    /**
     * Find the class or interface member that `obj.name` refers to, based on the type of `obj`. The scope must be linked
     */
    private resolveMember(obj: Expression, name: string): MemberDeclaration {
        const data = {} as ExtraSymbolData;
        const objType = obj?.getType({ flags: SymbolTypeFlag.runtime });
        objType?.getMemberType(name, { flags: SymbolTypeFlag.runtime, data: data });
        return isMemberDeclaration(data.definingNode) ? data.definingNode : undefined;
    }

    /**
     * Find the file in the scope that contains the given node
     */
    private getFileForNode(scope: Scope, node: AstNode): BrsFile {
        const root = node.getRoot();
        for (const file of scope.getAllFiles()) {
            if (isBrsFile(file) && file.ast === root) {
                return file;
            }
        }
    }

    /**
     * Get the functions that component interfaces export with this name
     */
    private getInterfaceFunctions(name: string) {
        const result = new Map<Declaration, BrsFile>();
        const nameLower = name.toLowerCase();
        for (const scope of this.event.program.getScopes()) {
            if (isXmlScope(scope) && scope.xmlFile.ast?.componentElement?.interfaceElement?.functions?.some(x => x.name?.toLowerCase() === nameLower)) {
                const link = this.getFunctionLink(scope, nameLower);
                if (link) {
                    result.set(link.item, link.file);
                }
            }
        }
        return result;
    }

    /**
     * Resolve a variable or dotted-get expression to the declaration it refers to in the given scope
     */
    private resolve(expression: VariableExpression | DottedGetExpression, scope: Scope, file: BrsFile): { item: Declaration; file: BrsFile } {
        const parts = util.getAllDottedGetParts(expression);
        if (!parts || parts.some(x => !x)) {
            return undefined;
        }
        const name = parts.map(x => x.text).join('.');

        //local variables and parameters shadow everything else
        if (isVariableExpression(expression) && file.getFunctionScopeAtPosition(util.getLocation(expression)?.range.start)?.getVariableByName(name)) {
            return undefined;
        }

        const containingNamespace = expression.findAncestor<NamespaceStatement>(isNamespaceStatement)?.getName(ParseMode.BrighterScript);
        const referencingConst = expression.findAncestor<ConstStatement>(isConstStatement);

        return scope.getConstFileLink(name, containingNamespace, referencingConst) ??
            scope.getEnumFileLink(name, containingNamespace) ??
            (parts.length > 1 ? scope.getEnumMemberFileLink(name, containingNamespace) : undefined) ??
            scope.getInterfaceFileLink(name, containingNamespace) ??
            scope.getClassFileLink(name, containingNamespace) ??
            this.getFunctionLink(scope, name, containingNamespace);
    }

    /**
     * Cache of each scope's functions, keyed by their lower-case fully-qualified name
     */
    private functionMaps = new Map<Scope, Map<string, { item: FunctionStatement; file: BrsFile }>>();

    /**
     * Find a function by name, looking for it in the containing namespace first, then globally
     */
    private getFunctionLink(scope: Scope, name: string, containingNamespace?: string) {
        let map = this.functionMaps.get(scope);
        if (!map) {
            map = new Map();
            for (const container of scope.getAllCallables()) {
                const callable = container.callable;
                //skip built-in functions, which have no statement or file
                if (callable.functionStatement && isBrsFile(callable.file)) {
                    map.set(callable.getName(ParseMode.BrighterScript)?.toLowerCase(), { item: callable.functionStatement, file: callable.file });
                }
            }
            this.functionMaps.set(scope, map);
        }
        const nameLower = name.toLowerCase();
        return map.get(util.getFullyQualifiedClassName(nameLower, containingNamespace?.toLowerCase())) ?? map.get(nameLower);
    }

    /**
     * Add every reference to the given declarations: the declarations themselves, every expression that resolves to one of them, and
     * (for functions exported by a component interface) the interface entries and callfunc calls
     */
    private findDeclarationReferences(declarations: Map<Declaration, BrsFile>) {
        const names = new Set<string>();
        const scopes = new Set<Scope>();
        for (const [declaration, file] of declarations) {
            this.addLocation(file.srcPath, util.getLocation(declaration.tokens.name)?.range);
            names.add(declaration.tokens.name.text.toLowerCase());
            //an expression can only resolve to this declaration in a scope that includes the declaration's file
            for (const scope of this.event.program.getScopesForFile(file)) {
                scopes.add(scope);
            }
        }

        //members are found through types, which needs each scope to be linked
        const hasMembers = [...declarations.keys()].some(isMemberDeclaration);

        for (const scope of scopes) {
            const walkScope = () => {
                for (const file of scope.getAllFiles()) {
                    if (!isBrsFile(file)) {
                        continue;
                    }
                    const isMatch = (expression: VariableExpression | DottedGetExpression) => {
                        if (declarations.has(this.resolve(expression, scope, file)?.item)) {
                            return true;
                        }
                        return hasMembers && isDottedGetExpression(expression) && declarations.has(this.resolveMember(expression.obj, expression.tokens.name.text));
                    };
                    const visit = (expression: VariableExpression | DottedGetExpression) => {
                        //check the name first, since resolving every expression would be expensive
                        if (names.has(expression.tokens.name?.text?.toLowerCase()) && isMatch(expression)) {
                            this.addLocation(file.srcPath, util.getLocation(expression.tokens.name)?.range);
                        }
                    };
                    //the walker links but never visits `extends` names, so visit those directly
                    const visitParentName = (parentName: TypeExpression) => {
                        const expression = parentName?.expression;
                        if (isVariableExpression(expression) || isDottedGetExpression(expression)) {
                            visit(expression);
                        }
                    };
                    file.ast.walk(createVisitor({
                        VariableExpression: visit,
                        DottedGetExpression: visit,
                        DottedSetStatement: (s) => {
                            if (hasMembers && names.has(s.tokens.name?.text?.toLowerCase()) && declarations.has(this.resolveMember(s.obj, s.tokens.name.text))) {
                                this.addLocation(file.srcPath, util.getLocation(s.tokens.name)?.range);
                            }
                        },
                        ClassStatement: (s) => visitParentName(s.parentClassName),
                        InterfaceStatement: (s) => visitParentName(s.parentInterfaceName)
                    }), {
                        walkMode: WalkMode.visitAllRecursive
                    });
                }
            };
            if (hasMembers) {
                this.withLinkedScope(scope, walkScope);
            } else {
                walkScope();
            }
        }

        this.findCallfuncReferences(declarations);
    }

    /**
     * Add the component interface entries that export these functions, and every callfunc call to them
     */
    private findCallfuncReferences(declarations: Map<Declaration, BrsFile>) {
        const callfuncNames = new Set<string>();
        for (const scope of this.event.program.getScopes()) {
            if (!isXmlScope(scope)) {
                continue;
            }
            for (const func of scope.xmlFile.ast?.componentElement?.interfaceElement?.functions ?? []) {
                const nameLower = func.name?.toLowerCase();
                if (nameLower && declarations.has(this.getFunctionLink(scope, nameLower)?.item)) {
                    callfuncNames.add(nameLower);
                    this.addLocation(scope.xmlFile.srcPath, func.getAttribute('name')?.tokens.value?.location?.range);
                }
            }
        }
        if (callfuncNames.size === 0) {
            return;
        }

        //the component a callfunc targets can't be known statically, so any callfunc with an exported name counts
        for (const file of Object.values(this.event.program.files)) {
            if (!isBrsFile(file)) {
                continue;
            }
            file.ast.walk(createVisitor({
                CallfuncExpression: (e) => {
                    if (callfuncNames.has(e.tokens.methodName?.text?.toLowerCase())) {
                        this.addLocation(file.srcPath, util.getLocation(e.tokens.methodName)?.range);
                    }
                }
            }), {
                walkMode: WalkMode.visitAllRecursive
            });
        }
    }

    /**
     * For a position in an XmlFile, find references to the interface function at that position
     */
    private xmlFileGetReferences(file: XmlFile) {
        for (const func of file.ast?.componentElement?.interfaceElement?.functions ?? []) {
            const range = func.getAttribute('name')?.tokens.value?.location?.range;
            if (range && func.name && util.rangeContains(range, this.event.position)) {
                const declarations = new Map<Declaration, BrsFile>();
                for (const scope of this.event.program.getScopesForFile(file)) {
                    const link = this.getFunctionLink(scope, func.name);
                    if (link) {
                        declarations.set(link.item, link.file);
                    }
                }
                if (declarations.size > 0) {
                    this.findDeclarationReferences(declarations);
                }
                return;
            }
        }
    }
}
