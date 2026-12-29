import { expect } from '../../chai-config.spec';
import { Program } from '../../Program';
import util, { standardizePath as s } from '../../util';
import { CompletionItemKind, Position, Range } from 'vscode-languageserver';
import { createSandbox } from 'sinon';
import { expectCompletionsExcludes, expectCompletionsIncludes, tempDir, rootDir, outDir, trim, expectZeroDiagnostics } from '../../testHelpers.spec';
import { XmlFile } from '../../files/XmlFile';
import { Keywords } from '../../lexer/TokenKind';
import { CompletionsProcessor } from './CompletionsProcessor';
import * as pick from 'object.pick';
import { BrsFile } from '../../files/BrsFile';
import type { ResolvedFilesArrayEntry } from '../../BsConfig';
import * as fsExtra from 'fs-extra';
import { isAssignmentStatement, isFunctionExpression } from '../../astUtils/reflection';
import type { AssignmentStatement } from '../../parser/Statement';
import type { FunctionExpression } from '../../parser/Expression';

describe('CompletionsProcessor', () => {
    let program: Program;
    let sinon = createSandbox();

    beforeEach(() => {
        fsExtra.emptyDirSync(tempDir);
        fsExtra.ensureDirSync(rootDir);
        fsExtra.ensureDirSync(outDir);
        program = new Program({ rootDir: rootDir });
    });
    afterEach(() => {
        sinon.restore();
        program.dispose();
    });

    describe('getCompletions - Program.spec', () => {
        it('includes `for each` variable', () => {
            program.setFile('source/main.brs', `
                sub main()
                    items = [1, 2, 3]
                    for each thing in items
                        t =
                    end for
                end sub
            `);
            program.validate();
            let completions = program.getCompletions(`${rootDir}/source/main.brs`, Position.create(4, 28)).map(x => x.label);
            expect(completions).to.include('thing');
        });

        it('only lists declared members after a dot on a type with an index signature', () => {
            program.setFile('source/main.bs', `
                interface MovieList
                    [movieId as string] as string
                    name as string
                end interface
                sub test(list as MovieList)
                    thing = list.
                end sub
            `);
            program.validate();
            const completions = program.getCompletions(`${rootDir}/source/main.bs`, Position.create(6, 33));
            expect(completions.map(x => x.label)).to.include('name');
            expect(completions.map(x => x.label)).not.to.include('movieId');
        });

        it('finds enum member after dot', () => {
            program.setFile('source/main.bs', `
                sub test()
                    thing = alpha.Direction.
                end sub
                namespace alpha
                    enum Direction
                        up
                    end enum
                end namespace
            `);
            program.validate();
            const completions = program.getCompletions(`${rootDir}/source/main.bs`, Position.create(2, 44));
            expect(completions.map(x => ({ kind: x.kind, label: x.label }))).to.eql([{
                label: 'up',
                kind: CompletionItemKind.EnumMember
            }]);
        });

        it('finds enum member after dot in if statement', () => {
            program.setFile('source/main.bs', `
                sub test()
                    if alpha.beta. then
                    end if
                end sub
                namespace alpha.beta
                    const isEnabled = true
                end namespace
            `);
            program.validate();
            const completions = program.getCompletions(`${rootDir}/source/main.bs`, Position.create(2, 34));
            expect(completions.map(x => ({ kind: x.kind, label: x.label }))).to.eql([{
                label: 'isEnabled',
                kind: CompletionItemKind.Constant
            }]);
        });

        it('includes `for` variable', () => {
            program.setFile('source/main.brs', `
                sub main()
                    for i = 0 to 10
                        t =
                    end for
                end sub
            `);
            program.validate();
            let completions = program.getCompletions(`${rootDir}/source/main.brs`, Position.create(3, 28)).map(x => x.label);
            expect(completions).to.include('i');
        });

        it('should include first-level namespace names for brighterscript files', () => {
            program.setFile('source/main.bs', `
                namespace NameA.NameB.NameC
                    sub DoSomething()
                    end sub
                end namespace
                sub main()
                    print
                end sub
            `);
            program.validate();
            // print |
            const completions = program.getCompletions(`${rootDir}/source/main.bs`, Position.create(6, 25));
            expectCompletionsIncludes(completions, [{
                label: 'NameA',
                kind: CompletionItemKind.Module
            }]);
            expectCompletionsExcludes(completions, [{
                label: 'NameB',
                kind: CompletionItemKind.Module
            }, {
                label: 'NameA.NameB',
                kind: CompletionItemKind.Module
            }, {
                label: 'NameA.NameB.NameC',
                kind: CompletionItemKind.Module
            }, {
                label: 'NameA.NameB.NameC.DoSomething',
                kind: CompletionItemKind.Module
            }]);
        });

        it('resolves completions for namespaces with next namespace part for brighterscript file', () => {
            program.setFile('source/main.bs', `
                namespace NameA.NameB.NameC
                    sub DoSomething()
                    end sub
                end namespace
                sub main()
                    NameA.
                end sub
            `);
            program.validate();
            let completions = program.getCompletions(`${rootDir}/source/main.bs`, Position.create(6, 26)).map(x => x.label);
            expect(completions).to.include('NameB');
            expect(completions).not.to.include('NameA');
            expect(completions).not.to.include('NameA.NameB');
            expect(completions).not.to.include('NameA.NameB.NameC');
            expect(completions).not.to.include('NameA.NameB.NameC.DoSomething');
        });

        it('finds namespace members for brighterscript file', () => {
            program.setFile('source/main.bs', `
                sub main()
                    NameA.
                    NameA.NameB.
                    NameA.NameB.NameC.
                end sub
                namespace NameA
                    sub alertA()
                    end sub
                end namespace
                namespace NameA
                    sub info()
                    end sub
                end namespace
                namespace NameA.NameB
                    sub alertB()
                    end sub
                end namespace
                namespace NameA.NameB.NameC
                    sub alertC()
                    end sub
                end namespace
            `);
            program.validate();
            expect(
                program.getCompletions(`${rootDir}/source/main.bs`, Position.create(2, 26)).map(x => x.label).sort()
            ).to.eql(['NameB', 'alertA', 'info']);

            expect(
                program.getCompletions(`${rootDir}/source/main.bs`, Position.create(3, 32)).map(x => x.label).sort()
            ).to.eql(['NameC', 'alertB']);

            expect(
                program.getCompletions(`${rootDir}/source/main.bs`, Position.create(4, 38)).map(x => x.label).sort()
            ).to.eql(['alertC']);
        });

        it('finds namespace members for classes', () => {
            program.setFile('source/main.bs', `
                sub main()
                    NameA.
                    NameA.NameB.
                    NameA.NameB.NameC.
                end sub
                namespace NameA
                    sub alertA()
                    end sub
                end namespace
                namespace NameA
                    sub info()
                    end sub
                    class MyClassA
                    end class
                end namespace
                namespace NameA.NameB
                    sub alertB()
                    end sub
                    class MyClassB
                    end class
                end namespace
                namespace NameA.NameB.NameC
                    sub alertC()
                    end sub
                end namespace
            `);
            program.validate();
            expect(
                program.getCompletions(`${rootDir}/source/main.bs`, Position.create(2, 26)).map(x => x.label).sort()
            ).to.eql(['MyClassA', 'NameB', 'alertA', 'info']);

            expect(
                program.getCompletions(`${rootDir}/source/main.bs`, Position.create(3, 32)).map(x => x.label).sort()
            ).to.eql(['MyClassB', 'NameC', 'alertB']);

            expect(
                program.getCompletions(`${rootDir}/source/main.bs`, Position.create(4, 38)).map(x => x.label).sort()
            ).to.eql(['alertC']);
        });

        it('finds only namespaces that have classes, when new keyword is used', () => {
            program.setFile('source/main.bs', `
                sub main()
                    a = new NameA.
                    b = new NameA.NameB.
                    c = new NameA.NameB.NameC.
                end sub
                namespace NameA
                    sub alertA()
                    end sub
                end namespace
                namespace NameA
                    sub info()
                    end sub
                    class MyClassA
                    end class
                end namespace
                namespace NameA.NoClassA
                end namespace
                namespace NameA.NoClassB
                end namespace
                namespace NameA.NameB
                    sub alertB()
                    end sub
                    class MyClassB
                    end class
                end namespace
                namespace NameA.NameB.NoClass
                end namespace
                namespace NameA.NameB.NameC
                    sub alertC()
                    end sub
                end namespace
            `);
            program.validate();
            expect(
                program.getCompletions(`${rootDir}/source/main.bs`, Position.create(2, 34)).map(x => x.label).sort()
            ).to.eql(['MyClassA', 'NameB']);

            expect(
                program.getCompletions(`${rootDir}/source/main.bs`, Position.create(3, 40)).map(x => x.label).sort()
            ).to.eql(['MyClassB']);

            expect(
                program.getCompletions(`${rootDir}/source/main.bs`, Position.create(4, 46)).map(x => x.label).sort()
            ).to.be.empty;
        });

        it('should include translated namespace function names for brightscript files', () => {
            program.setFile('source/main.bs', `
                namespace NameA.NameB.NameC
                    sub DoSomething()
                    end sub
                end namespace
            `);
            program.setFile('source/lib.brs', `
                sub test()

                end sub
            `);
            program.validate();
            let completions = program.getCompletions(`${rootDir}/source/lib.brs`, Position.create(2, 23));
            expect(completions.map(x => x.label)).to.include('NameA_NameB_NameC_DoSomething');
        });

        it('includes global completions for file with no scope', () => {
            program.setFile('source/main.brs', `
                function Main()
                    age = 1
                end function
            `);
            program.validate();
            let completions = program.getCompletions('source/main.brs', Position.create(2, 21));
            expect(completions.filter(x => x.label.toLowerCase() === 'abs')).to.be.lengthOf(1);
        });

        it('filters out text results for top-level function statements', () => {
            program.setFile('source/main.brs', `
                function Main()
                    age = 1
                end function
            `);
            program.validate();
            let completions = program.getCompletions(`${rootDir}/source/main.brs`, Position.create(2, 21));
            expect(completions.filter(x => x.label === 'Main')).to.be.lengthOf(1);
        });

        it('does not filter text results for object properties used in conditional statements', () => {
            program.setFile('source/main.brs', `
                sub Main()
                    p.
                end sub
                sub SayHello()
                    person = {}
                    if person.isAlive then
                        print "Hello"
                    end if
                end sub
            `);
            program.validate();
            let completions = program.getCompletions(`${rootDir}/source/main.brs`, Position.create(2, 22));
            expect(completions.filter(x => x.label === 'isAlive')).to.be.lengthOf(1);
        });

        it('does not filter text results for object properties used in assignments', () => {
            program.setFile('source/main.brs', `
                sub Main()
                    p.
                end sub
                sub SayHello()
                   person = {}
                   localVar = person.name
                end sub
            `);
            program.validate();
            let completions = program.getCompletions(`${rootDir}/source/main.brs`, Position.create(2, 22));
            expect(completions.filter(x => x.label === 'name')).to.be.lengthOf(1);
        });

        it('does not filter text results for object properties', () => {
            program.setFile('source/main.brs', `
                sub Main()
                    p.
                end sub
                sub SayHello()
                   person = {}
                   person.name = "bob"
                end sub
            `);
            program.validate();
            let completions = program.getCompletions(`${rootDir}/source/main.brs`, Position.create(2, 22));
            expect(completions.filter(x => x.label === 'name')).to.be.lengthOf(1);
        });

        it('filters out text results for local vars used in conditional statements', () => {
            program.setFile('source/main.brs', `
                sub Main()

                end sub
                sub SayHello()
                    isTrue = true
                    if isTrue then
                        print "is true"
                    end if
                end sub
            `);
            program.validate();
            let completions = program.getCompletions(`${rootDir}/source/main.brs`, Position.create(2, 10));
            expect(completions.filter(x => x.label === 'isTrue')).to.be.lengthOf(0);
        });

        it('filters out text results for local variable assignments', () => {
            program.setFile('source/main.brs', `
                sub Main()

                end sub
                sub SayHello()
                    message = "Hello"
                end sub
            `);
            let completions = program.getCompletions(`${rootDir}/source/main.brs`, Position.create(2, 10));
            expect(completions.filter(x => x.label === 'message')).to.be.lengthOf(0);
        });

        it('filters out text results for local variables used in assignments', () => {
            program.setFile('source/main.brs', `
                sub Main()

                end sub
                sub SayHello()
                    message = "Hello"
                    otherVar = message
                end sub
            `);
            program.validate();
            let completions = program.getCompletions(`${rootDir}/source/main.brs`, Position.create(2, 10));
            expect(completions.filter(x => x.label === 'message')).to.be.lengthOf(0);
        });

        it('does not suggest local variables when initiated to the right of a period', () => {
            program.setFile('source/main.brs', `
                function Main()
                    helloMessage = "jack"
                    person.hello
                end function
            `);
            let completions = program.getCompletions(`${rootDir}/source/main.brs`, Position.create(3, 32));
            expect(completions.filter(x => x.kind === CompletionItemKind.Variable).map(x => x.label)).not.to.contain('helloMessage');
        });

        it('finds all file paths when initiated on xml uri', () => {
            let xmlPath = s`${rootDir}/components/component1.xml`;
            program.setFile('components/component1.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="HeroScene" extends="Scene">
                    <script type="text/brightscript" uri="" />
                </component>
            `);
            program.setFile('components/component1.brs', '');
            program.validate();
            let completions = program.getCompletions(xmlPath, Position.create(2, 42));
            expect(completions[0]).to.include({
                kind: CompletionItemKind.File,
                label: 'component1.brs'
            });
            expect(completions[1]).to.include({
                kind: CompletionItemKind.File,
                label: 'pkg:/components/component1.brs'
            });
            //it should NOT include the global methods
            expect(completions).to.be.lengthOf(2);
        });

        it('get all functions and properties in scope when doing any dotted get on non m', () => {
            program.setFile('source/main.bs', `
                sub main()
                    thing.anonPropA = "foo"
                    thing.anonPropB = "bar"
                    thing.person
                end sub
                class MyClassA
                    personName = "rafa"
                    personAName = "rafaA"
                    function personAMethodA()
                    end function
                    function personAMethodB()
                    end function
                end class
                namespace NameA
                    sub alertA()
                    end sub
                end namespace
                namespace NameA.NameB
                    sub alertB()
                    end sub
                    class MyClassB
                        personName = "roger"
                        personBName = "rogerB"
                        function personAMethodC()
                        end function
                        function personBMethodA()
                        end function
                        function personBMethodB()
                        end function
                    end class
                end namespace
                namespace NameA.NameB.NameC
                    sub alertC()
                    end sub
                end namespace
            `);
            program.validate();
            //note - we let the vscode extension do the filtering, so we still return everything; otherwise it exhibits strange behaviour in the IDE
            expect(
                (program.getCompletions(`${rootDir}/source/main.bs`, Position.create(4, 32))).map(x => x.label).sort()
            ).to.eql(['NameB', 'NameC', 'anonPropA', 'anonPropB', 'person', 'personAMethodA', 'personAMethodB', 'personAMethodC', 'personAName', 'personBMethodA', 'personBMethodB', 'personBName', 'personName']);
        });

        it('get all functions and properties relevant for m ', () => {
            program.setFile('source/main.bs', `
                class MyClassA
                    function new()
                        m.
                    end function
                    personName = "rafa"
                    personAName = "rafaA"
                    function personAMethodA()
                    end function
                    function personAMethodB()
                    end function
                end class
                class MyClassB
                    personName = "roger"
                    personBName = "rogerB"
                    function personAMethodC()
                    end function
                    function personBMethodA()
                    end function
                    function personBMethodB()
                    end function
                end class
                class MyClassC extends MyClassA
                    function new()
                        m.
                    end function
                    personCName = "rogerC"
                    function personCMethodC()
                    end function
                    function personCMethodA()
                    end function
                    function personCMethodB()
                    end function
                end class
                sub alertC()
                end sub
            `);
            program.validate();

            const myClassACompletions = program.getCompletions(`${rootDir}/source/main.bs`, Position.create(3, 26));
            // remove completions with sortText (they are built in methods), then sort the remaining labels
            const myClassACompletionsSorted = myClassACompletions.filter(x => !x.sortText).map(x => x.label).sort();
            expect(myClassACompletionsSorted).to.eql(['personAMethodA', 'personAMethodB', 'personAName', 'personName']);

            const myClassCCompletions = program.getCompletions(`${rootDir}/source/main.bs`, Position.create(24, 26));
            // remove completions with sortText (they are built in methods), then sort the remaining labels
            const myClassCCompletionsSorted = myClassCCompletions.filter(x => !x.sortText).map(x => x.label).sort();
            expect(myClassCCompletionsSorted).to.eql(['personAMethodA', 'personAMethodB', 'personAName', 'personCMethodA', 'personCMethodB', 'personCMethodC', 'personCName', 'personName']);
        });

        it.skip('include non-namespaced classes in the list of general output', () => {
            program.setFile('source/main.bs', `
                function regularFunc()
                    MyClass
                end function
                sub alertC()
                end sub
                class MyClassA
                end class
                class MyClassB
                end class
                class MyClassC extends MyClassA
                end class
            `);
            expect(
                (program.getCompletions(`${rootDir}/source/main.bs`, Position.create(3, 26))).map(x => x.label).sort()
            ).to.include.members(['MyClassA', 'MyClassB', 'MyClassC']);
        });

        it('only include classes when using new keyword', () => {
            program.setFile('source/main.bs', `
                class MyClassA
                end class
                class MyClassB
                end class
                class MyClassC extends MyClassA
                end class
                function regularFunc()
                    new MyClass
                end function
                sub alertC()
                end sub
            `);
            program.validate();
            expect(
                (program.getCompletions(`${rootDir}/source/main.bs`, Position.create(8, 29))).map(x => x.label).sort()
            ).to.eql(['MyClassA', 'MyClassB', 'MyClassC']);
        });

        it('gets completions when using callfunc invocation', () => {
            program.setFile('source/main.bs', `
                function doStuff(myNode)
                    myNode@.sayHello(1, 2)
                end function
            `);
            program.setFile('components/MyNode.bs', `
                function sayHello(text, text2)
                end function
            `);
            program.setFile<XmlFile>('components/MyNode.xml',
                trim`<?xml version="1.0" encoding="utf-8" ?>
            <component name="Component1" extends="Scene">
                <script type="text/brightscript" uri="pkg:/components/MyNode.bs" />
                <interface>
                    <function name="sayHello"/>
                </interface>
            </component>`);
            program.validate();
            expectZeroDiagnostics(program);

            expect(
                (program.getCompletions(`${rootDir}/source/main.bs`, Position.create(2, 30))).map(x => x.label).sort()
            ).to.eql(['sayHello']);
        });

        it('gets completions when using optional callfunc invocation', () => {
            program.setFile('source/main.bs', `
                function doStuff(myNode)
                    myNode?@.sayHello(1, 2)
                end function
            `);
            program.setFile('components/MyNode.bs', `
                function sayHello(text, text2)
                end function
            `);
            program.setFile<XmlFile>('components/MyNode.xml',
                trim`<?xml version="1.0" encoding="utf-8" ?>
            <component name="Component1" extends="Scene">
                <script type="text/brightscript" uri="pkg:/components/MyNode.bs" />
                <interface>
                    <function name="sayHello"/>
                </interface>
            </component>`);
            program.validate();
            expectZeroDiagnostics(program);

            expect(
                (program.getCompletions(`${rootDir}/source/main.bs`, Position.create(2, 31))).map(x => x.label).sort()
            ).to.eql(['sayHello']);
        });

        it('gets completions for callfunc invocation with multiple nodes', () => {
            program.setFile('source/main.bs', `
                function main()
                    myNode@.sayHello(arg1)
                end function
            `);
            program.setFile('components/MyNode.bs', `
                function sayHello(text, text2)
                end function
                function sayHello2(text, text2)
                end function
            `);
            program.setFile<XmlFile>('components/MyNode.xml',
                trim`<?xml version="1.0" encoding="utf-8" ?>
                <component name="Component1" extends="Scene">
                    <script type="text/brightscript" uri="pkg:/components/MyNode.bs" />
                    <interface>
                        <function name="sayHello"/>
                        <function name="sayHello2"/>
                    </interface>
                </component>`);
            program.setFile('components/MyNode2.bs', `
                function sayHello3(text, text2)
                end function
                function sayHello4(text, text2)
                end function
            `);
            program.setFile<XmlFile>('components/MyNode2.xml',
                trim`<?xml version="1.0" encoding="utf-8" ?>
                <component name="Component2" extends="Scene">
                    <script type="text/brightscript" uri="pkg:/components/MyNode2.bs" />
                    <interface>
                        <function name="sayHello3"/>
                        <function name="sayHello4"/>
                    </interface>
                </component>`);
            program.validate();

            expect(
                (program.getCompletions(`${rootDir}/source/main.bs`, Position.create(2, 30))).map(x => x.label).sort()
            ).to.eql(['sayHello', 'sayHello2', 'sayHello3', 'sayHello4']);
        });

        it('gets completions for callfunc invocation with multiple nodes and validates single code completion results', () => {
            program.setFile('source/main.bs', `
                function main()
                    ParentNode@.sayHello(arg1)
                end function
            `);
            program.setFile('components/ParentNode.bs', `
                function sayHello(text, text2)
                end function
            `);
            program.setFile<XmlFile>('components/ParentNode.xml',
                trim`<?xml version="1.0" encoding="utf-8" ?>
                <component name="ParentNode" extends="Scene">
                    <script type="text/brightscript" uri="pkg:/components/ParentNode.bs" />
                    <interface>
                        <function name="sayHello"/>
                    </interface>
                </component>`);
            program.setFile('components/ChildNode.bs', `
                function sayHello(text, text2)
                end function
            `);
            program.setFile<XmlFile>('components/ChildNode.xml',
                trim`<?xml version="1.0" encoding="utf-8" ?>
                <component name="ChildNode" extends="ParentNode">
                    <script type="text/brightscript" uri="pkg:/components/ChildNode.bs" />
                </component>`);
            program.validate();

            expect(
                (program.getCompletions(`${rootDir}/source/main.bs`, Position.create(2, 31))).map(x => x.label).sort()
            ).to.eql(['sayHello']);
        });

        it('gets completions for extended nodes with callfunc invocation - ensure overridden methods included', () => {
            program.setFile('source/main.bs', `
                function main()
                    myNode@.sayHello(arg1)
                end function
            `);
            program.setFile('components/MyNode.bs', `
                function sayHello(text, text2)
                end function
                function sayHello2(text, text2)
                end function
            `);
            program.setFile<XmlFile>('components/MyNode.xml',
                trim`<?xml version="1.0" encoding="utf-8" ?>
                <component name="Component1" extends="Scene">
                    <script type="text/brightscript" uri="pkg:/components/MyNode.bs" />
                    <interface>
                        <function name="sayHello"/>
                        <function name="sayHello2"/>
                    </interface>
                </component>`);
            program.setFile('components/MyNode2.bs', `
                function sayHello3(text, text2)
                end function
                function sayHello2(text, text2)
                end function
                function sayHello4(text, text2)
                end function
            `);
            program.setFile<XmlFile>('components/MyNode2.xml',
                trim`<?xml version="1.0" encoding="utf-8" ?>
                <component name="Component2" extends="Component1">
                    <script type="text/brightscript" uri="pkg:/components/MyNode2.bs" />
                    <interface>
                        <function name="sayHello3"/>
                        <function name="sayHello4"/>
                    </interface>
                </component>`);
            program.validate();

            expect(
                (program.getCompletions(`${rootDir}/source/main.bs`, Position.create(2, 30))).map(x => x.label).sort()
            ).to.eql(['sayHello', 'sayHello2', 'sayHello3', 'sayHello4']);
        });

        describe('getBrsFileCompletions', () => {
            it('does not crash on expression with missing range', () => {
                const file = program.setFile<BrsFile>('source/main.brs', `
                    sub main()
                        message = alpha
                    end sub
                `);
                const assignment = file.ast.findChild<AssignmentStatement>(isAssignmentStatement);
                // destroy the `range` for this value
                delete (assignment as any).value.range;

                const processor = new CompletionsProcessor({ scopes: [] } as any);
                expect(
                    // message = alpha|
                    processor['getBrsFileCompletions'](util.createPosition(2, 39), file, [])
                ).to.eql({ global: [], scoped: [] });
            });

            it('does not crash when functionExpression.body is undefined (somehow...)', () => {
                const file = program.setFile<BrsFile>('source/main.brs', `
                    sub main()
                        message = alpha
                    end sub
                `);
                const func = file.ast.findChild<FunctionExpression>(isFunctionExpression);
                // destroy the `body` for this value
                delete (func as any).body;

                const processor = new CompletionsProcessor({} as any);
                expect(
                    // message = alpha|
                    processor['getBrsFileCompletions'](util.createPosition(2, 39), file, program.getScopesForFile(file))
                ).to.eql({ global: [], scoped: [] });
            });
        });

        describe('getCompletions', () => {
            it('returns all functions in scope', () => {
                program.setFile('source/main.brs', `
                    sub Main()

                    end sub

                    sub ActionA()
                    end sub
                `);
                program.setFile('source/lib.brs', `
                    sub ActionB()
                    end sub
                `);

                program.validate();

                let completions = program
                    //get completions
                    .getCompletions(`${rootDir}/source/main.brs`, util.createPosition(2, 10))
                    //only keep the label property for this test
                    .map(x => pick(x, 'label'));

                expect(completions).to.deep.include({ label: 'Main' });
                expect(completions).to.deep.include({ label: 'ActionA' });
                expect(completions).to.deep.include({ label: 'ActionB' });
            });

            it('returns all variables in scope', () => {
                program.setFile('source/main.brs', `
                    sub Main()
                        name = "bob"
                        age = 20
                        shoeSize = 12.5
                    end sub
                    sub ActionA()
                    end sub
                `);
                program.setFile('source/lib.brs', `
                    sub ActionB()
                    end sub
                `);

                program.validate();

                let completions = program.getCompletions(`${rootDir}/source/main.brs`, util.createPosition(2, 24));
                let labels = completions.map(x => pick(x, 'label'));

                expect(labels).to.deep.include({ label: 'Main' });
                expect(labels).to.deep.include({ label: 'ActionA' });
                expect(labels).to.deep.include({ label: 'ActionB' });
                expect(labels).to.deep.include({ label: 'name' });
                expect(labels).to.deep.include({ label: 'age' });
                expect(labels).to.deep.include({ label: 'shoeSize' });
            });

            it('returns empty set when out of range', () => {
                const position = util.createPosition(99, 99);
                const mainFile = program.setFile('source/main.brs', '');
                let completions = program.getCompletions(`${rootDir}/source/main.brs`, position);
                const completionProcessor = new CompletionsProcessor({
                    program: program,
                    file: mainFile,
                    position: position,
                    scopes: [],
                    completions: []
                });
                program.validate();
                //get the name of all global completions
                const globalCompletions = program.globalScope.getAllFiles().flatMap((x) => {
                    return completionProcessor.getBrsFileCompletions(position, x as BrsFile, program.getScopesForFile(x)).global;
                }).map(x => x.label);
                //filter out completions from global scope
                completions = completions.filter(x => !globalCompletions.includes(x.label));
                expect(completions).to.be.empty;
            });

            it('finds parameters', () => {
                program.setFile('source/main.brs', `
                    sub Main(count = 1)
                        firstName = "bob"
                        age = 21
                        shoeSize = 10
                    end sub
                `);
                program.validate();
                let completions = program.getCompletions(`${rootDir}/source/main.brs`, Position.create(2, 10));
                let labels = completions.map(x => pick(x, 'label'));

                expect(labels).to.deep.include({ label: 'count' });
            });

            it('finds parameters when file is in multiple scopes', () => {
                program.setFile('source/main.bs', `
                    sub Main(count = 1)
                        firstName = "bob"
                        age = 21
                        shoeSize = 10
                    end sub
                `);

                program.setFile<XmlFile>('components/MyNode.xml',
                    trim`<?xml version="1.0" encoding="utf-8" ?>
                    <component name="Component2" extends="Component1">
                        <script type="text/brightscript" uri="pkg:/source/main.bs" />
                        <interface>
                            <function name="sayHello3"/>
                            <function name="sayHello4"/>
                        </interface>
                    </component>`);
                program.validate();
                let completions = program.getCompletions(`${rootDir}/source/main.bs`, Position.create(2, 10));
                let labels = completions.map(x => pick(x, 'label'));

                expect(labels).to.deep.include({ label: 'count' });
            });
        });
    });

    describe('getCompletions - BrsFile.spec', () => {
        it('does not crash for callfunc on a function call', () => {
            const file = program.setFile('source/main.brs', `
                sub main()
                    getManager()@.
                end sub
            `);
            program.validate();
            expect(() => {
                program.getCompletions(file.srcPath, util.createPosition(2, 34));
            }).not.to.throw;
        });

        it('suggests pkg paths in strings that match that criteria', () => {
            program.setFile('source/main.brs', `
                sub main()
                    print "pkg:"
                end sub
            `);
            program.validate();
            const result = program.getCompletions(`${rootDir}/source/main.brs`, Position.create(2, 31));
            const names = result.map(x => x.label);
            expect(names.sort()).to.eql([
                'pkg:/source/main.brs'
            ]);
        });

        it('suggests libpkg paths in strings that match that criteria', () => {
            program.setFile('source/main.brs', `
                sub main()
                    print "libpkg:"
                end sub
            `);
            program.validate();
            const result = program.getCompletions(`${rootDir}/source/main.brs`, Position.create(2, 31));
            const names = result.map(x => x.label);
            expect(names.sort()).to.eql([
                'libpkg:/source/main.brs'
            ]);
        });

        it('suggests pkg paths in template strings', () => {
            program.setFile('source/main.brs', `
                sub main()
                    print \`pkg:\`
                end sub
            `);
            program.validate();
            const result = program.getCompletions(`${rootDir}/source/main.brs`, Position.create(2, 31));
            const names = result.map(x => x.label);
            expect(names.sort()).to.eql([
                'pkg:/source/main.brs'
            ]);
        });

        it('waits for the file to be processed before collecting completions', () => {
            //eslint-disable-next-line @typescript-eslint/no-floating-promises
            program.setFile('source/main.brs', `
                sub Main()
                    print "hello"
                    Say
                end sub

                sub SayHello()
                end sub
            `);
            program.validate();
            let result = program.getCompletions(`${rootDir}/source/main.brs`, Position.create(3, 23));
            let names = result.map(x => x.label);
            expect(names).to.includes('Main');
            expect(names).to.includes('SayHello');
        });

        it('includes every type of item at base level', () => {
            program.setFile('source/main.bs', `
                sub main()
                    print
                end sub
                sub speak()
                end sub
                namespace stuff
                end namespace
                class Person
                end class
                enum Direction
                end enum
            `);
            program.validate();
            expectCompletionsIncludes(program.getCompletions('source/main.bs', util.createPosition(2, 26)), [{
                label: 'main',
                kind: CompletionItemKind.Function
            }, {
                label: 'speak',
                kind: CompletionItemKind.Function
            }, {
                label: 'stuff',
                kind: CompletionItemKind.Module
            }, {
                label: 'Person',
                kind: CompletionItemKind.Class
            }, {
                label: 'Direction',
                kind: CompletionItemKind.Enum
            }]);
        });

        describe('namespaces', () => {
            it('gets full namespace completions at any point through the leading identifier', () => {
                program.setFile('source/main.bs', `
                    sub main()
                        foo.bar
                    end sub

                    namespace foo.bar
                    end namespace

                    class Person
                    end class
                `);
                program.validate();
                const result = program.getCompletions(`${rootDir}/source/main.bs`, Position.create(2, 24)).map(x => x.label);
                expect(result).includes('main');
                expect(result).includes('foo');
                expect(result).includes('Person');
            });

            it('gets namespace completions', () => {
                program.setFile('source/main.bs', `
                    namespace foo.bar
                        function sayHello()
                        end function
                    end namespace

                    sub Main()
                        print "hello"
                        foo.ba
                        foo.bar.
                    end sub
                `);
                program.validate();
                let result = program.getCompletions(`${rootDir}/source/main.bs`, Position.create(8, 30));
                let names = result.map(x => x.label);
                expect(names).to.includes('bar');

                result = program.getCompletions(`${rootDir}/source/main.bs`, Position.create(9, 32));
                names = result.map(x => x.label);
                expect(names).to.includes('sayHello');
            });
        });

        it('always includes `m`', () => {
            program.setFile('source/main.brs', `
                sub Main()

                end sub
            `);
            program.validate();
            let result = program.getCompletions(`${rootDir}/source/main.brs`, Position.create(2, 23));
            let names = result.map(x => x.label);
            expect(names).to.contain('m');
        });

        it('does not fail for missing previousToken', () => {
            //add a single character to the file, and get completions after it
            program.setFile('source/main.brs', `i`);
            program.validate();
            expect(() => {
                program.getCompletions(`${rootDir}/source/main.brs`, Position.create(0, 1)).map(x => x.label);
            }).not.to.throw;
        });

        it.skip('includes all keywords`', () => {
            program.setFile('source/main.brs', `
                sub Main()

                end sub
            `);

            program.validate();
            let keywords = Object.keys(Keywords).filter(x => !x.includes(' '));

            //inside the function
            let result = program.getCompletions(`${rootDir}/source/main.brs`, Position.create(2, 23));
            let names = result.map(x => x.label);
            for (let keyword of keywords) {
                expect(names).to.include(keyword);
            }

            //outside the function
            result = program.getCompletions(`${rootDir}/source/main.brs`, Position.create(4, 8));
            names = result.map(x => x.label);
            for (let keyword of keywords) {
                expect(names).to.include(keyword);
            }
        });

        it('does not provide completions within a comment', () => {
            program.setFile('source/main.brs', `
                sub Main()
                    'some comment
                end sub
            `);

            program.validate();
            //inside the function
            let result = program.getCompletions(`${rootDir}/source/main.brs`, Position.create(2, 33));
            expect(result).to.be.lengthOf(0);
        });

        it('does not provide duplicate entries for variables', () => {
            program.setFile('source/main.brs', `
                sub Main()
                    name = "bob"
                    age = 12
                    name = "john"
                end sub
            `);
            program.validate();
            let result = program.getCompletions(`${rootDir}/source/main.brs`, Position.create(3, 23));

            let count = result.reduce((total, x) => {
                return x.label === 'name' ? total + 1 : total;
            }, 0);
            expect(count).to.equal(1);
        });

        it('does not include `as` and `string` text options when used in function params', () => {
            program.setFile('source/main.brs', `
                sub Main(name as string)

                end sub
            `);

            program.validate();
            let result = program.getCompletions(`${rootDir}/source/main.brs`, Position.create(2, 23));
            expect(result.filter(x => x.kind === CompletionItemKind.Text)).not.to.contain('as');
            expect(result.filter(x => x.kind === CompletionItemKind.Text)).not.to.contain('string');
        });

        it('does not provide intellisense results when inside a comment', () => {
            program.setFile('source/main.brs', `
                sub Main(name as string)
                    'this is a comment
                end sub
            `);

            program.validate();
            let results = program.getCompletions(`${rootDir}/source/main.brs`, Position.create(2, 30));
            expect(results).to.be.empty;
        });

        it('does provide intellisence for labels only after a goto keyword', () => {
            program.setFile('source/main.brs', `
                sub Main(name as string)
                    something:
                    goto \nend sub
            `);

            program.validate();
            let results = program.getCompletions(`${rootDir}/source/main.brs`, Position.create(3, 25));
            expect(results.length).to.equal(1);
            expect(results[0]?.label).to.equal('something');
        });

        it('includes function parameters at the end of the function', () => {
            program.setFile('source/main.brs', `
                sub main(myFuncParam as string)
                    myValue = 234
                    print
                end sub
            `);

            program.validate();
            // print |
            let completions = program.getCompletions(`${rootDir}/source/main.brs`, Position.create(3, 28));
            expectCompletionsIncludes(completions, [{
                label: 'myFuncParam',
                kind: CompletionItemKind.Variable
            }, {
                label: 'myValue',
                kind: CompletionItemKind.Variable
            }]);
        });

        it('includes function parameters at the end of the function in namespace', () => {
            program.setFile('source/main.bs', `
                namespace alpha
                    function main(param)
                        print
                        myValue = 234
                    end function
                end namespace
            `);

            program.validate();
            // print |
            let completions = program.getCompletions(`${rootDir}/source/main.bs`, Position.create(3, 33));
            expectCompletionsIncludes(completions, [{
                label: 'param',
                kind: CompletionItemKind.Variable
            }]);
        });

        it('treats class name as a function', () => {
            program.setFile('source/main.bs', `
                class SomeKlass
                    name as string
                end class

                sub test()
                    print SomeKlass.
                end sub
            `);

            program.validate();
            // print SomeKlass.|
            let completions = program.getCompletions(`${rootDir}/source/main.bs`, Position.create(6, 36));
            expectCompletionsIncludes(completions, [{
                label: 'ifFunction',
                kind: CompletionItemKind.Interface
            }]);
        });

        it('treats namespaced class name as a function', () => {
            program.setFile('source/main.bs', `
                namespace alpha
                    class SomeKlass
                        name as string
                    end class
                end namespace

                sub test()
                    print alpha.SomeKlass.toStr()
                end sub
            `);

            program.validate();
            expectZeroDiagnostics(program);
            // print alpha.SomeKlass.|
            let completions = program.getCompletions(`${rootDir}/source/main.bs`, Position.create(8, 42));
            expectCompletionsIncludes(completions, [{
                label: 'ifFunction',
                kind: CompletionItemKind.Interface
            }]);
        });

    });

    describe('getCompletions - XmlFile.spec', () => {
        it('formats completion paths with proper slashes', () => {
            let scriptPath = s`C:/app/components/component1/component1.brs`;
            program.files[scriptPath] = new BrsFile({ srcPath: scriptPath, destPath: s`components/component1/component1.brs`, program: program });

            let xmlFile = new XmlFile({
                srcPath: s`${rootDir}/components/component1/component1.xml`,
                destPath: s`components/component1/component1.xml`,
                program: program
            });
            xmlFile.parser.references.scriptTagImports.push({
                destPath: s`components/component1/component1.brs`,
                text: 'component1.brs',
                filePathRange: Range.create(1, 1, 1, 1)
            });
            const processesor = new CompletionsProcessor(null);
            const completions = processesor.getXmlFileCompletions(Position.create(1, 1), xmlFile);
            expectCompletionsIncludes(completions, [{
                label: 'component1.brs',
                kind: CompletionItemKind.File
            }, {
                label: 'pkg:/components/component1/component1.brs',
                kind: CompletionItemKind.File
            }]);
        });

        //TODO - refine this test once cdata scripts are supported
        it('prevents scope completions entirely', () => {
            program.setFile('components/component1.brs', ``);

            let xmlFile = program.setFile('components/component1.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="ParentScene" extends="GrandparentScene">
                    <script type="text/brightscript" uri="./Component1.brs" />
                </component>
            `);
            program.validate();
            expect(program.getCompletions(xmlFile.srcPath, Position.create(1, 1))).to.be.empty;
        });
    });

    describe('documentation', () => {
        it('returns documentation when possible', () => {
            program.setFile('source/main.brs', `
                sub Main()
                    print "hello"
                    Say
                end sub

                ' Says hello to the world
                sub SayHello()
                end sub
            `);
            program.validate();
            // Say|
            let completions = program.getCompletions(`${rootDir}/source/main.brs`, Position.create(3, 22));
            //it should find the completions for the global scope
            expect(completions).to.be.length.greaterThan(0);
            //it should find documentation for completions
            expect(completions.filter(x => !!x.documentation)).to.have.length.greaterThan(0);
        });
    });

    describe('getPartialVariableName', () => {
        let entry = {
            src: `${rootDir}/source/lib.brs`,
            dest: `source/lib.brs`
        } as ResolvedFilesArrayEntry;

        it('creates proper tokens', () => {
            const file = program.setFile<BrsFile>(entry, `call(ModuleA.ModuleB.ModuleC.`);
            expect(file['getPartialVariableName'](file.parser.tokens[7])).to.equal('ModuleA.ModuleB.ModuleC.');
            expect(file['getPartialVariableName'](file.parser.tokens[6])).to.equal('ModuleA.ModuleB.ModuleC');
            expect(file['getPartialVariableName'](file.parser.tokens[5])).to.equal('ModuleA.ModuleB.');
            expect(file['getPartialVariableName'](file.parser.tokens[4])).to.equal('ModuleA.ModuleB');
            expect(file['getPartialVariableName'](file.parser.tokens[3])).to.equal('ModuleA.');
            expect(file['getPartialVariableName'](file.parser.tokens[2])).to.equal('ModuleA');
        });
    });

    describe('import completions', () => {
        it('should show import completions for a single scope', () => {
            program.setFile('source/common.bs', `
                import "
            `);
            program.setFile('source/common2.bs', `
                sub SayHello()
                end sub
            `);
            program.setFile('components/widget.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="Widget" extends="Group">
                    <script uri="widget.bs"/>
                </component>
            `);
            program.setFile('components/widget.bs', `
                import "pkg:/source/common.bs"
            `);
            program.validate();
            // import "|
            const completions = program.getCompletions('source/common.bs', util.createPosition(1, 25));
            expect(completions).to.exist;
            expect(completions.map(comp => comp.label)).to.include('common2.bs');
            expect(completions.map(comp => comp.label)).to.include('../components/widget.bs');
            expect(completions.map(comp => comp.label)).to.include('pkg:/components/widget.bs');
            expect(completions.map(comp => comp.label)).to.include('pkg:/source/common2.bs');
        });

        it('should show import completions with original extensions', () => {
            program.setFile('source/common.bs', `
                import "
            `);
            program.setFile('source/common2.brs', `
                sub SayHello()
                end sub
            `);
            program.setFile('components/widget.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="Widget" extends="Group">
                    <script uri="widget.bs"/>
                </component>
            `);
            program.setFile('components/widget.bs', `
                import "pkg:/source/common.bs"
            `);
            program.validate();
            // import "|
            const completions = program.getCompletions('source/common.bs', util.createPosition(1, 25));
            expect(completions).to.exist;
            expect(completions.map(comp => comp.label)).to.include('common2.brs');
            expect(completions.map(comp => comp.label)).to.include('../components/widget.bs');
            expect(completions.map(comp => comp.label)).to.include('pkg:/components/widget.bs');
            expect(completions.map(comp => comp.label)).to.include('pkg:/source/common2.brs');
        });
    });

    describe('class members in conditional compile branches', () => {
        function getCompletionLabels(debugValue: boolean) {
            program.setFile('source/main.bs', `
                #const DEBUG = ${debugValue}
                class Foo
                    #if DEBUG
                        function onlyDebug() as string
                            return "debug"
                        end function
                    #else
                        function onlyRelease() as string
                            return "release"
                        end function
                        releaseField as integer
                    #end if
                    commonField as integer
                end class
                sub typed()
                    f = new Foo()
                    f.
                end sub
                sub untyped()
                    thing.
                end sub
            `);
            program.validate();
            return {
                typed: program.getCompletions('source/main.bs', util.createPosition(17, 22)).filter(x => !x.sortText).map(x => x.label).sort(),
                untyped: program.getCompletions('source/main.bs', util.createPosition(20, 26)).map(x => x.label)
            };
        }

        it('lists only the members of the active branch', () => {
            const { typed, untyped } = getCompletionLabels(true);
            expect(typed).to.eql(['commonField', 'onlyDebug']);
            expect(untyped).to.include.members(['commonField', 'onlyDebug']);
            expect(untyped).not.to.include.members(['onlyRelease']);
            expect(untyped).not.to.include.members(['releaseField']);
        });

        it('lists the members of the else branch when the #if condition is not met', () => {
            const { typed, untyped } = getCompletionLabels(false);
            expect(typed).to.eql(['commonField', 'onlyRelease', 'releaseField']);
            expect(untyped).to.include.members(['commonField', 'onlyRelease', 'releaseField']);
            expect(untyped).not.to.include.members(['onlyDebug']);
        });
    });

    describe('const completions', () => {
        it('shows up in standard completions', () => {
            program.setFile('source/main.bs', `
                const API_KEY = "123"
                sub log(message)
                    log()
                end sub
            `);
            program.validate();
            const completions = program.getCompletions('source/main.bs', util.createPosition(3, 24));
            expectCompletionsIncludes(
                // log(|)
                completions,
                [{
                    label: 'API_KEY',
                    kind: CompletionItemKind.Constant
                }]
            );
        });

        it('shows up in namespace completions', () => {
            program.setFile('source/main.bs', `
                namespace constants
                    const API_KEY = "123"
                end namespace
                sub log(message)
                    log(constants.)
                end sub
            `);
            program.validate();
            expectCompletionsIncludes(
                // log(|)
                program.getCompletions('source/main.bs', util.createPosition(5, 34)),
                [{
                    label: 'API_KEY',
                    kind: CompletionItemKind.Constant
                }]
            );
        });
    });

    describe('enum completions', () => {
        it('does not crash when completing enum members with unsupported values', () => {
            program.setFile('source/main.bs', `
                sub Main()
                    direction.obj
                end sub
                enum Direction
                    up
                    down
                    obj = {}
                end enum
            `);
            program.validate();
            //      direction.|obj
            expectCompletionsIncludes(program.getCompletions('source/main.bs', util.createPosition(2, 30)), [{
                label: 'up',
                kind: CompletionItemKind.EnumMember
            }, {
                label: 'down',
                kind: CompletionItemKind.EnumMember
            }, {
                label: 'obj',
                kind: CompletionItemKind.EnumMember
            }]);
        });

        it('gets enum statement completions from global enum', () => {
            program.setFile('source/main.bs', `
                sub Main()
                    direction.down
                end sub
                enum Direction
                    up
                    down
                end enum
            `);
            program.validate();
            //      |direction.down
            expectCompletionsIncludes(program.getCompletions('source/main.bs', util.createPosition(2, 20)), [{
                label: 'Direction',
                kind: CompletionItemKind.Enum
            }]);
            //      dire|ction.down
            expectCompletionsIncludes(program.getCompletions('source/main.bs', util.createPosition(2, 24)), [{
                label: 'Direction',
                kind: CompletionItemKind.Enum
            }]);
            //      direction|.down
            expectCompletionsIncludes(program.getCompletions('source/main.bs', util.createPosition(2, 29)), [{
                label: 'Direction',
                kind: CompletionItemKind.Enum
            }]);
        });

        it('gets enum member completions from global enum', () => {
            program.setFile('source/main.bs', `
                sub Main()
                    direction.down
                end sub
                enum Direction
                    up
                    down
                end enum
            `);
            program.validate();
            //      direction.|down
            expectCompletionsIncludes(program.getCompletions('source/main.bs', util.createPosition(2, 30)), [{
                label: 'up',
                kind: CompletionItemKind.EnumMember
            }, {
                label: 'down',
                kind: CompletionItemKind.EnumMember
            }]);
            //      direction.do|wn
            expectCompletionsIncludes(program.getCompletions('source/main.bs', util.createPosition(2, 32)), [{
                label: 'up',
                kind: CompletionItemKind.EnumMember
            }, {
                label: 'down',
                kind: CompletionItemKind.EnumMember
            }]);
            //      direction.down|
            expectCompletionsIncludes(program.getCompletions('source/main.bs', util.createPosition(2, 34)), [{
                label: 'up',
                kind: CompletionItemKind.EnumMember
            }, {
                label: 'down',
                kind: CompletionItemKind.EnumMember
            }]);
        });

        it('gets enum statement completions from namespaced enum', () => {
            program.setFile('source/main.bs', `
                sub Main()
                    enums.direction.down
                end sub
                namespace enums
                    enum Direction
                        up
                        down
                    end enum
                end namespace
            `);
            program.validate();
            //      enums.|direction.down
            expectCompletionsIncludes(program.getCompletions('source/main.bs', util.createPosition(2, 26)), [{
                label: 'Direction',
                kind: CompletionItemKind.Enum
            }]);
            //      enums.dire|ction.down
            expectCompletionsIncludes(program.getCompletions('source/main.bs', util.createPosition(2, 30)), [{
                label: 'Direction',
                kind: CompletionItemKind.Enum
            }]);
            //      enums.direction|.down
            expectCompletionsIncludes(program.getCompletions('source/main.bs', util.createPosition(2, 35)), [{
                label: 'Direction',
                kind: CompletionItemKind.Enum
            }]);
        });

        it('gets enum member completions from namespaced enum', () => {
            program.setFile('source/main.bs', `
                sub Main()
                    enums.direction.down
                end sub
                namespace enums
                    enum Direction
                        up
                        down
                    end enum
                end namespace
            `);
            program.validate();
            //      enums.direction.|down
            expectCompletionsIncludes(program.getCompletions('source/main.bs', util.createPosition(2, 36)), [{
                label: 'up',
                kind: CompletionItemKind.EnumMember
            }, {
                label: 'down',
                kind: CompletionItemKind.EnumMember
            }]);
            //      enums.direction.do|wn
            expectCompletionsIncludes(program.getCompletions('source/main.bs', util.createPosition(2, 38)), [{
                label: 'up',
                kind: CompletionItemKind.EnumMember
            }, {
                label: 'down',
                kind: CompletionItemKind.EnumMember
            }]);
            //      enums.direction.down|
            expectCompletionsIncludes(program.getCompletions('source/main.bs', util.createPosition(2, 40)), [{
                label: 'up',
                kind: CompletionItemKind.EnumMember
            }, {
                label: 'down',
                kind: CompletionItemKind.EnumMember
            }]);
        });

        it('excludes enum member completions from namespace enum', () => {
            program.setFile('source/main.bs', `
                sub Main()
                    direction.ba
                end sub
                namespace enums
                    enum Direction
                        up
                        down
                    end enum
                end namespace
            `);
            program.validate();
            //should NOT find Direction because it's not directly available at the top level (you need to go through `enums.` to get at it)
            //      dire|ction.down
            expectCompletionsExcludes(program.getCompletions('source/main.bs', util.createPosition(2, 24)), [{
                label: 'Direction',
                kind: CompletionItemKind.Enum
            }]);
        });

        it('infers namespace for enum statement completions', () => {
            program.setFile('source/main.bs', `
                namespace enums
                    sub Main()
                        direction.down
                    end sub
                    enum Direction
                        up
                        down
                    end enum
                end namespace
                enum Logic
                    yes
                    no
                end enum
            `);
            program.validate();
            //          dire|ction.down
            const completions = program.getCompletions('source/main.bs', util.createPosition(3, 33));
            expectCompletionsIncludes(completions, [{
                label: 'Direction',
                kind: CompletionItemKind.Enum
            }, {
                label: 'Logic',
                kind: CompletionItemKind.Enum
            }]);
        });

        it('infers multilevel deep namespace for enum statement completions', () => {
            program.setFile('source/main.bs', `
                namespace enums
                    namespace deep
                        sub Main()
                            direction.down
                        end sub
                        enum Direction
                            up
                            down
                        end enum
                    end namespace
                end namespace
                enum Logic
                    yes
                    no
                end enum
            `);
            program.validate();
            //          dire|ction.down
            const completions = program.getCompletions('source/main.bs', util.createPosition(3, 33));
            expectCompletionsIncludes(completions, [{
                label: 'Direction',
                kind: CompletionItemKind.Enum
            }, {
                label: 'Logic',
                kind: CompletionItemKind.Enum
            }]);
        });

        it('infers deep namespace for enum statement completions', () => {
            program.setFile('source/main.bs', `
                namespace enums.deep.deeper
                    sub Main()
                        direction.down
                    end sub
                    enum Direction
                        up
                        down
                    end enum
                end namespace
                enum Logic
                    yes
                    no
                end enum
            `);
            program.validate();
            //          dire|ction.down
            const completions = program.getCompletions('source/main.bs', util.createPosition(3, 33));
            expectCompletionsIncludes(completions, [{
                label: 'Direction',
                kind: CompletionItemKind.Enum
            }, {
                label: 'Logic',
                kind: CompletionItemKind.Enum
            }]);
        });

        it('infers namespace for enum member completions', () => {
            program.setFile('source/main.bs', `
                namespace enums
                    sub Main()
                        direction.down
                    end sub
                    enum Direction
                        up
                        down
                    end enum
                end namespace
            `);
            program.validate();
            //          direction.do|wn
            expectCompletionsIncludes(program.getCompletions('source/main.bs', util.createPosition(3, 36)), [{
                label: 'up',
                kind: CompletionItemKind.EnumMember
            }, {
                label: 'down',
                kind: CompletionItemKind.EnumMember
            }]);
        });

        it('supports explicit namespace for enum statement completions', () => {
            program.setFile('source/main.bs', `
                namespace enums
                    sub Main()
                        enums.direction.down
                    end sub
                    enum Direction
                        up
                        down
                    end enum
                end namespace
            `);
            program.validate();
            //          enums.dire|ction.down
            expectCompletionsIncludes(program.getCompletions('source/main.bs', util.createPosition(3, 38)), [{
                label: 'Direction',
                kind: CompletionItemKind.Enum
            }]);
        });

        it('supports explicit namespace for enum statement completions', () => {
            program.setFile('source/main.bs', `
                namespace logger
                    sub log()
                        enums.direction.down
                    end sub
                end namespace
                namespace enums
                    enum Direction
                        up
                        down
                    end enum
                end namespace
            `);
            program.validate();
            //          enums.dire|ction.down
            expectCompletionsIncludes(program.getCompletions('source/main.bs', util.createPosition(3, 38)), [{
                label: 'Direction',
                kind: CompletionItemKind.Enum
            }]);
        });

        it('gives completions for underlying types on enum members', () => {
            program.setFile('source/main.bs', `
                enum Direction
                    up = "up"
                    down = "down"
                end enum

                sub goAway(dir as Direction)
                    print dir.
                end sub

            `);
            program.validate();
            // print dir.|
            const completions = program.getCompletions('source/main.bs', util.createPosition(7, 31));
            expectCompletionsIncludes(completions, [{
                label: 'Trim',
                kind: CompletionItemKind.Method
            }]);
        });

        it('gives completions for underlying types on enum members on future enum declaration', () => {
            program.setFile('source/main.bs', `
                sub goAway(dir as Direction)
                    print dir.
                end sub

                enum Direction
                    up = "up"
                    down = "down"
                end enum
            `);
            program.validate();
            // print dir.|
            const completions = program.getCompletions('source/main.bs', util.createPosition(2, 31));
            expectCompletionsIncludes(completions, [{
                label: 'Trim',
                kind: CompletionItemKind.Method
            }]);
        });

        it('does not give other members on enum member completion', () => {
            program.setFile('source/main.bs', `
                sub goAway(dir as Direction)
                    print dir.
                end sub

                enum Direction
                    up = "up"
                    down = "down"
                end enum
            `);
            program.validate();
            // print dir.|
            const completions = program.getCompletions('source/main.bs', util.createPosition(2, 31));
            expectCompletionsExcludes(completions, [{
                label: 'down',
                kind: CompletionItemKind.EnumMember
            }]);
        });

    });

    describe('built in type members', () => {
        it('finds built in members', () => {
            program.setFile('source/main.bs', `
                sub foo(name as string)
                    print name.
                end sub
            `);
            program.validate();
            // print name|.
            expectCompletionsIncludes(program.getCompletions('source/main.bs', util.createPosition(2, 32)), [{
                label: 'Replace',
                kind: CompletionItemKind.Method
            }]);
        });
    });

    describe('global callables', () => {
        it('finds built in members', () => {
            program.setFile('source/main.bs', `
                sub foo(name as string)
                    print
                end sub
            `);
            program.validate();
            // print |
            const completions = program.getCompletions('source/main.bs', util.createPosition(2, 27));
            expectCompletionsIncludes(completions, [{
                label: 'LCase',
                kind: CompletionItemKind.Function
            }]);
            expectCompletionsIncludes(completions, [{
                label: 'CreateObject',
                kind: CompletionItemKind.Function
            }]);
        });

    });

    describe('callfunc completions', () => {
        it('finds callfunc members', () => {
            program.setFile('components/Widget.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="Widget" extends="Group">
                     <script uri="Widget.brs"/>
                    <interface>
                        <function name="someFunc" />
                    </interface>
                </component>
            `);
            program.setFile('components/Widget.brs', `
                function someFunc(input as string) as float
                    return input.toFloat()
                end function
            `);
            program.setFile('source/util.bs', `
                sub callWidgetSomeFunc(widget as roSGNodeWidget)
                    print widget@.
                end sub
            `);
            program.validate();
            // print widget@.|
            let completions = program.getCompletions('source/util.bs', util.createPosition(2, 34));
            expect(completions.length).to.eql(1);
            expectCompletionsIncludes(completions, [{
                label: 'someFunc',
                kind: CompletionItemKind.Method
            }]);
        });

        it('includes documentation', () => {
            program.setFile('components/Widget.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="Widget" extends="Group">
                     <script uri="Widget.brs"/>
                    <interface>
                        <function name="someFunc" />
                    </interface>
                </component>
            `);
            program.setFile('components/Widget.brs', `
                ' This is documentation
                function someFunc(input as string) as float
                    return input.toFloat()
                end function
            `);
            program.setFile('source/util.bs', `
                sub callWidgetSomeFunc(widget as roSGNodeWidget)
                    print widget@.
                end sub
            `);
            program.validate();
            // print widget@.|
            let completions = program.getCompletions('source/util.bs', util.createPosition(2, 34));
            expect(completions.length).to.eql(1);
            expectCompletionsIncludes(completions, [{
                label: 'someFunc',
                kind: CompletionItemKind.Method,
                documentation: 'This is documentation'
            }]);
        });

        it('does not include callfunc members for other components', () => {
            program.setFile('components/Widget.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="Widget" extends="Group">
                     <script uri="Widget.bs"/>
                    <interface>
                        <function name="someFunc" />
                    </interface>
                </component>
            `);
            program.setFile('components/Widget.bs', `
                function someFunc(input as string) as float
                    return input.toFloat()
                end function
            `);
            program.setFile('components/Thing.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="Thing" extends="Group">
                     <script uri="Thing.bs"/>
                    <interface>
                        <function name="otherFunc" />
                    </interface>
                </component>
            `);
            program.setFile('components/Thing.bs', `
                function otherFunc(input as string) as float
                    return input.toFloat()
                end function
            `);

            program.setFile('source/util.bs', `
                sub callWidgetSomeFunc(widget as roSGNodeWidget)
                    print widget@.
                end sub
            `);
            program.validate();
            // print widget@.|
            let completions = program.getCompletions('source/util.bs', util.createPosition(2, 34));
            expect(completions.length).to.eql(1);
            expectCompletionsIncludes(completions, [{
                label: 'someFunc',
                kind: CompletionItemKind.Method
            }]);
            expectCompletionsExcludes(completions, [{
                label: 'otherFunc',
                kind: CompletionItemKind.Method
            }]);
        });

        it('includes all possible callfuncs when used on a generic type', () => {
            program.setFile('components/Widget.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="Widget" extends="Group">
                     <script uri="Widget.bs"/>
                    <interface>
                        <function name="someFunc" />
                    </interface>
                </component>
            `);
            program.setFile('components/Widget.bs', `
                function someFunc(input as string) as float
                    return input.toFloat()
                end function
            `);
            program.setFile('components/Thing.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="Thing" extends="Group">
                     <script uri="Thing.bs"/>
                    <interface>
                        <function name="otherFunc" />
                    </interface>
                </component>
            `);
            program.setFile('components/Thing.bs', `
                function otherFunc(input as string) as float
                    return input.toFloat()
                end function
            `);

            program.setFile('source/util.bs', `
                sub useCallfunc(dyn as dynamic, obj as object, node as roSGNode)
                    print dyn@.
                    print obj@.
                    print node@.
                end sub
            `);
            program.validate();
            // print dyn@.|
            let completions = program.getCompletions('source/util.bs', util.createPosition(2, 31));
            const expectedCompletions = [{
                label: 'someFunc',
                kind: CompletionItemKind.Method
            }, {
                label: 'otherFunc',
                kind: CompletionItemKind.Method
            }];
            expect(completions.length).to.eql(expectedCompletions.length);
            expectCompletionsIncludes(completions, expectedCompletions);
            // print obj@.|
            completions = program.getCompletions('source/util.bs', util.createPosition(3, 31));
            expect(completions.length).to.eql(expectedCompletions.length);
            expectCompletionsIncludes(completions, expectedCompletions);
            // print node@.|
            completions = program.getCompletions('source/util.bs', util.createPosition(3, 32));
            expect(completions.length).to.eql(expectedCompletions.length);
            expectCompletionsIncludes(completions, expectedCompletions);
        });
    });

    describe('type expressions', () => {
        it('finds built in types', () => {
            program.setFile('source/main.bs', `
                sub foo(thing as  )
                    print thing
                end sub
            `);
            program.validate();
            //  sub foo(thing as | )
            const completions = program.getCompletions('source/main.bs', util.createPosition(1, 34));
            expectCompletionsIncludes(completions, [{
                label: 'integer',
                kind: CompletionItemKind.Keyword
            }]);
            expectCompletionsIncludes(completions, [{
                label: 'roSGNode',
                kind: CompletionItemKind.Interface
            }]);
        });

        it('does not include global values (true, false, invalid)', () => {
            program.setFile('source/main.bs', `
                sub foo(thing as  )
                    print thing
                end sub
            `);
            program.validate();
            //  sub foo(thing as | )
            const completions = program.getCompletions('source/main.bs', util.createPosition(1, 34));
            expectCompletionsExcludes(completions, [{
                label: 'true',
                kind: CompletionItemKind.Value
            }, {
                label: 'false',
                kind: CompletionItemKind.Value
            }, {
                label: 'invalid',
                kind: CompletionItemKind.Value
            }]);
        });

        it('finds custom types', () => {
            program.setFile('source/main.bs', `
                sub foo(thing as  )
                    print thing
                end sub

                class SomeKlass
                end class
            `);
            program.validate();
            //  sub foo(thing as | )
            const completions = program.getCompletions('source/main.bs', util.createPosition(1, 34));
            expectCompletionsIncludes(completions, [{
                label: 'SomeKlass',
                kind: CompletionItemKind.Class
            }]);
        });

        it('finds custom node types', () => {
            program.setFile('source/main.bs', `
                sub foo(thing as  )
                    print thing
                end sub
            `);

            program.setFile<XmlFile>('components/MyNode.xml',
                trim`<?xml version="1.0" encoding="utf-8" ?>
                <component name="MyNode" extends="Group">
                    <interface>
                        <field id="text" type="string"/>
                    </interface>
                </component>`);
            program.validate();
            //  sub foo(thing as | )
            const completions = program.getCompletions('source/main.bs', util.createPosition(1, 34));
            expectCompletionsIncludes(completions, [{
                label: 'roSGNodeMyNode',
                kind: CompletionItemKind.Interface
            }]);
        });

        it('only shows intrinsic/native types in brightscript', () => {
            program.setFile('source/main.brs', `
                sub foo(thing as  )
                    print thing
                end sub
            `);
            program.validate();
            //  sub foo(thing as | )
            const completions = program.getCompletions('source/main.brs', util.createPosition(1, 34));
            expectCompletionsIncludes(completions, [{
                label: 'integer',
                kind: CompletionItemKind.Keyword
            }]);
            expectCompletionsIncludes(completions, [{
                label: 'function',
                kind: CompletionItemKind.Keyword
            }]);
            expectCompletionsExcludes(completions, [{
                label: 'roSGNode'
            }]);
        });

    });

    describe('interfaces', () => {

        it('finds members of interfaces', () => {
            program.setFile('source/main.bs', `
                sub foo(thing as SomeInterface )
                    print thing.
                end sub


                interface SomeInterface
                    name as string
                    data
                    function doStuff()
                end interface
            `);
            program.validate();
            //  print thing.|
            const completions = program.getCompletions('source/main.bs', util.createPosition(2, 33));
            expectCompletionsIncludes(completions, [{
                label: 'name',
                kind: CompletionItemKind.Field
            }]);
            expectCompletionsIncludes(completions, [{
                label: 'data',
                kind: CompletionItemKind.Field
            }]);
            expectCompletionsIncludes(completions, [{
                label: 'doStuff',
                kind: CompletionItemKind.Method
            }]);

        });

        it('finds optional members of interfaces', () => {
            program.setFile('source/main.bs', `
                sub foo(thing as SomeInterface )
                    print thing.
                end sub


                interface SomeInterface
                    optional name as string
                    optional data
                    optional function doStuff()
                end interface
            `);
            program.validate();
            //  print thing.|
            const completions = program.getCompletions('source/main.bs', util.createPosition(2, 33));
            expectCompletionsIncludes(completions, [{
                label: 'name',
                kind: CompletionItemKind.Field
            }]);
            expectCompletionsIncludes(completions, [{
                label: 'data',
                kind: CompletionItemKind.Field
            }]);
            expectCompletionsIncludes(completions, [{
                label: 'doStuff',
                kind: CompletionItemKind.Method
            }]);

        });

    });

    describe('typed variables', () => {
        it('shows variables of type interface as CompletionItemKind.Variable', () => {
            program.setFile('source/main.bs', `
                sub foo(thing as SomeInterface)
                    print thi|
                end sub

                interface SomeInterface
                    optional name as string
                    optional data
                    optional function doStuff()
                end interface
            `);
            program.validate();
            //  print thi|
            const completions = program.getCompletions('source/main.bs', util.createPosition(2, 33));
            expectCompletionsIncludes(completions, [{
                label: 'thing',
                kind: CompletionItemKind.Variable
            }]);
        });

        it('shows variables of type class as CompletionItemKind.Variable', () => {
            program.setFile('source/main.bs', `
                sub foo(thing as SomeKlass)
                    print thi|
                end sub

                class SomeKlass
                    name as string
                    data
                    function doStuff()
                    end function
                end class
            `);
            program.validate();
            //  print thi|
            const completions = program.getCompletions('source/main.bs', util.createPosition(2, 33));
            expectCompletionsIncludes(completions, [{
                label: 'thing',
                kind: CompletionItemKind.Variable
            }]);
        });

        it('shows variables of type enum as CompletionItemKind.Variable', () => {
            program.setFile('source/main.bs', `
                sub foo(thing as SomeEnum)
                    print thi|
                end sub

                enum SomeEnum
                    up
                    down
                end end
            `);
            program.validate();
            //  print thi|
            const completions = program.getCompletions('source/main.bs', util.createPosition(2, 33));
            expectCompletionsIncludes(completions, [{
                label: 'thing',
                kind: CompletionItemKind.Variable
            }]);
        });

        it('shows variables of type function as CompletionItemKind.Variable', () => {
            program.setFile('source/main.bs', `
                sub foo(thing as function)
                    print thi|
                end sub
            `);
            program.validate();
            //  print thi|
            const completions = program.getCompletions('source/main.bs', util.createPosition(2, 33));
            expectCompletionsIncludes(completions, [{
                label: 'thing',
                kind: CompletionItemKind.Variable
            }]);
        });

    });

    describe('brighterscript vs brightscript', () => {
        it('should not include transpiled versions of symbols in brighterscript code', () => {
            program.setFile('source/main.bs', `
                namespace Alpha
                    sub beta()
                        print "hello"
                    end sub

                    sub gamma()
                        ' completions here should NOT have Alpha_beta or Alpha_gamma
                    end sub
                end namespace
            `);
            program.validate();
            //  | ' completions here
            const completions = program.getCompletions('source/main.bs', util.createPosition(6, 25));
            expectCompletionsExcludes(completions, [{
                label: 'Alpha_beta',
                kind: CompletionItemKind.Function
            }, {
                label: 'Alpha_gamma',
                kind: CompletionItemKind.Function
            }]);
            expectCompletionsIncludes(completions, [{
                label: 'Alpha',
                kind: CompletionItemKind.Module
            }]);
        });

        it('should include transpiled versions of symbols in brightscript code', () => {
            program.setFile('source/main.bs', `
                namespace Alpha
                    sub beta()
                        print "hello"
                    end sub

                    sub gamma()
                        print "gamma"
                    end sub
                end namespace
            `);
            program.setFile('source/other.brs', `
                sub inBrsFile()
                      ' completions here should have Alpha_beta and Alpha_gamma
                end sub
            `);
            program.validate();
            //  | ' completions here
            const completions = program.getCompletions('source/other.brs', util.createPosition(2, 21));
            expectCompletionsIncludes(completions, [{
                label: 'Alpha_beta',
                kind: CompletionItemKind.Function
            }, {
                label: 'Alpha_gamma',
                kind: CompletionItemKind.Function
            }]);
            expectCompletionsExcludes(completions, [{
                label: 'Alpha',
                kind: CompletionItemKind.Module
            }]);
        });

        it('should not include namespaces in brightscript code', () => {
            program.setFile('source/main.bs', `
                namespace Alpha
                end namespace
            `);
            program.setFile('source/other.brs', `
                sub inBrsFile()
                      ' completions here should have Alpha_beta and Alpha_gamma
                end sub
            `);
            program.validate();
            //  | ' completions here
            const completions = program.getCompletions('source/other.brs', util.createPosition(2, 21));
            expectCompletionsExcludes(completions, [{
                label: 'Alpha',
                kind: CompletionItemKind.Module
            }]);
        });
    });

    describe('global values', () => {
        it('should include true, false', () => {
            program.setFile('source/main.bs', `
                sub foo()
                    fooValue =
                end sub
            `);
            program.validate();
            // fooValue =  |
            const completions = program.getCompletions('source/main.bs', util.createPosition(2, 32));
            expectCompletionsIncludes(completions, [{
                label: 'true',
                kind: CompletionItemKind.Value
            }]);
            expectCompletionsIncludes(completions, [{
                label: 'false',
                kind: CompletionItemKind.Value
            }]);
        });

        it('should include invalid', () => {
            program.setFile('source/main.bs', `
                sub foo()
                    fooValue =
                end sub
            `);
            program.validate();
            // fooValue =  |
            const completions = program.getCompletions('source/main.bs', util.createPosition(2, 32));
            expectCompletionsIncludes(completions, [{
                label: 'invalid',
                kind: CompletionItemKind.Value
            }]);
        });
    });

    describe('accessibility values', () => {
        it('include appropriate accessible members', () => {
            program.setFile('source/main.bs', `
                class Accessibility
                    private name
                    protected age
                    public id

                    sub someMethod()
                        m. ' In class method
                    end sub
                end class

                sub foo(klass as Accessibility)
                    klass. ' outside class method
                end sub
            `);
            program.validate();
            // m.| ' In class method
            let completions = program.getCompletions('source/main.bs', util.createPosition(7, 26));
            expectCompletionsIncludes(completions, [{
                label: 'name',
                kind: CompletionItemKind.Field
            }, {
                label: 'age',
                kind: CompletionItemKind.Field
            }, {
                label: 'id',
                kind: CompletionItemKind.Field
            }]);

            // klass.|  ' outside class method
            completions = program.getCompletions('source/main.bs', util.createPosition(12, 26));
            expectCompletionsExcludes(completions, [{
                label: 'name',
                kind: CompletionItemKind.Field
            }, {
                label: 'age',
                kind: CompletionItemKind.Field
            }]);
            expectCompletionsIncludes(completions, [{
                label: 'id',
                kind: CompletionItemKind.Field
            }]);
        });


        it('includes private members on non-m variables when appropriate', () => {
            program.setFile('source/main.bs', `
                class Accessibility
                    private name
                    protected age
                    public id

                    sub foo(notM as Accessibility)
                        notM. ' In class method
                    end sub
                end class
            `);
            program.validate();
            // m.| ' In class method
            let completions = program.getCompletions('source/main.bs', util.createPosition(7, 29));
            expectCompletionsIncludes(completions, [{
                label: 'age',
                kind: CompletionItemKind.Field
            }, {
                label: 'id',
                kind: CompletionItemKind.Field
            }, {
                label: 'name',
                kind: CompletionItemKind.Field
            }]);
        });

        it('includes protected members on sub classes', () => {
            program.setFile('source/main.bs', `
                class Accessibility
                    private name
                    protected age
                    public id
                end class

                class AccessToo extends Accessibility
                    sub foo()
                        m. ' In class method
                    end sub
                end class
            `);
            program.validate();
            // m.| ' In class method
            let completions = program.getCompletions('source/main.bs', util.createPosition(9, 26));
            expectCompletionsIncludes(completions, [{
                label: 'age',
                kind: CompletionItemKind.Field
            }, {
                label: 'id',
                kind: CompletionItemKind.Field
            }]);
            expectCompletionsExcludes(completions, [{
                label: 'name',
                kind: CompletionItemKind.Field
            }]);
        });
    });

    describe('alias', () => {
        it('includes aliases', () => {
            program.setFile('source/main.bs', `
                alias APerson = Person
                alias APi = Pi

                namespace alpha
                    sub test()
                        print
                    end sub

                    sub pi()
                        print "Magnum"
                    end sub

                    enum Person
                        tall
                        short
                    end enum
                end namespace

                function Person()
                    return "John Doe"
                end function

                const PI = 3.14
            `);
            program.validate();
            //     print |
            let completions = program.getCompletions('source/main.bs', util.createPosition(6, 31));
            expectCompletionsIncludes(completions, [{
                label: 'APi',
                kind: CompletionItemKind.Constant
            }, {
                label: 'APerson',
                kind: CompletionItemKind.Function
            }]);
        });


        it('includes runtime and typetime symbols on RHS', () => {
            program.setFile('source/main.bs', `
                alias myAlias = a

                function getPersonName()
                    return "John Doe"
                end function

                const PI = 3.14

                interface SomeInterface
                    name as string
                end interface
            `);
            program.validate();
            //   alias myAlias = a|
            let completions = program.getCompletions('source/main.bs', util.createPosition(1, 33));
            expectCompletionsIncludes(completions, [{
                label: 'getPersonName',
                kind: CompletionItemKind.Function
            }, {
                label: 'PI',
                kind: CompletionItemKind.Constant
            }, {
                label: 'SomeInterface',
                kind: CompletionItemKind.Interface
            }]);
        });

    });

    describe('type statement', () => {
        it('includes type members', () => {
            program.setFile('source/main.bs', `
                sub greet(p as Programmer)
                    print p.
                end sub

                interface Person
                    name as string
                    age as integer
                end interface

                interface Employee
                    name as string
                    age as integer
                    employeeId as integer
                end interface

                type Programmer = Person or Employee
            `);
            program.validate();
            //   print p.|
            let completions = program.getCompletions('source/main.bs', util.createPosition(2, 29));
            expect(completions.length).to.eql(2);
            expectCompletionsIncludes(completions, [{
                label: 'name',
                kind: CompletionItemKind.Field
            }, {
                label: 'age',
                kind: CompletionItemKind.Field
            }]);
        });
    });

    describe('incomplete statements', () => {

        it('should complete after if', () => {
            program.setFile('source/main.bs', `
                interface Person
                    name as string
                end interface

                sub checkName(p as Person)
                    if p.
                end sub
            `);
            program.validate();
            //   if p.
            let completions = program.getCompletions('source/main.bs', util.createPosition(6, 26));
            expectCompletionsIncludes(completions, [{
                label: 'name',
                kind: CompletionItemKind.Field
            }]);
            expect(completions.length).to.eql(1);
        });
    });

    describe('compound types', () => {
        it('includes only common members of union types', () => {
            program.setFile('source/main.bs', `
                interface Person
                    name as string
                    age as integer
                end interface

                interface Employee
                    name as string
                    employeeId as integer
                end interface

                sub greet(p as Person or Employee)
                    print p.
                end sub
            `);
            program.validate();
            //   print p.|
            let completions = program.getCompletions('source/main.bs', util.createPosition(12, 29));
            expect(completions.length).to.eql(1);
            expectCompletionsIncludes(completions, [{
                label: 'name',
                kind: CompletionItemKind.Field
            }]);
        });

        it('includes all members of intersection types', () => {
            program.setFile('source/main.bs', `
                interface Person
                    name as string
                    age as integer
                end interface

                interface Employee
                    name as string
                    employeeId as integer
                end interface

                sub greet(p as Person and Employee)
                    print p.
                end sub
            `);
            program.validate();
            //   print p.|
            let completions = program.getCompletions('source/main.bs', util.createPosition(12, 29));
            expect(completions.length).to.eql(3);
            expectCompletionsIncludes(completions, [{
                label: 'name',
                kind: CompletionItemKind.Field
            }, {
                label: 'age',
                kind: CompletionItemKind.Field
            }, {
                label: 'employeeId',
                kind: CompletionItemKind.Field
            }]);
        });

        it('includes AA members when it is an intersection with an AA', () => {
            program.setFile('source/main.bs', `
                interface Person
                    name as string
                    age as integer
                end interface

                sub greet(p as Person and roAssociativeArray)
                    print p.
                end sub
            `);
            program.validate();
            //   print p.|
            let completions = program.getCompletions('source/main.bs', util.createPosition(7, 29));
            expect(completions.length).to.at.least(4);
            expectCompletionsIncludes(completions, [{
                label: 'name', // from Person
                kind: CompletionItemKind.Field
            }, {
                label: 'age', // from Person
                kind: CompletionItemKind.Field
            }, {
                label: 'Append', // from roAssociativeArray
                kind: CompletionItemKind.Method
            }, {
                label: 'Count', // from roAssociativeArray
                kind: CompletionItemKind.Method
            }]);
        });

        it('includes members from non-dynamic when it is an intersection with dynamic', () => {
            program.setFile('source/main.bs', `
                interface Person
                    name as string
                    age as integer
                end interface

                sub greet(p as Person and dynamic)
                    print p.
                end sub
            `);
            program.validate();
            //   print p.|
            let completions = program.getCompletions('source/main.bs', util.createPosition(7, 29));
            expect(completions.length).to.at.least(2);
            expectCompletionsIncludes(completions, [{
                label: 'name', // from Person
                kind: CompletionItemKind.Field
            }, {
                label: 'age', // from Person
                kind: CompletionItemKind.Field
            }]);
        });
    });

    describe('location boundaries', () => {
        //every test in this block builds its source from an explicit list of lines (no indentation stripping)
        //so that the line/character values below can be counted by hand
        const personClassLines = [
            'class Person', //0
            '    name as string', //1
            '    sub speak()', //2
            '    end sub', //3
            'end class' //4
        ];

        function getLabels(srcPath: string, line: number, character: number) {
            return program.getCompletions(srcPath, util.createPosition(line, character)).map(x => x.label);
        }

        it('finds members directly after a dot', () => {
            program.setFile('source/main.bs', [
                ...personClassLines,
                'sub main()', //5
                '    p = new Person()', //6
                '    p.', //7
                'end sub' //8
            ].join('\n'));
            program.validate();
            //    p.|
            const labels = getLabels('source/main.bs', 7, 6);
            expect(labels).to.include.members(['name', 'speak']);
            expect(labels).not.to.include('main');
        });

        it('finds members when the cursor is in the middle of an identifier after a dot', () => {
            program.setFile('source/main.bs', [
                ...personClassLines,
                'sub main()', //5
                '    p = new Person()', //6
                '    p.spe', //7
                'end sub' //8
            ].join('\n'));
            program.validate();
            //    p.s|pe
            const labels = getLabels('source/main.bs', 7, 7);
            expect(labels).to.include.members(['name', 'speak']);
            expect(labels).not.to.include('main');
        });

        it('finds locals when the cursor is in the middle of an identifier', () => {
            program.setFile('source/main.brs', [
                'sub main()', //0
                '    person = 1', //1
                '    pers', //2
                'end sub' //3
            ].join('\n'));
            program.validate();
            //    pe|rs
            expect(getLabels('source/main.brs', 2, 6)).to.include.members(['person', 'main']);
        });

        it('finds locals for an identifier at column 0 of a line', () => {
            program.setFile('source/main.brs', [
                'sub main()', //0
                '    person = 1', //1
                'pe', //2
                'end sub' //3
            ].join('\n'));
            program.validate();
            //|pe
            expect(getLabels('source/main.brs', 2, 0)).to.include.members(['person', 'main']);
            //pe|
            expect(getLabels('source/main.brs', 2, 2)).to.include.members(['person', 'main']);
        });

        it('finds locals at column 0 of an empty line', () => {
            program.setFile('source/main.brs', [
                'sub main()', //0
                '    person = 1', //1
                '', //2
                '    print person', //3
                'end sub' //4
            ].join('\n'));
            program.validate();
            expect(getLabels('source/main.brs', 2, 0)).to.include.members(['person', 'main']);
        });

        it('finds parameters inside an empty function body', () => {
            program.setFile('source/main.bs', [
                'sub main(person as string)', //0
                '', //1
                'end sub' //2
            ].join('\n'));
            program.validate();
            expect(getLabels('source/main.bs', 1, 0)).to.include.members(['person', 'main']);
        });

        it('finds parameters inside an empty, whitespace-only function body', () => {
            program.setFile('source/main.bs', [
                'sub main(person as string)', //0
                '    ', //1
                'end sub' //2
            ].join('\n'));
            program.validate();
            //    |
            expect(getLabels('source/main.bs', 1, 4)).to.include.members(['person', 'main']);
            //  |
            expect(getLabels('source/main.bs', 1, 2)).to.include.members(['person', 'main']);
        });

        it('finds parameters inside a function body with no lines between the signature and `end sub`', () => {
            program.setFile('source/main.bs', [
                'sub main(person as string)', //0
                'end sub' //1
            ].join('\n'));
            program.validate();
            //sub main(person as string)|
            expect(getLabels('source/main.bs', 0, 26)).to.include.members(['person', 'main']);
        });

        it('finds members after a dot when a surrogate-pair emoji precedes the target on the same line', () => {
            program.setFile('source/main.bs', [
                ...personClassLines,
                'sub main()', //5
                '    p = new Person()', //6
                //each emoji is 2 UTF-16 code units, so the dot is at character 17
                '    x = "😀😀": p.', //7
                'end sub' //8
            ].join('\n'));
            program.validate();
            //    x = "😀😀": p.|
            const labels = getLabels('source/main.bs', 7, 18);
            expect(labels).to.include.members(['name', 'speak']);
            expect(labels).not.to.include('main');
        });

        it('finds members after a dot in a file with CRLF line endings', () => {
            program.setFile('source/main.bs', [
                ...personClassLines,
                'sub main()', //5
                '    p = new Person()', //6
                '    p.', //7
                'end sub' //8
            ].join('\r\n'));
            program.validate();
            //    p.|
            const labels = getLabels('source/main.bs', 7, 6);
            expect(labels).to.include.members(['name', 'speak']);
            expect(labels).not.to.include('main');
        });

        it('finds locals mid-identifier in a file with CRLF line endings', () => {
            program.setFile('source/main.brs', [
                'sub main()', //0
                '    person = 1', //1
                '    pers', //2
                'end sub' //3
            ].join('\r\n'));
            program.validate();
            //    pe|rs
            expect(getLabels('source/main.brs', 2, 6)).to.include.members(['person', 'main']);
        });

        it('finds completions inside `${}` on a later line of a multi-line template string, and after the template string', () => {
            program.setFile('source/main.bs', [
                ...personClassLines,
                'sub main()', //5
                '    name = "bob"', //6
                '    p = new Person()', //7
                // eslint-disable-next-line no-template-curly-in-string
                '    msg = `hello ${name}', //8
                // eslint-disable-next-line no-template-curly-in-string
                'and ${na} again`', //9
                '    p.', //10
                'end sub' //11
            ].join('\n'));
            program.validate();
            //and ${n|a} again`
            expect(getLabels('source/main.bs', 9, 7)).to.include.members(['name', 'p', 'main']);
            //    p.|
            const labels = getLabels('source/main.bs', 10, 6);
            expect(labels).to.include.members(['name', 'speak']);
            expect(labels).not.to.include('main');
        });

        it('finds members on the last line of a file with no trailing newline', () => {
            program.setFile('source/main.bs', [
                ...personClassLines,
                'sub main(p as Person) : p.speak() : end sub' //5
            ].join('\n'));
            program.validate();
            //sub main(p as Person) : p.|speak() : end sub
            const labels = getLabels('source/main.bs', 5, 26);
            expect(labels).to.include.members(['name', 'speak']);
            expect(labels).not.to.include('main');
        });

        it('returns exact pkg path textEdit ranges for a string literal', () => {
            program.setFile('source/main.brs', [
                'sub main()', //0
                '    print "pkg:"', //1
                'end sub' //2
            ].join('\n'));
            program.validate();
            //    print "pk|g:"
            const completions = program.getCompletions('source/main.brs', util.createPosition(1, 13));
            expect(completions.map(x => x.label)).to.eql(['pkg:/source/main.brs']);
            //replaces the text between the quotes
            expect(completions[0].textEdit).to.eql({
                newText: 'pkg:/source/main.brs',
                range: util.createRange(1, 11, 1, 15)
            });
        });

        it('returns exact pkg path textEdit ranges when a surrogate-pair emoji precedes the string on the same line', () => {
            program.setFile('source/main.brs', [
                'sub main()', //0
                //each emoji is 2 UTF-16 code units
                '    x = "😀" + "pkg:"', //1
                'end sub' //2
            ].join('\n'));
            program.validate();
            //    x = "😀" + "pk|g:"
            const completions = program.getCompletions('source/main.brs', util.createPosition(1, 18));
            expect(completions.map(x => x.label)).to.eql(['pkg:/source/main.brs']);
            expect(completions[0].textEdit).to.eql({
                newText: 'pkg:/source/main.brs',
                range: util.createRange(1, 16, 1, 20)
            });
        });

        it('returns exact pkg path textEdit ranges in a file with CRLF line endings', () => {
            program.setFile('source/main.brs', [
                'sub main()', //0
                `    ' 😀 comment`, //1
                '    print "pkg:"', //2
                'end sub' //3
            ].join('\r\n'));
            program.validate();
            //    print "pk|g:"
            const completions = program.getCompletions('source/main.brs', util.createPosition(2, 13));
            expect(completions.map(x => x.label)).to.eql(['pkg:/source/main.brs']);
            expect(completions[0].textEdit).to.eql({
                newText: 'pkg:/source/main.brs',
                range: util.createRange(2, 11, 2, 15)
            });
        });

        it('returns exact pkg path textEdit ranges on a later line of a multi-line template string', () => {
            program.setFile('source/main.bs', [
                'sub main()', //0
                // eslint-disable-next-line no-template-curly-in-string
                '    x = `line one ${1}', //1
                'pkg:`', //2
                'end sub' //3
            ].join('\n'));
            program.validate();
            //pk|g:`
            const completions = program.getCompletions('source/main.bs', util.createPosition(2, 2));
            //the pkg path is the transpiled destination, so `.bs` becomes `.brs`
            expect(completions.map(x => x.label)).to.eql(['pkg:/source/main.brs']);
            expect(completions[0].textEdit).to.eql({
                newText: 'pkg:/source/main.brs',
                range: util.createRange(2, 0, 2, 4)
            });
        });

        it('returns exact import path textEdit ranges in a file with CRLF line endings', () => {
            program.setFile('source/lib.bs', [
                'sub libFunc()',
                'end sub'
            ].join('\n'));
            program.setFile('source/main.bs', [
                `' 😀 header`, //0
                'import "lib.bs"', //1
                'sub main()', //2
                'end sub' //3
            ].join('\r\n'));
            program.validate();
            //import "li|b.bs"
            const completions = program.getCompletions('source/main.bs', util.createPosition(1, 10));
            expect(completions.map(x => x.label).sort()).to.eql(['lib.bs', 'pkg:/source/lib.bs']);
            //the range covers the path without its quotes (the import statement trims them from the token)
            for (const completion of completions) {
                expect(completion.textEdit).to.eql({
                    newText: completion.label,
                    range: util.createRange(1, 8, 1, 14)
                });
            }
        });
    });

    describe('inactive conditional compile branches', () => {
        function labels(filePath: string, line: number, character: number) {
            return program.getCompletions(filePath, Position.create(line, character)).map(x => x.label);
        }

        it('offers members of active declarations, or dynamic members for types only declared inside `#if`', () => {
            program.setFile('source/lib.bs', `
                namespace alpha
                    sub beta()
                    end sub
                end namespace
                enum Direction
                    up = 1
                end enum
                #if true
                    namespace alpha
                        sub gamma()
                        end sub
                    end namespace
                    namespace omega
                        sub psi()
                        end sub
                    end namespace
                    class Person
                        name = ""
                    end class
                #end if
            `);
            program.setFile('source/main.bs', `
                sub main()
                    person = new Person()
                    #if false
                        alpha.
                        Direction.
                        omega.
                    #end if
                    #if false
                        person.
                    #end if
                end sub
            `);
            program.validate();
            expect(labels('source/main.bs', 4, 30)).to.include('beta').and.not.include('gamma');
            expect(labels('source/main.bs', 5, 34)).to.include('up');
            for (const [line, character] of [[6, 30], [9, 31]]) {
                expect(labels('source/main.bs', line, character)).to.include('ToStr').and.not.include('name');
            }
        });

        it('keeps the other completions in .brs files', () => {
            program.setFile('source/main.brs', `
                sub main()
                    outer = []
                    #if false
                        outer.
                        value.
                        callback = sub()

                        end sub
                    #end if
                end sub
            `);
            program.validate();
            //outer.|
            expect(labels('source/main.brs', 4, 30)).to.include('Push');
            //value.|  (not declared by any active code)
            expect(labels('source/main.brs', 5, 30)).to.include('ToStr');
            //a blank line inside an anonymous function
            expect(labels('source/main.brs', 7, 0)).to.include('outer');
        });
    });
});
