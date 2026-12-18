import { expect } from './chai-config.spec';
import { Position, Range } from 'vscode-languageserver';
import { DiagnosticMessages } from './DiagnosticMessages';
import type { XmlFile } from './files/XmlFile';
import { Program } from './Program';
import { expectDiagnostics, expectTypeToBe, expectZeroDiagnostics, trim } from './testHelpers.spec';
import { standardizePath as s, util } from './util';
let rootDir = s`${process.cwd()}/rootDir`;
import { createSandbox } from 'sinon';
import { ComponentType } from './types/ComponentType';
import { SymbolTypeFlag } from './SymbolTypeFlag';
import { AssociativeArrayType } from './types/AssociativeArrayType';
import { ArrayType, BooleanType, DoubleType, DynamicType, FloatType, IntegerType, InterfaceType, StringType, TypedFunctionType, UnionType } from './types';
const sinon = createSandbox();

describe('XmlScope', () => {
    let program: Program;
    beforeEach(() => {
        program = new Program({
            rootDir: rootDir
        });
        sinon.restore();
    });

    afterEach(() => {
        program.dispose();
        sinon.restore();
    });

    describe('constructor', () => {
        it('listens for attach/detach parent events', () => {
            let parentXmlFile = program.setFile<XmlFile>('components/parent.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="Parent" extends="Scene">
                </component>
            `);
            let scope = program.getScopeByName(parentXmlFile.destPath);

            //should default to global scope
            expect(scope.getParentScope()).to.equal(program.globalScope);

            let childXmlFile = program.setFile<XmlFile>('components/child.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="Child" extends="Parent">
                </component>
            `);
            let childScope = program.getComponentScope('Child')!;

            program.validate();

            // child should have found its parent
            expect(childXmlFile.parentComponent).to.equal(parentXmlFile);
            // child's parent scope should have found the parent scope
            expect(childScope.getParentScope()).to.equal(program.getComponentScope('Parent'));

            //remove the parent component
            program.removeFile(`${rootDir}/components/parent.xml`);
            program.validate();
            //the child should know the parent no longer exists
            expect(childXmlFile.parentComponent).not.to.exist;
            //child's parent scope should be the global scope
            expect(childScope.getParentScope()).to.equal(program.globalScope);
        });
    });

    describe('getDefinition', () => {
        it('finds parent file', () => {
            let parentXmlFile = program.setFile('components/parent.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="ParentComponent">
                </component>
            `);
            let childXmlFile = program.setFile('components/child.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="ChildComponent" extends="ParentComponent">
                </component>
            `);
            const definition = program.getDefinition(childXmlFile.srcPath, Position.create(1, 48));
            expect(definition).to.be.lengthOf(1);
            expect((definition[0] as any).uri).to.equal(util.pathToUri(parentXmlFile.srcPath));
        });
    });

    describe('getFiles', () => {
        it('includes the xml file', () => {
            let xmlFile = program.setFile('components/child.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="Child">
                </component>
            `);
            program.validate();
            expect(program.getComponentScope('Child')!.getOwnFiles()[0]).to.equal(xmlFile);
        });
    });

    describe('validate', () => {
        it('adds an error when an interface function cannot be found', () => {
            program = new Program({ rootDir: rootDir });

            program.setFile('components/child.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="child" extends="parent">
                    <interface>
                        <function name="func1" />
                        <function name="func2" />
                        <function id="func3" />
                        <function name="" />
                        <function name />
                        <field id="field1" type="string" onChange="func4" />
                    </interface>
                    <script uri="child.brs"/>
                </component>
            `);
            program.setFile(s`components/child.brs`, `
                sub func1()
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [{
                ...DiagnosticMessages.xmlFunctionNotFound('func2'),
                location: { range: Range.create(4, 24, 4, 29) }
            }, {
                ...DiagnosticMessages.xmlTagMissingAttribute('function', 'name'),
                location: { range: Range.create(5, 9, 5, 17) }
            }, {
                ...DiagnosticMessages.xmlTagMissingAttribute('function', 'name'),
                location: { range: Range.create(6, 9, 6, 17) }
            }, {
                ...DiagnosticMessages.xmlTagMissingAttribute('function', 'name'),
                location: { range: Range.create(7, 9, 7, 17) }
            }, { // syntax error expecting '=' but found '/>'
                code: DiagnosticMessages.syntaxError('').code
            }, { // onChange function
                ...DiagnosticMessages.xmlFunctionNotFound('func4'),
                location: { range: Range.create(8, 51, 8, 56) }
            }]);
        });

        it('removes interface diagnostics once the scope fixes them', () => {
            program.setFile('components/Widget.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="Widget" extends="Group">
                    <script uri="Widget.brs"/>
                    <interface>
                        <field id="data" type="string" onChange="onData" />
                    </interface>
                </component>
            `);
            program.setFile('components/Widget.brs', '');
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.xmlFunctionNotFound('onData')
            ]);

            program.setFile('components/Widget.brs', `
                sub onData()
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('adds an error when an interface field is invalid', () => {
            program = new Program({ rootDir: rootDir });

            program.setFile('components/child.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="child" extends="parent">
                    <interface>
                        <field id="field1" type="node" />
                        <field id="field2" type="no" />
                        <field id="field3" />
                        <field name="field4" type="str" />
                        <field id="field5" alias="other.field" />
                        <field id="" type="int" />
                        <field id />
                    </interface>
                    <script uri="child.brs"/>
                </component>
            `);
            program.setFile(s`components/child.brs`, `
                sub init()
                end sub
            `);
            program.validate();
            expectDiagnostics(program, [{
                ...DiagnosticMessages.xmlInvalidFieldType('no'),
                location: { range: Range.create(4, 33, 4, 35) }
            }, {
                ...DiagnosticMessages.xmlTagMissingAttribute('field', 'type'),
                location: { range: Range.create(5, 9, 5, 14) }
            }, {
                ...DiagnosticMessages.xmlTagMissingAttribute('field', 'id'),
                location: { range: Range.create(6, 9, 6, 14) }
            }, {
                ...DiagnosticMessages.xmlTagMissingAttribute('field', 'id'),
                location: { range: Range.create(8, 9, 8, 14) }
            }, {
                ...DiagnosticMessages.xmlTagMissingAttribute('field', 'id'),
                location: { range: Range.create(9, 9, 9, 14) }
            }, {
                ...DiagnosticMessages.xmlTagMissingAttribute('field', 'type'),
                location: { range: Range.create(9, 9, 9, 14) }
            }, { // syntax error expecting '=' but found '/>'
                code: DiagnosticMessages.syntaxError('').code
            }]);
        });
    });

    describe('symbols and types', () => {
        it('adds the component type to the global symbol table', () => {
            program.setFile('components/Widget.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="Widget" extends="Group">
                    <interface>
                    </interface>
                </component>
            `);
            program.validate();
            expectTypeToBe(program.globalScope.symbolTable.getSymbolType('roSGNodeWidget', { flags: SymbolTypeFlag.typetime }), ComponentType);
        });

        it('adds the fields as members to its type', () => {
            program.setFile('components/Widget.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="Widget" extends="Group">
                    <interface>
                        <field id="isAA" type="assocArray" />
                        <field id="isFloat" type="float" />
                        <field id="isNodeArray" type="nodeArray" />
                        <field id="isArray" type="array" />
                        <field id="isStringArray" type="stringarray" />
                        <field id="isIntArray" type="intarray" />
                        <field id="isUri" type="uri" />
                        <field id="isBool" type="boolean" />
                        <field id="isColor" type="color" />
                        <field id="isColorArray" type="colorarray" />
                        <field id="isVector2d" type="vector2d" />
                        <field id="isTime" type="time" />
                        <field id="isRect2d" type="rect2D" />
                        <field id="isRect2dArray" type="rect2Darray" />
                    </interface>
                </component>
            `);
            program.validate();
            const widgetType = program.globalScope.symbolTable.getSymbolType('roSGNodeWidget', { flags: SymbolTypeFlag.typetime });

            expectTypeToBe(widgetType.getMemberType('isAA', { flags: SymbolTypeFlag.runtime }), AssociativeArrayType);
            expectTypeToBe(widgetType.getMemberType('isFloat', { flags: SymbolTypeFlag.runtime }), FloatType);
            expectTypeToBe(widgetType.getMemberType('isNodeArray', { flags: SymbolTypeFlag.runtime }), ArrayType);
            expectTypeToBe((widgetType.getMemberType('isNodeArray', { flags: SymbolTypeFlag.runtime }) as ArrayType).defaultType, ComponentType);

            expectTypeToBe(widgetType.getMemberType('isArray', { flags: SymbolTypeFlag.runtime }), ArrayType);
            expectTypeToBe((widgetType.getMemberType('isArray', { flags: SymbolTypeFlag.runtime }) as ArrayType).defaultType, DynamicType);

            expectTypeToBe(widgetType.getMemberType('isStringArray', { flags: SymbolTypeFlag.runtime }), ArrayType);
            expectTypeToBe((widgetType.getMemberType('isStringArray', { flags: SymbolTypeFlag.runtime }) as ArrayType).defaultType, StringType);

            expectTypeToBe(widgetType.getMemberType('isIntArray', { flags: SymbolTypeFlag.runtime }), ArrayType);
            expectTypeToBe((widgetType.getMemberType('isIntArray', { flags: SymbolTypeFlag.runtime }) as ArrayType).defaultType, IntegerType);

            expectTypeToBe(widgetType.getMemberType('isBool', { flags: SymbolTypeFlag.runtime }), BooleanType);

            expectTypeToBe(widgetType.getMemberType('isColor', { flags: SymbolTypeFlag.runtime }), UnionType);
            let colorType = widgetType.getMemberType('isColor', { flags: SymbolTypeFlag.runtime }) as UnionType;
            expect(colorType.types).to.include(StringType.instance);
            expect(colorType.types).to.include(IntegerType.instance);

            expectTypeToBe(widgetType.getMemberType('isColorArray', { flags: SymbolTypeFlag.runtime }), ArrayType);
            expectTypeToBe((widgetType.getMemberType('isColorArray', { flags: SymbolTypeFlag.runtime }) as ArrayType).defaultType, UnionType);

            expectTypeToBe(widgetType.getMemberType('isVector2d', { flags: SymbolTypeFlag.runtime }), ArrayType);
            expectTypeToBe((widgetType.getMemberType('isVector2d', { flags: SymbolTypeFlag.runtime }) as ArrayType).defaultType, FloatType);

            expectTypeToBe(widgetType.getMemberType('isTime', { flags: SymbolTypeFlag.runtime }), DoubleType);

            expectTypeToBe(widgetType.getMemberType('isRect2d', { flags: SymbolTypeFlag.runtime }), AssociativeArrayType);
            let rect2dtype = (widgetType.getMemberType('isRect2d', { flags: SymbolTypeFlag.runtime }) as AssociativeArrayType);
            expectTypeToBe(rect2dtype.getMemberType('height', { flags: SymbolTypeFlag.runtime }), FloatType);
            expectTypeToBe(rect2dtype.getMemberType('width', { flags: SymbolTypeFlag.runtime }), FloatType);
            expectTypeToBe(rect2dtype.getMemberType('x', { flags: SymbolTypeFlag.runtime }), FloatType);
            expectTypeToBe(rect2dtype.getMemberType('y', { flags: SymbolTypeFlag.runtime }), FloatType);

            expectTypeToBe(widgetType.getMemberType('isRect2dArray', { flags: SymbolTypeFlag.runtime }), ArrayType);
            expectTypeToBe((widgetType.getMemberType('isRect2dArray', { flags: SymbolTypeFlag.runtime }) as ArrayType).defaultType, AssociativeArrayType);
            let rect2dArrayDefault = (widgetType.getMemberType('isRect2dArray', { flags: SymbolTypeFlag.runtime }) as ArrayType).defaultType as AssociativeArrayType;
            expectTypeToBe(rect2dArrayDefault.getMemberType('height', { flags: SymbolTypeFlag.runtime }), FloatType);
            expectTypeToBe(rect2dArrayDefault.getMemberType('width', { flags: SymbolTypeFlag.runtime }), FloatType);
            expectTypeToBe(rect2dArrayDefault.getMemberType('x', { flags: SymbolTypeFlag.runtime }), FloatType);
            expectTypeToBe(rect2dArrayDefault.getMemberType('y', { flags: SymbolTypeFlag.runtime }), FloatType);
        });


        it('adds function as callFunc members to its type', () => {
            program.setFile('components/Widget.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="Widget" extends="Group">
                    <script uri="Widget.brs"/>
                    <interface>
                        <function name="someFunc" />
                    </interface>
                </component>
            `);
            program.setFile('components/Widget.brs', trim`
                function someFunc(input as string) as float
                    return input.toFloat()
                end function
            `);
            program.validate();
            const widgetTypeResult = program.globalScope.symbolTable.getSymbolType('roSGNodeWidget', { flags: SymbolTypeFlag.typetime });
            expectTypeToBe(widgetTypeResult, ComponentType);
            const widgetType = widgetTypeResult as ComponentType;
            // 'someFunc' isn't a regular member
            expect(widgetType.getMemberType('someFunc', { flags: SymbolTypeFlag.runtime }).isResolvable()).to.be.false;
            expectTypeToBe(widgetType.getCallFuncType('someFunc', { flags: SymbolTypeFlag.runtime }), TypedFunctionType);
        });

        it('allows .callFunc() on components', () => {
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
                sub someFunc(input as object)
                    print input
                end sub
            `);
            program.setFile('source/util.bs', `
                sub useCallFunc(input as roSGNodeWidget)
                    input.callFunc("someFunc", {hello: "world"})
                end sub
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        describe('custom types', () => {
            beforeEach(() => {
                //custom types are only allowed in BrighterScript projects
                program.setFile('source/main.bs', '');
            });

            it('disallows custom types in plain BrightScript projects', () => {
                program.removeFile('source/main.bs');
                program.setFile('components/Widget.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Widget" extends="Group">
                        <script uri="Widget.brs"/>
                        <interface>
                            <field id="data" type="{ name as string }" />
                        </interface>
                    </component>
                `);
                program.setFile('components/Widget.brs', '');
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.xmlInvalidFieldType('{ name as string }')
                ]);

                //adding a BrighterScript file makes this a BrighterScript project
                program.setFile('source/main.bs', '');
                program.validate();
                expectZeroDiagnostics(program);

                program.removeFile('source/main.bs');
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.xmlInvalidFieldType('{ name as string }')
                ]);
            });

            it('does not count typedef files when deciding if this is a BrighterScript project', () => {
                program.removeFile('source/main.bs');
                program.setFile('components/Widget.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Widget" extends="Group">
                        <script uri="Widget.brs"/>
                        <interface>
                            <field id="data" type="{ name as string }" />
                        </interface>
                    </component>
                `);
                program.setFile('components/Widget.brs', `
                    sub doSomething()
                    end sub
                `);
                //a typedef that sits next to its .brs file
                program.setFile('components/Widget.d.bs', `
                    sub doSomething()
                    end sub
                `);
                //a typedef on its own
                program.setFile('source/lib.d.bs', `
                    interface Profile
                        name as string
                    end interface
                `);
                program.validate();
                expect(program.isBrighterScriptProject).to.be.false;
                expectDiagnostics(program, [
                    DiagnosticMessages.xmlInvalidFieldType('{ name as string }')
                ]);
            });

            it('allows custom types in .brs files when BrighterScript is allowed in them', () => {
                program = new Program({ rootDir: rootDir, allowBrighterScriptInBrightScript: true });
                program.setFile('components/Widget.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Widget" extends="Group">
                        <script uri="Widget.brs"/>
                        <interface>
                            <field id="data" type="{ name as string }" />
                        </interface>
                    </component>
                `);
                program.setFile('components/Widget.brs', '');
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('allows built-in node types as field types', () => {
                program.setFile('components/Widget.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Widget" extends="Group">
                        <interface>
                            <field id="labelNode" type="roSGNodeLabel" />
                        </interface>
                    </component>
                `);
                program.validate();
                expectZeroDiagnostics(program);
                const widgetTypeResult = program.globalScope.symbolTable.getSymbolType('roSGNodeWidget', { flags: SymbolTypeFlag.typetime });
                expectTypeToBe(widgetTypeResult, ComponentType);
                const widgetType = widgetTypeResult as ComponentType;
                const labelNodeType = widgetType.getMemberType('labelNode', { flags: SymbolTypeFlag.runtime });
                expectTypeToBe(labelNodeType, ComponentType);
                expectTypeToBe(labelNodeType.getMemberType('text', { flags: SymbolTypeFlag.runtime }), StringType);
            });

            it('types fields with unions of primitive types, but flags them as unsupported field types', () => {
                program.setFile('components/Widget.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Widget" extends="Group">
                        <interface>
                            <field id="publicId" type="integer or string" />
                        </interface>
                    </component>
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.xmlFieldTypeNotSupported('integer or string')
                ]);
                const widgetTypeResult = program.globalScope.symbolTable.getSymbolType('roSGNodeWidget', { flags: SymbolTypeFlag.typetime });
                expectTypeToBe(widgetTypeResult, ComponentType);
                const widgetType = widgetTypeResult as ComponentType;
                const publicIdType = widgetType.getMemberType('publicId', { flags: SymbolTypeFlag.runtime }) as UnionType;
                expectTypeToBe(publicIdType, UnionType);
                expect(publicIdType.types).to.include(IntegerType.instance);
                expect(publicIdType.types).to.include(StringType.instance);
            });

            it('disallows unknown types', () => {
                program.setFile('components/Widget.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Widget" extends="Group">
                        <interface>
                            <field id="labelNode" type="UnknownType" />
                        </interface>
                    </component>
                `);
                program.validate();
                expectDiagnostics(program, [{
                    ...DiagnosticMessages.xmlInvalidFieldType('UnknownType'),
                    location: { range: Range.create(3, 36, 3, 47) }
                }]);
            });

            it('allows types defined in bs files in the scope', () => {
                program.setFile('components/Widget.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Widget" extends="Group">
                        <script uri="Widget.bs"/>
                        <interface>
                            <field id="labelNode" type="DefinedType" />
                        </interface>
                    </component>
                `);
                program.setFile('components/Widget.bs', trim`
                    interface DefinedType
                        name as string
                    end interface
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('looks up types in the scope of the component that declares the field', () => {
                program.setFile('components/Parent.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Parent" extends="Group">
                        <script uri="types.bs"/>
                        <interface>
                            <field id="profile" type="Profile" />
                        </interface>
                    </component>
                `);
                program.setFile('components/types.bs', trim`
                    interface Profile
                        name as string
                    end interface
                `);
                //the child's scope includes the parent's scripts
                program.setFile('components/Child.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Child" extends="Parent">
                        <interface>
                            <field id="profiles" type="Profile[]" />
                        </interface>
                    </component>
                `);
                //this scope doesn't include \`Profile\`, but can still use the fields that have it as their type
                program.setFile('source/main.bs', trim`
                    sub main(child as roSGNodeChild)
                        print child.profile.name
                        print child.profiles[0].name
                        print child.profile.age
                    end sub
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.cannotFindName('age', undefined, 'Profile').message
                ]);
            });

            it('allows custom types inside compound types', () => {
                program.setFile('components/Widget.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Widget" extends="Group">
                        <script uri="Widget.bs"/>
                        <interface>
                            <field id="items" type="DefinedType[]" />
                        </interface>
                    </component>
                `);
                program.setFile('components/Widget.bs', trim`
                    interface DefinedType
                        name as string
                    end interface
                `);
                program.validate();
                expectZeroDiagnostics(program);
                const widgetType = program.globalScope.symbolTable.getSymbolType('roSGNodeWidget', { flags: SymbolTypeFlag.typetime }) as ComponentType;
                const itemsType = widgetType.getMemberType('items', { flags: SymbolTypeFlag.runtime }) as ArrayType;
                expectTypeToBe(itemsType, ArrayType);
                expectTypeToBe(itemsType.defaultType, InterfaceType);
            });

            it('disallows unknown types inside compound types', () => {
                program.setFile('components/Widget.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Widget" extends="Group">
                        <interface>
                            <field id="items" type="UnknownType[]" />
                        </interface>
                    </component>
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.xmlInvalidFieldType('UnknownType[]')
                ]);
            });

            it('flags types that have no matching SceneGraph field type', () => {
                program.setFile('components/Widget.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Widget" extends="Group">
                        <script uri="Widget.bs"/>
                        <interface>
                            <field id="klass" type="MyClass" />
                            <field id="classes" type="MyClass[]" />
                            <field id="dateTime" type="roDateTime" />
                            <field id="num" type="double" />
                            <field id="withMethod" type="WithMethod" />
                            <field id="withInheritedMethod" type="WithInheritedMethod" />
                            <field id="withCallback" type="{ callback as function }" />
                            <field id="intersectionWithMethod" type="Plain and WithMethod" />
                            <field id="intersectionWithPrimitive" type="Plain and integer" />
                        </interface>
                    </component>
                `);
                program.setFile('components/Widget.bs', trim`
                    class MyClass
                    end class

                    interface Plain
                        name as string
                    end interface

                    interface WithMethod
                        function getName() as string
                    end interface

                    interface WithInheritedMethod extends WithMethod
                        name as string
                    end interface
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.xmlFieldTypeNotSupported('MyClass'),
                    DiagnosticMessages.xmlFieldTypeNotSupported('MyClass[]'),
                    DiagnosticMessages.xmlFieldTypeNotSupported('roDateTime'),
                    DiagnosticMessages.xmlFieldTypeNotSupported('double'),
                    DiagnosticMessages.xmlFieldTypeNotSupported('WithMethod'),
                    DiagnosticMessages.xmlFieldTypeNotSupported('WithInheritedMethod'),
                    DiagnosticMessages.xmlFieldTypeNotSupported('{ callback as function }'),
                    DiagnosticMessages.xmlFieldTypeNotSupported('Plain and WithMethod'),
                    DiagnosticMessages.xmlFieldTypeNotSupported('Plain and integer')
                ]);
            });

            it('allows interfaces that extend built-in types', () => {
                program.setFile('components/Widget.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Widget" extends="Group">
                        <script uri="Widget.bs"/>
                        <interface>
                            <field id="data" type="Data" />
                            <field id="list" type="List" />
                            <field id="node" type="CustomNode" />
                            <field id="nodeNode" type="CustomNodeNode" />
                        </interface>
                    </component>
                `);
                program.setFile('components/Widget.bs', trim`
                    interface Data extends roAssociativeArray
                        name as string
                    end interface

                    interface List extends roArray
                    end interface

                    interface CustomNode extends roSGNode
                        name as string
                    end interface

                    interface CustomNodeNode extends roSGNodeNode
                        name as string
                    end interface
                `);
                program.validate();
                expectZeroDiagnostics(program);
                const widgetType = program.globalScope.symbolTable.getSymbolType('roSGNodeWidget', { flags: SymbolTypeFlag.typetime }) as ComponentType;
                expect(widgetType.getMemberType('data', { flags: SymbolTypeFlag.runtime }).toSceneGraphTypeString()).to.equal('assocarray');
                expect(widgetType.getMemberType('list', { flags: SymbolTypeFlag.runtime }).toSceneGraphTypeString()).to.equal('array');
                expect(widgetType.getMemberType('node', { flags: SymbolTypeFlag.runtime }).toSceneGraphTypeString()).to.equal('node');
                expect(widgetType.getMemberType('nodeNode', { flags: SymbolTypeFlag.runtime }).toSceneGraphTypeString()).to.equal('node');
            });

            it('allows interfaces with index signatures', () => {
                program.setFile('components/Widget.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Widget" extends="Group">
                        <script uri="Widget.bs"/>
                        <interface>
                            <field id="scores" type="Scores" />
                            <field id="inline" type="{ [key as string] as integer }" />
                            <field id="alias" type="ScoresAlias" />
                        </interface>
                    </component>
                `);
                program.setFile('components/Widget.bs', trim`
                    interface Scores
                        [name as string] as integer
                    end interface

                    type ScoresAlias = { [name as string] as integer }
                `);
                program.setFile('source/main.bs', trim`
                    sub main(widget as roSGNodeWidget)
                        a as string = widget.scores.anyone
                        b as string = widget.inline.anyone
                    end sub
                `);
                program.validate();
                //members read through the signature have its value type
                expectDiagnostics(program, [
                    DiagnosticMessages.assignmentTypeMismatch('integer', 'string').message,
                    DiagnosticMessages.assignmentTypeMismatch('integer', 'string').message
                ]);
                const widgetType = program.globalScope.symbolTable.getSymbolType('roSGNodeWidget', { flags: SymbolTypeFlag.typetime }) as ComponentType;
                for (const fieldName of ['scores', 'inline', 'alias']) {
                    expect(widgetType.getMemberType(fieldName, { flags: SymbolTypeFlag.runtime }).toSceneGraphTypeString()).to.equal('assocarray');
                }
            });

            it('flags interfaces whose index signature values are functions', () => {
                program.setFile('components/Widget.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Widget" extends="Group">
                        <script uri="Widget.bs"/>
                        <interface>
                            <field id="handlers" type="Handlers" />
                            <field id="namedHandlers" type="NamedHandlers" />
                            <field id="inline" type="{ [key as string] as function }" />
                            <field id="intersection" type="Handlers and { name as string }" />
                        </interface>
                    </component>
                `);
                program.setFile('components/Widget.bs', trim`
                    interface Handlers
                        [name as string] as function
                    end interface

                    interface NamedHandlers extends Handlers
                    end interface
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.xmlFieldTypeNotSupported('Handlers'),
                    DiagnosticMessages.xmlFieldTypeNotSupported('NamedHandlers'),
                    DiagnosticMessages.xmlFieldTypeNotSupported('{ [key as string] as function }'),
                    DiagnosticMessages.xmlFieldTypeNotSupported('Handlers and { name as string }')
                ]);
            });

            it('flags functions and classes anywhere inside a field type', () => {
                program.setFile('components/Widget.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Widget" extends="Group">
                        <script uri="Widget.bs"/>
                        <interface>
                            <field id="settings" type="Settings" />
                            <field id="lineup" type="Lineup" />
                            <field id="deep" type="Outer" />
                            <field id="list" type="{ items as Settings[] }" />
                            <field id="settingsList" type="Settings[]" />
                            <field id="inherited" type="ChildSettings" />
                            <field id="either" type="{ value as Plain or Handlers }" />
                            <field id="player" type="{ current as Player }" />
                            <field id="aliased" type="{ handlers as HandlersAlias }" />
                            <field id="callback" type="{ inner as { run as function } }" />
                        </interface>
                    </component>
                `);
                program.setFile('components/Widget.bs', trim`
                    interface Handlers
                        function onSelect()
                    end interface

                    interface Settings
                        name as string
                        handlers as Handlers
                    end interface

                    class Player
                        sub play()
                        end sub
                    end class

                    interface Lineup
                        [position as string] as Player
                    end interface

                    interface Outer
                        middle as Middle
                    end interface

                    interface Middle
                        inner as Inner
                    end interface

                    interface Inner
                        callback as function
                    end interface

                    interface BaseSettings
                        handlers as Handlers
                    end interface

                    interface ChildSettings extends BaseSettings
                        name as string
                    end interface

                    interface Plain
                        name as string
                    end interface

                    type HandlersAlias = Handlers
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.xmlFieldTypeNotSupported('Settings', { path: 'settings.handlers.onSelect', kind: 'function' }),
                    DiagnosticMessages.xmlFieldTypeNotSupported('Lineup', { path: 'lineup[position]', kind: 'class' }),
                    DiagnosticMessages.xmlFieldTypeNotSupported('Outer', { path: 'deep.middle.inner.callback', kind: 'function' }),
                    DiagnosticMessages.xmlFieldTypeNotSupported('{ items as Settings[] }', { path: 'list.items[index].handlers.onSelect', kind: 'function' }),
                    DiagnosticMessages.xmlFieldTypeNotSupported('Settings[]', { path: 'settingsList[index].handlers.onSelect', kind: 'function' }),
                    DiagnosticMessages.xmlFieldTypeNotSupported('ChildSettings', { path: 'inherited.handlers.onSelect', kind: 'function' }),
                    DiagnosticMessages.xmlFieldTypeNotSupported('{ value as Plain or Handlers }', { path: 'either.value.onSelect', kind: 'function' }),
                    DiagnosticMessages.xmlFieldTypeNotSupported('{ current as Player }', { path: 'player.current', kind: 'class' }),
                    DiagnosticMessages.xmlFieldTypeNotSupported('{ handlers as HandlersAlias }', { path: 'aliased.handlers.onSelect', kind: 'function' }),
                    DiagnosticMessages.xmlFieldTypeNotSupported('{ inner as { run as function } }', { path: 'callback.inner.run', kind: 'function' })
                ]);
            });

            it('finds functions reached through a cycle from every field that shares the types', () => {
                program.setFile('components/Widget.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Widget" extends="Group">
                        <script uri="Widget.bs"/>
                        <interface>
                            <field id="first" type="Ping" />
                            <field id="second" type="Pong" />
                            <field id="third" type="Ping[]" />
                        </interface>
                    </component>
                `);
                //searching \`Ping\` reaches \`Pong\` while \`Ping\` is still being searched, but \`Pong\` has a function through \`Ping\`
                program.setFile('components/Widget.bs', trim`
                    interface Ping
                        pong as Pong
                        handlers as Handlers
                    end interface

                    interface Pong
                        ping as Ping
                    end interface

                    interface Handlers
                        function onSelect()
                    end interface
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.xmlFieldTypeNotSupported('Ping', { path: 'first.handlers.onSelect', kind: 'function' }),
                    DiagnosticMessages.xmlFieldTypeNotSupported('Pong', { path: 'second.ping.handlers.onSelect', kind: 'function' }),
                    DiagnosticMessages.xmlFieldTypeNotSupported('Ping[]', { path: 'third[index].handlers.onSelect', kind: 'function' })
                ]);
            });

            it('updates nested function diagnostics when a type changes', () => {
                program.setFile('components/Widget.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Widget" extends="Group">
                        <script uri="Widget.bs"/>
                        <interface>
                            <field id="settings" type="Settings" />
                        </interface>
                    </component>
                `);
                const settings = `
                    interface Settings
                        handlers as Handlers
                    end interface
                `;
                program.setFile('components/Widget.bs', settings + `
                    interface Handlers
                        name as string
                    end interface
                `);
                program.validate();
                expectZeroDiagnostics(program);

                program.setFile('components/Widget.bs', settings + `
                    interface Handlers
                        function onSelect()
                    end interface
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.xmlFieldTypeNotSupported('Settings', { path: 'settings.handlers.onSelect', kind: 'function' })
                ]);

                program.setFile('components/Widget.bs', settings + `
                    interface Handlers
                        name as string
                    end interface
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('looks through type aliases and dynamic parents of interfaces', () => {
                program.setFile('components/Widget.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Widget" extends="Group">
                        <script uri="Widget.bs"/>
                        <interface>
                            <field id="viaAlias" type="ViaAlias" />
                            <field id="viaNodeAlias" type="ViaNodeAlias" />
                            <field id="dynamicParent" type="DynamicParent" />
                            <field id="viaMethodAlias" type="ViaMethodAlias" />
                            <field id="nestedViaMethodAlias" type="{ inner as ViaMethodAlias }" />
                        </interface>
                    </component>
                `);
                program.setFile('components/Widget.bs', trim`
                    interface Base
                        name as string
                    end interface
                    type BaseAlias = Base
                    interface ViaAlias extends BaseAlias
                        age as integer
                    end interface

                    type NodeAlias = roSGNode
                    interface ViaNodeAlias extends NodeAlias
                        age as integer
                    end interface

                    interface DynamicParent extends dynamic
                        age as integer
                    end interface

                    interface WithMethod
                        function go()
                    end interface
                    type WithMethodAlias = WithMethod
                    interface ViaMethodAlias extends WithMethodAlias
                        age as integer
                    end interface
                `);
                program.validate();
                expectDiagnostics(program, [
                    DiagnosticMessages.xmlFieldTypeNotSupported('ViaMethodAlias'),
                    DiagnosticMessages.xmlFieldTypeNotSupported('{ inner as ViaMethodAlias }', { path: 'nestedViaMethodAlias.inner.go', kind: 'function' })
                ]);
                const widgetType = program.globalScope.symbolTable.getSymbolType('roSGNodeWidget', { flags: SymbolTypeFlag.typetime }) as ComponentType;
                expect(widgetType.getMemberType('viaAlias', { flags: SymbolTypeFlag.runtime }).toSceneGraphTypeString()).to.equal('assocarray');
                expect(widgetType.getMemberType('viaNodeAlias', { flags: SymbolTypeFlag.runtime }).toSceneGraphTypeString()).to.equal('node');
                expect(widgetType.getMemberType('dynamicParent', { flags: SymbolTypeFlag.runtime }).toSceneGraphTypeString()).to.equal('assocarray');
            });

            it('does not crash on interfaces with a cyclic parent chain', () => {
                program.setFile('components/Widget.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Widget" extends="Group">
                        <script uri="Widget.bs"/>
                        <interface>
                            <field id="cyclic" type="Cyclic" />
                            <field id="cyclicAlias" type="CyclicAlias" />
                            <field id="nested" type="{ inner as Cyclic }" />
                        </interface>
                    </component>
                `);
                program.setFile('components/Widget.bs', trim`
                    interface Cyclic extends Other
                        age as integer
                    end interface
                    interface Other extends Cyclic
                        name as string
                    end interface

                    type CyclicAliasParent = CyclicAlias
                    interface CyclicAlias extends CyclicAliasParent
                        age as integer
                    end interface
                `);
                program.validate();
                //a cyclic chain has no field type. The inline type around one is still an associative array with nothing unstorable in it
                expectDiagnostics(program, [
                    DiagnosticMessages.xmlFieldTypeNotSupported('Cyclic'),
                    DiagnosticMessages.xmlFieldTypeNotSupported('CyclicAlias')
                ]);
            });

            it('suggests a type to use in place of a built-in if* interface', () => {
                program.setFile('components/Widget.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Widget" extends="Group">
                        <script uri="Widget.bs"/>
                        <interface>
                            <field id="direct" type="ifAssociativeArray" />
                            <field id="extended" type="Bla" />
                            <field id="viaAlias" type="ViaAlias" />
                            <field id="list" type="ifArray" />
                            <field id="node" type="ifSGNodeField" />
                            <field id="dateTime" type="roDateTime" />
                        </interface>
                    </component>
                `);
                program.setFile('components/Widget.bs', trim`
                    interface Bla extends ifAssociativeArray
                        name as string
                    end interface

                    type AssocArrayAlias = ifAssociativeArray
                    interface ViaAlias extends AssocArrayAlias
                        name as string
                    end interface
                `);
                program.validate();
                const assocArray = { interfaceName: 'ifAssociativeArray', replacement: `'roAssociativeArray' (or 'roSGNode' for a node)` };
                expectDiagnostics(program, [
                    DiagnosticMessages.xmlFieldTypeNotSupported('ifAssociativeArray', undefined, assocArray),
                    DiagnosticMessages.xmlFieldTypeNotSupported('Bla', undefined, assocArray),
                    DiagnosticMessages.xmlFieldTypeNotSupported('ViaAlias', undefined, assocArray),
                    DiagnosticMessages.xmlFieldTypeNotSupported('ifArray', undefined, { interfaceName: 'ifArray', replacement: `'roArray'` }),
                    DiagnosticMessages.xmlFieldTypeNotSupported('ifSGNodeField', undefined, { interfaceName: 'ifSGNodeField', replacement: `'roSGNode'` }),
                    //other built-in objects have nothing to suggest
                    DiagnosticMessages.xmlFieldTypeNotSupported('roDateTime')
                ]);
                expect(program.getDiagnostics().map(x => x.message)).to.include(
                    `Type 'Bla' cannot be used as a field type because 'ifAssociativeArray' only describes methods, not a kind of value. Use 'roAssociativeArray' (or 'roSGNode' for a node) instead`
                );
            });

            it('allows nested types that can be stored in a field', () => {
                program.setFile('components/Widget.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Widget" extends="Group">
                        <script uri="Widget.bs"/>
                        <interface>
                            <field id="tree" type="Tree" />
                            <field id="ping" type="Ping" />
                            <field id="mixed" type="Mixed" />
                        </interface>
                    </component>
                `);
                program.setFile('components/Widget.bs', trim`
                    'refers to itself
                    interface Tree
                        value as integer
                        children as Tree[]
                        parent as Tree
                    end interface

                    'refer to each other
                    interface Ping
                        pong as Pong
                    end interface

                    interface Pong
                        ping as Ping
                    end interface

                    enum Direction
                        up = "up"
                    end enum

                    interface Mixed
                        label as roSGNodeLabel
                        data as roAssociativeArray
                        direction as Direction
                        anything as dynamic
                        obj as object
                        scores as { [name as string] as integer }
                        tree as Tree
                    end interface
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('allows intersections of interfaces', () => {
                program.setFile('components/Widget.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Widget" extends="Group">
                        <script uri="Widget.bs"/>
                        <interface>
                            <field id="data" type="Named and { age as integer }" />
                        </interface>
                    </component>
                `);
                program.setFile('components/Widget.bs', trim`
                    interface Named
                        name as string
                    end interface
                `);
                program.validate();
                expectZeroDiagnostics(program);
                const widgetType = program.globalScope.symbolTable.getSymbolType('roSGNodeWidget', { flags: SymbolTypeFlag.typetime }) as ComponentType;
                expect(widgetType.getMemberType('data', { flags: SymbolTypeFlag.runtime }).toSceneGraphTypeString()).to.equal('assocarray');
            });

            it('allows unions whose types are stored as the same field type', () => {
                program.setFile('components/Widget.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Widget" extends="Group">
                        <script uri="Widget.bs"/>
                        <interface>
                            <field id="data" type="DefinedType or roAssociativeArray" />
                        </interface>
                    </component>
                `);
                program.setFile('components/Widget.bs', trim`
                    interface DefinedType
                        name as string
                    end interface
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('allows inline interface types', () => {
                program.setFile('components/Widget.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Widget" extends="Group">
                        <interface>
                            <field id="data" type="{id as string, num as integer}" />
                        </interface>
                    </component>
                `);
                program.validate();
                expectZeroDiagnostics(program);
            });

            it('has an error on malformed types', () => {
                program.setFile('components/Widget.xml', trim`
                    <?xml version="1.0" encoding="utf-8" ?>
                    <component name="Widget" extends="Group">
                        <interface>
                            <field id="data" type="just a bunch of random text" />
                        </interface>
                    </component>
                `);
                program.validate();
                expectDiagnostics(program, [
                    // <field id="data" type="just *a* bunch of random text" />
                    { ...DiagnosticMessages.unexpectedToken('a'), location: { range: Range.create(3, 36, 3, 37) } },
                    // <field id="data" type="*just a bunch of random text*" />
                    { ...DiagnosticMessages.xmlInvalidFieldType('just a bunch of random text'), location: { range: Range.create(3, 31, 3, 58) } }
                ]);
            });
        });
    });
});
