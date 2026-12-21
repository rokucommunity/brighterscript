import type { BRSInterfaceData, BRSInterfaceMethodData, SGNodeData } from '../roku-types';
import { components, events, interfaces, nodes } from '../roku-types';
import { Cache } from '../Cache';
import type { TypedFunctionType } from './TypedFunctionType';
import type { SymbolTable } from '../SymbolTable';
import { SymbolTypeFlag } from '../SymbolTypeFlag';
import type { BscType } from './BscType';
import { isArrayType, isAssociativeArrayType, isBooleanType, isCallableType, isComponentType, isDoubleType, isEnumMemberType, isFloatType, isIntegerType, isInterfaceType, isInvalidType, isLongIntegerType, isStringType } from '../astUtils/reflection';
import type { ComponentType } from './ComponentType';
import { util } from '../util';
import type { UnionType } from './UnionType';
import type { ExtraSymbolData } from '../interfaces';
import type { IntersectionType } from './IntersectionType';


export interface BuiltInInterfaceOverride {
    type?: BscType;
    parameterTypes?: BscType[];
    returnType?: BscType;
}

const builtInSymbolData: ExtraSymbolData = {
    completionPriority: 1,
    isBuiltIn: true
};

/**
 * Get the lookup table of the most recently created program
 */
function currentLookupTable() {
    return BuiltInInterfaceAdder.getLookupTable?.();
}

/**
 * The global symbol table providers of the programs that are still alive, oldest first (see `BuiltInInterfaceAdder.addLookupTableProvider`).
 * Held weakly, so a program that is never disposed can still be garbage collected
 */
let lookupTableProviders: Array<WeakRef<() => SymbolTable>> = [];

/**
 * Get the lookup table of the most recently registered program that is still alive
 */
function latestLookupTable(): SymbolTable | undefined {
    for (let i = lookupTableProviders.length - 1; i >= 0; i--) {
        const provider = lookupTableProviders[i].deref();
        if (provider) {
            return provider();
        }
        //that program was garbage collected without being disposed
        lookupTableProviders.splice(i, 1);
    }
    return undefined;
}

// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export class BuiltInInterfaceAdder {

    static readonly primitiveTypeInstanceCache = new Cache<string, BscType>();

    static typedFunctionFactory: (type: BscType) => TypedFunctionType;
    static intersectionTypeFactory: (types: BscType[]) => IntersectionType;
    static unionTypeFactory: (types: BscType[]) => UnionType;

    static getLookupTable: () => SymbolTable;

    /**
     * Use this table for built-in type lookups until it's removed with `removeLookupTableProvider` (or its program is garbage collected).
     * When several are registered, the most recent one is used.
     * The provider is only held weakly, so the caller must keep its own reference to it for as long as it should be used
     */
    static addLookupTableProvider(provider: () => SymbolTable) {
        //drop the entries for programs that were garbage collected without being disposed
        lookupTableProviders = lookupTableProviders.filter(ref => ref.deref());
        lookupTableProviders.push(new WeakRef(provider));
        this.getLookupTable = latestLookupTable;
    }

    /**
     * Stop using this table for built-in type lookups (i.e. its program was disposed). Lookups go back to the most recent remaining one
     */
    static removeLookupTableProvider(provider: () => SymbolTable) {
        lookupTableProviders = lookupTableProviders.filter(ref => {
            const existing = ref.deref();
            return existing && existing !== provider;
        });
    }

    static addBuiltInInterfacesToType(thisType: BscType, overrides?: Map<string, BuiltInInterfaceOverride>) {
        const builtInMemberTable = thisType.getBuiltInMemberTable();
        if (!builtInMemberTable) {
            // no memberTable to add to
            // this could be because it's a class that has a parent
            // the original ancestor should get the built ins
            return;
        }
        //const realMemberTable = thisType.getMemberTable();
        //const checkForExistingMembers = realMemberTable && realMemberTable !== builtInMemberTable;
        this.addParentInterfaceAccessor(thisType, builtInMemberTable);
        const builtInComponent = this.getMatchingRokuComponent(thisType);
        if (!builtInComponent) {
            // TODO: Perhaps have error here, but docs have some references to unknown types
            //throw new Error(`Unknown Roku component '${this.getMatchingRokuComponentName(thisType)}' for type '${thisType.toString()}'`);
            return;
        }
        if (!this.typedFunctionFactory) {
            throw new Error(`Unable to build typed functions - no typed function factory`);
        }
        const interfacesToLoop = builtInComponent.interfaces ?? [builtInComponent];

        //add any direct methods from this component to the member table
        if (this.isBrightScriptComponent(thisType)) {
            for (const method of builtInComponent.methods ?? []) {
                const methodFuncType = this.buildMethodFromDocData(method, overrides, thisType);
                let flags = SymbolTypeFlag.runtime;
                //set the deprecated flag if applicable
                if ((method as any).isDeprecated) {
                    flags |= SymbolTypeFlag.deprecated; // eslint-disable-line no-bitwise
                }
                builtInMemberTable.addSymbol(method.name, { ...builtInSymbolData, description: method.description }, methodFuncType, flags);
            }
        }

        for (const iface of interfacesToLoop) {
            const lowerIfaceName = iface.name.toLowerCase();
            const ifaceData = (interfaces[lowerIfaceName] ?? events[lowerIfaceName]) as BRSInterfaceData;

            if (builtInComponent.interfaces && this.getLookupTable) {
                // this type has interfaces - add them directly as members
                const ifaceType = this.getLookupTable()?.getSymbolType(iface.name, { flags: SymbolTypeFlag.typetime });
                if (ifaceType) {
                    builtInMemberTable.addSymbol(iface.name, { ...builtInSymbolData }, ifaceType, SymbolTypeFlag.runtime);
                }
            }

            for (const method of ifaceData.methods ?? []) {
                if (ifaceData.name.toLowerCase() === 'ifintops' && method.name.toLowerCase() === 'tostr') {
                    // handle special case - this messed up the .toStr() method on integers
                    continue;
                }
                const methodFuncType = this.buildMethodFromDocData(method, overrides, thisType);
                builtInMemberTable.addSymbol(method.name, { ...builtInSymbolData, description: method.description }, methodFuncType, SymbolTypeFlag.runtime);
            }
            for (const property of ifaceData.properties ?? []) {
                const override = overrides?.get(property.name.toLowerCase());
                builtInMemberTable.addSymbol(property.name, { ...builtInSymbolData, description: property.description }, override?.type ??
                    this.getPrimitiveType(property.type) ?? this.getPrimitiveType('dynamic'), SymbolTypeFlag.runtime);
            }
        }
    }

    /**
     * A user interface that extends a built-in interface (e.g. `interface Foo extends ifAssociativeArray`) exposes that
     * interface as a member, so `foo.ifAssociativeArray.items()` works. Descendants inherit it through their parent chain.
     */
    private static addParentInterfaceAccessor(thisType: BscType, memberTable: SymbolTable) {
        if (!isInterfaceType(thisType) || !thisType.superInterface?.isResolvable()) {
            return;
        }
        const parentInterface = thisType.superInterface;
        if (isInterfaceType(parentInterface) && parentInterface.isBuiltIn && interfaces[parentInterface.name.toLowerCase()]) {
            memberTable.addSymbol(parentInterface.name, { ...builtInSymbolData }, parentInterface, SymbolTypeFlag.runtime);
        }
    }

    private static builtInMethodCache = new Cache<BRSInterfaceMethodData, TypedFunctionType>();

    private static buildMethodFromDocData(method: BRSInterfaceMethodData, overrides?: Map<string, BuiltInInterfaceOverride>, thisType?: BscType): TypedFunctionType {
        const override = overrides?.get(method.name.toLowerCase());
        const getMethodType = () => {

            let returnType = override?.returnType ?? this.getPrimitiveType(method.returnType);
            if (!returnType && method.returnType.toLowerCase() === (thisType as any)?.name?.toLowerCase()) {
                returnType = thisType;
            }
            const methodFuncType = this.typedFunctionFactory(returnType);
            methodFuncType.name = method.name;
            methodFuncType.isVariadic = method.isVariadic ?? false;
            // eslint-disable-next-line @typescript-eslint/prefer-for-of
            for (let i = 0; i < method.params.length; i++) {
                const param = method.params[i];
                let paramType = override?.parameterTypes?.[i] ?? this.getPrimitiveType(param.type);
                if (!paramType && param.type.toLowerCase() === (thisType as any)?.name?.toLowerCase()) {
                    paramType = thisType;
                }
                paramType ??= this.primitiveTypeInstanceCache.get('dynamic');
                methodFuncType.addParameter(param.name, paramType, !param.isRequired);
            }
            return methodFuncType;
        };

        if (override) {
            return getMethodType();
        }

        return this.builtInMethodCache.getOrAdd(method, getMethodType);
    }

    private static getPrimitiveType(typeName: string): BscType {
        if (typeName.includes(' or ')) {
            if (!this.unionTypeFactory) {
                throw new Error(`Unable to build union types - no union type factory`);
            }
            // union types!
            const unionOfTypeNames = typeName.split(' or ');
            return this.unionTypeFactory(unionOfTypeNames.map(name => this.getPrimitiveType(name)));
        }
        const returnType = this.primitiveTypeInstanceCache.get(typeName.toLowerCase());
        if (!returnType) {
            if (!this.getLookupTable) {
                throw new Error(`Unable to find type instance '${typeName}'`);
            }
            //the types built here are cached across every program (see `builtInMethodCache`), so the provider must look up the current
            //program's table each time instead of holding onto this one's (which would also keep this whole program in memory)
            return this.getLookupTable()?.getSymbolType(typeName, { flags: SymbolTypeFlag.typetime, fullName: typeName, tableProvider: currentLookupTable });
        }

        return returnType;
    }

    static getMatchingRokuComponentName(theType: BscType) {
        if (isStringType(theType)) {
            return 'roString';
        } else if (isIntegerType(theType)) {
            return 'roInt';
        } else if (isBooleanType(theType)) {
            return 'roBoolean';
        } else if (isFloatType(theType)) {
            return 'roFloat';
        } else if (isDoubleType(theType)) {
            return 'roDouble';
        } else if (isLongIntegerType(theType)) {
            return 'roLongInteger';
        } else if (isInvalidType(theType)) {
            return 'roInvalid';
        } else if (isCallableType(theType)) {
            return 'roFunction';
        } else if (isAssociativeArrayType(theType)) {
            return 'roAssociativeArray';
        } else if (isArrayType(theType)) {
            return 'roArray';
        } else if (isEnumMemberType(theType)) {
            return this.getMatchingRokuComponentName(theType.underlyingType);
        } else if (isInterfaceType(theType)) {
            return theType.name;
        } else if (isComponentType(theType)) {
            return 'roSGNode';
        }
    }

    static isBrightScriptComponent(theType: BscType) {
        const componentName = this.getMatchingRokuComponentName(theType);
        if (!componentName) {
            // No component matches the given type
            return;
        }
        const lowerComponentName = componentName.toLowerCase();
        return !!components[lowerComponentName];
    }

    //the return type is a union of the three data types. Just pick the first item from each collection, as every item in the collection should have the same shape
    static getMatchingRokuComponent(theType: BscType): typeof components['roappinfo'] & typeof interfaces['ifappinfo'] & typeof events['rourlevent'] {
        const componentName = this.getMatchingRokuComponentName(theType);
        if (!componentName) {
            // No component matches the given type
            return;
        }
        const lowerComponentName = componentName.toLowerCase();
        return components[lowerComponentName] ?? interfaces[lowerComponentName] ?? events[lowerComponentName];
    }

    static addBuiltInFieldsToNodeType(thisType: ComponentType) {
        const nodeName = thisType.name;
        const memberTable = thisType.memberTable;
        if (!memberTable) {
            // no memberTable to add to
            return;
        }
        const builtInNode = nodes[nodeName.toLowerCase()] as SGNodeData;
        if (!builtInNode) {
            return;
        }
        if (!this.typedFunctionFactory) {
            throw new Error(`Unable to build typed functions - no typed function factory`);
        }
        const lookupTable = this.getLookupTable();
        for (const field of builtInNode.fields) {
            memberTable.addSymbol(field.name, { ...builtInSymbolData, description: field.description }, util.getNodeFieldType(field.type, lookupTable), SymbolTypeFlag.runtime);
        }
        for (const method of builtInNode.methods ?? []) {
            const methodFuncType = this.buildMethodFromDocData(method, null, thisType);
            let flags = SymbolTypeFlag.runtime;
            //set the deprecated flag if applicable
            if (method.isDeprecated) {
                flags |= SymbolTypeFlag.deprecated; // eslint-disable-line no-bitwise
            }
            memberTable.addSymbol(method.name, { ...builtInSymbolData, description: method.description }, methodFuncType, flags);
        }
    }

}
