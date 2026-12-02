import type { IndexSignature, TypeCompatibilityData } from '../interfaces';
import { SymbolTypeFlag } from '../SymbolTypeFlag';
import { isArrayTypeLike, isAssociativeArrayTypeLike, isCallFuncableTypeLike, isDynamicType, isInterfaceType, isInvalidType, isObjectType } from '../astUtils/reflection';
import type { BscType } from './BscType';
import { BscTypeKind } from './BscTypeKind';
import { checkIndexSignatureCompatibility, isUnionTypeCompatible } from './helpers';
import type { ReferenceType } from './ReferenceType';
import { CallFuncableType } from './CallFuncableType';

export class InterfaceType extends CallFuncableType {
    public constructor(
        public name: string,
        public readonly superInterface?: InterfaceType | ReferenceType
    ) {
        super(name, superInterface);
    }

    public readonly kind = BscTypeKind.InterfaceType;

    /**
     * The index signature declared directly on this interface. Use `getIndexSignature()` to include inherited signatures
     */
    public indexSignature?: IndexSignature;

    private isGettingIndexSignature = false;

    /**
     * The index signature declared on this interface, or else the nearest one inherited from a parent interface
     */
    public getIndexSignature(): IndexSignature | undefined {
        if (this.indexSignature || this.isGettingIndexSignature) {
            return this.indexSignature;
        }
        //guards against a cyclic `extends` chain walking back into this interface
        this.isGettingIndexSignature = true;
        try {
            return this.superInterface?.getIndexSignature();
        } finally {
            this.isGettingIndexSignature = false;
        }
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
