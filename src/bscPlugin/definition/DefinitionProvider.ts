import * as path from 'path';
import * as fsExtra from 'fs-extra';
import { rokuDeploy } from 'roku-deploy';
import type { StandardizedFileEntry, FileEntry } from 'roku-deploy';
import { isBrsFile, isClassStatement, isConditionalCompileStatement, isConstStatement, isDottedGetExpression, isImportStatement, isInlineInterfaceIndexSignatureExpression, isInlineInterfaceMemberExpression, isInterfaceIndexSignatureStatement, isNamespaceStatement, isVariableExpression, isXmlFile, isXmlScope } from '../../astUtils/reflection';
import type { BrsFile } from '../../files/BrsFile';
import type { FileLink, ProvideDefinitionEvent } from '../../interfaces';
import { TokenKind } from '../../lexer/TokenKind';
import type { Location, LocationLink, Range } from 'vscode-languageserver-protocol';
import type { ClassStatement, ConstStatement, FunctionStatement, NamespaceStatement } from '../../parser/Statement';
import { ParseMode } from '../../parser/Parser';
import util from '../../util';
import { WalkMode, createVisitor } from '../../astUtils/visitors';
import type { Token } from '../../lexer/Token';
import type { XmlFile } from '../../files/XmlFile';
import type { Statement } from '../../parser/AstNode';
import type { SGAttribute, SGElement } from '../../parser/SGTypes';

export class DefinitionProvider {
    constructor(
        private event: ProvideDefinitionEvent
    ) { }

    public process(): Array<Location | LocationLink> {
        try {
            if (isBrsFile(this.event.file)) {
                this.brsFileGetDefinition(this.event.file);
            } else if (isXmlFile(this.event.file)) {
                this.xmlFileGetDefinition(this.event.file);
            }
        } catch (e) {
            //a mangled or partially-parsed AST should never fail the whole LSP request, so log the
            //error and return whatever definitions we managed to collect before it was thrown
            this.event.program.logger.error('Error computing definitions', e);
        }
        return this.event.definitions;
    }

    /**
     * Given a string that may be a file path and an origin range, try to resolve the path to a
     * file. Returns a LocationLink (with `originSelectionRange` set so VS Code underlines the whole
     * path as one unit on Ctrl+hover) when the file is found, or null when it is not.
     *
     * Resolution happens in two steps:
     *   1. Check the program's loaded files (covers .brs/.bs/.xml). Any string is tried here, since
     *      a hit is proof the string names a real file — including extensionless names.
     *   2. Assets like images are never loaded into the program, so fall back to reverse-mapping
     *      the pkgPath back through the project's `files` array to a path on disk. That fallback
     *      touches the disk, so it's gated behind `looksLikeFilePath`.
     */
    private tryGetFilePathLocationLink(pathStr: string, containingFilePkgPath: string, originRange: Range): LocationLink | null {
        if (!pathStr?.trim()) {
            return null;
        }
        const pkgPath = util.getPkgPathFromTarget(containingFilePkgPath, pathStr);
        if (!pkgPath) {
            return null;
        }
        //the file is loaded in the program (.brs/.bs/.xml)
        const targetFile = this.event.program.getFile(pkgPath);
        const srcPath = targetFile?.srcPath ?? (
            this.looksLikeFilePath(pathStr) ? this.findSrcPathForPkgPath(pkgPath) : undefined
        );
        if (!srcPath) {
            return null;
        }
        return {
            originSelectionRange: originRange,
            targetUri: util.pathToUri(srcPath),
            targetRange: util.createRange(0, 0, 0, 0),
            targetSelectionRange: util.createRange(0, 0, 0, 0)
        };
    }

