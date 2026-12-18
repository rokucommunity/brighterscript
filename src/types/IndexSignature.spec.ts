import { expect } from '../chai-config.spec';
import { Program } from '../Program';
import { rootDir } from '../testHelpers.spec';
import { SymbolTypeFlag } from '../SymbolTypeFlag';
import { isFunctionExpression } from '../astUtils/reflection';
import type { FunctionExpression } from '../parser/Expression';
import type { BscType } from './BscType';
import { IntegerType } from './IntegerType';
import { StringType } from './StringType';
import { DynamicType } from './DynamicType';
import { InterfaceType } from './InterfaceType';
import { InlineInterfaceType } from './InlineInterfaceType';
import { TypeStatementType } from './TypeStatementType';
import { UnionType } from './UnionType';
import type { BrsFile } from '../files/BrsFile';
import { SymbolTable } from '../SymbolTable';
import { ReferenceType } from './ReferenceType';

describe('index signature types', () => {
    let program: Program;

    beforeEach(() => {
        program = new Program({ rootDir: rootDir });
    });

    afterEach(() => {
        program.dispose();
    });

    function getTypetimeType(name: string): BscType {
        program.validate();
        const scope = program.getScopeByName('source');
        scope.linkSymbolTable();
        return scope.symbolTable.getSymbolType(name, { flags: SymbolTypeFlag.typetime });
    }

    function getInlineParamType(file: BrsFile, paramIndex = 0): BscType {
        const func = file.ast.findChild<FunctionExpression>(isFunctionExpression);
        return func.parameters[paramIndex].typeExpression.getType({ flags: SymbolTypeFlag.typetime });
    }

    describe('named interfaces', () => {
        it('exposes the declared signature', () => {
            program.setFile('source/main.bs', `
                interface Bag
                    [key as string] as integer
                    one as integer
                end interface
            `);
            const bagType = getTypetimeType('Bag');
            const signature = bagType.getIndexSignature();
            expect(signature.keyName).to.eql('key');
            expect(signature.keyType).to.be.instanceOf(StringType);
            expect(signature.valueType).to.be.instanceOf(IntegerType);
            expect(signature.definingNode).to.exist;
        });

        it('does not add the signature to the member table', () => {
            program.setFile('source/main.bs', `
                interface Bag
                    [key as string] as integer
                    one as integer
                end interface
            `);
            const bagType = getTypetimeType('Bag');
            const memberNames = bagType.getMemberTable().getOwnSymbols(SymbolTypeFlag.runtime).map(x => x.name);
            expect(memberNames).to.eql(['one']);
        });

        it('is undefined for interfaces without a signature', () => {
            program.setFile('source/main.bs', `
                interface Plain
                    one as integer
                end interface
            `);
            expect(getTypetimeType('Plain').getIndexSignature()).to.be.undefined;
        });

        it('is undefined by default on other types', () => {
            expect(IntegerType.instance.getIndexSignature()).to.be.undefined;
            expect(new InterfaceType('Foo').getIndexSignature()).to.be.undefined;
        });

        it('does not loop forever on a cyclic extends chain', () => {
            const alpha = new InterfaceType('Alpha');
            const beta = new InterfaceType('Beta', alpha);
            (alpha as any).superInterface = beta;
            expect(alpha.getIndexSignature()).to.be.undefined;
            expect(beta.getIndexSignature()).to.be.undefined;
            expect(alpha.isEqual(beta)).to.be.false;
        });

        it('finds the signature of a parent that resolves to a different interface after a scope is linked', () => {
            const tableWithoutSignature = new SymbolTable('Without');
            tableWithoutSignature.addSymbol('Parent', null, new InterfaceType('Parent'), SymbolTypeFlag.typetime);
            const parentWithSignature = new InterfaceType('Parent');
            parentWithSignature.indexSignature = { keyType: StringType.instance, valueType: IntegerType.instance };
            const tableWithSignature = new SymbolTable('With');
            tableWithSignature.addSymbol('Parent', null, parentWithSignature, SymbolTypeFlag.typetime);
            let currentTable = tableWithoutSignature;
            const grandchild = new InterfaceType('Grandchild', new InterfaceType('Child', new ReferenceType('Parent', 'Parent', SymbolTypeFlag.typetime, () => currentTable)));
            expect(grandchild.getIndexSignature()).to.be.undefined;
            expect(grandchild.getIndexSignature()).to.be.undefined;

            //no table changes, the provider just starts returning another table, like it does when a scope is linked (which generates a new token)
            currentTable = tableWithSignature;
            SymbolTable.cacheVerifier.generateToken();
            expect(grandchild.getIndexSignature()).to.equal(parentWithSignature.indexSignature);
        });

        it('finds the signature of a parent that resolves to a different interface after a symbol table changes', () => {
            const tableWithoutSignature = new SymbolTable('Without');
            tableWithoutSignature.addSymbol('Parent', null, new InterfaceType('Parent'), SymbolTypeFlag.typetime);
            let currentTable = tableWithoutSignature;
            const grandchild = new InterfaceType('Grandchild', new InterfaceType('Child', new ReferenceType('Parent', 'Parent', SymbolTypeFlag.typetime, () => currentTable)));
            expect(grandchild.getIndexSignature()).to.be.undefined;
            expect(grandchild.getIndexSignature()).to.be.undefined;

            const parentWithSignature = new InterfaceType('Parent');
            parentWithSignature.indexSignature = { keyType: StringType.instance, valueType: IntegerType.instance };
            const tableWithSignature = new SymbolTable('With');
            tableWithSignature.addSymbol('Parent', null, parentWithSignature, SymbolTypeFlag.typetime);
            currentTable = tableWithSignature;
            expect(grandchild.getIndexSignature()).to.equal(parentWithSignature.indexSignature);
        });

        it('is inherited from a parent interface in the same file', () => {
            program.setFile('source/main.bs', `
                interface Child extends Parent
                    two as integer
                end interface
                interface Parent
                    [key as string] as integer
                end interface
            `);
            const signature = getTypetimeType('Child').getIndexSignature();
            expect(signature.valueType).to.be.instanceOf(IntegerType);
        });

        it('prefers its own signature over the parent signature', () => {
            program.setFile('source/main.bs', `
                interface Parent
                    [key as string] as integer
                end interface
                interface Child extends Parent
                    [key as string] as string
                end interface
            `);
            expect(getTypetimeType('Child').getIndexSignature().valueType).to.be.instanceOf(StringType);
        });

        it('is inherited from a namespaced parent in another file, parent added first', () => {
            program.setFile('source/parent.bs', `
                namespace Alpha
                    interface Parent
                        [key as string] as integer
                    end interface
                end namespace
            `);
            program.setFile('source/child.bs', `
                interface Child extends Alpha.Parent
                    two as integer
                end interface
            `);
            expect(getTypetimeType('Child').getIndexSignature().valueType).to.be.instanceOf(IntegerType);
        });

        it('is inherited from a namespaced parent in another file, parent added last', () => {
            program.setFile('source/child.bs', `
                interface Child extends Alpha.Parent
                    two as integer
                end interface
            `);
            program.setFile('source/parent.bs', `
                namespace Alpha
                    interface Parent
                        [key as string] as integer
                    end interface
                end namespace
            `);
            expect(getTypetimeType('Child').getIndexSignature().valueType).to.be.instanceOf(IntegerType);
        });

        it('is undefined when the parent cannot be resolved', () => {
            program.setFile('source/main.bs', `
                interface Child extends Missing
                    two as integer
                end interface
            `);
            expect(getTypetimeType('Child').getIndexSignature()).to.be.undefined;
        });

        it('is delegated by type alias statements', () => {
            const bagType = new InterfaceType('Bag');
            bagType.indexSignature = { keyType: StringType.instance, valueType: IntegerType.instance };
            const alias = new TypeStatementType('BagAlias', bagType);
            expect(alias.getIndexSignature()).to.equal(bagType.indexSignature);
            expect(new TypeStatementType('Plain', IntegerType.instance).getIndexSignature()).to.be.undefined;
        });
    });

    describe('interfaces extending dynamic', () => {
        it('has a string to dynamic signature', () => {
            program.setFile('source/main.bs', `
                interface Child extends dynamic
                    name as string
                end interface
            `);
            const signature = getTypetimeType('Child').getIndexSignature();
            expect(signature.keyType).to.be.instanceOf(StringType);
            expect(signature.valueType).to.be.instanceOf(DynamicType);
        });

        it('is inherited by children of the interface', () => {
            program.setFile('source/main.bs', `
                interface Child extends dynamic
                end interface
                interface GrandChild extends Child
                end interface
                interface GreatGrandChild extends GrandChild
                end interface
            `);
            expect(getTypetimeType('GrandChild').getIndexSignature().valueType).to.be.instanceOf(DynamicType);
            expect(getTypetimeType('GreatGrandChild').getIndexSignature().valueType).to.be.instanceOf(DynamicType);
        });

        it('keeps answering after the inherited signature was cached', () => {
            program.setFile('source/main.bs', `
                interface Child extends dynamic
                end interface
                interface GrandChild extends Child
                end interface
            `);
            const grandChildType = getTypetimeType('GrandChild');
            expect(grandChildType.getIndexSignature()).to.exist;
            expect(grandChildType.getIndexSignature()).to.exist;
        });

        it('prefers the signature the child declares', () => {
            program.setFile('source/main.bs', `
                interface Child extends dynamic
                    [key as string] as integer
                end interface
            `);
            expect(getTypetimeType('Child').getIndexSignature().valueType).to.be.instanceOf(IntegerType);
        });

        it('is not an ancestor with an unresolved reference', () => {
            program.setFile('source/main.bs', `
                interface Child extends dynamic
                end interface
            `);
            expect((getTypetimeType('Child') as InterfaceType).isAncestorUnresolvedReferenceType()).to.be.false;
        });

        it('is not given to an unresolved parent', () => {
            program.setFile('source/main.bs', `
                interface Child extends Missing
                end interface
            `);
            const childType = getTypetimeType('Child') as InterfaceType;
            expect(childType.getIndexSignature()).to.be.undefined;
            expect(childType.isAncestorUnresolvedReferenceType()).to.be.true;
        });

        it('is not given to an alias of dynamic', () => {
            program.setFile('source/main.bs', `
                type Config = dynamic
                interface Child extends Config
                end interface
            `);
            expect(getTypetimeType('Child').getIndexSignature()).to.be.undefined;
        });

        it('is not given to a child of an unresolved parent', () => {
            program.setFile('source/main.bs', `
                interface Child extends Missing
                end interface
                interface GrandChild extends Child
                end interface
            `);
            expect(getTypetimeType('GrandChild').getIndexSignature()).to.be.undefined;
        });
    });

    describe('inline interfaces', () => {
        it('has the signature and renders it first', () => {
            const file = program.setFile<BrsFile>('source/main.bs', `
                sub test(x as { [key as string] as integer, one as integer })
                end sub
            `);
            const paramType = getInlineParamType(file);
            expect(paramType).to.be.instanceOf(InlineInterfaceType);
            expect(paramType.getIndexSignature().valueType).to.be.instanceOf(IntegerType);
            expect(paramType.toString()).to.eql('{[key as string] as integer, one as integer}');
        });

        it('renders a signature-only type', () => {
            const file = program.setFile<BrsFile>('source/main.bs', `
                sub test(x as { [key as string] as integer })
                end sub
            `);
            expect(getInlineParamType(file).toString()).to.eql('{[key as string] as integer}');
        });

        it('has no signature when none is declared', () => {
            const file = program.setFile<BrsFile>('source/main.bs', `
                sub test(x as { one as integer })
                end sub
            `);
            const paramType = getInlineParamType(file);
            expect(paramType.getIndexSignature()).to.be.undefined;
            expect(paramType.toString()).to.eql('{one as integer}');
        });
    });

    describe('isEqual', () => {
        function getTwoParamTypes(firstType: string, secondType: string) {
            const file = program.setFile<BrsFile>('source/main.bs', `
                sub test(first as ${firstType}, second as ${secondType})
                end sub
            `);
            return [getInlineParamType(file, 0), getInlineParamType(file, 1)];
        }

        it('is not equal when only one side has a signature', () => {
            const [plainType, signatureType] = getTwoParamTypes('{ one as integer }', '{ [key as string] as integer, one as integer }');
            expect(plainType.isEqual(signatureType)).to.be.false;
            expect(signatureType.isEqual(plainType)).to.be.false;
            expect(plainType.isEqual(signatureType, { allowNameEquality: true })).to.be.false;
        });

        it('is equal when signatures match', () => {
            const [firstType, secondType] = getTwoParamTypes('{ [key as string] as integer, one as integer }', '{ [other as string] as integer, one as integer }');
            expect(firstType.isEqual(secondType)).to.be.true;
        });

        it('is not equal when value types differ', () => {
            const [firstType, secondType] = getTwoParamTypes('{ [key as string] as integer, one as integer }', '{ [key as string] as string, one as integer }');
            expect(firstType.isEqual(secondType)).to.be.false;
            expect(firstType.isEqual(secondType, { allowNameEquality: true })).to.be.false;
        });

        it('is equal to itself when the signature value type is the interface itself', () => {
            program.setFile('source/main.bs', `
                interface Tree
                    [key as string] as Tree
                end interface
                type Nested = { [key as string] as Nested }
            `);
            const treeType = getTypetimeType('Tree');
            expect(treeType.isEqual(treeType)).to.be.true;
            const nestedType = (getTypetimeType('Nested') as TypeStatementType).wrappedType;
            expect(nestedType.isEqual(nestedType)).to.be.true;
        });

        it('compares two separate copies of a self-referencing interface without recursing forever', () => {
            const firstCopy = new InterfaceType('Tree');
            firstCopy.indexSignature = { keyName: 'key', keyType: new StringType(), valueType: firstCopy };
            const secondCopy = new InterfaceType('Tree');
            secondCopy.indexSignature = { keyName: 'key', keyType: new StringType(), valueType: secondCopy };
            expect(firstCopy.isEqual(secondCopy)).to.be.true;
        });

        it('is equal to itself when the signature value type is an array of the interface', () => {
            program.setFile('source/main.bs', `
                interface Forest
                    [key as string] as Forest[]
                end interface
            `);
            const forestType = getTypetimeType('Forest');
            expect(forestType.isEqual(forestType)).to.be.true;
        });

        it('is equal to itself when two interfaces refer to each other through their signatures', () => {
            program.setFile('source/main.bs', `
                interface Ping
                    [key as string] as Pong
                end interface
                interface Pong
                    [key as string] as Ping
                end interface
            `);
            const pingType = getTypetimeType('Ping');
            const pongType = getTypetimeType('Pong');
            expect(pingType.isEqual(pingType)).to.be.true;
            expect(pongType.isEqual(pongType)).to.be.true;
            expect(pingType.isEqual(pongType)).to.be.false;
        });

        it('keeps both types in a union', () => {
            const [plainType, signatureType] = getTwoParamTypes('{ one as integer }', '{ [key as string] as integer, one as integer }');
            const unionType = new UnionType([plainType, signatureType]);
            expect(unionType.types).to.have.lengthOf(2);
        });
    });
});
