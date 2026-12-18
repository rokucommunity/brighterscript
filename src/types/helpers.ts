import type { GetTypeOptions, TypeCompatibilityData } from '../interfaces';
import { resetExtraSymbolData } from '../interfaces';
import { isClassType, isArrayTypeLike, isBooleanType, isDoubleType, isFloatType, isFunctionType, isIntegerType, isLongIntegerType, isStringType, isTypedFunctionType, isAnyReferenceType, isAssociativeArrayType, isArrayDefaultTypeReferenceType, isArrayType, isAssociativeArrayTypeLike, isComponentType, isCompoundType, isDynamicType, isEnumMemberType, isEnumType, isInheritableType, isInterfaceType, isIntersectionType, isObjectType, isReferenceType, isTypePropertyReferenceType, isTypeStatementType, isUnionType, isUnionTypeOf, isVoidType } from '../astUtils/reflection';
import type { BscType } from './BscType';
import type { UnionType } from './UnionType';
import type { BscSymbol } from '../SymbolTable';
import { SymbolTable } from '../SymbolTable';
import { SymbolTypeFlag } from '../SymbolTypeFlag';
import type { IntersectionType } from './IntersectionType';
import type { BscTypeKind } from './BscTypeKind';

export function findTypeIntersection(typesArr1: BscType[], typesArr2: BscType[]) {
    if (!typesArr1 || !typesArr2) {
        return undefined;
    }
    return typesArr1?.filter((currentType) => {
        if (!currentType) {
            return false;
        }
        const indexOfCurrentTypeInArr2 = typesArr2.findIndex((checkType) => {
            return currentType.isEqual(checkType);
        });
        return indexOfCurrentTypeInArr2 >= 0;
    });
}

export function findTypeUnion(...typesArr: BscType[][]) {
    return getUniqueTypesFromArray(([] as BscType[]).concat(...typesArr));
}

/**
 * Same as findTypeUnion, but does not allow short cutting by just checking names
 * Useful for checking types between callfuncs, as the parameter types may have the same name, but mean different things
 */
export function findTypeUnionDeepCheck(...typesArr: BscType[][]) {
    return getUniqueTypesFromArray(([] as BscType[]).concat(...typesArr), false);
}

export function getUniqueTypesFromArray(types: BscType[], allowNameEquality = true) {
    if (!types) {
        return undefined;
    }
    return types?.filter((currentType, currentIndex) => {
        if (!currentType) {
            return false;
        }
        while (isTypeStatementType(currentType)) {
            currentType = currentType.wrappedType;
        }
        if ((isTypePropertyReferenceType(currentType) || isArrayDefaultTypeReferenceType(currentType)) && !currentType.isResolvable()) {
            return true;
        }
        const latestIndex = types.findIndex((checkType) => {
            while (isTypeStatementType(checkType)) {
                checkType = checkType.wrappedType;
            }
            return currentType.isEqual(checkType, { allowNameEquality: allowNameEquality });
        });
        // the index that was found is the index we're checking --- there are no equal types after this
        return latestIndex === currentIndex;
    });
}

/**
 * Reduces a list of types based on equality or inheritance
 * If all types are the same - just that type is returned
 * If one of the types is Dynamic, then Dynamic.instance is returned
 * If any types inherit another type, the more general type is returned
 * @param types array of types
 * @returns an array of the most general types
 */