    /**
     * Given a pkgPath (the path of the file inside the roku package, e.g. `images/hero.png`), find
     * the absolute path of that file on disk by reverse-mapping it through every entry of the
     * project's `files` array.
     *
     * For each entry we compute the srcPath that entry _would_ have produced for this pkgPath, then:
     *   1. Verify the candidate by running it back through `rokuDeploy.getDestPath` (pure path math,
     *      no disk access). This is what enforces the "would this file match the `files` array"
     *      requirement, including negation patterns like `!images/**\/*`.
     *   2. Only when that verification passes do we touch the disk with `existsSync`.
     *
     * Returns the first matching absolute srcPath, or null when there is none.
     */
    private findSrcPathForPkgPath(pkgPath: string): string | null {
        const { rootDir, files } = this.event.program.options;
        if (!rootDir || !files?.length) {
            return null;
        }
        const normalizedPkgPath = this.normalizeSlashes(pkgPath);
        const entries = rokuDeploy.normalizeFilesArray(files as FileEntry[]);

        for (const entry of entries) {
            const candidateSrcPath = this.reverseLookupSrcPath(normalizedPkgPath, entry, rootDir);
            //the candidate must actually deploy to the pkgPath we're looking for. This is pure path
            //math, so it's cheap, and it also applies any negation patterns in the `files` array
            if (
                candidateSrcPath &&
                this.normalizeSlashes(rokuDeploy.getDestPath(candidateSrcPath, files as FileEntry[], rootDir) ?? '') === normalizedPkgPath &&
                //only hit the disk once we know the path would be included in the package
                fsExtra.existsSync(candidateSrcPath) &&
                fsExtra.statSync(candidateSrcPath).isFile()
            ) {
                return candidateSrcPath;
            }
        }
        return null;
    }

    /**
     * For a single normalized `files` entry, compute the srcPath that would have produced `pkgPath`
     * as its dest path. Returns null when this entry could not have produced that dest path.
     *
     * This is the inverse of roku-deploy's `computeFileDestPath`, and mirrors its four cases:
     * top-level string, non-glob explicit file, globstar pattern, and any other glob.
     * @param pkgPath normalized (forward slashes, no leading slash)
     */
    private reverseLookupSrcPath(pkgPath: string, entry: string | StandardizedFileEntry, rootDir: string): string | null {
        //top-level string entries are relative to rootDir, and dest mirrors the src structure
        if (typeof entry === 'string') {
            return path.resolve(rootDir, pkgPath);
        }

        const src = this.normalizeSlashes(entry.src);
        const dest = entry.dest ? this.normalizeSlashes(entry.dest) : '';
        const globstarIdx = src.indexOf('**');

        //a non-glob entry points at exactly one file, so its dest is fully determined by the entry
        //itself. Just hand back that file and let getDestPath verify the dest matches.
        if (!this.isGlob(src)) {
            return path.resolve(rootDir, entry.src);
        }

        //everything below needs pkgPath to live under this entry's `dest` subtree
        let pathWithinDest: string;
        if (!dest) {
            pathWithinDest = pkgPath;
        } else if (pkgPath === dest) {
            pathWithinDest = '';
        } else if (pkgPath.startsWith(dest + '/')) {
            pathWithinDest = pkgPath.substring(dest.length + 1);
        } else {
            return null;
        }

        //globstar patterns preserve the folder structure below the globstar
        if (globstarIdx > -1) {
            return path.resolve(rootDir, src.substring(0, globstarIdx), pathWithinDest);
        }

        //any other glob (e.g. `assets/*.png`) flattens to `dest/<filename>`, so the candidate lives
        //in the glob's base directory. A nested path can't have come from a non-globstar glob.
        if (pathWithinDest.includes('/')) {
            return null;
        }
        return path.resolve(rootDir, path.posix.dirname(src), pathWithinDest);
    }

    /**
     * Is this string plausibly the path of a file on disk? This gates the disk half of the lookup
     * only — a file that's loaded in the program is matched by name regardless, so extensionless
     * names like `uri="MyImageWithoutExt"` still resolve there.
     *
     * Assets aren't in the program, so an extensionless asset name has to pass through here too.
     * That means we can't require an extension; we only rule out strings that can't name a file at
     * all (whitespace, urls, path characters roku won't accept), which keeps prose like
     * `print "hello world"` from hitting the disk on every hover.
     */
    private looksLikeFilePath(pathStr: string) {
        if (!pathStr?.trim()) {
            return false;
        }
        //urls point at remote resources, not files in this project
        if (/^[a-z][a-z0-9+.-]*:\/\//i.test(pathStr)) {
            return false;
        }
        //`pkg:/` and `libpkg:/` paths are unambiguous, so accept them without further scrutiny
        if (/^(?:pkg|libpkg):/i.test(pathStr)) {
            return true;
        }
        //anything else has to look like a bare path segment chain. Notably this rejects strings
        //containing whitespace, which is what filters out ordinary prose.
        return /^[\w.-]+(?:[/\\][\w.-]+)*$/.test(pathStr);
    }

    /**
     * Does this path contain any glob magic characters?
     */
    private isGlob(pathStr: string) {
        return /[*?[\]{}!+@]/.test(pathStr);
    }

