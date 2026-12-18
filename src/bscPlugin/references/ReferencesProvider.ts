import type { BrsFile } from '../../files/BrsFile';
import type { ProvideReferencesEvent } from '../../interfaces';
import type { Location, Range } from 'vscode-languageserver-protocol';
import util from '../../util';
import { WalkMode, createVisitor } from '../../astUtils/visitors';
import type { XmlFile } from '../../files/XmlFile';
import type { AstNode } from '../../parser/AstNode';
import { isBrsFile, isFunctionExpression, isXmlFile } from '../../astUtils/reflection';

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
     * For a position in a BrsFile, get the location where the token at that position was defined
     */
    private brsFileGetReferences(file: BrsFile): void {

        const callSiteToken = file.getTokenAt(this.event.position);

        //there's no token at this position (i.e. the cursor is past the end of a line), so there's nothing to search for
        if (!callSiteToken) {
            return;
        }

        const searchFor = callSiteToken.text.toLowerCase();

        const scopes = this.event.program.getScopesForFile(file);

        const includeDeclaration = this.event.includeDeclaration ?? true;

        //track processed files across all scopes. A file's references are the same no matter which
        //scope it was reached through, so walking it once per scope would emit duplicate results
        const processedFiles = new Set<BrsFile>();

        for (const scope of scopes) {
            for (const file of scope.getAllFiles()) {
                if (!isBrsFile(file) || processedFiles.has(file)) {
                    continue;
                }
                processedFiles.add(file);
                const uri = util.pathToUri(file.srcPath);

                //functions that already have a declaration for the searched name. A variable is declared by a
                //function parameter, or otherwise by the first assignment to it within its function.
                //The walk visits parameters before the body, and the body in source order, so the first hit wins
                const declaredIn = new Set<AstNode>();
                const addDeclaration = (node: AstNode, range: Range) => {
                    const func = node.findAncestor(isFunctionExpression) ?? file.ast;
                    if (declaredIn.has(func)) {
                        //already declared, so this is just a write to the variable
                        this.event.references.push(util.createLocation(uri, range));
                    } else {
                        declaredIn.add(func);
                        if (includeDeclaration) {
                            this.event.references.push(util.createLocation(uri, range));
                        }
                    }
                };

                file.ast.walk(createVisitor({
                    FunctionParameterExpression: (p) => {
                        if (p.name?.text?.toLowerCase() === searchFor) {
                            addDeclaration(p, p.name.range);
                        }
                    },
                    AssignmentStatement: (s) => {
                        if (s.name?.text?.toLowerCase() === searchFor) {
                            addDeclaration(s, s.name.range);
                        }
                    },
                    VariableExpression: (e) => {
                        if (e.name?.text?.toLowerCase() === searchFor) {
                            this.event.references.push(util.createLocation(uri, e.range));
                        }
                    }
                }), {
                    walkMode: WalkMode.visitAllRecursive
                });
            }
        }
    }

    private xmlFileGetReferences(file: XmlFile) {

    }
}