export function reduceTypesToMostGeneric(types: BscType[], allowNameEquality = true): BscType[] {
    if (!types || types?.length === 0) {
        return undefined;
    }

    if (types.length === 1) {
        // only one type
        return [types[0]];
    }

    types = types.map(t => {
        if (isReferenceType(t) && t.isResolvable()) {
            return (t as any).getTarget() ?? t;
        }
        return t;
    });

    // Get a list of unique types, based on the `isEqual()` method
    const uniqueTypes = getUniqueTypesFromArray(types, allowNameEquality).map(t => {
        // map to object with `shouldIgnore` flag
        return { type: t, shouldIgnore: false };
    });

    if (uniqueTypes.length === 1) {
        // only one type after filtering
        return [uniqueTypes[0].type];
    }
    const existingDynamicType = uniqueTypes.find(t => !isAnyReferenceType(t.type) && isDynamicType(t.type));
    if (existingDynamicType) {
        // If it includes dynamic, then the result is dynamic
        return [existingDynamicType.type];
    }
    const generalizedTypes = [];
    //check assignability:
    for (let i = 0; i < uniqueTypes.length; i++) {
        const currentType = uniqueTypes[i].type;
        if (i === uniqueTypes.length - 1) {
            if (!uniqueTypes[i].shouldIgnore) {
                //this type was not convertible to anything else... it is as general as possible
                generalizedTypes.push(currentType);
            }
            break;
        }
        for (let j = i + 1; j < uniqueTypes.length; j++) {
            if (uniqueTypes[j].shouldIgnore) {
                continue;
            }
            const checkType = uniqueTypes[j].type;

            if (currentType.isResolvable() && currentType.isEqual(uniqueTypes[j].type, { allowNameEquality: allowNameEquality })) {
                uniqueTypes[j].shouldIgnore = true;
            } else if (isInheritableType(currentType) && isInheritableType(checkType)) {
                if (currentType.isTypeDescendent(checkType)) {
                    //the type we're checking is less general than the current type... it can be ignored
                    uniqueTypes[j].shouldIgnore = true;
                }
                if (checkType.isTypeDescendent(currentType)) {
                    // the currentType is a descendent to some other type - it won't be in the final set
                    break;
                }
            }
            if (j === uniqueTypes.length - 1) {
                //this type was not convertible to anything else... it is as general as possible
                generalizedTypes.push(currentType);
            }
        }
    }
    return generalizedTypes;
}


/**
 * Reduces a list of types based on equality or inheritance
 * If all types are the same - just that type is returned
 * If one of the types is Dynamic, then Dynamic.instance is returned
 * If any types inherit another type, the more Specific type is returned, eg. the one with the most members
 * @param types array of types
 * @returns an array of the most specific types
 */
export function reduceTypesForIntersectionType(types: BscType[], allowNameEquality = true): BscType[] {
    if (!types || types?.length === 0) {
        return undefined;
    }

    if (types.length === 1) {
        // only one type
        return [types[0]];
    }

    types = types.map(t => {
        if (isReferenceType(t)) {
            if (t.isResolvable()) {
                return (t as any).getTarget() ?? t;

            }
            return undefined;
        }
        return t;
    }).filter(t => t);

    // Get a list of unique types, based on the `isEqual()` method
    const uniqueTypes = getUniqueTypesFromArray(types, allowNameEquality).map(t => {
        // map to object with `shouldIgnore` flag
        return { type: t, shouldIgnore: false };
    });

    if (uniqueTypes.length === 1) {
        // only one type after filtering
        return [uniqueTypes[0].type];
    }
    const existingDynamicType = uniqueTypes.find(t => !isAnyReferenceType(t.type) && isDynamicType(t.type));
    if (existingDynamicType) {
        // If it includes dynamic, then the result is dynamic
        return [existingDynamicType.type];
    }
    const specificTypes = [];
    //check assignability:
    for (let i = 0; i < uniqueTypes.length; i++) {
        const currentType = uniqueTypes[i].type;
        if (i === uniqueTypes.length - 1) {
            if (!uniqueTypes[i].shouldIgnore) {
                //this type was not convertible to anything else... it is as general as possible
                specificTypes.push(currentType);
            }
            break;
        }
        for (let j = i + 1; j < uniqueTypes.length; j++) {
            if (uniqueTypes[j].shouldIgnore) {
                continue;
            }
            const checkType = uniqueTypes[j].type;

            if (currentType.isResolvable() && currentType.isEqual(uniqueTypes[j].type, { allowNameEquality: allowNameEquality })) {
                uniqueTypes[j].shouldIgnore = true;
            } else if (isInheritableType(currentType) && isInheritableType(checkType)) {
                if (checkType.isTypeDescendent(currentType)) {
                    //the type we're checking is more general than the current type... it can be ignored
                    uniqueTypes[j].shouldIgnore = true;
                }
                if (currentType.isTypeDescendent(checkType)) {
                    // the currentType is an ancestor to some other type - it won't be in the final set
                    break;
                }
            }
            if (j === uniqueTypes.length - 1) {
                //this type was not convertible to anything else... it is as general as possible
                specificTypes.push(currentType);
            }
        }
    }
    return specificTypes;
}


