import * as sinonImport from 'sinon';

import { Program } from '../Program';
import type { BrsFile } from './BrsFile';
import { expect } from '../chai-config.spec';
import { DiagnosticMessages } from '../DiagnosticMessages';
import { Range } from 'vscode-languageserver';
import { ParseMode, Parser } from '../parser/Parser';
import { expectDiagnostics, expectDiagnosticsIncludes, expectZeroDiagnostics, getTestTranspile, trim } from '../testHelpers.spec';
import { standardizePath as s, util } from '../util';
import * as fsExtra from 'fs-extra';
import { BrsTranspileState } from '../parser/BrsTranspileState';
import { doesNotThrow } from 'assert';
import type { ClassStatement, MethodStatement } from '../parser/Statement';
import { tempDir, rootDir, outDir } from '../testHelpers.spec';
import { isBrsFile, isClassStatement } from '../astUtils/reflection';
import { WalkMode } from '../astUtils/visitors';

let sinon = sinonImport.createSandbox();

describe('BrsFile BrighterScript classes', () => {
    let program: Program;
    let testTranspile = getTestTranspile(() => [program, rootDir]);

    beforeEach(() => {
        fsExtra.ensureDirSync(rootDir);
        fsExtra.emptyDirSync(tempDir);
        program = new Program({ rootDir: rootDir, outDir: outDir });
    });
    afterEach(() => {
        sinon.restore();
        program.dispose();
        fsExtra.ensureDirSync(tempDir);
        fsExtra.emptyDirSync(tempDir);
    });

    function addFile(relativePath: string, text: string) {
        return program.setFile<BrsFile>({ src: `${rootDir}/${relativePath}`, dest: relativePath }, text);
    }

    it('detects all classes after parse', () => {
        let file = program.setFile<BrsFile>({ src: `${rootDir}/source/main.brs`, dest: 'source/main.brs' }, `
            class Animal
            end class
            class Duck


            end class
        `);
        const classStatements = file.ast.findChildren<ClassStatement>(isClassStatement);
        expect(classStatements.map(x => x.getName(ParseMode.BrighterScript)).sort()).to.eql(['Animal', 'Duck']);
    });

    it('does not cause errors with incomplete class statement', () => {
        program.setFile<BrsFile>({ src: `${rootDir}/source/main.bs`, dest: 'source/main.bs' }, `
            class
        `);
        program.validate();
        //if no exception was thrown, this test passes
    });

    it('catches child class missing super call in constructor', () => {
        program.setFile<BrsFile>({ src: `${rootDir}/source/main.bs`, dest: 'source/main.bs' }, `
            class Person
                sub new()
                end sub
            end class
            class Infant extends Person
                sub new()
                end sub
            end class
        `);
        program.validate();
        expectDiagnostics(program, [
            DiagnosticMessages.classConstructorMissingSuperCall()
        ]);
    });

    it('allows class named `optional`', () => {
        program.setFile('source/main.bs', `
            class optional
                thing = 1
            end class
        `);
        program.validate();
        expectZeroDiagnostics(program);
    });

    it('supports optional fields', () => {
        program.setFile('source/main.bs', `
            class Movie
                name as string
                optional subtitles as string
                public optional isRepeatEnabled as boolean
                private optional wasPlayed
            end class
        `);
        program.validate();
        expectZeroDiagnostics(program);
    });

    it('access modifier is option for override', () => {
        let file = program.setFile<BrsFile>({ src: `${rootDir}/source/main.bs`, dest: 'source/main.bs' }, `
            class Animal
                sub move()
                end sub
            end class

            class Duck extends Animal
                override sub move()
                end sub
            end class
        `);
        program.validate();
        expectZeroDiagnostics(program);
        let duckClass = file.ast.findChildren<ClassStatement>(isClassStatement, { walkMode: WalkMode.visitStatements }).find(x => x.tokens.name.text.toLowerCase() === 'duck');
        expect(duckClass).to.exist;
        expect(duckClass!.memberMap['move']).to.exist;
    });

    it('supports various namespace configurations', () => {
        program.setFile<BrsFile>({ src: `${rootDir}/source/main.bs`, dest: 'source/main.bs' }, `
            class Animal
                sub new()
                    bigBird = new Birds.Bird()
                    donald = new Birds.Duck()
                end sub
            end class

            namespace Birds
                class Bird
                    sub new()
                        dog = new Animal()
                        donald = new Duck()
                    end sub
                end class
                class Duck
                end class
            end namespace
        `);
        program.validate();
        expectZeroDiagnostics(program);
    });
    describe('super', () => {
        it('always requires super call in child constructor', () => {
            program.setFile('source/main.bs', `
                class Bird
                end class
                class Duck extends Bird
                    sub new()
                    end sub
                end class
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.classConstructorMissingSuperCall()
            ]);
        });

        it('requires super call in child when parent has own `new` method', () => {
            program.setFile('source/main.bs', `
                class Bird
                    sub new()
                    end sub
                end class
                class Duck extends Bird
                    sub new()
                    end sub
                end class
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.classConstructorMissingSuperCall()
            ]);
        });

        it('allows non-`m` expressions and statements before the super call', () => {
            program.setFile('source/main.bs', `
                class Bird
                    sub new(name)
                    end sub
                end class
                class Duck extends Bird
                    sub new(name)
                        thing = { m: "m"}
                        print thing.m
                        name = "Donald" + "Duck"
                        super(name)
                    end sub
                end class
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('allows non-`m` expressions and statements before the super call', () => {
            program.setFile('source/main.bs', `
                class Bird
                    name as string
                    sub new(name as string)
                        m.name = name
                    end sub
                end class
                class Duck extends Bird
                    sub new()
                        m.name = m.name + "Duck"
                        super("Flappy")
                    end sub
                end class
            `);
            program.validate();
            expectDiagnostics(program, [{
                ...DiagnosticMessages.classConstructorIllegalUseOfMBeforeSuperCall(),
                location: { range: Range.create(9, 24, 9, 25) }
            }, {
                ...DiagnosticMessages.classConstructorIllegalUseOfMBeforeSuperCall(),
                location: { range: Range.create(9, 33, 9, 34) }
            }]);
        });
    });

    describe('transpile', () => {
        it('does not mess with AST when injecting `super()` call', async () => {
            const file = program.setFile<BrsFile>('source/classes.bs', `
                class Parent
                end class

                class Child extends parent
                    sub new()
                        super()
                    end sub
                end class
            `);
            expect(
                (file.ast as any).statements[1].body[0].func.body.statements[0].expression.callee.tokens.name.text
            ).to.eql('super');
            await program.getTranspiledFileContents(file.srcPath);
            expect(
                (file.ast as any).statements[1].body[0].func.body.statements[0].expression.callee.tokens.name.text
            ).to.eql('super');
        });

        it('follows correct sequence for property initializers', async () => {
            await testTranspile(`
                class Animal
                    species1 = "Animal"
                    sub new()
                        print "From Animal: " + m.species1
                    end sub
                end class
                class Duck extends Animal
                    species2 = "Duck"
                    sub new()
                        super()
                        print "From Duck: " + m.species2
                    end sub
                end class
            `, `
                sub __Animal_method_new()
                    m.species1 = "Animal"
                    print "From Animal: " + m.species1
                end sub
                function __Animal_builder()
                    instance = {}
                    instance.new = __Animal_method_new
                    return instance
                end function
                function Animal()
                    instance = __Animal_builder()
                    instance.new()
                    return instance
                end function
                sub __Duck_method_new()
                    m.super0_new()
                    m.species2 = "Duck"
                    print "From Duck: " + m.species2
                end sub
                function __Duck_builder()
                    instance = __Animal_builder()
                    instance.super0_new = instance.new
                    instance.new = __Duck_method_new
                    return instance
                end function
                function Duck()
                    instance = __Duck_builder()
                    instance.new()
                    return instance
                end function
            `, 'trim', 'source/main.bs');
        });

        it('allows comments as first line of constructor', async () => {
            await testTranspile(`
                class Animal
                end class
                class Duck extends Animal
                    sub new()
                        'comment should not cause double super call
                        super()
                    end sub
                end class
            `, `
                sub __Animal_method_new()
                end sub
                function __Animal_builder()
                    instance = {}
                    instance.new = __Animal_method_new
                    return instance
                end function
                function Animal()
                    instance = __Animal_builder()
                    instance.new()
                    return instance
                end function
                sub __Duck_method_new()
                    'comment should not cause double super call
                    m.super0_new()
                end sub
                function __Duck_builder()
                    instance = __Animal_builder()
                    instance.super0_new = instance.new
                    instance.new = __Duck_method_new
                    return instance
                end function
                function Duck()
                    instance = __Duck_builder()
                    instance.new()
                    return instance
                end function
            `);
        });

        it('does not inject a call to super if one exists', async () => {
            await testTranspile(`
                class Animal
                end class
                class Duck extends Animal
                    sub new()
                        print "I am a statement which does not use m"
                        super()
                    end sub
                end class
            `, `
                sub __Animal_method_new()
                end sub
                function __Animal_builder()
                    instance = {}
                    instance.new = __Animal_method_new
                    return instance
                end function
                function Animal()
                    instance = __Animal_builder()
                    instance.new()
                    return instance
                end function
                sub __Duck_method_new()
                    print "I am a statement which does not use m"
                    m.super0_new()
                end sub
                function __Duck_builder()
                    instance = __Animal_builder()
                    instance.super0_new = instance.new
                    instance.new = __Duck_method_new
                    return instance
                end function
                function Duck()
                    instance = __Duck_builder()
                    instance.new()
                    return instance
                end function
            `);
        });

        it('handles class inheritance inferred constructor calls', async () => {
            await testTranspile(`
                class Animal
                    className1 = "Animal"
                end class
                class Duck extends Animal
                    className2 = "Duck"
                end class
                class BabyDuck extends Duck
                    className3 = "BabyDuck"
                end class
            `, `
                sub __Animal_method_new()
                    m.className1 = "Animal"
                end sub
                function __Animal_builder()
                    instance = {}
                    instance.new = __Animal_method_new
                    return instance
                end function
                function Animal()
                    instance = __Animal_builder()
                    instance.new()
                    return instance
                end function
                sub __Duck_method_new()
                    m.super0_new()
                    m.className2 = "Duck"
                end sub
                function __Duck_builder()
                    instance = __Animal_builder()
                    instance.super0_new = instance.new
                    instance.new = __Duck_method_new
                    return instance
                end function
                function Duck()
                    instance = __Duck_builder()
                    instance.new()
                    return instance
                end function
                sub __BabyDuck_method_new()
                    m.super1_new()
                    m.className3 = "BabyDuck"
                end sub
                function __BabyDuck_builder()
                    instance = __Duck_builder()
                    instance.super1_new = instance.new
                    instance.new = __BabyDuck_method_new
                    return instance
                end function
                function BabyDuck()
                    instance = __BabyDuck_builder()
                    instance.new()
                    return instance
                end function
            `, undefined, 'source/main.bs');
        });

        it('injects field initializers after a super call that is not the first statement', async () => {
            await testTranspile(`
                class Animal
                end class
                class Duck extends Animal
                    name = "duck"
                    sub new()
                        print "before super"
                        super()
                    end sub
                end class
            `, `
                sub __Animal_method_new()
                end sub
                function __Animal_builder()
                    instance = {}
                    instance.new = __Animal_method_new
                    return instance
                end function
                function Animal()
                    instance = __Animal_builder()
                    instance.new()
                    return instance
                end function
                sub __Duck_method_new()
                    print "before super"
                    m.super0_new()
                    m.name = "duck"
                end sub
                function __Duck_builder()
                    instance = __Animal_builder()
                    instance.super0_new = instance.new
                    instance.new = __Duck_method_new
                    return instance
                end function
                function Duck()
                    instance = __Duck_builder()
                    instance.new()
                    return instance
                end function
            `, undefined, 'source/main.bs');
        });

        it('injects field initializers after a super call preceded by several statements', async () => {
            await testTranspile(`
                class Animal
                end class
                class Duck extends Animal
                    name = "duck"
                    age = 1
                    sub new()
                        print "one"
                        print "two"
                        super()
                        print "three"
                    end sub
                end class
            `, `
                sub __Animal_method_new()
                end sub
                function __Animal_builder()
                    instance = {}
                    instance.new = __Animal_method_new
                    return instance
                end function
                function Animal()
                    instance = __Animal_builder()
                    instance.new()
                    return instance
                end function
                sub __Duck_method_new()
                    print "one"
                    print "two"
                    m.super0_new()
                    m.name = "duck"
                    m.age = 1
                    print "three"
                end sub
                function __Duck_builder()
                    instance = __Animal_builder()
                    instance.super0_new = instance.new
                    instance.new = __Duck_method_new
                    return instance
                end function
                function Duck()
                    instance = __Duck_builder()
                    instance.new()
                    return instance
                end function
            `, undefined, 'source/main.bs');
        });

        it('injects field initializers after a super call with arguments', async () => {
            await testTranspile(`
                class Animal
                    sub new(name)
                        print name
                    end sub
                end class
                class Duck extends Animal
                    sound = "quack"
                    sub new(name)
                        print "before super"
                        super(name)
                    end sub
                end class
            `, `
                sub __Animal_method_new(name)
                    print name
                end sub
                function __Animal_builder()
                    instance = {}
                    instance.new = __Animal_method_new
                    return instance
                end function
                function Animal(name)
                    instance = __Animal_builder()
                    instance.new(name)
                    return instance
                end function
                sub __Duck_method_new(name)
                    print "before super"
                    m.super0_new(name)
                    m.sound = "quack"
                end sub
                function __Duck_builder()
                    instance = __Animal_builder()
                    instance.super0_new = instance.new
                    instance.new = __Duck_method_new
                    return instance
                end function
                function Duck(name)
                    instance = __Duck_builder()
                    instance.new(name)
                    return instance
                end function
            `, undefined, 'source/main.bs');
        });

        it('injects field initializers at the top when the class has no parent', async () => {
            await testTranspile(`
                class Animal
                    name = "animal"
                    sub new()
                        print "hello"
                    end sub
                end class
            `, `
                sub __Animal_method_new()
                    m.name = "animal"
                    print "hello"
                end sub
                function __Animal_builder()
                    instance = {}
                    instance.new = __Animal_method_new
                    return instance
                end function
                function Animal()
                    instance = __Animal_builder()
                    instance.new()
                    return instance
                end function
            `, undefined, 'source/main.bs');
        });

        it('injects field initializers after an injected super call in a multi-level hierarchy', async () => {
            await testTranspile(`
                class Animal
                    a = 1
                end class
                class Duck extends Animal
                    b = 2
                    sub new()
                        print "duck"
                        super()
                    end sub
                end class
                class BabyDuck extends Duck
                    c = 3
                    sub new()
                        print "baby"
                        super()
                    end sub
                end class
            `, `
                sub __Animal_method_new()
                    m.a = 1
                end sub
                function __Animal_builder()
                    instance = {}
                    instance.new = __Animal_method_new
                    return instance
                end function
                function Animal()
                    instance = __Animal_builder()
                    instance.new()
                    return instance
                end function
                sub __Duck_method_new()
                    print "duck"
                    m.super0_new()
                    m.b = 2
                end sub
                function __Duck_builder()
                    instance = __Animal_builder()
                    instance.super0_new = instance.new
                    instance.new = __Duck_method_new
                    return instance
                end function
                function Duck()
                    instance = __Duck_builder()
                    instance.new()
                    return instance
                end function
                sub __BabyDuck_method_new()
                    print "baby"
                    m.super1_new()
                    m.c = 3
                end sub
                function __BabyDuck_builder()
                    instance = __Duck_builder()
                    instance.super1_new = instance.new
                    instance.new = __BabyDuck_method_new
                    return instance
                end function
                function BabyDuck()
                    instance = __BabyDuck_builder()
                    instance.new()
                    return instance
                end function
            `, undefined, 'source/main.bs');
        });

        it('injects field initializers after super when a plugin inserts a statement before it', async () => {
            //this mirrors what rooibos' code-coverage instrumentation does: it walks the AST and splices
            //a tracking statement in front of every statement, which used to push `super()` off index 0
            //and cause field initializers to be emitted *before* the super call
            program.plugins.add({
                name: 'test-plugin',
                beforeFileTranspile: (event) => {
                    const classStatement = (event.file as BrsFile)['_cachedLookups'].classStatements.find(x => x.tokens.name.text === 'Duck');
                    const ctor = classStatement?.memberMap['new'] as MethodStatement;
                    if (ctor) {
                        const tracker = Parser.parse(`track("line1")`).ast.statements[0];
                        event.editor.arrayUnshift(ctor.func.body.statements, tracker);
                    }
                }
            });
            await testTranspile(`
                class Animal
                end class
                class Duck extends Animal
                    name = "duck"
                    sub new()
                        super()
                    end sub
                end class
            `, `
                sub __Animal_method_new()
                end sub
                function __Animal_builder()
                    instance = {}
                    instance.new = __Animal_method_new
                    return instance
                end function
                function Animal()
                    instance = __Animal_builder()
                    instance.new()
                    return instance
                end function
                sub __Duck_method_new()
                    track("line1")
                    m.super0_new()
                    m.name = "duck"
                end sub
                function __Duck_builder()
                    instance = __Animal_builder()
                    instance.super0_new = instance.new
                    instance.new = __Duck_method_new
                    return instance
                end function
                function Duck()
                    instance = __Duck_builder()
                    instance.new()
                    return instance
                end function
            `, undefined, 'source/main.bs');
        });

        it('works with namespaces', async () => {
            await testTranspile(`
                namespace Birds.WaterFowl
                    class Duck
                    end class
                    class BabyDuck extends Duck
                    end class
                end namespace
            `, `
                sub __Birds_WaterFowl_Duck_method_new()
                end sub
                function __Birds_WaterFowl_Duck_builder()
                    instance = {}
                    instance.new = __Birds_WaterFowl_Duck_method_new
                    return instance
                end function
                function Birds_WaterFowl_Duck()
                    instance = __Birds_WaterFowl_Duck_builder()
                    instance.new()
                    return instance
                end function
                sub __Birds_WaterFowl_BabyDuck_method_new()
                    m.super0_new()
                end sub
                function __Birds_WaterFowl_BabyDuck_builder()
                    instance = __Birds_WaterFowl_Duck_builder()
                    instance.super0_new = instance.new
                    instance.new = __Birds_WaterFowl_BabyDuck_method_new
                    return instance
                end function
                function Birds_WaterFowl_BabyDuck()
                    instance = __Birds_WaterFowl_BabyDuck_builder()
                    instance.new()
                    return instance
                end function
            `, undefined, 'source/main.bs');
        });

        it('works for simple class', async () => {
            await testTranspile(`
                class Duck
                end class
            `, `
                sub __Duck_method_new()
                end sub
                function __Duck_builder()
                    instance = {}
                    instance.new = __Duck_method_new
                    return instance
                end function
                function Duck()
                    instance = __Duck_builder()
                    instance.new()
                    return instance
                end function
            `, undefined, 'source/main.bs');
        });

        it('inherits the parameters of the last known constructor', async () => {
            await testTranspile(`
                class Animal
                    sub new(p1)
                    end sub
                end class
                class Bird extends Animal
                end class
                class Duck extends Bird
                    sub new(p1, p2)
                        super(p1)
                        m.p2 = p2
                    end sub
                    private p2 as dynamic
                end class
                class BabyDuck extends Duck
                end class
            `, `
                sub __Animal_method_new(p1)
                end sub
                function __Animal_builder()
                    instance = {}
                    instance.new = __Animal_method_new
                    return instance
                end function
                function Animal(p1)
                    instance = __Animal_builder()
                    instance.new(p1)
                    return instance
                end function
                sub __Bird_method_new(p1)
                    m.super0_new(p1)
                end sub
                function __Bird_builder()
                    instance = __Animal_builder()
                    instance.super0_new = instance.new
                    instance.new = __Bird_method_new
                    return instance
                end function
                function Bird(p1)
                    instance = __Bird_builder()
                    instance.new(p1)
                    return instance
                end function
                sub __Duck_method_new(p1, p2)
                    m.super1_new(p1)
                    m.p2 = invalid
                    m.p2 = p2
                end sub
                function __Duck_builder()
                    instance = __Bird_builder()
                    instance.super1_new = instance.new
                    instance.new = __Duck_method_new
                    return instance
                end function
                function Duck(p1, p2)
                    instance = __Duck_builder()
                    instance.new(p1, p2)
                    return instance
                end function
                sub __BabyDuck_method_new(p1, p2)
                    m.super2_new(p1, p2)
                end sub
                function __BabyDuck_builder()
                    instance = __Duck_builder()
                    instance.super2_new = instance.new
                    instance.new = __BabyDuck_method_new
                    return instance
                end function
                function BabyDuck(p1, p2)
                    instance = __BabyDuck_builder()
                    instance.new(p1, p2)
                    return instance
                end function
            `);
        });

        it('registers the constructor and properly handles its parameters', async () => {
            await testTranspile(`
                class Duck
                    sub new(name as string, age as integer)
                    end sub
                end class
            `, `
                sub __Duck_method_new(name as string, age as integer)
                end sub
                function __Duck_builder()
                    instance = {}
                    instance.new = __Duck_method_new
                    return instance
                end function
                function Duck(name as string, age as integer)
                    instance = __Duck_builder()
                    instance.new(name, age)
                    return instance
                end function
            `, undefined, 'source/main.bs');
        });

        it('does not crash synthesizing an implicit constructor whose inherited param is a class type declared in a different namespace', async () => {
            await testTranspile(`
                namespace Foo
                    class Thing
                    end class

                    class Base
                        sub new(t as Thing)
                            m.thing = t
                        end sub
                        thing as Thing
                    end class
                end namespace

                namespace Bar
                    class DerivedImplicitCtor extends Foo.Base
                        extra as integer = 2
                    end class
                end namespace
            `, `
                sub __Foo_Thing_method_new()
                end sub
                function __Foo_Thing_builder()
                    instance = {}
                    instance.new = __Foo_Thing_method_new
                    return instance
                end function
                function Foo_Thing()
                    instance = __Foo_Thing_builder()
                    instance.new()
                    return instance
                end function
                sub __Foo_Base_method_new(t as dynamic)
                    m.thing = invalid
                    m.thing = t
                end sub
                function __Foo_Base_builder()
                    instance = {}
                    instance.new = __Foo_Base_method_new
                    return instance
                end function
                function Foo_Base(t as dynamic)
                    instance = __Foo_Base_builder()
                    instance.new(t)
                    return instance
                end function
                sub __Bar_DerivedImplicitCtor_method_new(t as dynamic)
                    m.super0_new(t)
                    m.extra = 2
                end sub
                function __Bar_DerivedImplicitCtor_builder()
                    instance = __Foo_Base_builder()
                    instance.super0_new = instance.new
                    instance.new = __Bar_DerivedImplicitCtor_method_new
                    return instance
                end function
                function Bar_DerivedImplicitCtor(t as dynamic)
                    instance = __Bar_DerivedImplicitCtor_builder()
                    instance.new(t)
                    return instance
                end function
            `, undefined, 'source/main.bs');
        });

        it('does not crash synthesizing an implicit constructor whose inherited param is a class type declared in the same namespace', async () => {
            await testTranspile(`
                namespace Foo
                    class Thing
                    end class

                    class Base
                        sub new(t as Thing)
                            m.thing = t
                        end sub
                        thing as Thing
                    end class

                    class DerivedSameNs extends Base
                        extra as integer = 2
                    end class
                end namespace
            `, `
                sub __Foo_Thing_method_new()
                end sub
                function __Foo_Thing_builder()
                    instance = {}
                    instance.new = __Foo_Thing_method_new
                    return instance
                end function
                function Foo_Thing()
                    instance = __Foo_Thing_builder()
                    instance.new()
                    return instance
                end function
                sub __Foo_Base_method_new(t as dynamic)
                    m.thing = invalid
                    m.thing = t
                end sub
                function __Foo_Base_builder()
                    instance = {}
                    instance.new = __Foo_Base_method_new
                    return instance
                end function
                function Foo_Base(t as dynamic)
                    instance = __Foo_Base_builder()
                    instance.new(t)
                    return instance
                end function
                sub __Foo_DerivedSameNs_method_new(t as dynamic)
                    m.super0_new(t)
                    m.extra = 2
                end sub
                function __Foo_DerivedSameNs_builder()
                    instance = __Foo_Base_builder()
                    instance.super0_new = instance.new
                    instance.new = __Foo_DerivedSameNs_method_new
                    return instance
                end function
                function Foo_DerivedSameNs(t as dynamic)
                    instance = __Foo_DerivedSameNs_builder()
                    instance.new(t)
                    return instance
                end function
            `, undefined, 'source/main.bs');
        });

        it('properly handles child class constructor override and super calls', async () => {
            await testTranspile(`
                class Animal
                    sub new(name as string)
                    end sub

                    sub DoSomething()
                    end sub
                end class

                class Duck extends Animal
                    sub new(name as string, age as integer)
                        super(name)
                        super.DoSomething()
                    end sub
                end class
            `, `
                sub __Animal_method_new(name as string)
                end sub
                sub __Animal_method_DoSomething()
                end sub
                function __Animal_builder()
                    instance = {}
                    instance.new = __Animal_method_new
                    instance.DoSomething = __Animal_method_DoSomething
                    return instance
                end function
                function Animal(name as string)
                    instance = __Animal_builder()
                    instance.new(name)
                    return instance
                end function
                sub __Duck_method_new(name as string, age as integer)
                    m.super0_new(name)
                    m.super0_DoSomething()
                end sub
                function __Duck_builder()
                    instance = __Animal_builder()
                    instance.super0_new = instance.new
                    instance.new = __Duck_method_new
                    return instance
                end function
                function Duck(name as string, age as integer)
                    instance = __Duck_builder()
                    instance.new(name, age)
                    return instance
                end function
            `, undefined, 'source/main.bs');
        });

        it('transpiles super in nested blocks', async () => {
            await testTranspile(`
                class Creature
                    sub new(name as string)
                    end sub
                    function sayHello(text)
                    ? text
                    end function
                end class

                class Duck extends Creature
                    override function sayHello(text)
                        text = "The duck says " + text
                        if text <> invalid
                            super.sayHello(text)
                        end if
                    end function
                end class
            `, `
                sub __Creature_method_new(name as string)
                end sub
                function __Creature_method_sayHello(text)
                    ? text
                end function
                function __Creature_builder()
                    instance = {}
                    instance.new = __Creature_method_new
                    instance.sayHello = __Creature_method_sayHello
                    return instance
                end function
                function Creature(name as string)
                    instance = __Creature_builder()
                    instance.new(name)
                    return instance
                end function
                sub __Duck_method_new(name as string)
                    m.super0_new(name)
                end sub
                function __Duck_method_sayHello(text)
                    text = "The duck says " + text
                    if text <> invalid
                        m.super0_sayHello(text)
                    end if
                end function
                function __Duck_builder()
                    instance = __Creature_builder()
                    instance.super0_new = instance.new
                    instance.new = __Duck_method_new
                    instance.super0_sayHello = instance.sayHello
                    instance.sayHello = __Duck_method_sayHello
                    return instance
                end function
                function Duck(name as string)
                    instance = __Duck_builder()
                    instance.new(name)
                    return instance
                end function
            `, 'trim', 'source/main.bs'
            );
        });

        it('properly transpiles classes from outside current namespace', async () => {
            addFile('source/Animals.bs', `
                namespace Animals
                    class Duck
                    end class
                end namespace
                class Bird
                end class
            `);
            await testTranspile(`
                namespace Animals
                    sub init()
                        donaldDuck = new Duck()
                        daffyDuck = new Animals.Duck()
                        bigBird = new Bird()
                    end sub
                end namespace
            `, `
                sub Animals_init()
                    donaldDuck = Animals_Duck()
                    daffyDuck = Animals_Duck()
                    bigBird = Bird()
                end sub
            `, undefined, 'source/main.bs');
        });

        it('properly transpiles new statement for missing class ', async () => {
            await testTranspile(`
                sub main()
                    bob = new Human()
                end sub
            `, `
                sub main()
                    bob = Human()
                end sub
            `, undefined, 'source/main.bs', false);
        });

        it('new keyword transpiles correctly', async () => {
            addFile('source/Animal.bs', `
                class Animal
                    sub new(name as string)
                    end sub
                end class
            `);
            await testTranspile(`
                sub main()
                    a = new Animal("donald")
                end sub
            `, `
                sub main()
                    a = Animal("donald")
                end sub
            `, undefined, 'source/main.bs');
        });

        it('calls super ', async () => {
            const { file } = await testTranspile(`
                class Parent
                    sub new()
                    end sub
                end class
                class Child extends Parent
                    sub new()
                    end sub
                end class
            `, `
                sub __Parent_method_new()
                end sub
                function __Parent_builder()
                    instance = {}
                    instance.new = __Parent_method_new
                    return instance
                end function
                function Parent()
                    instance = __Parent_builder()
                    instance.new()
                    return instance
                end function
                sub __Child_method_new()
                    m.super0_new()
                end sub
                function __Child_builder()
                    instance = __Parent_builder()
                    instance.super0_new = instance.new
                    instance.new = __Child_method_new
                    return instance
                end function
                function Child()
                    instance = __Child_builder()
                    instance.new()
                    return instance
                end function
            `, undefined, undefined, false);
            //the AST should not be permanently modified
            const constructor = (file as any).ast.statements[0].body[0] as MethodStatement;
            expect(constructor.func.body.statements).to.be.lengthOf(0);
        });

        it('adds field initializers', async () => {
            const { file } = await testTranspile(`
                class Person
                    sub new()
                    end sub
                    name = "Bob"
                end class
            `, `
                sub __Person_method_new()
                    m.name = "Bob"
                end sub
                function __Person_builder()
                    instance = {}
                    instance.new = __Person_method_new
                    return instance
                end function
                function Person()
                    instance = __Person_builder()
                    instance.new()
                    return instance
                end function
            `);
            //the AST should not be permanently modified
            const constructor = (file as any).ast.statements[0].body[0] as MethodStatement;
            expect(constructor.func.body.statements).to.be.lengthOf(0);
        });

        it('does not screw up local variable references', async () => {
            await testTranspile(`
                class Animal
                    sub new(name as string)
                        m.name = name
                    end sub

                    name as string

                    sub move(distanceInMeters as integer)
                        print m.name + " moved " + distanceInMeters.ToStr() + " meters"
                    end sub
                end class

                class Duck extends Animal
                    override sub move(distanceInMeters as integer)
                        print "Waddling..."
                        super.move(distanceInMeters)
                    end sub
                end class

                class BabyDuck extends Duck
                    override sub move(distanceInMeters as integer)
                        super.move(distanceInMeters)
                        print "Fell over...I'm new at this"
                    end sub
                end class

                sub Main()
                    smokey = new Animal("Smokey")
                    smokey.move(1)
                    '> Bear moved 1 meters

                    donald = new Duck("Donald")
                    donald.move(2)
                    '> Waddling...\\nDonald moved 2 meters

                    dewey = new BabyDuck("Dewey")
                    dewey.move(3)
                    '> Waddling...\\nDewey moved 2 meters\\nFell over...I'm new at this
                end sub
            `, `
                sub __Animal_method_new(name as string)
                    m.name = invalid
                    m.name = name
                end sub
                sub __Animal_method_move(distanceInMeters as integer)
                    print m.name + " moved " + distanceInMeters.ToStr() + " meters"
                end sub
                function __Animal_builder()
                    instance = {}
                    instance.new = __Animal_method_new
                    instance.move = __Animal_method_move
                    return instance
                end function
                function Animal(name as string)
                    instance = __Animal_builder()
                    instance.new(name)
                    return instance
                end function
                sub __Duck_method_new(name as string)
                    m.super0_new(name)
                end sub
                sub __Duck_method_move(distanceInMeters as integer)
                    print "Waddling..."
                    m.super0_move(distanceInMeters)
                end sub
                function __Duck_builder()
                    instance = __Animal_builder()
                    instance.super0_new = instance.new
                    instance.new = __Duck_method_new
                    instance.super0_move = instance.move
                    instance.move = __Duck_method_move
                    return instance
                end function
                function Duck(name as string)
                    instance = __Duck_builder()
                    instance.new(name)
                    return instance
                end function
                sub __BabyDuck_method_new(name as string)
                    m.super1_new(name)
                end sub
                sub __BabyDuck_method_move(distanceInMeters as integer)
                    m.super1_move(distanceInMeters)
                    print "Fell over...I'm new at this"
                end sub
                function __BabyDuck_builder()
                    instance = __Duck_builder()
                    instance.super1_new = instance.new
                    instance.new = __BabyDuck_method_new
                    instance.super1_move = instance.move
                    instance.move = __BabyDuck_method_move
                    return instance
                end function
                function BabyDuck(name as string)
                    instance = __BabyDuck_builder()
                    instance.new(name)
                    return instance
                end function

                sub Main()
                    smokey = Animal("Smokey")
                    smokey.move(1)
                    '> Bear moved 1 meters

                    donald = Duck("Donald")
                    donald.move(2)
                    '> Waddling...\\nDonald moved 2 meters

                    dewey = BabyDuck("Dewey")
                    dewey.move(3)
                    '> Waddling...\\nDewey moved 2 meters\\nFell over...I'm new at this
                end sub
            `, 'trim', 'source/main.bs');
        });

        it('calculates the proper super index', async () => {
            await testTranspile(`
                class Duck
                    public sub walk(meters as integer)
                        print "Walked " + meters.ToStr() + " meters"
                    end sub
                end class

                class BabyDuck extends Duck
                    public override sub walk(meters as integer)
                        print "Tripped"
                        super.walk(meters)
                    end sub
                end class
            `, `
                sub __Duck_method_new()
                end sub
                sub __Duck_method_walk(meters as integer)
                    print "Walked " + meters.ToStr() + " meters"
                end sub
                function __Duck_builder()
                    instance = {}
                    instance.new = __Duck_method_new
                    instance.walk = __Duck_method_walk
                    return instance
                end function
                function Duck()
                    instance = __Duck_builder()
                    instance.new()
                    return instance
                end function
                sub __BabyDuck_method_new()
                    m.super0_new()
                end sub
                sub __BabyDuck_method_walk(meters as integer)
                    print "Tripped"
                    m.super0_walk(meters)
                end sub
                function __BabyDuck_builder()
                    instance = __Duck_builder()
                    instance.super0_new = instance.new
                    instance.new = __BabyDuck_method_new
                    instance.super0_walk = instance.walk
                    instance.walk = __BabyDuck_method_walk
                    return instance
                end function
                function BabyDuck()
                    instance = __BabyDuck_builder()
                    instance.new()
                    return instance
                end function
            `, 'trim', 'source/main.bs');
        });


        it('adds namespacing to constructors on field definitions', async () => {
            await testTranspile(`
                namespace MyNS
                    class KlassOne
                        other = new KlassTwo()
                    end class

                    class KlassTwo
                    end class
                end namespace
            `, `
                sub __MyNS_KlassOne_method_new()
                    m.other = MyNS_KlassTwo()
                end sub
                function __MyNS_KlassOne_builder()
                    instance = {}
                    instance.new = __MyNS_KlassOne_method_new
                    return instance
                end function
                function MyNS_KlassOne()
                    instance = __MyNS_KlassOne_builder()
                    instance.new()
                    return instance
                end function
                sub __MyNS_KlassTwo_method_new()
                end sub
                function __MyNS_KlassTwo_builder()
                    instance = {}
                    instance.new = __MyNS_KlassTwo_method_new
                    return instance
                end function
                function MyNS_KlassTwo()
                    instance = __MyNS_KlassTwo_builder()
                    instance.new()
                    return instance
                end function
            `, 'trim', 'source/main.bs');
        });

        it('works with enums as field initial values inside a namespace', async () => {
            await testTranspile(`
                namespace MyNS
                    class HasEnumKlass
                        enumValue = MyEnum.A
                    end class
                    enum MyEnum
                        A = "A"
                        B = "B"
                    end enum
                end namespace
            `, `
                sub __MyNS_HasEnumKlass_method_new()
                    m.enumValue = "A"
                end sub
                function __MyNS_HasEnumKlass_builder()
                    instance = {}
                    instance.new = __MyNS_HasEnumKlass_method_new
                    return instance
                end function
                function MyNS_HasEnumKlass()
                    instance = __MyNS_HasEnumKlass_builder()
                    instance.new()
                    return instance
                end function
            `, 'trim', 'source/main.bs');
        });

        it('allows enums as super args inside a namespace', async () => {
            await testTranspile(`
                namespace MyNS
                    class SubKlass extends SuperKlass
                        sub new()
                            super(MyEnum.B)
                        end sub
                    end class

                    class SuperKlass
                        sub new(enumVal as MyEnum)
                            print enumVal
                        end sub
                    end class

                    enum MyEnum
                        A = "A"
                        B = "B"
                    end enum
                end namespace
            `, `
                sub __MyNS_SubKlass_method_new()
                    m.super0_new("B")
                end sub
                function __MyNS_SubKlass_builder()
                    instance = __MyNS_SuperKlass_builder()
                    instance.super0_new = instance.new
                    instance.new = __MyNS_SubKlass_method_new
                    return instance
                end function
                function MyNS_SubKlass()
                    instance = __MyNS_SubKlass_builder()
                    instance.new()
                    return instance
                end function
                sub __MyNS_SuperKlass_method_new(enumVal as dynamic)
                    print enumVal
                end sub
                function __MyNS_SuperKlass_builder()
                    instance = {}
                    instance.new = __MyNS_SuperKlass_method_new
                    return instance
                end function
                function MyNS_SuperKlass(enumVal as dynamic)
                    instance = __MyNS_SuperKlass_builder()
                    instance.new(enumVal)
                    return instance
                end function
            `, 'trim', 'source/main.bs');
        });

        it('works with enums as values referenced in a namespace directly', async () => {
            await testTranspile(`
                namespace MyNS
                    class HasEnumKlass
                        myArray = [true, true] as boolean[]
                        sub new()
                            m.myArray[MyEnum.A] = true
                            m.myArray[MyEnum.B] = false
                        end sub
                    end class
                    enum MyEnum
                        A = 0
                        B = 1
                    end enum
                end namespace
            `, `
                sub __MyNS_HasEnumKlass_method_new()
                    m.myArray = [
                        true
                        true
                    ]
                    m.myArray[0] = true
                    m.myArray[1] = false
                end sub
                function __MyNS_HasEnumKlass_builder()
                    instance = {}
                    instance.new = __MyNS_HasEnumKlass_method_new
                    return instance
                end function
                function MyNS_HasEnumKlass()
                    instance = __MyNS_HasEnumKlass_builder()
                    instance.new()
                    return instance
                end function
            `, 'trim', 'source/main.bs');
        });

        it('works with enums as values referenced in a namespace with namespace', async () => {
            await testTranspile(`
                namespace MyNS
                    class HasEnumKlass
                        myArray = [true, true] as boolean[]
                        sub new()
                            m.myArray[MyNS.MyEnum.A] = true
                            m.myArray[MyNS.MyEnum.B] = false
                        end sub
                    end class
                    enum MyEnum
                        A = 0
                        B = 1
                    end enum
                end namespace
            `, `
                sub __MyNS_HasEnumKlass_method_new()
                    m.myArray = [
                        true
                        true
                    ]
                    m.myArray[0] = true
                    m.myArray[1] = false
                end sub
                function __MyNS_HasEnumKlass_builder()
                    instance = {}
                    instance.new = __MyNS_HasEnumKlass_method_new
                    return instance
                end function
                function MyNS_HasEnumKlass()
                    instance = __MyNS_HasEnumKlass_builder()
                    instance.new()
                    return instance
                end function
            `, 'trim', 'source/main.bs');
        });

        it('allows namespaced class function as function parameters', async () => {
            await testTranspile(`
                namespace Alpha
                    function foo()
                        return 1
                    end function

                    function callSomeFunc(f as function)
                        return f()
                    end function

                    sub callFoo()
                        callSomeFunc(foo)
                    end sub
                end namespace
            `, `
                function Alpha_foo()
                    return 1
                end function

                function Alpha_callSomeFunc(f as function)
                    return f()
                end function

                sub Alpha_callFoo()
                    Alpha_callSomeFunc(Alpha_foo)
                end sub
            `, 'trim', 'source/main.bs');
        });

        it('allows namespaced class constructors as function parameters', async () => {
            await testTranspile(`
                namespace Alpha
                    class Button
                    end class

                    function callSomeFunc(f as function)
                        return f()
                    end function

                    sub makeButton()
                        callSomeFunc(Button)
                    end sub
                end namespace
            `, `
                sub __Alpha_Button_method_new()
                end sub
                function __Alpha_Button_builder()
                    instance = {}
                    instance.new = __Alpha_Button_method_new
                    return instance
                end function
                function Alpha_Button()
                    instance = __Alpha_Button_builder()
                    instance.new()
                    return instance
                end function

                function Alpha_callSomeFunc(f as function)
                    return f()
                end function

                sub Alpha_makeButton()
                    Alpha_callSomeFunc(Alpha_Button)
                end sub
            `, 'trim', 'source/main.bs');
        });

        it('allows class constructors as functions in array', async () => {
            await testTranspile(`
                namespace Alpha
                    class Button
                    end class

                    class ButtonContainer
                        private button = new Alpha.Button()

                        sub new()
                            m.init()
                        end sub

                        sub init()
                            button = new Alpha.Button()
                            items = [m.button, button, Alpha.Button]
                        end sub
                    end class
                end namespace
            `, `
                sub __Alpha_Button_method_new()
                end sub
                function __Alpha_Button_builder()
                    instance = {}
                    instance.new = __Alpha_Button_method_new
                    return instance
                end function
                function Alpha_Button()
                    instance = __Alpha_Button_builder()
                    instance.new()
                    return instance
                end function
                sub __Alpha_ButtonContainer_method_new()
                    m.button = Alpha_Button()
                    m.init()
                end sub
                sub __Alpha_ButtonContainer_method_init()
                    button = Alpha_Button()
                    items = [
                        m.button
                        button
                        Alpha_Button
                    ]
                end sub
                function __Alpha_ButtonContainer_builder()
                    instance = {}
                    instance.new = __Alpha_ButtonContainer_method_new
                    instance.init = __Alpha_ButtonContainer_method_init
                    return instance
                end function
                function Alpha_ButtonContainer()
                    instance = __Alpha_ButtonContainer_builder()
                    instance.new()
                    return instance
                end function
            `, 'trim', 'source/main.bs');
        });


        it('puts leading comments from methods in correct place', async () => {
            await testTranspile(`
                    class Duck
                        ' hatch from egg
                        sub new()
                        end sub
                        ' it must be a duck
                        sub quack()
                            ' what does a duck say?
                            print "quack"
                        end sub
                    end class
                `, `
                    ' hatch from egg
                    sub __Duck_method_new()
                    end sub
                    ' it must be a duck
                    sub __Duck_method_quack()
                        ' what does a duck say?
                        print "quack"
                    end sub
                    function __Duck_builder()
                        instance = {}
                        ' hatch from egg
                        instance.new = __Duck_method_new
                        ' it must be a duck
                        instance.quack = __Duck_method_quack
                        return instance
                    end function
                    function Duck()
                        instance = __Duck_builder()
                        instance.new()
                        return instance
                    end function
                `, undefined, 'source/main.bs');
        });

        it('puts leading comments from fields in correct place', async () => {
            await testTranspile(`
                    class Duck
                        ' what kind of duck?
                        type as string = "mallard"
                    end class
                `, `
                    sub __Duck_method_new()
                        ' what kind of duck?
                        m.type = "mallard"
                    end sub
                    function __Duck_builder()
                        instance = {}
                        instance.new = __Duck_method_new
                        return instance
                    end function
                    function Duck()
                        instance = __Duck_builder()
                        instance.new()
                        return instance
                    end function
                `, undefined, 'source/main.bs');
        });
    });

    it('detects using `new` keyword on non-classes', () => {
        program.setFile('source/main.bs', `
            sub quack()
            end sub
            sub main()
                duck = new quack()
            end sub
        `);
        program.validate();
        expectDiagnostics(program, [
            DiagnosticMessages.expressionIsNotConstructable('quack')
        ]);
    });

    it('detects missing call to super', () => {
        program.setFile('source/main.bs', `
            class Animal
                sub new()
                end sub
            end class
            class Duck extends Animal
                sub new()
                end sub
            end class
        `);
        program.validate();
        expectDiagnostics(program, [
            DiagnosticMessages.classConstructorMissingSuperCall()
        ]);
    });

    it('detects direct circular extends', () => {
        //direct
        program.setFile('source/Direct.bs', `
            class Parent extends Child
            end class

            class Child extends Parent
            end class
        `);
        program.validate();
        expect(
            program.getDiagnostics().map(x => x.message).sort()
        ).to.eql([
            DiagnosticMessages.circularReferenceDetected(['Child', 'Parent', 'Child']).message,
            DiagnosticMessages.circularReferenceDetected(['Parent', 'Child', 'Parent']).message
        ]);
    });

    it('detects indirect circular extends', () => {
        //direct
        program.setFile('source/Indirect.bs', `
            class Parent extends Grandchild
            end class

            class Child extends Parent
            end class

            class Grandchild extends Child
            end class
        `);
        program.validate();
        expect(
            program.getDiagnostics().map(x => x.message).sort()
        ).to.eql([
            DiagnosticMessages.circularReferenceDetected(['Child', 'Parent', 'Grandchild', 'Child']).message,
            DiagnosticMessages.circularReferenceDetected(['Grandchild', 'Child', 'Parent', 'Grandchild']).message,
            DiagnosticMessages.circularReferenceDetected(['Parent', 'Grandchild', 'Child', 'Parent']).message
        ]);
    });

    describe('circular class inheritance', () => {
        function circularReference(...classNames: string[]) {
            return DiagnosticMessages.circularReferenceDetected(classNames);
        }

        async function transpileAll() {
            for (const file of Object.values(program.files)) {
                if (isBrsFile(file)) {
                    await program.getTranspiledFileContents(file.srcPath);
                }
            }
        }

        it('reports a class that extends itself once and still transpiles', async () => {
            addFile('source/a.bs', `
                class A extends A
                end class
            `);
            program.validate();
            expectDiagnostics(program, [circularReference('A', 'A')]);
            await transpileAll();
        });

        it('reports each class in a two-file cycle once and still transpiles', async () => {
            addFile('source/a.bs', `
                class A extends B
                end class
            `);
            addFile('source/b.bs', `
                class B extends A
                end class
            `);
            program.validate();
            expectDiagnostics(program, [
                circularReference('A', 'B', 'A'),
                circularReference('B', 'A', 'B')
            ]);
            await transpileAll();
        });

        it('reports each class in a three-file cycle once and still transpiles', async () => {
            addFile('source/a.bs', `
                class A extends B
                end class
            `);
            addFile('source/b.bs', `
                class B extends C
                end class
            `);
            addFile('source/c.bs', `
                class C extends A
                end class
                sub main(x as A)
                    print x.missing
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                circularReference('A', 'B', 'C', 'A'),
                circularReference('B', 'C', 'A', 'B'),
                circularReference('C', 'A', 'B', 'C'),
                DiagnosticMessages.cannotFindName('missing', 'A.missing', 'A')
            ]);
            await transpileAll();
        });

        it('does not report classes that only extend into a cycle', async () => {
            addFile('source/a.bs', `
                class A extends B
                end class
                class B extends A
                end class
                class D extends A
                end class
            `);
            program.validate();
            expectDiagnostics(program, [
                circularReference('A', 'B', 'A'),
                circularReference('B', 'A', 'B')
            ]);
            await transpileAll();
        });

        it('does not report a class extending into a self-cycle', async () => {
            addFile('source/a.bs', `
                class A extends A
                end class
                class D extends A
                end class
            `);
            program.validate();
            expectDiagnostics(program, [circularReference('A', 'A')]);
            await transpileAll();
        });

        it('does not report an overridden method as missing the override keyword in a cycle', () => {
            addFile('source/a.bs', `
                class A extends B
                    sub run()
                    end sub
                end class
                class B extends A
                    sub other()
                    end sub
                end class
            `);
            program.validate();
            expectDiagnostics(program, [
                circularReference('A', 'B', 'A'),
                circularReference('B', 'A', 'B')
            ]);
        });

        it('reports a cycle when the cyclic class is constructed and its members are used', async () => {
            addFile('source/a.bs', `
                class A extends B
                    name as string
                    sub new()
                        super()
                        print m.name
                        print m.missing
                    end sub
                    sub run()
                        super.run()
                    end sub
                end class
                class B extends A
                end class
                sub main()
                    x = new A()
                    print x.name
                    print x.missing
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                circularReference('A', 'B', 'A'),
                circularReference('B', 'A', 'B'),
                DiagnosticMessages.cannotFindName('missing', 'A.missing', 'A'),
                DiagnosticMessages.cannotFindName('missing', 'A.missing', 'A')
            ]);
            await transpileAll();
        });

        it('reports type mismatches when a cyclic class instance is assigned or passed to another class type', () => {
            addFile('source/a.bs', `
                class A extends A
                end class
                class C
                end class
                sub take(value as C)
                end sub
                sub main(x as A)
                    y as C = x
                    take(x)
                    print y
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                circularReference('A', 'A'),
                'assignment-type-mismatch',
                'argument-type-mismatch'
            ]);
        });

        it('reports a missing member on the cyclic class name', () => {
            addFile('source/a.bs', `
                class A extends B
                end class
                class B extends A
                end class
                sub main()
                    print A.foo
                    print B.foo
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                circularReference('A', 'B', 'A'),
                circularReference('B', 'A', 'B'),
                'cannot-find-name',
                'cannot-find-name'
            ]);
        });

        it('reports a missing member on a namespaced cyclic class name', () => {
            addFile('source/a.bs', `
                namespace alpha
                    class A extends alpha.B
                    end class
                    class B extends alpha.A
                    end class
                end namespace
                sub main()
                    print alpha.A.foo
                    x = new alpha.A()
                    print x.foo
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [
                circularReference('alpha.A', 'alpha.B', 'alpha.A'),
                circularReference('alpha.B', 'alpha.A', 'alpha.B'),
                'cannot-find-name',
                'cannot-find-name'
            ]);
        });

        it('validates protected member access inside a cyclic class', () => {
            addFile('source/a.bs', `
                class A extends B
                    protected sub hidden()
                    end sub
                    sub run()
                        m.hidden()
                    end sub
                end class
                class B extends A
                    protected sub other()
                    end sub
                end class
            `);
            program.validate();
            expectDiagnostics(program, [
                circularReference('A', 'B', 'A'),
                circularReference('B', 'A', 'B')
            ]);
        });

        it('completes inside a cyclic class method', () => {
            addFile('source/a.bs', `
                class A extends B
                    protected name as string
                    sub run()
                        m.
                    end sub
                end class
                class B extends A
                end class
            `);
            program.validate();
            const completions = program.getCompletions(`${rootDir}/source/a.bs`, util.createPosition(4, 26));
            expect(completions.map(x => x.label)).to.include('name');
        });

        it('completes members of a value whose class cycle spans two files', () => {
            addFile('source/a.bs', `
                class A extends B
                    name as string
                end class
                sub main(x as A)
                    x.
                end sub
            `);
            addFile('source/b.bs', `
                class B extends A
                    title as string
                end class
            `);
            program.validate();
            const completions = program.getCompletions(`${rootDir}/source/a.bs`, util.createPosition(5, 22));
            expect(completions.map(x => x.label)).to.include('name');
        });

        it('returns from signature help when calling a method no class in the cycle defines', () => {
            addFile('source/a.bs', `
                class A extends B
                    sub run()
                        m.go(1)
                    end sub
                end class
                class B extends A
                end class
            `);
            program.validate();
            expect(program.getSignatureHelp('source/a.bs', util.createPosition(3, 29))).to.eql([]);
        });

        it('returns from signature help when constructing a cyclic class with no constructor', () => {
            addFile('source/a.bs', `
                class A extends B
                end class
                class B extends A
                end class
                sub main()
                    x = new A(1)
                end sub
            `);
            program.validate();
            expect(program.getSignatureHelp('source/a.bs', util.createPosition(5, 30))).to.be.an('array');
        });

        it('returns from inlay hints when calling a method no class in the cycle defines', () => {
            const file = addFile('source/a.bs', `
                class A extends B
                    sub run()
                        m.go(1)
                    end sub
                end class
                class B extends A
                end class
                sub main()
                    x = new A(1)
                end sub
            `);
            program.validate();
            const hints = program.getInlayHints(file.srcPath, util.createRange(0, 0, 12, 0));
            expect(hints).to.eql([]);
        });

        it('reports a missing member on an interface that extends itself', () => {
            addFile('source/a.bs', `
                interface A extends A
                    name as string
                end interface
                sub main(x as A)
                    print x.name
                    print x.missing
                end sub
            `);
            program.validate();
            expectDiagnostics(program, ['cannot-find-name']);
        });

        it('reports a missing member on interfaces that extend each other', () => {
            addFile('source/a.bs', `
                interface A extends B
                    name as string
                end interface
                interface B extends A
                    title as string
                end interface
                sub main(x as A, y as B)
                    print x.name
                    print x.title
                    print y.missing
                end sub
            `);
            program.validate();
            expectDiagnostics(program, ['cannot-find-name']);
        });
    });

    it('transpiles super method calls twice', async () => {
        program.setFile('source/lib.bs', `
            class Being
                function think()
                    print "thinking..."
                end function
            end class

            class Human extends Being
                function think()
                    super.think()
                end function
            end class
        `);
        await program.build({ outDir: outDir });
        fsExtra.emptyDirSync(outDir);
        await program.build({ outDir: outDir });
        expect(
            fsExtra.readFileSync(s`${outDir}/source/lib.brs`).toString().trimEnd()
        ).to.eql(trim`
            sub __Being_method_new()
            end sub
            function __Being_method_think()
                print "thinking..."
            end function
            function __Being_builder()
                instance = {}
                instance.new = __Being_method_new
                instance.think = __Being_method_think
                return instance
            end function
            function Being()
                instance = __Being_builder()
                instance.new()
                return instance
            end function
            sub __Human_method_new()
                m.super0_new()
            end sub
            function __Human_method_think()
                m.super0_think()
            end function
            function __Human_builder()
                instance = __Being_builder()
                instance.super0_new = instance.new
                instance.new = __Human_method_new
                instance.think = __Human_method_think
                return instance
            end function
            function Human()
                instance = __Human_builder()
                instance.new()
                return instance
            end function
        `);
    });

    it('detects duplicate member names', () => {
        program.setFile('source/main.bs', `
            class Animal
                public name
                public name
                public sub name()
                end sub
                public sub age()
                end sub
                public sub age()
                end sub
                public age
            end class
        `);
        program.validate();
        expectDiagnostics(program, [{
            ...DiagnosticMessages.duplicateIdentifier('name'),
            location: { range: Range.create(3, 23, 3, 27) }
        }, {
            ...DiagnosticMessages.duplicateIdentifier('name'),
            location: { range: Range.create(4, 27, 4, 31) }
        }, {
            ...DiagnosticMessages.duplicateIdentifier('age'),
            location: { range: Range.create(8, 27, 8, 30) }
        }, {
            ...DiagnosticMessages.duplicateIdentifier('age'),
            location: { range: Range.create(10, 23, 10, 26) }
        }]);
    });

    it('detects mismatched member type in child class', () => {
        program.setFile('source/main.bs', `
            class Animal
                public name
            end class
            class Duck extends Animal
                public override function name()
                    return "Donald"
                end function
            end class
        `);
        program.validate();
        expectDiagnostics(program, [
            DiagnosticMessages.childFieldTypeNotAssignableToBaseProperty('Duck', 'Animal', 'name', 'function name() as dynamic', 'dynamic')
        ]);
    });

    it('allows untyped overridden field in child class', () => {
        program.setFile('source/main.bs', `
            class Animal
                public name
            end class
            class Duck extends Animal
                public name
            end class
        `);
        program.validate();
        expectZeroDiagnostics(program);
    });

    it('allows overridden property name in child class', () => {
        program.setFile('source/main.bs', `
            class Bird
                public name = "bird"
            end class
            class Duck extends Bird
                public name = "duck"
            end class
        `);
        program.validate();
        expectZeroDiagnostics(program);
    });

    it('flags incompatible child field type changes', () => {
        program.setFile('source/main.bs', `
            class Bird
                public age = 12
                public name = "bird"
                public owner as Person
            end class
            class Duck extends Bird
                public age = 12.2 'should be integer, but a float can be assigned to an int
                public name = 12 'should be string but is integer
                public owner as string
            end class
        `);
        program.validate();
        expectDiagnostics(program, [
            DiagnosticMessages.cannotFindName('Person'),
            DiagnosticMessages.childFieldTypeNotAssignableToBaseProperty('Duck', 'Bird', 'name', 'integer', 'string'),
            DiagnosticMessages.childFieldTypeNotAssignableToBaseProperty('Duck', 'Bird', 'owner', 'string', 'Person')
        ]);
    });

    it('detects overridden methods without override keyword', () => {
        program.setFile('source/main.bs', `
            class Animal
                sub speak()
                end sub
            end class
            class Duck extends Animal
                sub speak()
                end sub
            end class
        `);
        program.validate();
        expectDiagnostics(program, [
            DiagnosticMessages.missingOverrideKeyword('Animal')
        ]);
    });

    it('detects overridden methods with different visibility', () => {
        program.setFile('source/main.bs', `
            class Animal
                sub speakInPublic()
                end sub
                protected sub speakWithFriends()
                end sub
                private sub speakWithFamily()
                end sub
            end class
            class Duck extends Animal
                private override sub speakInPublic()
                end sub
                public override sub speakWithFriends()
                end sub
                override sub speakWithFamily()
                end sub
            end class
        `);
        program.validate();
        expectDiagnostics(program, [
            DiagnosticMessages.mismatchedOverriddenMemberVisibility('Duck', 'speakInPublic', 'private', 'public', 'Animal'),
            DiagnosticMessages.mismatchedOverriddenMemberVisibility('Duck', 'speakWithFriends', 'public', 'protected', 'Animal'),
            DiagnosticMessages.mismatchedOverriddenMemberVisibility('Duck', 'speakWithFamily', 'public', 'private', 'Animal')
        ]);
    });

    it('allows overridden methods with matching visibility', () => {
        program.setFile('source/main.bs', `
            class Animal
                sub speakInPublic()
                end sub
                protected sub speakWithFriends()
                end sub
                private sub speakWithFamily()
                end sub
            end class
            class Duck extends Animal
                override sub speakInPublic()
                end sub
                protected override sub speakWithFriends()
                end sub
                private override sub speakWithFamily()
                end sub
            end class
        `);
        program.validate();
        expectZeroDiagnostics(program);
    });

    describe('detects unknown parent class', () => {
        it('non-namespaced parent from outside namespace', () => {
            program.setFile('source/main.bs', `
                class Duck extends Animal
                    sub speak()
                    end sub
                end class

                namespace Vertibrates
                    class Animal
                    end class
                end namespace
            `);
            program.validate();
            expectDiagnostics(program, [{
                ...DiagnosticMessages.cannotFindName('Animal'),
                location: { range: Range.create(1, 35, 1, 41) }
            }]);
        });

        it('non-namespaced parent from within namespace', () => {
            program.setFile('source/main.bs', `
                namespace Vertibrates
                    class Duck extends Animal
                        sub speak()
                        end sub
                    end class
                end namespace
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.cannotFindName('Animal')
            ]);
        });

        it('non-namespaced name from outside namespace alongside existing namespace', () => {
            program.setFile('source/main.bs', `
                namespace Vertibrates
                    class Animal
                    end class
                end namespace

                class Duck extends Animal
                    sub speak()
                    end sub
                end class
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.cannotFindName('Animal')
            ]);
        });

        it('namespaced parent class from outside namespace', () => {
            program.setFile('source/vertibrates.bs', `
                namespace Vertibrates
                    class Bird
                    end class
                end namespace
            `);
            program.setFile('source/Duck.bs', `
                class Duck extends Vertibrates.GroundedBird
                    sub speak()
                    end sub
                end class
            `);
            program.validate();
            expectDiagnostics(program, [{
                ...DiagnosticMessages.cannotFindName('GroundedBird', 'Vertibrates.GroundedBird', 'Vertibrates', 'namespace')
            }]);
        });

        it('namespaced parent class from inside namespace', () => {
            program.setFile('source/vertibrates.bs', `
                namespace Vertibrates
                    class Bird
                    end class
                end namespace
            `);
            program.setFile('source/Duck.bs', `
                namespace Birdies
                    class Duck extends Vertibrates.GroundedBird
                        sub speak()
                        end sub
                    end class
                end namespace
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.cannotFindName('GroundedBird', 'Vertibrates.GroundedBird', 'Vertibrates', 'namespace').message
            ]);
        });
    });

    it('catches newable class without namespace name', () => {
        program.setFile('source/main.bs', `
            namespace NameA.NameB
                class Duck
                end class
            end namespace
            sub main()
                ' this should be an error because the proper name is NameA.NameB.Duck"
                d = new Duck()
            end sub
        `);
        program.validate();
        expectDiagnosticsIncludes(program, [
            DiagnosticMessages.cannotFindFunction('Duck').message,
            DiagnosticMessages.expressionIsNotConstructable('Duck')
        ]);
    });

    it('supports newable class namespace inference', () => {
        program.setFile('source/main.bs', `
            namespace NameA.NameB
                class Duck
                end class
                sub main()
                    d = new Duck()
                end sub
            end namespace
        `);
        program.validate();
        expectZeroDiagnostics(program);
    });

    it('catches extending unknown namespaced class', () => {
        program.setFile('source/main.bs', `
            namespace NameA.NameB
                class Animal
                end class
                class Duck extends NameA.NameB.AnimalNotDefined
                end class
            end namespace
        `);
        program.validate();
        expectDiagnostics(program, [
            DiagnosticMessages.cannotFindName('AnimalNotDefined', 'NameA.NameB.AnimalNotDefined', 'NameA.NameB', 'namespace')
        ]);
    });

    it('supports omitting namespace prefix for items in same namespace', () => {
        program.setFile('source/main.bs', `
            namespace NameA.NameB
                class Animal
                end class
                class Duck extends Animal
                end class
            end namespace
        `);
        program.validate();
        expectZeroDiagnostics(program);
    });

    it('catches duplicate root-level class declarations', () => {
        program.setFile('source/main.bs', `
            class Animal
            end class
            class Animal
            end class
        `);
        program.validate();
        expectDiagnosticsIncludes(program, [
            DiagnosticMessages.nameCollision('Class', 'Class', 'Animal')
        ]);
    });

    it('catches duplicate namespace-level class declarations', () => {
        program.setFile('source/main.bs', `
            namespace NameA.NameB
                class Animal
                end class
                class Animal
                end class
            end namespace
        `);
        program.validate();
        expectDiagnosticsIncludes(program, [
            DiagnosticMessages.nameCollision('Class', 'Class', 'NameA.NameB.Animal').message
        ]);
    });

    it('allows namespaced class name which is the same as a global class', () => {
        program.setFile('source/main.bs', `
            namespace NameA.NameB
                class Animal
                    name as string
                end class

                sub printThisAnimalName(ani as Animal) ' this refers to NameA.NameB.Animal
                    print ani.name
                end sub
            end namespace

            class Animal
                doesNotHaveName as string
            end class
        `);
        program.validate();
        expectZeroDiagnostics(program);
    });

    it('catches class with same name as function', () => {
        program.setFile('source/main.bs', `
            class Animal
            end class
            sub Animal()
            end sub
        `);
        program.validate();
        expectDiagnostics(program, [
            DiagnosticMessages.nameCollision('Class', 'Function', 'Animal').message,
            DiagnosticMessages.nameCollision('Function', 'Class', 'Animal').message
        ]);
    });

    it('catches class with same name (but different case) as function', () => {
        program.setFile('source/main.bs', `
            class ANIMAL
            end class
            sub animal()
            end sub
        `);
        program.validate();
        expectDiagnosticsIncludes(program, [
            DiagnosticMessages.nameCollision('Class', 'Function', 'animal').message,
            DiagnosticMessages.nameCollision('Function', 'Class', 'ANIMAL').message
        ]);
    });

    it('catches variable with same name as class', () => {
        program.setFile('source/main.bs', `
            class Animal
            end class
            sub main()
                animal = new Animal()
            end sub
        `);
        program.validate();
        expectDiagnostics(program, [
            DiagnosticMessages.localVarShadowedByScopedFunction().message
        ]);
    });

    it('allows extending classes with more than one dot in the filename', () => {
        program.setFile('source/testclass.bs', `
            class Foo
            end class

            class Bar extends Foo
                sub new()
                    super()
                end sub
            end class
        `);

        program.setFile('source/testclass_no_testdot.bs', `
            class BarNoDot extends Foo
                sub new()
                    super()
                end sub
            end class
        `);

        program.setFile('source/testclass.dot.bs', `
            class BarDot extends Foo
                sub new()
                super()
                end sub
            end class
        `);

        program.validate();
        expectZeroDiagnostics(program);
    });

    it('computes correct super index for grandchild class', async () => {
        program.setFile('source/main.bs', `
            sub Main()
                c = new App.ClassC()
            end sub

            namespace App
                class ClassA
                end class

                class ClassB extends ClassA
                end class
            end namespace
        `);

        await testTranspile(`
            namespace App
                class ClassC extends ClassB
                    sub new()
                        super()
                    end sub
                end class
            end namespace
        `, `
            sub __App_ClassC_method_new()
                m.super1_new()
            end sub
            function __App_ClassC_builder()
                instance = __App_ClassB_builder()
                instance.super1_new = instance.new
                instance.new = __App_ClassC_method_new
                return instance
            end function
            function App_ClassC()
                instance = __App_ClassC_builder()
                instance.new()
                return instance
            end function
        `, 'trim', 'source/App.ClassC.bs');
    });

    it('computes correct super index for namespaced child class and global parent class', async () => {
        program.setFile('source/ClassA.bs', `
            class ClassA
            end class
        `);

        await testTranspile(`
            namespace App
                class ClassB extends ClassA
                end class
            end namespace
        `, `
            sub __App_ClassB_method_new()
                m.super0_new()
            end sub
            function __App_ClassB_builder()
                instance = __ClassA_builder()
                instance.super0_new = instance.new
                instance.new = __App_ClassB_method_new
                return instance
            end function
            function App_ClassB()
                instance = __App_ClassB_builder()
                instance.new()
                return instance
            end function
        `, 'trim', 'source/App.ClassB.bs');
    });

    it('does not crash when parent class is missing', () => {
        const file = program.setFile<BrsFile>('source/ClassB.bs', `
            class ClassB extends ClassA
            end class
        `);
        doesNotThrow(() => {
            const classStatements = file.ast.findChildren<ClassStatement>(isClassStatement);
            classStatements[0]['getParentClassIndex'](new BrsTranspileState(file));
        });
    });

    it('does not crash when child has field with same name as sub in parent', () => {
        program.setFile('source/main.bs', `
            class Parent
                public function helloWorld()
                end function
            end class
            class Child extends Parent
                public helloWorld as string
            end class
        `);
        program.validate();
    });

    it('does not crash when child has method with same name as field in parent', () => {
        program.setFile('source/main.bs', `
            class Parent
                public helloWorld as string
            end class
            class Child extends Parent
                public function helloWorld()
                end function
            end class
        `);
        program.validate();
    });

    it('extending namespaced class transpiles properly', async () => {
        await testTranspile(`
            namespace App
                class CoreClass
                    sub new()
                        print "CoreClass.new()"
                    end sub
                end class
            end namespace
            namespace App.Logic
                class FirstClass extends App.CoreClass
                end class
                class SecondClass extends FirstClass
                end class
            end namespace
            namespace App.OtherLogic
                class FinalClass extends App.Logic.SecondClass
                end class
            end namespace
        `, `
            sub __App_CoreClass_method_new()
                print "CoreClass.new()"
            end sub
            function __App_CoreClass_builder()
                instance = {}
                instance.new = __App_CoreClass_method_new
                return instance
            end function
            function App_CoreClass()
                instance = __App_CoreClass_builder()
                instance.new()
                return instance
            end function
            sub __App_Logic_FirstClass_method_new()
                m.super0_new()
            end sub
            function __App_Logic_FirstClass_builder()
                instance = __App_CoreClass_builder()
                instance.super0_new = instance.new
                instance.new = __App_Logic_FirstClass_method_new
                return instance
            end function
            function App_Logic_FirstClass()
                instance = __App_Logic_FirstClass_builder()
                instance.new()
                return instance
            end function
            sub __App_Logic_SecondClass_method_new()
                m.super1_new()
            end sub
            function __App_Logic_SecondClass_builder()
                instance = __App_Logic_FirstClass_builder()
                instance.super1_new = instance.new
                instance.new = __App_Logic_SecondClass_method_new
                return instance
            end function
            function App_Logic_SecondClass()
                instance = __App_Logic_SecondClass_builder()
                instance.new()
                return instance
            end function
            sub __App_OtherLogic_FinalClass_method_new()
                m.super2_new()
            end sub
            function __App_OtherLogic_FinalClass_builder()
                instance = __App_Logic_SecondClass_builder()
                instance.super2_new = instance.new
                instance.new = __App_OtherLogic_FinalClass_method_new
                return instance
            end function
            function App_OtherLogic_FinalClass()
                instance = __App_OtherLogic_FinalClass_builder()
                instance.new()
                return instance
            end function
        `);
    });

    it('detects calling class constructors with too many parameters', () => {
        program.setFile('source/main.bs', `
            class Parameterless
                sub new()
                end sub
            end class

            class OneParam
                sub new(param1)
                end sub
            end class

            sub main()
                c1 = new Parameterless(1)
                c2 = new OneParam(1, 2)
                c2 = new OneParam()
            end sub
        `);
        program.validate();
        expectDiagnostics(program, [
            DiagnosticMessages.mismatchArgumentCount(0, 1),
            DiagnosticMessages.mismatchArgumentCount(1, 2),
            DiagnosticMessages.mismatchArgumentCount(1, 0)
        ]);
    });

    describe('conditional compile', () => {
        it('transpiles methods inside conditional compile blocks', async () => {
            await testTranspile(`
                #const DEBUG = true
                class Animal
                    sub speak()
                        print "speak"
                    end sub
                    #if DEBUG
                        sub debugSpeak()
                            print "debug"
                        end sub
                    #end if
                end class
            `, `
                #const DEBUG = true
                sub __Animal_method_new()
                end sub
                sub __Animal_method_speak()
                    print "speak"
                end sub
                #if DEBUG
                    sub __Animal_method_debugSpeak()
                        print "debug"
                    end sub
                #end if
                function __Animal_builder()
                    instance = {}
                    instance.new = __Animal_method_new
                    instance.speak = __Animal_method_speak
                    #if DEBUG
                        instance.debugSpeak = __Animal_method_debugSpeak
                    #end if
                    return instance
                end function
                function Animal()
                    instance = __Animal_builder()
                    instance.new()
                    return instance
                end function
            `, 'trim', 'source/main.bs');
        });

        it('transpiles fields inside conditional compile blocks as conditional initializers', async () => {
            await testTranspile(`
                #const DEBUG = true
                class Animal
                    name = "generic"
                    #if DEBUG
                        logLevel = 4
                    #else
                        logLevel = 0
                    #end if
                end class
            `, `
                #const DEBUG = true
                sub __Animal_method_new()
                    m.name = "generic"
                    #if DEBUG
                        m.logLevel = 4
                    #else
                        m.logLevel = 0
                    #end if
                end sub
                function __Animal_builder()
                    instance = {}
                    instance.new = __Animal_method_new
                    return instance
                end function
                function Animal()
                    instance = __Animal_builder()
                    instance.new()
                    return instance
                end function
            `, 'trim', 'source/main.bs');
        });

        it('transpiles #else if chains of methods', async () => {
            await testTranspile(`
                #const DEBUG = true
                #const BETA = false
                class Animal
                    #if DEBUG
                        sub speak()
                            print "debug"
                        end sub
                    #else if BETA
                        sub speak()
                            print "beta"
                        end sub
                    #else
                        sub speak()
                            print "prod"
                        end sub
                    #end if
                end class
            `, `
                #const DEBUG = true
                #const BETA = false
                sub __Animal_method_new()
                end sub
                #if DEBUG
                    sub __Animal_method_speak()
                        print "debug"
                    end sub
                #else if BETA
                    sub __Animal_method_speak()
                        print "beta"
                    end sub
                #else
                    sub __Animal_method_speak()
                        print "prod"
                    end sub
                #end if
                function __Animal_builder()
                    instance = {}
                    instance.new = __Animal_method_new
                    #if DEBUG
                        instance.speak = __Animal_method_speak
                    #else if BETA
                        instance.speak = __Animal_method_speak
                    #else
                        instance.speak = __Animal_method_speak
                    #end if
                    return instance
                end function
                function Animal()
                    instance = __Animal_builder()
                    instance.new()
                    return instance
                end function
            `, 'trim', 'source/main.bs');
        });

        it('flags a constructor declared inside a conditional compile block', () => {
            program.setFile('source/main.bs', `
                #const DEBUG = true
                class Animal
                    #if DEBUG
                        sub new()
                        end sub
                    #end if
                end class
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.classConstructorNotAllowedInConditionalCompile()
            ]);
        });

        it('flags a constructor declared inside an inactive conditional compile block', () => {
            program.setFile('source/main.bs', `
                #const DEBUG = false
                class Animal
                    #if DEBUG
                        sub new(name)
                        end sub
                    #end if
                end class
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.classConstructorNotAllowedInConditionalCompile(),
                { ...DiagnosticMessages.inactiveConditionalCompileBranch(), location: { range: util.createRange(4, 0, 6, 0) } }
            ]);
        });

        it('does not produce diagnostics for conditional members used within the class', () => {
            program.setFile('source/main.bs', `
                #const DEBUG = true
                class Animal
                    #if DEBUG
                        logLevel = 4
                        sub debugSpeak()
                            print m.logLevel
                        end sub
                    #end if
                    sub speak()
                        m.debugSpeak()
                    end sub
                end class
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        describe('members', () => {
            it('does not see a method that is only declared in an inactive branch', () => {
                program.setFile('source/main.bs', `
                    #const DEBUG = true
                    class Foo
                        #if DEBUG
                            function onlyDebug() as string
                                return "debug"
                            end function
                        #else
                            function onlyRelease() as string
                                return "release"
                            end function
                        #end if
                    end class
                    sub main()
                        f = new Foo()
                        print f.onlyDebug()
                        print f.onlyRelease()
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.cannotFindFunction('onlyRelease', 'Foo.onlyRelease', 'Foo'),
                    { ...DiagnosticMessages.inactiveConditionalCompileBranch(), location: { range: util.createRange(8, 0, 11, 0) } }
                ]);
            });

            it('sees the method of the other branch when the constant changes', () => {
                program.setFile('source/main.bs', `
                    #const DEBUG = false
                    class Foo
                        #if DEBUG
                            function onlyDebug() as string
                                return "debug"
                            end function
                        #else
                            function onlyRelease() as string
                                return "release"
                            end function
                        #end if
                    end class
                    sub main()
                        f = new Foo()
                        print f.onlyDebug()
                        print f.onlyRelease()
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.cannotFindFunction('onlyDebug', 'Foo.onlyDebug', 'Foo'),
                    { ...DiagnosticMessages.inactiveConditionalCompileBranch(), location: { range: util.createRange(4, 0, 7, 0) } }
                ]);
            });

            it('uses the type of the field in the active branch', () => {
                program.setFile('source/main.bs', `
                    #const DEBUG = true
                    class Foo
                        #if DEBUG
                            name as string
                        #else
                            name as integer
                        #end if
                    end class
                    sub main()
                        f = new Foo()
                        text as string = f.name
                        number as integer = f.name
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.assignmentTypeMismatch('string', 'integer').message,
                    { ...DiagnosticMessages.inactiveConditionalCompileBranch(), location: { range: util.createRange(6, 0, 7, 0) } }
                ]);
            });

            it('does not report a missing override keyword for a method the ancestor only declares in an inactive branch', () => {
                program.setFile('source/main.bs', `
                    #const DEBUG = true
                    class Base
                        #if DEBUG
                            function debugOnly() as string
                                return "debug"
                            end function
                        #else
                            function releaseOnly() as string
                                return "release"
                            end function
                        #end if
                    end class
                    class Child extends Base
                        function releaseOnly() as string
                            return "child"
                        end function
                    end class
                `);
                program.validate();
                expectDiagnostics(program, [
                    { ...DiagnosticMessages.inactiveConditionalCompileBranch(), location: { range: util.createRange(8, 0, 11, 0) } }
                ]);
            });

            it('reports a missing override keyword for a method the ancestor declares in an active branch', () => {
                program.setFile('source/main.bs', `
                    #const DEBUG = true
                    class Base
                        #if DEBUG
                            function hello() as string
                                return "base"
                            end function
                        #end if
                    end class
                    class Child extends Base
                        function hello() as string
                            return "child"
                        end function
                    end class
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.missingOverrideKeyword('Base')
                ]);
            });

            it('validates overrides and field collisions of members inside an active branch', () => {
                program.setFile('source/main.bs', `
                    #const DEBUG = true
                    class Base
                        function hello() as string
                            return "base"
                        end function
                        count as string
                        function greet() as string
                            return "base"
                        end function
                    end class
                    class Child extends Base
                        #if DEBUG
                            function hello() as string
                                return "child"
                            end function
                            count as integer
                            private override function greet() as string
                                return "child"
                            end function
                            tag = 1
                            tag = 2
                        #end if
                    end class
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.missingOverrideKeyword('Base'),
                    DiagnosticMessages.childFieldTypeNotAssignableToBaseProperty('Child', 'Base', 'count', 'integer', 'string'),
                    DiagnosticMessages.mismatchedOverriddenMemberVisibility('Child', 'greet', 'private', 'public', 'Base'),
                    DiagnosticMessages.duplicateIdentifier('tag')
                ]);
            });

            it('does not validate members inside an inactive branch', () => {
                program.setFile('source/main.bs', `
                    #const DEBUG = false
                    class Base
                        function hello() as string
                            return "base"
                        end function
                        count as string
                    end class
                    class Child extends Base
                        #if DEBUG
                            function hello() as string
                                return "child"
                            end function
                            count as integer
                            tag = 1
                            tag = 2
                        #end if
                    end class
                `);
                program.validate();
                expectDiagnostics(program, [
                    { ...DiagnosticMessages.inactiveConditionalCompileBranch(), location: { range: util.createRange(10, 0, 16, 0) } }
                ]);
            });

            it('lets an active member win over an inactive member with the same name', () => {
                program.setFile('source/main.bs', `
                    #const DEBUG = true
                    class Base
                        name as string
                    end class
                    class Child extends Base
                        #if DEBUG
                            name as string
                        #else
                            name as integer
                        #end if
                    end class
                `);
                program.validate();
                expectDiagnostics(program, [
                    { ...DiagnosticMessages.inactiveConditionalCompileBranch(), location: { range: util.createRange(9, 0, 10, 0) } }
                ]);
            });

            it('keeps inactive members in the transpiled class', async () => {
                program.setFile('source/main.bs', `
                    #const DEBUG = true
                    class Foo
                        #if DEBUG
                            function onlyDebug() as string
                                return "debug"
                            end function
                        #else
                            function onlyRelease() as string
                                return "release"
                            end function
                        #end if
                    end class
                `);
                program.validate();
                const { code } = await program.getTranspiledFileContents(s`${rootDir}/source/main.bs`);
                expect(code).to.include('__Foo_method_onlyDebug');
                expect(code).to.include('__Foo_method_onlyRelease');
            });

            it('follows a plugin that injects a #const after parsing', () => {
                let debug = true;
                program.plugins.add({
                    name: 'inject-hash-const',
                    beforeValidateFile: (event) => {
                        if (isBrsFile(event.file)) {
                            const injected = Parser.parse(`#const DEBUG = ${debug}\n`).ast.statements[0];
                            event.file.ast.statements.unshift(injected);
                        }
                    }
                });
                const source = `
                    class Foo
                        #if DEBUG
                            function onlyDebug() as string
                                return "debug"
                            end function
                        #else
                            function onlyRelease() as string
                                return "release"
                            end function
                        #end if
                    end class
                    sub main()
                        f = new Foo()
                        print f.onlyDebug()
                    end sub
                `;
                program.setFile('source/main.bs', source);
                program.validate();
                expectDiagnostics(program, [
                    //the #else
                    { ...DiagnosticMessages.inactiveConditionalCompileBranch(), location: { range: util.createRange(7, 0, 10, 0) } }
                ]);

                debug = false;
                program.setFile('source/main.bs', source + ' ');
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.cannotFindFunction('onlyDebug', 'Foo.onlyDebug', 'Foo'),
                    //the #if DEBUG branch
                    { ...DiagnosticMessages.inactiveConditionalCompileBranch(), location: { range: util.createRange(3, 0, 6, 0) } }
                ]);
            });
        });
    });
});
