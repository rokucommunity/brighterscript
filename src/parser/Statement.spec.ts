import { expect } from '../chai-config.spec';
import { NamespaceStatement, ClassStatement } from './Statement';
import { AssignmentStatement, Block, Body, CatchStatement, DottedSetStatement, EmptyStatement, EndStatement, ExitStatement, ExpressionStatement, ForEachStatement, ForStatement, FunctionStatement, GotoStatement, IfStatement, ImportStatement, IncrementStatement, IndexedSetStatement, LabelStatement, LibraryStatement, PrintStatement, ReturnStatement, StopStatement, ThrowStatement, TryCatchStatement, WhileStatement } from './Statement';
import { ParseMode, Parser } from './Parser';
import { WalkMode } from '../astUtils/visitors';
import { isClassStatement, isFieldStatement, isNamespaceStatement } from '../astUtils/reflection';
import { Program } from '../Program';
import { trim } from '../testHelpers.spec';
import type { BrsFile } from '../files/BrsFile';
import { tempDir } from '../testHelpers.spec';
import { bscFactory } from '../factory/BscFactory';
import { TokenKind } from '../lexer/TokenKind';
import { FunctionExpression } from './Expression';
import type { AstNode } from './AstNode';
import type { FieldStatement } from './Statement';
import type { TypeChainEntry } from '../interfaces';
import { SymbolTypeFlag } from '../SymbolTypeFlag';

