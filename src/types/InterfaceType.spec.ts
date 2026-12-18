import { expect } from '../chai-config.spec';
import { assert } from 'sinon';
import type { BscType } from './BscType';
import { DynamicType } from './DynamicType';
import { IntegerType } from './IntegerType';
import { InlineInterfaceType } from './InlineInterfaceType';
import { InterfaceType } from './InterfaceType';
import { ObjectType } from './ObjectType';
import { StringType } from './StringType';
import type { ReferenceType } from './ReferenceType';
import { SymbolTypeFlag } from '../SymbolTypeFlag';
import { AssociativeArrayType } from './AssociativeArrayType';
import { ArrayType } from './ArrayType';
import { ClassType } from './ClassType';
import { UnionType } from './UnionType';
import { BooleanType } from './BooleanType';
import { typeCompatibilityMessage } from '../DiagnosticMessages';
import type { TypeCompatibilityData } from '../interfaces';

describe('InterfaceType', () => {
    describe('toJSString', () => {
        it('returns empty curly braces when no members', () => {
            expect((iface({}) as any).toJSString()).to.eql('{}');
        });

        it('includes member types', () => {
            expect((iface({ name: new StringType() }) as any).toJSString()).to.eql('{ name: string; }');
        });

        it('includes nested object types', () => {
            expect(
                (iface({
                    name: new StringType(),
                    parent: iface({
                        age: new IntegerType()
                    })
                }
                ) as any).toJSString()
            ).to.eql('{ name: string; parent: { age: integer; }; }');
        });
    });

    describe('isTypeCompatible', () => {
        it('works', () => {
            expectCompatible({
                name: new StringType()
            }, {
                name: new StringType()
            });
        });

        it('does not crash when given non types', () => {
            const iface = new InterfaceType('roArray');
            expect(iface.isTypeCompatible(undefined)).to.be.false;
            expect(iface.isTypeCompatible(null)).to.be.false;
        });

        it('roku component types are compatible with BscTypes', () => {
            // TODO: Fix String type compatibility -  reason is because of overloaded members (Mid(), StartsWith(), etc)
            // SEE: https://github.com/rokucommunity/brighterscript/issues/926
            // expectTypeCrossCompatible(new StringType(), new InterfaceType('roString'));
            expectTypeCrossCompatible(new ArrayType(), new InterfaceType('roArray'));
            expectTypeCrossCompatible(new AssociativeArrayType(), new InterfaceType('roAssociativeArray'));
            expectTypeCrossCompatible(new BooleanType(), new InterfaceType('roBoolean'));
            expectTypeCrossCompatible(new IntegerType(), new InterfaceType('roInt'));
        });


    });

    describe('equals', () => {
        it('matches same objects', () => {
            const ifaceObj = iface({ name: new StringType() });
            expect(ifaceObj.isEqual(ifaceObj)).to.be.true;
        });
        it('does not match interfaces with same members', () => {
            expect(
                iface({ name: new StringType() }).isEqual(iface({ name: new StringType() }))
            ).to.be.false;
        });


        it('does not match inequal objects', () => {
            expect(
                iface({ name: new StringType() }).isEqual(iface({ name: new IntegerType() }))
            ).to.be.false;
        });

        it('works for recursive types', () => {
            let linkListNode1 = iface({ name: StringType.instance }, 'LinkNode');
            linkListNode1.addMember('next', {}, linkListNode1, SymbolTypeFlag.runtime);

            let linkListNode2 = iface({ name: StringType.instance }, 'LinkNode');
            linkListNode2.addMember('next', {}, linkListNode2, SymbolTypeFlag.runtime);

            let compatData = {} as TypeCompatibilityData;
            let typesAreEqual = linkListNode1.isEqual(linkListNode2, compatData);
            expect(typesAreEqual).to.be.true;
            expect(compatData?.fieldMismatches ?? []).to.be.empty;
        });
    });

    describe('isTypeCompatible', () => {
        it('rejects being able to assign other types to this', () => {
            expect(
                iface({
                    name: new StringType()
                }).isTypeCompatible(new IntegerType())
            ).to.be.false;
        });

        it('matches exact properties', () => {
            expectCompatible({
                name: new StringType()
            }, {
                name: new StringType()
            });
        });

        it('matches an object with more properties being assigned to an object with less', () => {
            expectCompatible({
                name: new StringType()
            }, {
                name: new StringType(),
                age: new IntegerType()
            });
        });

        it('rejects assigning an object with less properties to one with more', () => {
            expectNotCompatible({
                name: new StringType(),
                age: new IntegerType()
            }, {
                name: new StringType()
            });
        });

        it('matches properties in mismatched order', () => {
            const ifaceOne = iface({
                name: new StringType(),
                age: new IntegerType()
            });
            const ifaceTwo = iface({
                age: new IntegerType(),
                name: new StringType()
            });

            expect(ifaceOne.isTypeCompatible(ifaceTwo)).to.be.true;
            expect(ifaceTwo.isTypeCompatible(ifaceOne)).to.be.true;
        });

        it('rejects with member having mismatched type', () => {
            expectNotCompatible({
                name: new StringType()
            }, {
                name: new IntegerType()
            });
        });

        it('rejects with object member having mismatched type', () => {
            expectNotCompatible({
                parent: iface({
                    name: new StringType()
                })
            }, {
                parent: iface({
                    name: new IntegerType()
                })
            });
        });

        it('rejects with object member having missing prop type', () => {
            expectNotCompatible({
                parent: iface({
                    name: new StringType(),
                    age: new IntegerType()
                })
            }, {
                parent: iface({
                    name: new StringType()
                })
            });
        });

        it('accepts with object member having same prop types', () => {
            expectCompatible({
                parent: iface({
                    name: new StringType(),
                    age: new IntegerType()
                })
            }, {
                parent: iface({
                    name: new StringType(),
                    age: new IntegerType()
                })
            });
        });

        it('accepts with source member having dyanmic prop type', () => {
            expectCompatible({
                parent: new DynamicType()
            }, {
                parent: iface({
                    name: new StringType(),
                    age: new IntegerType()
                })
            });
        });

        it('accepts with target member having dynamic prop type', () => {
            expectCompatible({
                parent: iface({
                    name: new StringType(),
                    age: new IntegerType()
                })
            }, {
                parent: new DynamicType()
            });
        });

        it('accepts with target member having "object" prop type', () => {
            expectCompatible({
                parent: iface({
                    name: new StringType(),
                    age: new IntegerType()
                })
            }, {
                parent: new ObjectType()
            });
        });

        describe('index signatures', () => {
            function sigIface(valueType: BscType, members: Record<string, BscType> = {}, parentType?: InterfaceType) {
                const result = iface(members, undefined, parentType);
                result.indexSignature = { keyName: 'key', keyType: new StringType(), valueType: valueType };
                return result;
            }

            function inlineIface(members: Record<string, BscType>) {
                const result = new InlineInterfaceType();
                for (const key in members) {
                    result.addMember(key, null, members[key], SymbolTypeFlag.runtime);
                }
                return result;
            }

            function aaWith(members: Record<string, BscType>) {
                const aaType = new AssociativeArrayType();
                aaType.addBuiltInInterfaces();
                for (const key in members) {
                    aaType.addMember(key, null, members[key], SymbolTypeFlag.runtime);
                }
                return aaType;
            }

            function check(expected: BscType, source: BscType) {
                const data: TypeCompatibilityData = {};
                return { isCompatible: expected.isTypeCompatible(source, data), data: data };
            }

            it('accepts extra members of an AA that fit the signature', () => {
                expect(check(sigIface(new StringType()), aaWith({ a: new StringType(), b: new StringType() })).isCompatible).to.be.true;
            });

            it('rejects extra AA members that do not fit the signature, and reports them', () => {
                const { isCompatible, data } = check(sigIface(new StringType()), aaWith({ a: new StringType(), b: new IntegerType() }));
                expect(isCompatible).to.be.false;
                expect(data.fieldMismatches.map(mismatch => mismatch.name)).to.eql(['b']);
                expect(data.fieldMismatches[0].expectedType.toString()).to.eql('string');
                expect(data.fieldMismatches[0].actualType.toString()).to.eql('integer');
            });

            it('does not check the built-in roAssociativeArray methods of an AA', () => {
                expect(check(sigIface(new IntegerType()), aaWith({ a: new IntegerType() })).isCompatible).to.be.true;
            });

            it('checks declared members of the expected type as usual and skips them for the signature', () => {
                const expected = sigIface(new StringType(), { id: new IntegerType() });
                expect(check(expected, aaWith({ id: new IntegerType(), a: new StringType() })).isCompatible).to.be.true;
                expect(check(expected, aaWith({ id: new StringType(), a: new StringType() })).isCompatible).to.be.false;
            });

            it('checks extra members of an inline interface source', () => {
                expect(check(sigIface(new StringType()), inlineIface({ own: new StringType() })).isCompatible).to.be.true;
                const { isCompatible, data } = check(sigIface(new StringType()), inlineIface({ own: new IntegerType() }));
                expect(isCompatible).to.be.false;
                expect(data.fieldMismatches.map(mismatch => mismatch.name)).to.eql(['own']);
            });

            it('rejects a named interface without a signature, even when its members fit', () => {
                const { isCompatible, data } = check(sigIface(new StringType()), iface({ own: new StringType() }));
                expect(isCompatible).to.be.false;
                expect(data.typesMissingIndexSignature).to.have.lengthOf(1);
            });

            it('rejects a class instance without a signature, even when its members fit', () => {
                const classType = new ClassType('Foo');
                classType.addMember('extra', null, new StringType(), SymbolTypeFlag.runtime);
                const { isCompatible, data } = check(sigIface(new StringType()), classType);
                expect(isCompatible).to.be.false;
                expect(data.typesMissingIndexSignature).to.have.lengthOf(1);
            });

            it('accepts a class instance and a named interface when the value type is dynamic', () => {
                const classType = new ClassType('Foo');
                classType.addMember('extra', null, new IntegerType(), SymbolTypeFlag.runtime);
                expect(check(sigIface(new DynamicType()), classType).isCompatible).to.be.true;
                expect(check(sigIface(new DynamicType()), iface({ own: new IntegerType() })).isCompatible).to.be.true;
            });

            it('does not re-check the members of an interface source that has a signature', () => {
                const source = sigIface(new StringType(), { own: new IntegerType() });
                expect(check(sigIface(new StringType()), source).isCompatible).to.be.true;
            });

            it('accepts an interface source that inherits a compatible signature', () => {
                const source = iface({ own: new IntegerType() }, undefined, sigIface(new StringType()));
                expect(check(sigIface(new StringType()), source).isCompatible).to.be.true;
                expect(check(sigIface(new IntegerType()), source).isCompatible).to.be.false;
            });

            it('still checks the declared members of the expected type against a class instance', () => {
                const classType = new ClassType('Foo');
                classType.addMember('id', null, new StringType(), SymbolTypeFlag.runtime);
                expect(check(sigIface(new StringType(), { id: new IntegerType() }), classType).isCompatible).to.be.false;
            });

            it('accepts an inline interface source without a signature when its members fit', () => {
                expect(check(sigIface(new StringType()), inlineIface({})).isCompatible).to.be.true;
            });

            it('still requires declared members when the source only has a signature', () => {
                const { isCompatible, data } = check(sigIface(new StringType(), { id: new StringType() }), sigIface(new StringType()));
                expect(isCompatible).to.be.false;
                expect(data.missingFields.map(field => field.name)).to.eql(['id']);
            });

            it('accepts both signatures when the expected value type accepts the source value type', () => {
                expect(check(sigIface(new DynamicType()), sigIface(new IntegerType())).isCompatible).to.be.true;
                expect(check(sigIface(new StringType()), sigIface(new StringType())).isCompatible).to.be.true;
            });

            it('rejects both signatures when the value types are incompatible', () => {
                const { isCompatible, data } = check(sigIface(new StringType()), sigIface(new IntegerType()));
                expect(isCompatible).to.be.false;
                expect(data.indexSignatureMismatch.expectedType.toString()).to.eql('string');
                expect(data.indexSignatureMismatch.actualType.toString()).to.eql('integer');
            });

            it('rejects primitives and arrays but accepts dynamic, object and an empty interface target', () => {
                const expected = sigIface(new StringType());
                expect(check(expected, new StringType()).isCompatible).to.be.false;
                expect(check(expected, new IntegerType()).isCompatible).to.be.false;
                expect(check(expected, new BooleanType()).isCompatible).to.be.false;
                expect(check(expected, new ArrayType()).isCompatible).to.be.false;
                expect(check(expected, new DynamicType()).isCompatible).to.be.true;
                expect(check(expected, new ObjectType()).isCompatible).to.be.true;
                expect(check(iface({}), new StringType()).isCompatible).to.be.true;
            });

            it('checks the signature when assigning a parent type to a child type that overrides its signature', () => {
                const parent = sigIface(new IntegerType());
                expect(check(sigIface(new StringType(), {}, parent), parent).isCompatible).to.be.false;
                expect(check(sigIface(new IntegerType(), {}, parent), parent).isCompatible).to.be.true;
            });

            it('works with union expected types', () => {
                const union = new UnionType([sigIface(new StringType()), new IntegerType()]);
                expect(check(union, aaWith({ a: new StringType() })).isCompatible).to.be.true;
                expect(check(union, aaWith({ a: new BooleanType() })).isCompatible).to.be.false;
            });

            it('works with union sources', () => {
                const mixedUnion = new UnionType([inlineIface({ a: new StringType() }), inlineIface({ b: new IntegerType() })]);
                expect(check(sigIface(new StringType()), mixedUnion).isCompatible).to.be.false;
                const fittingUnion = new UnionType([inlineIface({ a: new StringType() }), inlineIface({ b: new StringType() })]);
                expect(check(sigIface(new StringType()), fittingUnion).isCompatible).to.be.true;
            });
        });
    });
});

