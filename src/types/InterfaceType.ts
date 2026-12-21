import type { IndexSignature, TypeCompatibilityData } from '../interfaces';
import { SymbolTypeFlag } from '../SymbolTypeFlag';
import { SymbolTable } from '../SymbolTable';
import { isArrayTypeLike, isAssociativeArrayTypeLike, isCallFuncableTypeLike, isDynamicType, isFunctionValueType, isInterfaceType, isInvalidType, isObjectType, isReferenceType, isTypeStatementType } from '../astUtils/reflection';
import type { BscType } from './BscType';
import { BscTypeKind } from './BscTypeKind';
import { checkIndexSignatureCompatibility, isUnionTypeCompatible, maxAliasChainLength } from './helpers';
import type { ReferenceType } from './ReferenceType';
import { CallFuncableType } from './CallFuncableType';
import { BuiltInInterfaceAdder } from './BuiltInInterfaceAdder';

/**
 * The built-in objects that can be stored in a SceneGraph field, and the field type they're stored as
 */
const builtInSceneGraphTypes: Record<string, string> = {
    roassociativearray: 'assocarray',
    roarray: 'array',
    rostring: 'string',
    roint: 'integer',
    rolonginteger: 'longinteger',
    rofloat: 'float',
    roboolean: 'boolean'
};

export class InterfaceType extends CallFuncableType {
    public constructor(
        public name: string,
        public readonly superInterface?: InterfaceType | ReferenceType
    ) {
        super(name, superInterface);
    }

    public readonly kind = BscTypeKind.InterfaceType;

    private hasStartedAddingBuiltInInterfaces = false;

    addBuiltInInterfaces() {
        if (!this.hasAddedBuiltInInterfaces && !this.hasStartedAddingBuiltInInterfaces) {
            this.hasStartedAddingBuiltInInterfaces = true;
            try {
                this.superInterface?.addBuiltInInterfaces();
                BuiltInInterfaceAdder.addBuiltInInterfacesToType(this);
            } finally {
                this.hasStartedAddingBuiltInInterfaces = false;
            }
            //a parent that cannot be resolved yet might turn out to be a built-in interface, so try again on the next call
            if (!this.superInterface || this.superInterface.isResolvable()) {
                this.hasAddedBuiltInInterfaces = true;
            }
        }
    }

    /**
     * Is this an anonymous interface written inline in a type expression (like `{ name as string }`)?
     * Inline interfaces are assigned to a type with an index signature like object literal types: by their members.
     */
    public readonly isInline: boolean = false;

    /**
     * The index signature declared directly on this interface. Use `getIndexSignature()` to include inherited signatures
     */
    public indexSignature?: IndexSignature;

    /**
     * The signature implied by a parent written as the `dynamic` keyword (`interface Child extends dynamic`).
     * Set from the parent type expression, so unresolved parents (which also behave like `dynamic`) never get one
     */
    public dynamicParentIndexSignature?: IndexSignature;

    private isGettingIndexSignature = false;

    /**
     * The inherited signature found by the last walk of the parent chain. Like a ReferenceType resolution, it stays valid
     * until a scope gets linked (new cache token) or any symbol table changes
     */
    private inheritedIndexSignatureCache: InheritedIndexSignatureCacheEntry;

    /**
     * The index signature declared on this interface, or else the nearest one inherited from a parent interface
     */
    public getIndexSignature(): IndexSignature | undefined {
        if (this.indexSignature || this.isGettingIndexSignature) {
            return this.indexSignature;
        }
        if (this.dynamicParentIndexSignature) {
            return this.dynamicParentIndexSignature;
        }
        const cacheToken = SymbolTable.cacheVerifier?.getToken();
        if (this.hasValidInheritedIndexSignatureCache(cacheToken)) {
            return this.inheritedIndexSignatureCache.indexSignature;
        }
        //guards against a cyclic `extends` chain walking back into this interface
        this.isGettingIndexSignature = true;
        try {
            const indexSignature = this.superInterface?.getIndexSignature();
            this.inheritedIndexSignatureCache = cacheToken && this.isParentIndexSignatureStable() ? {
                indexSignature: indexSignature,
                cacheToken: cacheToken,
                mutationCount: SymbolTable.mutationCount
            } : undefined;
            return indexSignature;
        } finally {
            this.isGettingIndexSignature = false;
        }
    }

    private hasValidInheritedIndexSignatureCache(cacheToken = SymbolTable.cacheVerifier?.getToken()) {
        return !!this.inheritedIndexSignatureCache &&
            this.inheritedIndexSignatureCache.cacheToken === cacheToken &&
            this.inheritedIndexSignatureCache.mutationCount === SymbolTable.mutationCount;
    }