/**
 * Gets a Unique type from a list of types
 * @param types array of types
 * @returns either the singular most general type, if there is one, otherwise a UnionType of the most general types
 */
export function getUniqueType(types: BscType[], unionTypeFactory: (types: BscType[]) => BscType, allowNameEquality = true): BscType {
    if (!types || types.length === 0) {
        return undefined;
    }
    const dynType = types.find((x) => !isAnyReferenceType(x) && (isDynamicType(x) || isVoidType(x)));
    if (dynType) {
        return dynType;
    }
    types = types?.map(type => {
        if (!isAnyReferenceType(type) && isUnionType(type)) {
            return type.types;
        }
        return type;
    }).flat();
    const generalizedTypes = reduceTypesToMostGeneric(types, allowNameEquality);
    if (!generalizedTypes || generalizedTypes.length === 0) {
        return undefined;
    }
    if (generalizedTypes?.length === 1) {
        // only one type
        return generalizedTypes[0];
    }
    return unionTypeFactory(generalizedTypes);
}


export function isUnionTypeCompatible(thisType: BscType, maybeUnionType: BscType, data?: TypeCompatibilityData): boolean {
    if (isUnionType(maybeUnionType)) {
        for (const innerType of maybeUnionType.types) {
            if (!thisType.isTypeCompatible(innerType, data)) {
                return false;
            }
        }
        return true;
    }
    return false;
}


export function isEnumTypeCompatible(thisType: BscType, maybeEnumType: BscType, data?: TypeCompatibilityData): boolean {
    if (isEnumMemberType(maybeEnumType) || isEnumType(maybeEnumType)) {
        return thisType.isTypeCompatible(maybeEnumType.underlyingType, data);
    }
    return false;
}

export function isNativeInterfaceCompatible(thisType: BscType, otherType: BscType, allowedType: string, data?: TypeCompatibilityData): boolean {
    if (isInterfaceType(otherType)) {
        // TODO: it is not great to do type checking based on interface name
        const lowerOtherName = otherType.name.toLowerCase();
        return allowedType === lowerOtherName;
    }
    return false;
}

export function isNativeInterfaceCompatibleNumber(thisType: BscType, otherType: BscType, data?: TypeCompatibilityData): boolean {
    if (isInterfaceType(otherType)) {
        // TODO: it is not great to do type checking based on interface name
        const lowerOtherName = otherType.name.toLowerCase();
        return lowerOtherName === 'roint' ||
            lowerOtherName === 'rofloat' ||
            lowerOtherName === 'rodouble' ||
            lowerOtherName === 'rolonginteger';
    }
    return false;
}

export function getAllTypesFromCompoundType(complex: UnionType | IntersectionType): BscType[] {
    const results = [];

    for (const type of complex.types) {
        if (isCompoundType(type)) {
            results.push(...getAllTypesFromCompoundType(type));
        } else {
            results.push(type);
        }
    }
    return results;
}

export function addAssociatedTypesTableAsSiblingToMemberTable(type: BscType, associatedTypesTable: SymbolTable, bitFlags: SymbolTypeFlag, visited = new Set<BscType>()) {
    if (!type || visited.has(type)) {
        return;
    }
    visited.add(type);
    if (isReferenceType(type)) {
        if (!type.isResolvable()) {
            // This param or return type is a reference - make sure the associated types are included
            type.tableProvider().addSibling(associatedTypesTable);

            // add this as a sister table to member tables too!
            const memberTable: SymbolTable = type.getMemberTable();
            if (memberTable.getAllSymbols) {
                for (const memberSymbol of memberTable.getAllSymbols(bitFlags)) {
                    addAssociatedTypesTableAsSiblingToMemberTable(memberSymbol?.type, associatedTypesTable, bitFlags, visited);
                }
            }
        }
    } else if (isCompoundType(type)) {
        // references can be nested in unions/intersections, eg. `MyItem or MyKind`
        for (const innerType of type.types) {
            addAssociatedTypesTableAsSiblingToMemberTable(innerType, associatedTypesTable, bitFlags, visited);
        }
    } else if (isArrayType(type)) {
        // references can be nested in arrays, eg. `MyItem[]`
        addAssociatedTypesTableAsSiblingToMemberTable(type.defaultType, associatedTypesTable, bitFlags, visited);
    }
}
/**
 * A map of all types created in the program during its lifetime. This applies across all programs, validate runs, etc. Mostly useful for a single run to track types created.
 */