let ifaceCount = 0;

function iface(members: Record<string, BscType>, name?: string, parentType?: InterfaceType | ReferenceType) {
    name = name ?? 'SomeIFace' + ifaceCount;
    ifaceCount++;
    const ifaceType = new InterfaceType(name, parentType);

    for (const key in members) {
        ifaceType.addMember(key, null, members[key], SymbolTypeFlag.runtime);
    }
    return ifaceType;
}

function expectCompatible(sourceMembers: Record<string, BscType>, targetMembers: Record<string, BscType>) {
    const targetIface = iface(targetMembers);
    const sourceIface = iface(sourceMembers);
    if (!sourceIface.isTypeCompatible(targetIface)) {
        assert.fail(`expected type ${(targetIface as any).toJSString()} to be assignable to type ${(sourceIface as any).toJSString()}`);
    }
}

function expectNotCompatible(sourceMembers: Record<string, BscType>, targetMembers: Record<string, BscType>) {
    const targetIface = iface(targetMembers);
    const sourceIface = iface(sourceMembers);
    if (sourceIface.isTypeCompatible(targetIface)) {
        assert.fail(`expected type ${(targetIface as any).toJSString()} to not be assignable to type ${(sourceIface as any).toJSString()}`);
    }
}

function expectTypeCrossCompatible(source: BscType, target: BscType) {
    let data = {};
    if (!source.isTypeCompatible(target, data)) {
        assert.fail(typeCompatibilityMessage(target.toString(), source.toString(), data));
    }
    data = {};
    if (!target.isTypeCompatible(source, data)) {
        assert.fail(typeCompatibilityMessage(source.toString(), target.toString(), data));
    }
}