    /**
     * Will the parent keep giving the same answer to `getIndexSignature()` until the cache is invalidated?
     * Only a resolved interface parent is trusted, and only when its own answer is declared, cached, or part of the walk underway
     */
    private isParentIndexSignatureStable() {
        if (!this.superInterface) {
            return true;
        }
        let parentType: BscType = isReferenceType(this.superInterface) ? this.superInterface.getTarget() : this.superInterface;
        for (let aliasHops = 0; isTypeStatementType(parentType) && aliasHops < maxAliasChainLength; aliasHops++) {
            parentType = isReferenceType(parentType.wrappedType) ? parentType.wrappedType.getTarget() : parentType.wrappedType;
        }
        if (!isInterfaceType(parentType)) {
            return false;
        }
        return !!parentType.indexSignature || !!parentType.dynamicParentIndexSignature || parentType.isGettingIndexSignature || parentType.hasValidInheritedIndexSignatureCache();
    }

    public isTypeCompatible(targetType: BscType, data?: TypeCompatibilityData) {
        if (isInvalidType(targetType) ||
            isDynamicType(targetType) ||
            isObjectType(targetType) ||
            isUnionTypeCompatible(this, targetType, data)) {
            return true;
        }
        if (isAssociativeArrayTypeLike(this) && isAssociativeArrayTypeLike(targetType)) {
            return true;
        }
        if (isArrayTypeLike(this) && isArrayTypeLike(targetType)) {
            return true;
        }
        if (isCallFuncableTypeLike(targetType)) {
            data ??= {};
            const incomingDepth = data.depth ?? 0;
            const isMembersCompatible = this.checkCompatibilityBasedOnMembers(targetType, SymbolTypeFlag.runtime, data) &&
                this.checkCompatibilityBasedOnMembers(targetType, SymbolTypeFlag.runtime, data, this.callFuncMemberTable, targetType.callFuncMemberTable);
            return checkIndexSignatureCompatibility(this, targetType, data, incomingDepth) && isMembersCompatible;
        }

        const ancestorTypes = this.getAncestorTypeList();
        data ??= {};
        const incomingDepth = data.depth ?? 0;
        if (ancestorTypes?.find(ancestorType => ancestorType.isEqual(targetType))) {
            //an ancestor has every declared member, but this type may have added a signature the ancestor lacks
            return checkIndexSignatureCompatibility(this, targetType, data, incomingDepth);
        }
        const isMembersCompatible = this.checkCompatibilityBasedOnMembers(targetType, SymbolTypeFlag.runtime, data);
        return checkIndexSignatureCompatibility(this, targetType, data, incomingDepth) && isMembersCompatible;
    }

    public toSceneGraphTypeString(): string | undefined {
        //built-in interfaces (i.e. `roDateTime`) are native objects, and most can't be stored in fields
        if (this.isBuiltIn) {
            return builtInSceneGraphTypes[this.name.toLowerCase()];
        }
        //functions declared on an interface can't pass through a node field (built-in ones, like on `roAssociativeArray`, are fine)
        //(members that only might be functions, like `dynamic` or `object`, are allowed)
        if (this.memberTable.getOwnSymbols(SymbolTypeFlag.runtime).some(symbol => isFunctionValueType(symbol.type))) {
            return undefined;
        }
        //same for an index signature whose values are functions (inherited signatures are checked by the parent below)
        if (this.indexSignature && isFunctionValueType(this.indexSignature.valueType)) {
            return undefined;
        }
        if (!this.superInterface) {
            //interfaces are associative arrays, unless they extend something else
            return 'assocarray';
        }
        if (this.isGettingSceneGraphTypeString) {
            //a cyclic `extends` chain (directly or through type aliases) has no field type
            return undefined;
        }
        this.isGettingSceneGraphTypeString = true;
        try {
            return this.superInterface.toSceneGraphTypeString();
        } finally {
            this.isGettingSceneGraphTypeString = false;
        }
    }

    private isGettingSceneGraphTypeString = false;

    /**
     *  Is this the exact same interface as the target?
     */
    isEqual(targetType: BscType, data?: TypeCompatibilityData): boolean {
        if (this === targetType) {
            return true;
        }
        return isInterfaceType(targetType) &&
            super.isEqual(targetType, data) &&
            this.isIndexSignatureEqual(targetType.getIndexSignature(), data);
    }

    private isComparingIndexSignature = false;

    private isIndexSignatureEqual(targetSignature: IndexSignature | undefined, data?: TypeCompatibilityData): boolean {
        const mySignature = this.getIndexSignature();
        if (!mySignature || !targetSignature) {
            return !mySignature && !targetSignature;
        }
        if (this.isComparingIndexSignature) {
            //a signature whose value type leads back to this interface: the comparison already underway decides the result
            return true;
        }
        this.isComparingIndexSignature = true;
        try {
            return mySignature.keyType.isEqual(targetSignature.keyType, data) &&
                mySignature.valueType.isEqual(targetSignature.valueType, data);
        } finally {
            this.isComparingIndexSignature = false;
        }
    }
}

interface InheritedIndexSignatureCacheEntry {
    indexSignature: IndexSignature | undefined;
    cacheToken: string;
    mutationCount: number;
}