    private normalizeSlashes(pathStr: string) {
        return path.normalize(pathStr).replace(/\\/g, '/');
    }

    /**
     * For a position in a BrsFile, get the location where the token at that position was defined
     */
    private brsFileGetDefinition(file: BrsFile): void {
        //get the token at the position
        const token = file.getTokenAt(this.event.position);

        // While certain other tokens are allowed as local variables (AllowedLocalIdentifiers: https://github.com/rokucommunity/brighterscript/blob/master/src/lexer/TokenKind.ts#L418), these are converted by the parser to TokenKind.Identifier by the time we retrieve the token using getTokenAt
        let definitionTokenTypes = [
            TokenKind.Identifier,
            TokenKind.StringLiteral
        ];

        //throw out invalid tokens and the wrong kind of tokens
        if (!token || !definitionTokenTypes.includes(token.kind)) {
            return;
        }

        const scopesForFile = this.event.program.getScopesForFile(file);
        const [scope] = scopesForFile;

        const expression = file.getClosestExpression(this.event.position);

        //member and key names in an inline interface or index signature are declarations, not references to a variable of the same name
        if (isInlineInterfaceMemberExpression(expression) || isInlineInterfaceIndexSignatureExpression(expression) || isInterfaceIndexSignatureStatement(expression)) {
            return;
        }
        if (scope && expression) {
            scope.linkSymbolTable();
            let containingNamespace = expression.findAncestor<NamespaceStatement>(isNamespaceStatement)?.getName(ParseMode.BrighterScript);
            const fullName = util.getAllDottedGetParts(expression)?.map(x => x.text).join('.');

            //inactive code only resolves declarations outside of any `#if`
            const isResolvable = (link: FileLink<Statement>) => {
                return !!link && (expression.isActive !== false || !link.item.findAncestor(isConditionalCompileStatement));
            };

            //find a constant with this name
            const referencingConst = expression.findAncestor<ConstStatement>(isConstStatement);
            const constant = scope?.getConstFileLink(fullName, containingNamespace, referencingConst);
            if (isResolvable(constant)) {
                this.event.definitions.push(
                    util.getLocation(constant.item.tokens.name)
                );
                return;
            }
            if (isDottedGetExpression(expression) || isVariableExpression(expression)) {

                const enumLink = scope.getEnumFileLink(fullName, containingNamespace);
                if (isResolvable(enumLink)) {
                    this.event.definitions.push(
                        util.getLocation(enumLink.item.tokens.name)
                    );
                    return;
                }
                const enumMemberLink = scope.getEnumMemberFileLink(fullName, containingNamespace);
                if (isResolvable(enumMemberLink)) {
                    this.event.definitions.push(
                        util.getLocation(enumMemberLink.item.tokens.name)
                    );
                    return;
                }

                const interfaceFileLink = scope.getInterfaceFileLink(fullName, containingNamespace);
                if (isResolvable(interfaceFileLink)) {
                    this.event.definitions.push(
                        util.getLocation(interfaceFileLink.item.tokens.name)
                    );
                    return;
                }

                const classFileLink = scope.getClassFileLink(fullName, containingNamespace);
                if (isResolvable(classFileLink)) {
                    this.event.definitions.push(
                        util.getLocation(classFileLink.item.tokens.name)
                    );
                    return;
                }
            }
        }

        let textToSearchFor = token.text.toLowerCase();

        const previousToken = file.getTokenAt({ line: util.getLocation(token)?.range.start.line, character: util.getLocation(token)?.range.start.character });

        if (previousToken?.kind === TokenKind.Callfunc || previousToken?.kind === TokenKind.QuestionCallfunc) {
            for (const scope of this.event.program.getScopes()) {
                //does this xml file declare this function in its interface?
                if (isXmlScope(scope)) {
                    const apiFunc = scope.xmlFile.ast?.componentElement?.interfaceElement?.functions?.find(x => x.name.toLowerCase() === textToSearchFor); // eslint-disable-line @typescript-eslint/no-loop-func
                    if (apiFunc) {
                        this.event.definitions.push(
                            util.createLocationFromRange(util.pathToUri(scope.xmlFile.srcPath), apiFunc.getAttribute('name').tokens.value.location?.range)
                        );
                        const callable = scope.getAllCallables().find((c) => c.callable.name.toLowerCase() === textToSearchFor); // eslint-disable-line @typescript-eslint/no-loop-func
                        if (callable) {
                            this.event.definitions.push(
                                util.createLocationFromRange(util.pathToUri((callable.callable.file as BrsFile).srcPath), util.getLocation(callable.callable.functionStatement.tokens.name)?.range)
                            );
                        }
                    }
                }
            }
            return;
        }

        // eslint-disable-next-line @typescript-eslint/dot-notation
        let classToken = file['getTokenBefore'](token, TokenKind.Class);
        if (classToken) {
            let cs = file.parser.ast.findChild<ClassStatement>((klass) => isClassStatement(klass) && klass.tokens.class === classToken);
            if (cs?.parentClassName) {
                const nameParts = cs.parentClassName.getNameParts();
                let extendedClass = file.getClassFileLink(nameParts[nameParts.length - 1], nameParts.slice(0, -1).join('.'));
                if (extendedClass) {
                    this.event.definitions.push(util.createLocationFromRange(util.pathToUri(extendedClass.file.srcPath), util.getLocation(extendedClass.item)?.range));
                }
            }
            return;
        }

        if (token.kind === TokenKind.StringLiteral) {
            if (isImportStatement(expression)) {
                const pkgPath = util.getPkgPathFromTarget(file.pkgPath, expression.filePath);
                const importedFile = this.event.program.getFile(pkgPath);
                if (importedFile) {
                    this.event.definitions.push(
                        util.createLocationFromRange(
                            util.pathToUri(importedFile.srcPath),
                            util.createRange(1, 0, 1, 0)
                        )
                    );
                    return;
                }
            }

            //any string literal that resolves to a real file is treated as a file path, so
            //ctrl+click works for things like `poster.uri = "pkg:/images/hero.png"`
            const pathValue = token.text.replace(/^"|"$/g, '');
            const link = this.tryGetFilePathLocationLink(
                pathValue,
                file.pkgPath,
                util.createRange(
                    util.getLocation(token).range.start.line,
                    util.getLocation(token).range.start.character + 1,
                    util.getLocation(token).range.end.line,
                    util.getLocation(token).range.end.character - 1
                )
            );
            if (link) {
                this.event.definitions.push(link);
                return;
            }

            // We need to strip off the quotes but only if present
            const startIndex = textToSearchFor.startsWith('"') ? 1 : 0;

            let endIndex = textToSearchFor.length;
            if (textToSearchFor.endsWith('"')) {
                endIndex--;
            }
            textToSearchFor = textToSearchFor.substring(startIndex, endIndex);
        }

        //look through local variables first, get the function scope for this position (if it exists)
        const functionScope = file.getFunctionScopeAtPosition(this.event.position);
        if (functionScope) {
            //find any variable or label with this name
            for (const varDeclaration of functionScope.variableDeclarations) {
                //we found a variable declaration with this token text!
                if (varDeclaration.name.toLowerCase() === textToSearchFor) {
                    const uri = util.pathToUri(file.srcPath);
                    this.event.definitions.push(util.createLocationFromRange(uri, varDeclaration.nameRange));
                }
            }
            // eslint-disable-next-line @typescript-eslint/dot-notation
            if (file['tokenFollows'](token, TokenKind.Goto)) {
                for (const label of functionScope.labelStatements) {
                    if (label.name.toLocaleLowerCase() === textToSearchFor) {
                        const uri = util.pathToUri(file.srcPath);
                        this.event.definitions.push(util.createLocationFromRange(uri, label.nameRange));
                    }
                }
            }
        }

        const filesSearched = new Set<BrsFile>();
        //look through all files in scope for matches
        for (const scope of scopesForFile) {
            for (const file of scope.getAllFiles()) {
                if (!isBrsFile(file) || filesSearched.has(file)) {
                    continue;
                }
                filesSearched.add(file);

                if (previousToken?.kind === TokenKind.Dot && file.parseMode === ParseMode.BrighterScript) {
                    this.event.definitions.push(...file.getClassMemberDefinitions(textToSearchFor, file));
                    const namespaceDefinition = this.brsFileGetDefinitionsForNamespace(token, file);
                    if (namespaceDefinition) {
                        this.event.definitions.push(namespaceDefinition);
                    }
                }

                file.parser.ast.walk(createVisitor({
                    FunctionStatement: (statement: FunctionStatement) => {
                        if (statement.getName(file.parseMode).toLowerCase() === textToSearchFor) {
                            const uri = util.pathToUri(file.srcPath);
                            this.event.definitions.push(util.createLocationFromRange(uri, util.getLocation(statement)?.range));
                        }
                    }
                }), {
                    walkMode: WalkMode.visitStatements
                });
            }
        }
    }


