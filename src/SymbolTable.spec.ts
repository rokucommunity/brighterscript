/* eslint-disable no-bitwise */
import { SymbolTable } from './SymbolTable';
import { expect } from './chai-config.spec';
import { StringType } from './types/StringType';
import { IntegerType } from './types/IntegerType';
import { BooleanType } from './types/BooleanType';
import { SymbolTypeFlag } from './SymbolTypeFlag';
import { expectTypeToBe } from './testHelpers.spec';
import { NamespaceType } from './types/NamespaceType';
import { TypedFunctionType } from './types/TypedFunctionType';
import { DynamicType, FloatType, UninitializedType, UnionType } from './types';
import type { AstNode } from './parser/AstNode';
import type { BscSymbol } from './SymbolTable';


describe('SymbolTable', () => {
    let parent: SymbolTable;

    beforeEach(() => {
        parent = new SymbolTable('Parent');
    });

    it('handles siblings/complement tables that were never added, without throwing', () => {
        const st = new SymbolTable('Child', () => parent);
        st.addSymbol('foo', null, new StringType(), SymbolTypeFlag.runtime);

        expect(st.hasSymbol('foo', SymbolTypeFlag.runtime)).to.be.true;
        expect(st.getSymbol('foo', SymbolTypeFlag.runtime)).to.have.lengthOf(1);
        expect(st.getAllSymbols(SymbolTypeFlag.runtime)).to.have.lengthOf(1);
        expect(st.mergeNamespaceSymbolTables(new SymbolTable('Other'))).to.eql([]);
        expect(st['toJSON']().siblings).to.eql([]);
    });

    it('handles a symbolMap that was never populated, without throwing', () => {
        const empty = new SymbolTable('Empty', () => parent);

        expect(empty.hasSymbol('foo', SymbolTypeFlag.runtime)).to.be.false;
        expect(empty.getSymbol('foo', SymbolTypeFlag.runtime)).not.to.be.ok;
        expect(empty.getOwnSymbols(SymbolTypeFlag.runtime)).to.eql([]);
        expect(empty.getAllSymbols(SymbolTypeFlag.runtime)).to.eql([]);
        expect(() => empty.removeSymbol('foo')).not.to.throw();
        expect(() => empty.clearSymbols()).not.to.throw();
        expect(empty['toJSON']().symbols).to.eql([]);

        const dest = new SymbolTable('Dest');
        expect(() => dest.mergeSymbolTable(empty)).not.to.throw();
        expect(dest.getOwnSymbols(SymbolTypeFlag.runtime)).to.eql([]);
    });

    it('handles a typeCache that was never populated, without throwing', () => {
        const st = new SymbolTable('Child');
        const options = { flags: SymbolTypeFlag.runtime };

        expect(st.getCachedType('foo', options)).not.to.be.ok;

        const stringType = new StringType();
        st.setCachedType('foo', { type: stringType, flags: SymbolTypeFlag.runtime }, options);
        expect(st.getCachedType('foo', options)?.type).to.equal(stringType);
    });

    it('is case insensitive', () => {
        const st = new SymbolTable('Child');
        st.addSymbol('foo', null, new StringType(), SymbolTypeFlag.runtime);
        expect(st.getSymbol('FOO', SymbolTypeFlag.runtime)[0].type.toString()).eq('string');
        expect(st.getSymbol('FOO', SymbolTypeFlag.runtime)[0].type.toString()).eq('string');
    });

    it('stores all previous symbols', () => {
        const st = new SymbolTable('Child');
        st.addSymbol('foo', null, new StringType(), SymbolTypeFlag.runtime);
        st.addSymbol('foo', null, new IntegerType(), SymbolTypeFlag.runtime);
        expect(st.getSymbol('FOO', SymbolTypeFlag.runtime).length).eq(2);
    });

    it('can remove symbols', () => {
        const st = new SymbolTable('Table');
        st.addSymbol('foo', null, new StringType(), SymbolTypeFlag.runtime);
        expectTypeToBe(st.getSymbolType('foo', { flags: SymbolTypeFlag.runtime }), StringType);
        st.removeSymbol('foo');
        expect(st.getSymbol('foo', SymbolTypeFlag.runtime)).to.be.undefined;
    });

    it('reads from parent symbol table if not found in current', () => {
        const st = new SymbolTable('Child', () => parent);
        parent.addSymbol('foo', null, new StringType(), SymbolTypeFlag.runtime);
        expect(st.getSymbol('foo', SymbolTypeFlag.runtime)[0].type.toString()).eq('string');
    });

    it('reads from current table if it exists', () => {
        const st = new SymbolTable('Child', () => parent);
        parent.addSymbol('foo', null, new StringType(), SymbolTypeFlag.runtime);
        st.addSymbol('foo', null, new IntegerType(), SymbolTypeFlag.runtime);
        expect(st.getSymbol('foo', SymbolTypeFlag.runtime)[0].type.toString()).eq('integer');
    });

    it('correct checks if a symbol is in the table using hasSymbol', () => {
        const child = new SymbolTable('Child', () => parent);
        parent.addSymbol('foo', null, new StringType(), SymbolTypeFlag.runtime);
        child.addSymbol('bar', null, new IntegerType(), SymbolTypeFlag.runtime);
        expect(parent.hasSymbol('foo', SymbolTypeFlag.runtime)).to.be.true;
        expect(parent.hasSymbol('bar', SymbolTypeFlag.runtime)).to.be.false;
        expect(child.hasSymbol('foo', SymbolTypeFlag.runtime)).to.be.true;
        expect(child.hasSymbol('bar', SymbolTypeFlag.runtime)).to.be.true;
        expect(child.hasSymbol('buz', SymbolTypeFlag.runtime)).to.be.false;
    });

    it('matches bitflags given', () => {
        const table = new SymbolTable('Child', () => parent);
        table.addSymbol('foo', null, new StringType(), SymbolTypeFlag.runtime);
        table.addSymbol('bar', null, new IntegerType(), SymbolTypeFlag.typetime);
        expect(table.hasSymbol('foo', SymbolTypeFlag.runtime)).to.be.true;
        expect(table.hasSymbol('bar', SymbolTypeFlag.runtime)).to.be.false;
        expect(table.hasSymbol('foo', SymbolTypeFlag.typetime)).to.be.false;
        expect(table.hasSymbol('bar', SymbolTypeFlag.typetime)).to.be.true;
    });

    describe('mutationCount', () => {
        it('increments whenever something that could change a lookup result happens', () => {
            const table = new SymbolTable('Table');
            const other = new SymbolTable('Other');
            other.addSymbol('bar', null, IntegerType.instance, SymbolTypeFlag.runtime);
            const mutations: Array<[string, () => void]> = [
                ['addSymbol', () => table.addSymbol('foo', null, StringType.instance, SymbolTypeFlag.runtime)],
                ['removeSymbol', () => table.removeSymbol('foo')],
                ['clearSymbols', () => table.clearSymbols()],
                ['pushParentProvider', () => table.pushParentProvider(() => parent)],
                ['popParentProvider', () => table.popParentProvider()],
                ['addSibling', () => table.addSibling(other)],
                ['removeSibling', () => table.removeSibling(other)],
                ['addPocketTable', () => table.addPocketTable({ table: new SymbolTable('Pocket'), index: 0 })],
                ['complementOtherTable', () => table.complementOtherTable(other)],
                ['mergeSymbolTable', () => table.mergeSymbolTable(other)],
                ['isOrdered', () => {
                    table.isOrdered = true;
                }]
            ];
            for (const [name, mutate] of mutations) {
                const before = SymbolTable.mutationCount;
                mutate();
                expect(SymbolTable.mutationCount, name).to.be.greaterThan(before);
            }
        });

        it('increments when the disposers returned by mutating methods are called', () => {
            const table = new SymbolTable('Table');
            const disposers = [
                table.pushParentProvider(() => parent),
                table.addSibling(new SymbolTable('Sibling')),
                table.addPocketTable({ table: new SymbolTable('Pocket'), index: 0 })
            ];
            for (const dispose of disposers) {
                const before = SymbolTable.mutationCount;
                dispose();
                expect(SymbolTable.mutationCount).to.be.greaterThan(before);
            }
        });
    });

    describe('getAllSymbols cache', () => {
        function createChain() {
            const grandparent = new SymbolTable('Grandparent');
            grandparent.addSymbol('id', null, IntegerType.instance, SymbolTypeFlag.runtime);
            grandparent.addSymbol('name', null, IntegerType.instance, SymbolTypeFlag.runtime);
            grandparent.addSymbol('typeOnly', null, IntegerType.instance, SymbolTypeFlag.typetime);
            const middle = new SymbolTable('Middle', () => grandparent);
            middle.addSymbol('name', null, StringType.instance, SymbolTypeFlag.runtime);
            middle.addSymbol('NAME', null, BooleanType.instance, SymbolTypeFlag.runtime);
            const child = new SymbolTable('Child', () => middle);
            child.addSymbol('flag', null, BooleanType.instance, SymbolTypeFlag.runtime);
            child.addSymbol('ID', null, StringType.instance, SymbolTypeFlag.runtime);
            return { grandparent: grandparent, middle: middle, child: child };
        }

        function getNames(table: SymbolTable, bitFlags = SymbolTypeFlag.runtime) {
            return table.getAllSymbols(bitFlags).map(symbol => symbol.name);
        }

        function getUncachedSymbols(table: SymbolTable, bitFlags = SymbolTypeFlag.runtime): BscSymbol[] {
            return table['buildAllSymbols'](bitFlags);
        }

        it('gets the symbols of the table, then its siblings, then its ancestors, first by lower case name', () => {
            const { grandparent, middle, child } = createChain();
            expect(getNames(child)).to.eql(['flag', 'ID', 'name']);
            expect(getNames(middle)).to.eql(['name', 'id']);
            expect(getNames(grandparent, SymbolTypeFlag.typetime)).to.eql(['typeOnly']);
            for (const table of [child, middle, grandparent]) {
                expect(table.getAllSymbols(SymbolTypeFlag.runtime)).to.eql(getUncachedSymbols(table));
                expect(table.getAllSymbols(SymbolTypeFlag.typetime)).to.eql(getUncachedSymbols(table, SymbolTypeFlag.typetime));
            }
        });

        it('reuses the result of each table along the chain while nothing changes', () => {
            const { middle, child } = createChain();
            const firstResult = child.getAllSymbols(SymbolTypeFlag.runtime);
            const cachedChildSymbols = child['getCachedAllSymbols'](SymbolTypeFlag.runtime);
            const cachedMiddleSymbols = middle['getCachedAllSymbols'](SymbolTypeFlag.runtime);
            expect(child.getAllSymbols(SymbolTypeFlag.runtime)).to.eql(firstResult);
            expect(child['getCachedAllSymbols'](SymbolTypeFlag.runtime)).to.equal(cachedChildSymbols);
            expect(middle['getCachedAllSymbols'](SymbolTypeFlag.runtime)).to.equal(cachedMiddleSymbols);
        });

        it('returns a new array to every caller', () => {
            const { child } = createChain();
            const firstResult = child.getAllSymbols(SymbolTypeFlag.runtime);
            expect(child.getAllSymbols(SymbolTypeFlag.runtime)).not.to.equal(firstResult);
            firstResult.push({ name: 'pushed', data: null, type: StringType.instance, flags: SymbolTypeFlag.runtime });
            firstResult.shift();
            expect(getNames(child)).to.eql(['flag', 'ID', 'name']);
        });

        it('includes a symbol added to an ancestor after the result was cached', () => {
            const { grandparent, child } = createChain();
            expect(getNames(child)).to.eql(['flag', 'ID', 'name']);
            grandparent.addSymbol('added', null, StringType.instance, SymbolTypeFlag.runtime);
            expect(getNames(child)).to.eql(['flag', 'ID', 'name', 'added']);
        });

        it('excludes a symbol removed from an ancestor after the result was cached', () => {
            const { middle, child } = createChain();
            expect(getNames(child)).to.eql(['flag', 'ID', 'name']);
            middle.removeSymbol('name');
            expect(getNames(child)).to.eql(['flag', 'ID', 'name']);
            expect(child.getAllSymbols(SymbolTypeFlag.runtime)[2].type).to.equal(IntegerType.instance);
        });

        it('follows a parent provider pushed or popped after the result was cached', () => {
            const { child } = createChain();
            const otherParent = new SymbolTable('Other');
            otherParent.addSymbol('fromOther', null, StringType.instance, SymbolTypeFlag.runtime);
            expect(getNames(child)).to.eql(['flag', 'ID', 'name']);
            child.pushParentProvider(() => otherParent);
            expect(getNames(child)).to.eql(['flag', 'ID', 'fromOther']);
            child.popParentProvider();
            expect(getNames(child)).to.eql(['flag', 'ID', 'name']);
        });

        it('includes a sibling added after the result was cached', () => {
            const { child } = createChain();
            expect(getNames(child)).to.eql(['flag', 'ID', 'name']);
            const sibling = new SymbolTable('Sibling');
            sibling.addSymbol('fromSibling', null, StringType.instance, SymbolTypeFlag.runtime);
            sibling.addSymbol('flag', null, IntegerType.instance, SymbolTypeFlag.runtime);
            const removeSibling = child.addSibling(sibling);
            expect(getNames(child)).to.eql(['flag', 'ID', 'fromSibling', 'name']);
            expect(child.getAllSymbols(SymbolTypeFlag.runtime)).to.eql(getUncachedSymbols(child));
            removeSibling();
            expect(getNames(child)).to.eql(['flag', 'ID', 'name']);
        });

        it('builds a table with siblings from the ancestors of its siblings too', () => {
            const { child } = createChain();
            const siblingParent = new SymbolTable('SiblingParent');
            siblingParent.addSymbol('fromSiblingParent', null, StringType.instance, SymbolTypeFlag.runtime);
            const sibling = new SymbolTable('Sibling', () => siblingParent);
            child.addSibling(sibling);
            expect(getNames(child)).to.eql(['flag', 'ID', 'fromSiblingParent', 'name']);
        });

        it('builds a table without siblings from a parent that has siblings, in the same order as an uncached build', () => {
            const parent = new SymbolTable('Parent');
            parent.addSymbol('fromParent', null, StringType.instance, SymbolTypeFlag.runtime);
            const sibling = new SymbolTable('Sibling');
            sibling.addSymbol('fromSibling', null, StringType.instance, SymbolTypeFlag.runtime);
            sibling.addSymbol('fromParent', null, IntegerType.instance, SymbolTypeFlag.runtime);
            const removeSibling = parent.addSibling(sibling);
            const child = new SymbolTable('Child', () => parent);
            child.addSymbol('own', null, StringType.instance, SymbolTypeFlag.runtime);

            expect(getNames(child)).to.eql(['own', 'fromParent', 'fromSibling']);
            expect(child.getAllSymbols(SymbolTypeFlag.runtime)).to.eql(getUncachedSymbols(child));

            sibling.addSymbol('lateSibling', null, StringType.instance, SymbolTypeFlag.runtime);
            expect(getNames(child)).to.eql(['own', 'fromParent', 'fromSibling', 'lateSibling']);
            expect(child.getAllSymbols(SymbolTypeFlag.runtime)).to.eql(getUncachedSymbols(child));

            removeSibling();
            expect(getNames(child)).to.eql(['own', 'fromParent']);
            expect(child.getAllSymbols(SymbolTypeFlag.runtime)).to.eql(getUncachedSymbols(child));
        });

        it('lets a parent symbol that matches the flags win over an own symbol of the same name that does not', () => {
            const parent = new SymbolTable('Parent');
            parent.addSymbol('X', null, StringType.instance, SymbolTypeFlag.runtime);
            const child = new SymbolTable('Child', () => parent);
            child.addSymbol('x', null, IntegerType.instance, SymbolTypeFlag.typetime);

            const runtimeSymbols = child.getAllSymbols(SymbolTypeFlag.runtime);
            expect(runtimeSymbols.map(symbol => symbol.name)).to.eql(['X']);
            expect(runtimeSymbols[0].type).to.equal(StringType.instance);
            const typetimeSymbols = child.getAllSymbols(SymbolTypeFlag.typetime);
            expect(typetimeSymbols.map(symbol => symbol.name)).to.eql(['x']);
            expect(typetimeSymbols[0].type).to.equal(IntegerType.instance);
            expect(runtimeSymbols).to.eql(getUncachedSymbols(child));
            expect(typetimeSymbols).to.eql(getUncachedSymbols(child, SymbolTypeFlag.typetime));
        });

        it('does not reuse a result built while a symbol table changed', () => {
            const parent = new SymbolTable('Parent');
            parent.addSymbol('fromParent', null, StringType.instance, SymbolTypeFlag.runtime);
            const unrelated = new SymbolTable('Unrelated');
            let mutateOnNextRead = true;
            const child = new SymbolTable('Child', () => {
                if (mutateOnNextRead) {
                    mutateOnNextRead = false;
                    unrelated.addSymbol('changedDuringBuild', null, StringType.instance, SymbolTypeFlag.runtime);
                }
                return parent;
            });
            child.addSymbol('own', null, StringType.instance, SymbolTypeFlag.runtime);

            const resultBuiltDuringChange = child['getCachedAllSymbols'](SymbolTypeFlag.runtime);
            const rebuiltResult = child['getCachedAllSymbols'](SymbolTypeFlag.runtime);
            expect(rebuiltResult).not.to.equal(resultBuiltDuringChange);
            expect(rebuiltResult).to.eql(resultBuiltDuringChange);
            expect(child['getCachedAllSymbols'](SymbolTypeFlag.runtime)).to.equal(rebuiltResult);
            expect(getNames(child)).to.eql(['own', 'fromParent']);
        });

        it('follows a parent provider that returns a different table once the cache token changes', () => {
            const { middle, child } = createChain();
            const otherParent = new SymbolTable('Other');
            otherParent.addSymbol('fromOther', null, StringType.instance, SymbolTypeFlag.runtime);
            let currentParent = middle;
            const table = new SymbolTable('Table', () => currentParent);
            table.addSymbol('own', null, StringType.instance, SymbolTypeFlag.runtime);
            expect(getNames(table)).to.eql(['own', 'name', 'id']);
            currentParent = otherParent;
            SymbolTable.cacheVerifier.generateToken();
            expect(getNames(table)).to.eql(['own', 'fromOther']);
            expect(getNames(child)).to.eql(['flag', 'ID', 'name']);
        });

        it('keeps a separate result for each value of the flags', () => {
            const { child } = createChain();
            expect(getNames(child)).to.eql(['flag', 'ID', 'name']);
            expect(getNames(child, SymbolTypeFlag.typetime)).to.eql(['typeOnly']);
            expect(getNames(child, SymbolTypeFlag.runtime | SymbolTypeFlag.typetime)).to.eql(['flag', 'ID', 'name', 'typeOnly']);
            expect(getNames(child)).to.eql(['flag', 'ID', 'name']);
        });

        it('stops when the parent chain loops back', () => {
            let second: SymbolTable;
            const first = new SymbolTable('First', () => second);
            second = new SymbolTable('Second', () => first);
            first.addSymbol('one', null, StringType.instance, SymbolTypeFlag.runtime);
            second.addSymbol('two', null, StringType.instance, SymbolTypeFlag.runtime);
            expect(first.getAllSymbols(SymbolTypeFlag.runtime)).to.eql(getUncachedSymbols(first));
            expect(getNames(first)).to.eql(['one']);
        });

        it('stops when the parent chain loops back onto an ancestor', () => {
            let third: SymbolTable;
            const second = new SymbolTable('Second', () => third);
            third = new SymbolTable('Third', () => second);
            const first = new SymbolTable('First', () => second);
            first.addSymbol('one', null, StringType.instance, SymbolTypeFlag.runtime);
            second.addSymbol('two', null, StringType.instance, SymbolTypeFlag.runtime);
            third.addSymbol('three', null, StringType.instance, SymbolTypeFlag.runtime);
            expect(first.getAllSymbols(SymbolTypeFlag.runtime)).to.eql(getUncachedSymbols(first));
            expect(getNames(first)).to.eql(['one', 'two']);
        });
    });

    describe('mergeSymbolTable', () => {

        it('adds each symbol to the table', () => {
            const st = new SymbolTable('Child');
            st.addSymbol('foo', null, new StringType(), SymbolTypeFlag.runtime);
            const otherTable = new SymbolTable('OtherTable');
            otherTable.addSymbol('bar', null, new IntegerType(), SymbolTypeFlag.runtime);
            otherTable.addSymbol('foo', null, new IntegerType(), SymbolTypeFlag.runtime);
            st.mergeSymbolTable(otherTable);
        });

        it('shares symbol object references with the source rather than cloning', () => {
            const source = new SymbolTable('Source');
            source.addSymbol('foo', null as any, new StringType(), SymbolTypeFlag.runtime);
            const destination = new SymbolTable('Destination');
            destination.mergeSymbolTable(source);

            expect(destination.getSymbol('foo', SymbolTypeFlag.runtime)![0]).to.equal(source.getSymbol('foo', SymbolTypeFlag.runtime)![0]);
        });

        it('keeps destination isolated from later mutations to source', () => {
            const source = new SymbolTable('Source');
            source.addSymbol('foo', null as any, new StringType(), SymbolTypeFlag.runtime);
            const destination = new SymbolTable('Destination');
            destination.mergeSymbolTable(source);

            //adding to source after the merge must not leak into destination
            source.addSymbol('foo', null as any, new IntegerType(), SymbolTypeFlag.runtime);

            expect(destination.getSymbol('foo', SymbolTypeFlag.runtime)!.length).to.eq(1);
            expect(destination.getSymbol('foo', SymbolTypeFlag.runtime)![0].type.toString()).to.eq('string');
        });

        it('accumulates symbols when merging multiple sources sharing a key', () => {
            const sourceA = new SymbolTable('SourceA');
            sourceA.addSymbol('foo', null as any, new StringType(), SymbolTypeFlag.runtime);
            const sourceB = new SymbolTable('SourceB');
            sourceB.addSymbol('foo', null as any, new IntegerType(), SymbolTypeFlag.runtime);

            const destination = new SymbolTable('Destination');
            destination.mergeSymbolTable(sourceA);
            destination.mergeSymbolTable(sourceB);

            expect(
                destination.getSymbol('foo', SymbolTypeFlag.runtime)!.map(symbol => symbol.type.toString())
            ).to.eql(['string', 'integer']);
        });
    });

    it('searches siblings before parents', () => {
        parent.addSymbol('alpha', null, new StringType(), SymbolTypeFlag.runtime);

        const child = new SymbolTable('Child', () => parent);

        const sibling = new SymbolTable('Sibling');
        child.addSibling(sibling);
        sibling.addSymbol('alpha', null, new BooleanType(), SymbolTypeFlag.runtime);

        expect(
            child.getSymbol('alpha', SymbolTypeFlag.runtime).map(x => x.type.toTypeString())
        ).to.eql([
            'boolean'
        ]);
    });

    it('can check if something is an instance', () => {
        const table = new SymbolTable('Table');

        table.addSymbol('test', { isInstance: true }, DynamicType.instance, SymbolTypeFlag.runtime);

        expect(table.isSymbolTypeInstance('test')).to.true;
    });


    describe('mergeNamespaceSymbolTables', () => {

        it('merges namespace types', () => {
            const table1 = new SymbolTable('Table1');
            const table2 = new SymbolTable('Table2');

            const nsFlag = SymbolTypeFlag.runtime | SymbolTypeFlag.typetime;
            const alpha1 = new NamespaceType('alpha');
            const beta1 = new NamespaceType('beta');
            alpha1.addMember('beta', {}, beta1, nsFlag); // alpha.beta
            const someFunc = new TypedFunctionType(IntegerType.instance);

            alpha1.addMember('someFunc', {}, someFunc, SymbolTypeFlag.runtime); // alpha.someFunc
            beta1.addMember('ABC', {}, StringType.instance, SymbolTypeFlag.runtime); //alpha.beta.ABC

            const alpha2 = new NamespaceType('alpha');
            const beta2 = new NamespaceType('beta');
            alpha2.addMember('beta', {}, beta2, nsFlag); //alpha.beta
            beta2.addMember('DEF', {}, StringType.instance, SymbolTypeFlag.runtime); //alpha.beta.DEF
            const charlie2 = new NamespaceType('charlie');
            beta2.addMember('charlie', {}, charlie2, SymbolTypeFlag.runtime); //alpha.beta.charlie
            charlie2.addMember('XYZ', {}, IntegerType.instance, SymbolTypeFlag.runtime); //alpha.beta.charlie.XYZ

            table1.addSymbol('alpha', {}, alpha1, nsFlag);
            table2.addSymbol('alpha', {}, alpha2, nsFlag);

            const mergedTable = new SymbolTable('Merged');

            mergedTable.mergeNamespaceSymbolTables(table1);
            mergedTable.mergeNamespaceSymbolTables(table2);

            const alphaType = mergedTable.getSymbolType('alpha', { flags: nsFlag });
            expectTypeToBe(alphaType, NamespaceType);
            expectTypeToBe(alphaType.getMemberType('someFunc', { flags: SymbolTypeFlag.runtime }), TypedFunctionType);
            const betaType = alphaType.getMemberType('beta', { flags: nsFlag });
            expectTypeToBe(betaType, NamespaceType);
            expectTypeToBe(betaType.getMemberType('ABC', { flags: SymbolTypeFlag.runtime }), StringType);
            expectTypeToBe(betaType.getMemberType('DEF', { flags: SymbolTypeFlag.runtime }), StringType);
            const charlieType = betaType.getMemberType('charlie', { flags: nsFlag });

            expectTypeToBe(charlieType, NamespaceType);
            expectTypeToBe(charlieType.getMemberType('XYZ', { flags: SymbolTypeFlag.runtime }), IntegerType);

        });

        it('merges sibling tables', () => {
            const table1 = new SymbolTable('Table1');

            const nsFlag = SymbolTypeFlag.runtime | SymbolTypeFlag.typetime;
            const alpha1 = new NamespaceType('alpha');

            const someFunc = new TypedFunctionType(IntegerType.instance);

            const beta1 = new NamespaceType('beta');
            const alphaSibling = new SymbolTable('AlphaSibling');
            alphaSibling.addSymbol('beta', {}, beta1, nsFlag);
            alpha1.memberTable.addSibling(alphaSibling);
            const alphaSibling2 = new SymbolTable('AlphaSibling2');
            alphaSibling2.addSymbol('someFunc', {}, someFunc, SymbolTypeFlag.runtime);// alpha.someFunc
            alpha1.memberTable.addSibling(alphaSibling2);


            const betaSibling = new SymbolTable('BetaSibling');
            betaSibling.addSymbol('ABC', {}, StringType.instance, SymbolTypeFlag.runtime); //alpha.beta.ABC
            beta1.memberTable.addSibling(betaSibling);

            const table2 = new SymbolTable('Table2');

            const alpha2Sibling = new SymbolTable('Alpha2Sibling');
            const alpha2 = new NamespaceType('alpha');
            const beta2 = new NamespaceType('beta');
            alpha2Sibling.addSymbol('beta', {}, beta2, nsFlag); //alpha.beta
            alpha2.memberTable.addSibling(alpha2Sibling);

            const beta2Sibling = new SymbolTable('Beta2Sibling');
            beta2Sibling.addSymbol('DEF', {}, StringType.instance, SymbolTypeFlag.runtime); //alpha.beta.DEF
            beta2.memberTable.addSibling(beta2Sibling);

            const charlie2 = new NamespaceType('charlie');
            beta2.addMember('charlie', {}, charlie2, SymbolTypeFlag.runtime); //alpha.beta.charlie
            charlie2.addMember('XYZ', {}, IntegerType.instance, SymbolTypeFlag.runtime); //alpha.beta.charlie.XYZ

            table1.addSymbol('alpha', {}, alpha1, nsFlag);
            table2.addSymbol('alpha', {}, alpha2, nsFlag);

            const mergedTable = new SymbolTable('Merged');

            mergedTable.mergeNamespaceSymbolTables(table1);
            mergedTable.mergeNamespaceSymbolTables(table2);

            const alphaType = mergedTable.getSymbolType('alpha', { flags: nsFlag });
            expectTypeToBe(alphaType, NamespaceType);
            expectTypeToBe(alphaType.getMemberType('someFunc', { flags: SymbolTypeFlag.runtime }), TypedFunctionType);
            const betaType = alphaType.getMemberType('beta', { flags: nsFlag });
            expectTypeToBe(betaType, NamespaceType);
            expectTypeToBe(betaType.getMemberType('ABC', { flags: SymbolTypeFlag.runtime }), StringType);
            expectTypeToBe(betaType.getMemberType('DEF', { flags: SymbolTypeFlag.runtime }), StringType);
            const charlieType = betaType.getMemberType('charlie', { flags: nsFlag });

            expectTypeToBe(charlieType, NamespaceType);
            expectTypeToBe(charlieType.getMemberType('XYZ', { flags: SymbolTypeFlag.runtime }), IntegerType);
        });

    });

    describe('statementIndex and pocketTables', () => {

        function mockNodeWithIndex(index: number): AstNode {
            const fakeNode = { statementIndex: index } as AstNode;
            return fakeNode;
        }

        it('uses only the preceding assignment type', () => {
            const st = new SymbolTable('test');
            st.isOrdered = true;
            st.addSymbol('someVar', { definingNode: mockNodeWithIndex(1) }, StringType.instance, SymbolTypeFlag.runtime);
            st.addSymbol('someVar', { definingNode: mockNodeWithIndex(3) }, FloatType.instance, SymbolTypeFlag.runtime);
            st.addSymbol('someVar', { definingNode: mockNodeWithIndex(5) }, DynamicType.instance, SymbolTypeFlag.runtime);
            st.addSymbol('someVar', { definingNode: mockNodeWithIndex(7) }, BooleanType.instance, SymbolTypeFlag.runtime);
            let result = st.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 2 });//last assignment is index 1, string
            expectTypeToBe(result, StringType);
            result = st.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 4 });//last assignment is index 3, float
            expectTypeToBe(result, FloatType);
            result = st.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 6 }); //last assignment is index 5, dynamic
            expectTypeToBe(result, DynamicType);
            result = st.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 8 }); //last assignment is index 7, boolean
            expectTypeToBe(result, BooleanType);
        });

        it('order of types added to table doesnt matter - it still finds the correct index', () => {
            const st = new SymbolTable('test');
            st.isOrdered = true;
            st.addSymbol('someVar', { definingNode: mockNodeWithIndex(7) }, BooleanType.instance, SymbolTypeFlag.runtime);
            st.addSymbol('someVar', { definingNode: mockNodeWithIndex(3) }, FloatType.instance, SymbolTypeFlag.runtime);
            st.addSymbol('someVar', { definingNode: mockNodeWithIndex(5) }, DynamicType.instance, SymbolTypeFlag.runtime);
            st.addSymbol('someVar', { definingNode: mockNodeWithIndex(1) }, StringType.instance, SymbolTypeFlag.runtime);
            let result = st.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 2 });//last assignment is index 1, string
            expectTypeToBe(result, StringType);
            result = st.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 4 });//last assignment is index 3, float
            expectTypeToBe(result, FloatType);
            result = st.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 6 }); //last assignment is index 5, dynamic
            expectTypeToBe(result, DynamicType);
            result = st.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 8 }); //last assignment is index 7, boolean
            expectTypeToBe(result, BooleanType);
        });

        it('adds pocket tables', () => {
            const st = new SymbolTable('test');
            expect(st['pocketTables'].length).to.eq(0);
            const pt1 = new SymbolTable('pt1', () => st);
            st.addPocketTable({ index: 1, table: pt1 });
            expect(st['pocketTables'].length).to.eq(1);
        });

        it('searches pocket tables for a symbol', () => {
            const st = new SymbolTable('test');
            st.isOrdered = true;
            st.addSymbol('someVar', { definingNode: mockNodeWithIndex(1) }, StringType.instance, SymbolTypeFlag.runtime);
            const pt1 = new SymbolTable('pocket1', () => st);
            pt1.addSymbol('someVar', { definingNode: mockNodeWithIndex(1) }, StringType.instance, SymbolTypeFlag.runtime);
            st.addPocketTable({ index: 2, table: pt1 });
            let result = st.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 3 });
            expectTypeToBe(result, StringType);
        });

        it('does not search pocket tables before the preceding assignment for a symbol', () => {
            const st = new SymbolTable('test');
            st.isOrdered = true;
            st.addSymbol('someVar', { definingNode: mockNodeWithIndex(3) }, StringType.instance, SymbolTypeFlag.runtime);
            const pt1 = new SymbolTable('pocket1');
            pt1.addSymbol('someVar', { definingNode: mockNodeWithIndex(1) }, IntegerType.instance, SymbolTypeFlag.runtime);
            st.addPocketTable({ index: 1, table: pt1 });
            let result = st.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 5 });
            expectTypeToBe(result, StringType); // the pocket table is before the assignment, so it is not an integer
        });

        it('includes pocket tables results as a union type', () => {
            const st = new SymbolTable('test');
            st.isOrdered = true;
            st.addSymbol('someVar', { definingNode: mockNodeWithIndex(1) }, StringType.instance, SymbolTypeFlag.runtime);
            const pt1 = new SymbolTable('pocket1', () => st);
            pt1.addSymbol('someVar', { definingNode: mockNodeWithIndex(1) }, IntegerType.instance, SymbolTypeFlag.runtime);
            st.addPocketTable({ index: 2, table: pt1 });
            const pt2 = new SymbolTable('pocket2', () => st);
            pt2.addSymbol('someVar', { definingNode: mockNodeWithIndex(1) }, BooleanType.instance, SymbolTypeFlag.runtime);
            st.addPocketTable({ index: 3, table: pt2 });
            let result = st.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 8 });
            expectTypeToBe(result, UnionType);
            expect((result as UnionType).types.length).to.eq(3);
            expect((result as UnionType).types).include(StringType.instance);
            expect((result as UnionType).types).include(BooleanType.instance);
            expect((result as UnionType).types).include(IntegerType.instance);
        });

        it('includes only last pocket tables results', () => {
            const st = new SymbolTable('test');
            st.isOrdered = true;
            st.addSymbol('someVar', { definingNode: mockNodeWithIndex(1) }, StringType.instance, SymbolTypeFlag.runtime);
            const pt1 = new SymbolTable('pocket1', () => st);
            pt1.isOrdered = true;
            pt1.addSymbol('someVar', { definingNode: mockNodeWithIndex(1) }, IntegerType.instance, SymbolTypeFlag.runtime); // ignored
            pt1.addSymbol('someVar', { definingNode: mockNodeWithIndex(2) }, StringType.instance, SymbolTypeFlag.runtime);
            st.addPocketTable({ index: 2, table: pt1 });
            const pt2 = new SymbolTable('pocket2', () => st);
            pt2.isOrdered = true;
            pt2.addSymbol('someVar', { definingNode: mockNodeWithIndex(1) }, BooleanType.instance, SymbolTypeFlag.runtime); // ignored
            pt2.addSymbol('someVar', { definingNode: mockNodeWithIndex(2) }, FloatType.instance, SymbolTypeFlag.runtime); // ignored
            pt2.addSymbol('someVar', { definingNode: mockNodeWithIndex(3) }, DynamicType.instance, SymbolTypeFlag.runtime); // ignored
            pt2.addSymbol('someVar', { definingNode: mockNodeWithIndex(4) }, StringType.instance, SymbolTypeFlag.runtime);
            st.addPocketTable({ index: 3, table: pt2 });
            let result = st.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 8 });
            expectTypeToBe(result, StringType);
        });

        it('type in a pocket table takes into account only preceding assignments in the parent table', () => {
            const st = new SymbolTable('test');
            st.isOrdered = true;
            st.addSymbol('someVar', { definingNode: mockNodeWithIndex(1) }, FloatType.instance, SymbolTypeFlag.runtime);
            st.addSymbol('someVar', { definingNode: mockNodeWithIndex(2) }, StringType.instance, SymbolTypeFlag.runtime);
            const pt1 = new SymbolTable('pocket1', () => st);
            pt1.isOrdered = true;
            pt1.addSymbol('someVar', { definingNode: mockNodeWithIndex(2) }, DynamicType.instance, SymbolTypeFlag.runtime);
            pt1.addSymbol('someVar', { definingNode: mockNodeWithIndex(4) }, IntegerType.instance, SymbolTypeFlag.runtime);
            st.addPocketTable({ index: 3, table: pt1 });
            st.addSymbol('someVar', { definingNode: mockNodeWithIndex(4) }, BooleanType.instance, SymbolTypeFlag.runtime);

            // type as it enters the pocket table
            let result = pt1.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 0 });
            expectTypeToBe(result, StringType);

            // type after first assignment in the the pocket table
            result = pt1.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 3 });
            expectTypeToBe(result, DynamicType);

            // type after second assignment in the the pocket table
            result = pt1.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 5 });
            expectTypeToBe(result, IntegerType);

            // type in main table after the pocket table - union of before pocket table and end of pocket table
            result = st.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 4 });
            expectTypeToBe(result, UnionType);
            expect((result as UnionType).types.length).to.eq(2);
            expect((result as UnionType).types).include(StringType.instance);
            expect((result as UnionType).types).include(IntegerType.instance);
        });

        it('handles when a symbol is potentially uninitialized', () => {
            const st = new SymbolTable('test');
            st.isOrdered = true;
            const pt1 = new SymbolTable('pocket1', () => st);
            pt1.isOrdered = true;
            pt1.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);
            st.addPocketTable({ index: 0, table: pt1 });

            const typeAfterPockets = st.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 3 });
            expectTypeToBe(typeAfterPockets, UnionType);
            expect((typeAfterPockets as UnionType).types.length).to.eq(2);
            expect((typeAfterPockets as UnionType).types).include(UninitializedType.instance);
            expect((typeAfterPockets as UnionType).types).include(IntegerType.instance);
        });

        describe('complement tables', () => {

            it('add  uninitialized type as a possibility if a symbol is defined in 2 pocket tables that do not complement', () => {
                const st = new SymbolTable('test');
                st.isOrdered = true;
                const pt1 = new SymbolTable('pocket1', () => st);
                pt1.isOrdered = true;
                pt1.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);
                st.addPocketTable({ index: 0, table: pt1 });
                const pt2 = new SymbolTable('pocket2', () => st);
                pt2.isOrdered = true;
                pt2.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);

                st.addPocketTable({ index: 1, table: pt2 });

                const typeAfterPockets = st.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 3 }) as UnionType;
                expectTypeToBe(typeAfterPockets, UnionType);
                expect(typeAfterPockets.types.length).to.eq(2);
                expect(typeAfterPockets.types).to.include(UninitializedType.instance);
                expect(typeAfterPockets.types).to.include(IntegerType.instance);
            });

            it('handles when a symbol is defined in both complement tables and main table', () => {
                const st = new SymbolTable('test');
                st.isOrdered = true;
                st.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, StringType.instance, SymbolTypeFlag.runtime);
                const pt1 = new SymbolTable('pocket1', () => st);
                pt1.isOrdered = true;
                pt1.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);
                st.addPocketTable({ index: 1, table: pt1 });
                const pt2 = new SymbolTable('pocket2', () => st);
                pt2.isOrdered = true;
                pt2.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);
                pt2.complementOtherTable(pt1);

                st.addPocketTable({ index: 2, table: pt2 });

                const typeAfterPockets = st.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 3 });
                expectTypeToBe(typeAfterPockets, IntegerType); // no string type!
            });

            it('handles when a symbol is defined in both complement tables and previous pocket tables', () => {
                const st = new SymbolTable('test');
                st.isOrdered = true;
                st.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, StringType.instance, SymbolTypeFlag.runtime);
                const pt0 = new SymbolTable('pocket0', () => st);
                pt0.isOrdered = true;
                pt0.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, BooleanType.instance, SymbolTypeFlag.runtime);
                st.addPocketTable({ index: 1, table: pt0 });

                const pt1 = new SymbolTable('pocket1', () => st);
                pt1.isOrdered = true;
                pt1.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);
                st.addPocketTable({ index: 1, table: pt1 });
                const pt2 = new SymbolTable('pocket2', () => st);
                pt2.isOrdered = true;
                pt2.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);
                pt2.complementOtherTable(pt1);

                st.addPocketTable({ index: 2, table: pt2 });

                const typeAfterPockets = st.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 3 });
                expectTypeToBe(typeAfterPockets, IntegerType); // no string type!
            });


            it('handles when a symbol is defined in both complement tables and subsequent pocket tables', () => {
                const st = new SymbolTable('test');
                st.isOrdered = true;
                st.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, StringType.instance, SymbolTypeFlag.runtime);

                const pt1 = new SymbolTable('pocket1', () => st);
                pt1.isOrdered = true;
                pt1.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);
                st.addPocketTable({ index: 1, table: pt1 });
                const pt2 = new SymbolTable('pocket2', () => st);
                pt2.isOrdered = true;
                pt2.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);
                pt2.complementOtherTable(pt1);

                st.addPocketTable({ index: 2, table: pt2 });

                const pt3 = new SymbolTable('pocket0', () => st);
                pt3.isOrdered = true;
                pt3.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, BooleanType.instance, SymbolTypeFlag.runtime);
                st.addPocketTable({ index: 3, table: pt3 });

                const typeAfterPockets = st.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 4 }) as UnionType;
                expectTypeToBe(typeAfterPockets, UnionType); // no string type!
                expect(typeAfterPockets.types).to.include(IntegerType.instance); // type from complement pockets
                expect(typeAfterPockets.types).to.include(BooleanType.instance); // type from subsequent pocket
            });

            it('handles when a symbol is defined in both complement tables and not main table', () => {
                const st = new SymbolTable('test');
                st.isOrdered = true;
                const pt1 = new SymbolTable('pocket1', () => st);
                pt1.isOrdered = true;
                pt1.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);
                st.addPocketTable({ index: 1, table: pt1 });
                const pt2 = new SymbolTable('pocket2', () => st);
                pt2.isOrdered = true;
                pt2.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);
                pt2.complementOtherTable(pt1);

                st.addPocketTable({ index: 2, table: pt2 });

                const typeAfterPockets = st.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 3 });
                expectTypeToBe(typeAfterPockets, IntegerType); // no string type!
            });

            it('handles when a symbol is defined in one complement tables', () => {
                const st = new SymbolTable('test');
                st.isOrdered = true;
                st.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, StringType.instance, SymbolTypeFlag.runtime);
                const pt1 = new SymbolTable('pocket1', () => st);
                pt1.isOrdered = true;
                pt1.addSymbol('notSomeVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);
                st.addPocketTable({ index: 1, table: pt1 });
                const pt2 = new SymbolTable('pocket2', () => st);
                pt2.isOrdered = true;
                pt2.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);
                pt2.complementOtherTable(pt1);

                st.addPocketTable({ index: 2, table: pt2 });

                const typeAfterPockets = st.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 4 }) as UnionType;
                expectTypeToBe(typeAfterPockets, UnionType);
                expect(typeAfterPockets.types.length).to.eq(2);
                expect(typeAfterPockets.types).to.include(StringType.instance); // type from before pockets
                expect(typeAfterPockets.types).to.include(IntegerType.instance); // type from 2nd pocket
            });

            it('handles when a symbol is defined in one complement tables, and not in main table', () => {
                const st = new SymbolTable('test');
                st.isOrdered = true;
                const pt1 = new SymbolTable('pocket1', () => st);
                pt1.isOrdered = true;
                pt1.addSymbol('notSomeVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);
                st.addPocketTable({ index: 1, table: pt1 });
                const pt2 = new SymbolTable('pocket2', () => st);
                pt2.isOrdered = true;
                pt2.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);
                pt2.complementOtherTable(pt1);

                st.addPocketTable({ index: 2, table: pt2 });

                const typeAfterPockets = st.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 4 }) as UnionType;
                expectTypeToBe(typeAfterPockets, UnionType);
                expect(typeAfterPockets.types.length).to.eq(2);
                expect(typeAfterPockets.types).to.include(UninitializedType.instance); // type from before pockets
                expect(typeAfterPockets.types).to.include(IntegerType.instance); // type from 2nd pocket
            });


            it('handles multiple tables to complement', () => {
                const st = new SymbolTable('test');
                st.isOrdered = true;
                const pt1 = new SymbolTable('pocket1', () => st);
                pt1.isOrdered = true;
                pt1.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);
                st.addPocketTable({ index: 1, table: pt1 });
                const pt2 = new SymbolTable('pocket2', () => st);
                pt2.isOrdered = true;
                pt2.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);
                st.addPocketTable({ index: 2, table: pt2 });
                const pt3 = new SymbolTable('pocket3', () => st);
                pt3.isOrdered = true;
                pt3.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);
                st.addPocketTable({ index: 3, table: pt3 });
                const pt4 = new SymbolTable('pocket4', () => st);
                pt4.isOrdered = true;
                pt4.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);
                st.addPocketTable({ index: 4, table: pt4 });

                pt4.complementOtherTable(pt1);
                pt4.complementOtherTable(pt2);
                pt4.complementOtherTable(pt3);

                const typeAfterPockets = st.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 5 });
                expectTypeToBe(typeAfterPockets, IntegerType);
            });

            it('handles multiple tables to complement, when one doesnt have the symbol', () => {
                const st = new SymbolTable('test');
                st.isOrdered = true;
                const pt1 = new SymbolTable('pocket1', () => st);
                pt1.isOrdered = true;
                pt1.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);
                st.addPocketTable({ index: 1, table: pt1 });
                const pt2 = new SymbolTable('pocket2', () => st);
                pt2.isOrdered = true;
                pt2.addSymbol('NOTsomeVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);
                st.addPocketTable({ index: 2, table: pt2 });
                const pt3 = new SymbolTable('pocket3', () => st);
                pt3.isOrdered = true;
                pt3.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);
                st.addPocketTable({ index: 3, table: pt3 });
                const pt4 = new SymbolTable('pocket4', () => st);
                pt4.isOrdered = true;
                pt4.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);
                st.addPocketTable({ index: 4, table: pt4 });

                pt4.complementOtherTable(pt1);
                pt4.complementOtherTable(pt2);
                pt4.complementOtherTable(pt3);

                const typeAfterPockets = st.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 5 }) as UnionType;
                expectTypeToBe(typeAfterPockets, UnionType);
                expect(typeAfterPockets.types.length).to.eq(2);
                expect(typeAfterPockets.types).to.include(UninitializedType.instance); // type from before pockets
                expect(typeAfterPockets.types).to.include(IntegerType.instance); // type from some pockets
            });

            it('handles multiple tables to complement, followed by an independent pocket table', () => {
                const st = new SymbolTable('test');
                st.isOrdered = true;
                const pt1 = new SymbolTable('pocket1', () => st);
                pt1.isOrdered = true;
                pt1.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);
                st.addPocketTable({ index: 1, table: pt1 });
                const pt2 = new SymbolTable('pocket2', () => st);
                pt2.isOrdered = true;
                pt2.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);
                st.addPocketTable({ index: 2, table: pt2 });
                const pt3 = new SymbolTable('pocket3', () => st);
                pt3.isOrdered = true;
                pt3.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);
                st.addPocketTable({ index: 3, table: pt3 });
                const pt4 = new SymbolTable('pocket4', () => st);
                pt4.isOrdered = true;
                pt4.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, IntegerType.instance, SymbolTypeFlag.runtime);
                st.addPocketTable({ index: 4, table: pt4 });

                const pt5 = new SymbolTable('pocket5', () => st);
                pt5.isOrdered = true;
                pt5.addSymbol('someVar', { definingNode: mockNodeWithIndex(0) }, StringType.instance, SymbolTypeFlag.runtime);
                st.addPocketTable({ index: 4, table: pt5 });


                pt4.complementOtherTable(pt1);
                pt4.complementOtherTable(pt2);
                pt4.complementOtherTable(pt3);
                // pt5 is not associated with this complement business!

                const typeAfterPockets = st.getSymbolType('someVar', { flags: SymbolTypeFlag.runtime, statementIndex: 5 }) as UnionType;
                expectTypeToBe(typeAfterPockets, UnionType);
                expect(typeAfterPockets.types.length).to.eq(2);
                expect(typeAfterPockets.types).to.include(IntegerType.instance); // type from complementary pockets
                expect(typeAfterPockets.types).to.include(StringType.instance); // type from pt5
            });

        });
    });


});