export const TypesCreated: Record<string, number> = {};

/**
 * How deep a member by member compatibility check goes before treating the types as a circular reference
 */
export const maxCompatibilityCheckDepth = 16;

/**
 * Backstop for walks up a chain of parent types or parent symbol tables. The walks also track what they have seen,
 * so this only matters if a chain keeps producing new objects while it loops
 */
export const maxParentChainLength = 1000;

/**
 * Backstop for following a chain of type aliases (`type A = B`, `type B = C`, ...) to the type at the end
 */
export const maxAliasChainLength = 32;

export function joinTypesString(types: BscType[], separator: string, thisTypeKind: BscTypeKind): string {
    return [...new Set(types.map(t => {
        const typeString = t.toString();
        if ((isUnionType(t) || isIntersectionType(t)) && t.kind !== thisTypeKind) {
            return `(${typeString})`;
        }
        return t.toString();
    }))].join(` ${separator} `);
}


export function isTypeWithPotentialDefaultDynamicMember(options: GetTypeOptions): (BscType) => boolean {
    return (type: BscType) => {
        return (isInheritableType(type) && options.changeUnknownNodeMemberToDynamic) ||
            !!type.getIndexSignature?.() ||
            isAssociativeArrayTypeLike(type) ||
            isComponentType(type) ||
            isObjectType(type) ||
            isUnionTypeOf(type, isTypeWithPotentialDefaultDynamicMember(options));
    };
}

/**
 * Gets the type of a member that is not declared on `type`, from its index signature.
 * Only applies to runtime lookups, so type names (like `Ns.Iface`) never resolve through a signature.
 * When a signature is used, `options.data` is filled in to describe it.
 */
export function getIndexSignatureMemberType(type: BscType, options: GetTypeOptions): BscType | undefined {
    // eslint-disable-next-line no-bitwise
    if (!(options?.flags & SymbolTypeFlag.runtime) || options.ignoreDefaultDynamicMembers) {
        return undefined;
    }
    const indexSignature = type.getIndexSignature?.();
    if (!indexSignature) {
        return undefined;
    }
    if (options.data) {
        resetExtraSymbolData(options.data, options.flags);
        options.data.definingNode = indexSignature.definingNode;
        options.data.isFromIndexSignature = true;
    }
    return indexSignature.valueType;
}

/**
 * Results of `isMemberTypeCompatible()` by expected type, source type and depth.
 * Comparing two deeply nested types reaches the same pair of member types through many paths (i.e. through a union member and
 * an array member at every level), so without this the work doubles with every level of nesting.
 * The result also depends on the depth, since checks give up at `maxCompatibilityCheckDepth`, so the depth is part of the key.
 * Like other type caches, the results are dropped when a scope gets linked (new cache token) or any symbol table changes
 */
let memberCompatibilityCache: {
    cacheToken: string;
    mutationCount: number;
    results: WeakMap<BscType, WeakMap<BscType, Map<number, boolean>>>;
};

function getMemberCompatibilityResults() {
    const cacheToken = SymbolTable.cacheVerifier?.getToken();
    if (!cacheToken) {
        return undefined;
    }
    if (memberCompatibilityCache?.cacheToken !== cacheToken || memberCompatibilityCache.mutationCount !== SymbolTable.mutationCount) {
        memberCompatibilityCache = {
            cacheToken: cacheToken,
            mutationCount: SymbolTable.mutationCount,
            results: new WeakMap()
        };
    }
    return memberCompatibilityCache.results;
}

/**
 * Can a member declared as `expectedMemberType` hold a value of `sourceMemberType`?
 * Same-named inheritable types and arrays with the same (or unresolved) default type are accepted without a deep check,
 * which keeps self-referencing types from recursing
 */