    private brsFileGetDefinitionsForNamespace(token: Token, file: BrsFile): Location {
        //BrightScript does not support namespaces, so return an empty list in that case
        if (!token) {
            return undefined;
        }
        let location;

        const nameParts = (this.event.file as BrsFile).getPartialVariableName(token, [TokenKind.New]).split('.');
        const endName = nameParts[nameParts.length - 1].toLowerCase();
        const namespaceName = nameParts.slice(0, -1).join('.').toLowerCase();

        const statementHandler = (statement: NamespaceStatement) => {
            if (!location && statement.getName(ParseMode.BrighterScript).toLowerCase() === namespaceName) {
                const namespaceItemStatementHandler = (statement: ClassStatement | FunctionStatement) => {
                    if (!location && statement.tokens.name.text.toLowerCase() === endName) {
                        const uri = util.pathToUri(file.srcPath);
                        location = util.createLocationFromRange(uri, util.getLocation(statement)?.range);
                    }
                };

                file.parser.ast.walk(createVisitor({
                    ClassStatement: namespaceItemStatementHandler,
                    FunctionStatement: namespaceItemStatementHandler
                }), {
                    walkMode: WalkMode.visitStatements
                });

            }
        };

        file.parser.ast.walk(createVisitor({
            NamespaceStatement: statementHandler
        }), {
            walkMode: WalkMode.visitStatements
        });

        return location;
    }