describe('Statement', () => {
    let program: Program;
    beforeEach(() => {
        program = new Program({
            cwd: tempDir
        });
    });
    describe('EmptyStatement', () => {
        it('returns empty array for transpile', () => {
            const statement = new EmptyStatement();
            expect(statement.transpile({} as any)).to.eql([]);
        });
        it('does nothing for walkAll', () => {
            const statement = new EmptyStatement();
            statement.walk(() => {
                expect(true).to.be.false;
            }, { walkMode: WalkMode.visitAllRecursive });
        });
    });

    describe('Body', () => {
        it('initializes statements array if none provided', () => {
            const body = new Body({});
            expect(body.statements).to.eql([]);
        });
    });

    describe('NamespaceStatement', () => {
        it('getName() works', () => {
            const parser = Parser.parse(`
                namespace NameA.NameB
                end namespace
            `);
            const statement = parser.ast.statements[0] as NamespaceStatement;
            expect(statement.getName(ParseMode.BrighterScript)).to.equal('NameA.NameB');
            expect(statement.getName(ParseMode.BrightScript)).to.equal('NameA_NameB');
        });

        it('getName() works', () => {
            program.setFile<BrsFile>('source/main.brs', `
                namespace NameA
                    namespace NameB
                        sub main()
                        end sub
                    end namespace
                end namespace
            `);
            program.validate();
            let node = program.getFile<BrsFile>('source/main.brs')!.ast.findChild<NamespaceStatement>(isNamespaceStatement);
            while (node!.findChild(isNamespaceStatement)) {
                node = node!.findChild<NamespaceStatement>(isNamespaceStatement);
            }
            expect(node!.getName(ParseMode.BrighterScript)).to.equal('NameA.NameB');
            expect(node!.getName(ParseMode.BrightScript)).to.equal('NameA_NameB');
        });
    });

    describe('ClassStatement', () => {
        describe('getName', () => {
            it('handles null namespace name', () => {
                const file = program.setFile<BrsFile>('source/lib.bs', `
                    class Animal
                    end class
                `);
                program.validate();
                const stmt = file.ast.findChildren<ClassStatement>(isClassStatement)[0];
                expect(stmt.getName(ParseMode.BrightScript)).to.equal('Animal');
                expect(stmt.getName(ParseMode.BrighterScript)).to.equal('Animal');
            });
            it('handles namespaces', () => {
                const file = program.setFile<BrsFile>('source/lib.bs', `
                    namespace NameA
                        class Animal
                        end class
                    end namespace
                `);
                program.validate();
                const stmt = file.ast.findChildren<ClassStatement>(isClassStatement)[0];
                expect(stmt.getName(ParseMode.BrightScript)).to.equal('NameA_Animal');
                expect(stmt.getName(ParseMode.BrighterScript)).to.equal('NameA.Animal');
            });
        });
    });

    describe('FieldStatement', () => {
        describe('getType', () => {
            function getFieldTypeChain(source: string) {
                const file = program.setFile<BrsFile>('source/lib.bs', source);
                program.validate();
                const field = file.ast.findChild<FieldStatement>(isFieldStatement);
                const typeChain: TypeChainEntry[] = [];
                field.getType({ flags: SymbolTypeFlag.runtime, typeChain: typeChain });
                return typeChain.map(x => x.name);
            }

            it('only adds the type expression to the type chain when there is one', () => {
                expect(getFieldTypeChain(`
                    namespace Alpha
                        interface Vector
                            x as float
                        end interface
                        function create() as Vector
                            return { x: 0 }
                        end function
                    end namespace
                    class Thing
                        offset as Alpha.Vector = Alpha.create()
                    end class
                `)).to.eql(['Alpha', 'Vector']);
            });

            it('adds the initial value to the type chain when there is no type expression', () => {
                expect(getFieldTypeChain(`
                    namespace Alpha
                        function create() as integer
                            return 1
                        end function
                    end namespace
                    class Thing
                        offset = Alpha.create()
                    end class
                `)).to.eql(['Alpha', 'create']);
            });
        });
    });

    describe('very large transpile output', () => {
        //spreading a huge array into a function call (i.e. `result.push(...items)`) throws "Maximum call stack size exceeded"
        //once it holds more than ~120k items, so these tests produce well over that for a single node
        const statementCount = 50_000;
        const methodCount = 30_000;

        function makeStatements(count: number) {
            const lines = [] as string[];
            for (let i = 0; i < count; i++) {
                lines.push(`print ${i}`);
            }
            return lines.join('\n');
        }

        async function transpile(source: string) {
            program.setFile('source/main.bs', source);
            return (await program.getTranspiledFileContents('source/main.bs')).code;
        }

        it('transpiles a class with a very large number of methods inside a namespace', async function() {
            this.timeout(20_000);
            const methods = [] as string[];
            for (let i = 0; i < methodCount; i++) {
                methods.push(`sub method${i}()\nend sub`);
            }
            const code = await transpile(`namespace alpha\nclass Big\n${methods.join('\n')}\nend class\nend namespace`);
            expect(code).to.include(`sub __alpha_Big_method_method${methodCount - 1}()`);
            expect(code).to.include(`instance.method${methodCount - 1} = __alpha_Big_method_method${methodCount - 1}`);
            expect(code).to.include('function alpha_Big()');
        });

        it('transpiles a function with a very large body', async function() {
            this.timeout(20_000);
            const code = await transpile(`sub main()\n${makeStatements(statementCount)}\nend sub`);
            expect(code).to.include(`print ${statementCount - 1}`);
        });

        it('transpiles a for loop with a very large body', async function() {
            this.timeout(20_000);
            const code = await transpile(`sub main()\nfor i = 0 to 1\n${makeStatements(statementCount)}\nend for\nend sub`);
            expect(code).to.include(`print ${statementCount - 1}`);
        });

        it('transpiles a for each loop with a very large body', async function() {
            this.timeout(20_000);
            const code = await transpile(`sub main()\nfor each item in []\n${makeStatements(statementCount)}\nend for\nend sub`);
            expect(code).to.include(`print ${statementCount - 1}`);
        });

        it('transpiles a while loop with a very large body', async function() {
            this.timeout(20_000);
            const code = await transpile(`sub main()\nwhile true\n${makeStatements(statementCount)}\nend while\nend sub`);
            expect(code).to.include(`print ${statementCount - 1}`);
        });

        it('transpiles an else branch with a very large body', async function() {
            this.timeout(20_000);
            const code = await transpile(`sub main()\nif true then\nprint "then"\nelse\n${makeStatements(statementCount)}\nend if\nend sub`);
            expect(code).to.include(`print ${statementCount - 1}`);
        });

        it('transpiles a try/catch with a very large body', async function() {
            this.timeout(20_000);
            const code = await transpile(`sub main()\ntry\n${makeStatements(statementCount)}\ncatch e\nend try\nend sub`);
            expect(code).to.include(`print ${statementCount - 1}`);
        });

        it('transpiles a conditional compile else branch with a very large body', async function() {
            this.timeout(20_000);
            const code = await transpile(`#const DEBUG = true\nsub main()\n#if DEBUG\nprint "debug"\n#else\n${makeStatements(statementCount)}\n#end if\nend sub`);
            expect(code).to.include(`print ${statementCount - 1}`);
        });

        it('transpiles a select case with a very large case body', async function() {
            this.timeout(20_000);
            const code = await transpile(`sub main()\nselect case 1\ncase 1\n${makeStatements(statementCount)}\ncase else\nprint "else"\nend select\nend sub`);
            expect(code).to.include(`print ${statementCount - 1}`);
        });

        it('transpiles a class with a very large number of methods inside a conditional compile block', async function() {
            this.timeout(20_000);
            const methods = [] as string[];
            for (let i = 0; i < methodCount; i++) {
                methods.push(`sub method${i}()\nend sub`);
            }
            const code = await transpile(`#const DEBUG = true\nclass Big\n#if DEBUG\n${methods.join('\n')}\n#end if\nend class`);
            expect(code).to.include(`sub __Big_method_method${methodCount - 1}()`);
            expect(code).to.include(`instance.method${methodCount - 1} = __Big_method_method${methodCount - 1}`);
        });
    });

    describe('ImportStatement', () => {
        describe('getTypedef', () => {
            it('changes .bs file extensions to .brs', () => {
                const file = program.setFile<BrsFile>('source/main.bs', `
                    import "lib1.bs"
                    import "pkg:/source/lib2.bs"
                `);

                expect(
                    trim`${file.getTypedef()}`
                ).to.eql(trim`
                    import "lib1.brs"
                    import "pkg:/source/lib2.brs"
                `);
            });
        });
    });

    describe('all Statements', () => {

        let allStatements: AstNode[] = [];

        beforeEach(() => {
            const ident = bscFactory.ast.brs.createToken(TokenKind.Identifier, 'a');
            const expr = bscFactory.ast.brs.createStringLiteral('');
            const token = bscFactory.ast.brs.createToken(TokenKind.StringLiteral, '');
            const body = new Body({ statements: [] });
            const assignment = new AssignmentStatement({ equals: undefined, name: ident, value: expr });
            const block = new Block({ statements: [] });
            const expression = new ExpressionStatement({ expression: expr });
            const exitFor = new ExitStatement({ exit: token, loopType: token });
            const exitWhile = new ExitStatement({ exit: token, loopType: token });
            const funs = new FunctionStatement({
                name: ident,
                func: new FunctionExpression({
                    parameters: [],
                    body: block,
                    functionType: token,
                    leftParen: token,
                    rightParen: token,
                    endFunctionType: token
                })
            });
            const ifs = new IfStatement({ if: token, condition: expr, thenBranch: block });
            const increment = new IncrementStatement({ value: expr, operator: token });
            const print = new PrintStatement({ print: token, expressions: [] });
            const gotos = new GotoStatement({ goto: token, label: token });
            const labels = new LabelStatement({ name: ident, colon: token });
            const returns = new ReturnStatement({ return: token });
            const ends = new EndStatement({ end: token });
            const stop = new StopStatement({ stop: token });
            const fors = new ForStatement({ for: token, counterDeclaration: assignment, to: token, finalValue: expr, body: block, endFor: token, step: token, increment: expr });
            const foreach = new ForEachStatement({ forEach: token, in: token, endFor: token, item: token, target: expr, body: block });
            const whiles = new WhileStatement({ while: token, endWhile: token, condition: expr, body: block });
            const dottedSet = new DottedSetStatement({ obj: expr, name: ident, value: expr });
            const indexedSet = new IndexedSetStatement({ obj: expr, indexes: [expr], value: expr, openingSquare: token, closingSquare: token });
            const library = new LibraryStatement({ library: token, filePath: token });
            const namespace = new NamespaceStatement({ namespace: token, nameExpression: bscFactory.ast.brs.createVariableExpression({ name: 'a' }), body: body, endNamespace: token });
            const cls = new ClassStatement({ class: token, name: ident, body: [], endClass: token });
            const imports = new ImportStatement({ import: token, path: token });
            const catchStmt = new CatchStatement({ catch: token, exceptionVariableExpression: bscFactory.ast.brs.createVariableExpression({ name: 'e' }), catchBranch: block });
            const tryCatch = new TryCatchStatement({ try: token, tryBranch: block, catchStatement: catchStmt });
            const throwSt = new ThrowStatement({ throw: bscFactory.ast.brs.createToken(TokenKind.Throw) });

            allStatements = [
                expression,
                exitFor,
                exitWhile,
                funs,
                ifs,
                increment,
                print,
                gotos,
                labels,
                returns,
                ends,
                stop,
                fors,
                foreach,
                whiles,
                dottedSet,
                indexedSet,
                library,
                namespace,
                cls,
                imports,
                catchStmt,
                tryCatch,
                throwSt
            ];

        });

        it('has editable leading trivia', () => {
            for (const stmt of allStatements) {
                const beforeTrivia = stmt.leadingTrivia;
                expect(beforeTrivia.length, `${stmt.kind} already has leading trivia`).to.eq(0);
                stmt.leadingTrivia.push(bscFactory.ast.brs.createToken(TokenKind.Comment, 'This is an added comment'));
                const afterComments = stmt.leadingTrivia.filter(t => t.kind === TokenKind.Comment);
                expect(afterComments.length, `${stmt.kind} leading trivia was not edited`).to.eq(1);
                expect(afterComments[0].text, `${stmt.kind} leading trivia was not edited`).to.eq('This is an added comment');
                stmt.leadingTrivia.pop();
            }
        });

    });

});