export function isMemberTypeCompatible(expectedMemberType: BscType, sourceMemberType: BscType, depth: number): boolean {
    const results = expectedMemberType && sourceMemberType ? getMemberCompatibilityResults() : undefined;
    let resultsByDepth = results?.get(expectedMemberType)?.get(sourceMemberType);
    const cachedResult = resultsByDepth?.get(depth);
    if (cachedResult !== undefined) {
        return cachedResult;
    }
    const result = computeIsMemberTypeCompatible(expectedMemberType, sourceMemberType, depth);
    if (results) {
        let resultsBySource = results.get(expectedMemberType);
        if (!resultsBySource) {
            resultsBySource = new WeakMap();
            results.set(expectedMemberType, resultsBySource);
        }
        resultsByDepth = resultsBySource.get(sourceMemberType);
        if (!resultsByDepth) {
            resultsByDepth = new Map();
            resultsBySource.set(sourceMemberType, resultsByDepth);
        }
        resultsByDepth.set(depth, result);
    }
    return result;
}

function computeIsMemberTypeCompatible(expectedMemberType: BscType, sourceMemberType: BscType, depth: number): boolean {
    const typesAreInheritableWithSameName = isInheritableType(expectedMemberType) && isInheritableType(sourceMemberType) &&
        expectedMemberType.name.toLowerCase() === sourceMemberType.name.toLowerCase();

    let typesAreArraysWithSameDefaultOrUnknownDefault = false;
    if (isArrayType(expectedMemberType) && isArrayType(sourceMemberType)) {
        if (expectedMemberType.defaultType.isResolvable() && sourceMemberType.defaultType.isResolvable()) {
            typesAreArraysWithSameDefaultOrUnknownDefault = expectedMemberType.defaultType.isEqual(sourceMemberType.defaultType);
        } else {
            typesAreArraysWithSameDefaultOrUnknownDefault = true;
        }
    }
    return typesAreInheritableWithSameName || typesAreArraysWithSameDefaultOrUnknownDefault || expectedMemberType?.isTypeCompatible(sourceMemberType, { depth: depth });
}

/**
 * Checks the index signature part of assigning `sourceType` to `expectedType`:
 * - a source with a signature (declared or inherited) only needs its value type to fit the expected value type, its members are not checked again
 * - an AA value, an inline interface type or a node must have every member that `expectedType` does not declare fit the value type of the expected signature (built-in node members are ignored)
 * - a named interface or a class without a signature is rejected (as in TypeScript), unless the expected value type is `dynamic`
 * Primitives, functions and arrays can never have the members of a type with a signature and are rejected.
 * Union and intersection sources are checked part by part.
 * Nothing is checked when the expected type has an unresolved ancestor.
 * Mismatches are recorded in `data.fieldMismatches`, `data.indexSignatureMismatch` and `data.typesMissingIndexSignature`.
 * An intersection part without a signature is not rejected when another part supplies one.
 * @param expectedType the type being assigned to
 * @param sourceType the type of the value being assigned
 * @param data receives the mismatches found
 * @param depth the nesting depth of the compatibility check this belongs to (`data.depth` is reset by the member checks)
 * @returns true if no signature related incompatibility was found
 */