    private xmlFileGetDefinition(file: XmlFile) {
        //if the position is within the file's parent component name
        if (
            isXmlFile(file) &&
            file.parentComponent &&
            file.parentComponentName &&
            util.rangeContains(file.parentComponentName.location?.range, this.event.position)
        ) {
            this.event.definitions.push({
                range: util.createRange(0, 0, 0, 0),
                uri: util.pathToUri(file.parentComponent.srcPath)
            });
            return;
        }

        // Generic XML attribute value path resolution.
        // Walk the entire component tree (component attributes, script tags, children nodes,
        // customization nodes) and return a definition for the first attribute value that
        // looks like a file path and resolves to a known file.
        const component = file.ast?.componentElement;
        if (!component) {
            return;
        }

        // Component-level attributes (e.g. extends="...")
        if (this.xmlGetFilePathDefinitionFromAttributes(component.attributes, file.pkgPath)) {
            return;
        }
        // <script> tags (uri="...")
        for (const script of component.scriptElements ?? []) {
            if (this.xmlGetFilePathDefinitionFromAttributes(script.attributes, file.pkgPath)) {
                return;
            }
        }
        // Nodes inside <children>
        const childrenElement = component.childrenElement;
        if (childrenElement && this.xmlWalkNodeForFilePath(childrenElement, file.pkgPath)) {
            return;
        }
        // <Customization> nodes
        for (const custom of component.customizationElements ?? []) {
            if (this.xmlWalkNodeForFilePath(custom, file.pkgPath)) {
                return;
            }
        }
    }

    /**
     * Check all attributes on an XML element for an attribute value that looks like a file path
     * and whose range contains the cursor position.  Returns true and pushes a definition when a
     * match is found.
     * For XML, we attempt to resolve every attribute value (no prefix requirement) since most
     * non-path values (e.g. name="MainScene") will simply not resolve to a known file.
     */
    private xmlGetFilePathDefinitionFromAttributes(attributes: SGAttribute[] | undefined, pkgPath: string): boolean {
        for (const attr of attributes ?? []) {
            const valueRange = attr.tokens.value?.location?.range;
            if (valueRange && util.rangeContains(valueRange, this.event.position)) {
                const attrValue = attr.value;
                if (!attrValue) {
                    continue;
                }
                const link = this.tryGetFilePathLocationLink(attrValue, pkgPath, valueRange);
                if (link) {
                    this.event.definitions.push(link);
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * Recursively walk an SGNode and its children looking for an attribute value that looks like a
     * file path at the cursor position.  Returns true and pushes a definition on first match.
     */
    private xmlWalkNodeForFilePath(node: SGElement, pkgPath: string): boolean {
        if (this.xmlGetFilePathDefinitionFromAttributes(node.attributes, pkgPath)) {
            return true;
        }
        for (const child of node.elements ?? []) {
            if (this.xmlWalkNodeForFilePath(child, pkgPath)) {
                return true;
            }
        }
        return false;
    }
}