export function checkIndexSignatureCompatibility(expectedType: BscType, sourceType: BscType, data: TypeCompatibilityData, depth = data.depth ?? 0, isSignatureSuppliedByOtherPart = false): boolean {
    while (isTypeStatementType(sourceType)) {
        sourceType = sourceType.wrappedType;
    }
    const expectedSignature = expectedType.getIndexSignature?.();
    if (!expectedSignature || !sourceType || (isReferenceType(sourceType) && !sourceType.isResolvable())) {
        return true;
    }
    if (isInheritableType(expectedType) && expectedType.isAncestorUnresolvedReferenceType()) {
        //an unresolved ancestor may declare the members the signature would otherwise apply to, so lookups do not use the signature either
        return true;
    }
    if (depth > maxCompatibilityCheckDepth - 2) {
        // a circular reference. checkCompatibilityBasedOnMembers gives up past the max depth (and would report a failure), and a nested check uses two levels
        return true;
    }
    data.fieldMismatches ||= [];
    let isCompatible = true;

    if (isUnionType(sourceType) || isIntersectionType(sourceType)) {
        //a union value is one of its types, an intersection value has the members of all of them: either way each must fit
        const isSignatureSupplied = isSignatureSuppliedByOtherPart || (isIntersectionType(sourceType) && sourceType.types.some(innerType => !!innerType.getIndexSignature?.()));
        for (const innerType of sourceType.types) {
            isCompatible = checkIndexSignatureCompatibility(expectedType, innerType, data, depth, isSignatureSupplied) && isCompatible;
        }
        return isCompatible;
    }

    if (isNeverAssociativeArrayLike(sourceType)) {
        //reported through the normal assignment/argument mismatch, which has nothing to list
        return false;
    }

    const addMismatch = (name: string, actualType: BscType) => {
        const isAlreadyReported = data.fieldMismatches.some(mismatch => mismatch.name === name &&
            mismatch.expectedType === expectedSignature.valueType &&
            mismatch.actualType === actualType);
        if (!isAlreadyReported) {
            data.fieldMismatches.push({ name: name, expectedType: expectedSignature.valueType, actualType: actualType });
        }
        isCompatible = false;
    };

    const sourceSignature = sourceType.getIndexSignature?.();
    if (sourceSignature) {
        if (!isMemberTypeCompatible(expectedSignature.valueType, sourceSignature.valueType, depth + 1)) {
            data.indexSignatureMismatch = { expectedType: expectedSignature.valueType, actualType: sourceSignature.valueType };
            isCompatible = false;
        }
        return isCompatible;
    }

    //a bare roAssociativeArray has no known members to reject
    const isNamedInterfaceOrClass = isClassType(sourceType) || (isInterfaceType(sourceType) && !sourceType.isInline && !isAssociativeArrayTypeLike(sourceType));
    if (isNamedInterfaceOrClass && !isDynamicType(expectedSignature.valueType) && !isSignatureSuppliedByOtherPart) {
        const hasUnresolvedAncestor = isInheritableType(sourceType) && sourceType.isAncestorUnresolvedReferenceType();
        if (hasUnresolvedAncestor) {
            //reported as a missing type already
            return true;
        }
        data.typesMissingIndexSignature ||= [];
        if (!data.typesMissingIndexSignature.includes(sourceType)) {
            data.typesMissingIndexSignature.push(sourceType);
        }
        return false;
    }
    if (isNamedInterfaceOrClass) {
        return isCompatible;
    }

    let extraMemberSymbols: BscSymbol[] = [];
    if (isAssociativeArrayType(sourceType)) {
        extraMemberSymbols = sourceType.getMemberTable().getOwnSymbols(SymbolTypeFlag.runtime);
    } else if (isInterfaceType(sourceType) || isComponentType(sourceType)) {
        extraMemberSymbols = sourceType.getMemberTable().getAllSymbols(SymbolTypeFlag.runtime).filter(symbol => !symbol.data?.isBuiltIn);
    }
    const expectedMemberTable = expectedType.getMemberTable();
    for (const sourceSymbol of extraMemberSymbols) {
        if (expectedMemberTable.getSymbolTypes(sourceSymbol.name, { flags: SymbolTypeFlag.runtime })?.length > 0) {
            continue;
        }
        if (!isMemberTypeCompatible(expectedSignature.valueType, sourceSymbol.type, depth + 1)) {
            addMismatch(sourceSymbol.name, sourceSymbol.type);
        }
    }
    return isCompatible;
}

/**
 * Is this a value that can never be treated as an associative array (strings, numbers, booleans, functions, arrays, and enums of those)?
 * `invalid` is not included, to match how interface compatibility already accepts it
 */
function isNeverAssociativeArrayLike(type: BscType): boolean {
    if (isEnumType(type) || isEnumMemberType(type)) {
        return isNeverAssociativeArrayLike(type.underlyingType);
    }
    return isStringType(type) ||
        isIntegerType(type) ||
        isLongIntegerType(type) ||
        isFloatType(type) ||
        isDoubleType(type) ||
        isBooleanType(type) ||
        isFunctionType(type) ||
        isTypedFunctionType(type) ||
        isArrayTypeLike(type);
}
