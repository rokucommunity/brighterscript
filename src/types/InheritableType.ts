import type { GetTypeOptions, TypeCompatibilityData } from '../interfaces';
import { isComponentType, isInheritableType, isReferenceType, isTypeStatementType } from '../astUtils/reflection';
import { SymbolTypeFlag } from '../SymbolTypeFlag';
import { BscType } from './BscType';
import type { ReferenceType } from './ReferenceType';
import { DynamicType } from './DynamicType';
import { getIndexSignatureMemberType, maxAliasChainLength, maxParentChainLength } from './helpers';

export abstract class InheritableType extends BscType {

    constructor(public name: string, public readonly parentType?: InheritableType | ReferenceType) {
        super(name);
        if (parentType) {
            this.memberTable.pushParentProvider(() => this.parentType.memberTable);
        }
    }

    getMemberType(memberName: string, options: GetTypeOptions) {
        const hasRoAssociativeArrayAsAncestor = this.name.toLowerCase() === 'roassociativearray' || this.getAncestorTypeList()?.find(ancestorType => ancestorType.name.toLowerCase() === 'roassociativearray');

        const isComponentWithUnknownDynamicMember = isComponentType(this) && options.changeUnknownNodeMemberToDynamic;

        if (hasRoAssociativeArrayAsAncestor || isComponentWithUnknownDynamicMember) {
            const foundMember = super.getMemberType(memberName, options);
            if (foundMember) {
                return foundMember;
            }
            if (!options?.ignoreDefaultDynamicMembers) {
                return getIndexSignatureMemberType(this, options) ?? DynamicType.instance;
            }
            return undefined;
        }

        if (this.shouldUseIndexSignatureFor(memberName, options)) {
            return getIndexSignatureMemberType(this, options);
        }

        const resultType = super.getMemberType(memberName, { ...options, fullName: memberName, tableProvider: () => this.memberTable });
        return resultType;
    }

    /**
     * Is this a runtime lookup of a name that is not declared on this type or its ancestors, on a type that has an index signature?
     * An unresolved ancestor may still declare the name, so those lookups keep the unresolved reference.
     */
    private shouldUseIndexSignatureFor(memberName: string, options: GetTypeOptions) {
        // eslint-disable-next-line no-bitwise
        return !!(options?.flags & SymbolTypeFlag.runtime) &&
            !options.ignoreDefaultDynamicMembers &&
            !!this.getIndexSignature() &&
            !this.getMemberTable().getSymbol(memberName, options.flags) &&
            !this.isAncestorUnresolvedReferenceType();
    }

    public toString() {
        return this.name;
    }

    public toTypeString(): string {
        return 'dynamic';
    }

    protected getAncestorTypeList(): InheritableType[] {
        const ancestors = [];
        let currentParentType: BscType = this.parentType;
        for (let ancestorHops = 0; currentParentType && ancestorHops < maxParentChainLength; ancestorHops++) {
            //an alias parent stands for the type it wraps. A cycle of aliases ends the walk
            let aliasHops = 0;
            while (isTypeStatementType(currentParentType) && aliasHops++ < maxAliasChainLength) {
                currentParentType = currentParentType.wrappedType;
            }
            if (isInheritableType(currentParentType) && currentParentType !== this && !ancestors.includes(currentParentType)) {
                ancestors.push(currentParentType);
                currentParentType = currentParentType.parentType;
            } else {
                break;
            }
        }
        return ancestors;
    }

    /**
     *  Checks if other type is an ancestor of this
     */
    isTypeAncestor(otherType: BscType) {
        if (!isInheritableType(otherType)) {
            return false;
        }
        // Check if targetType is an ancestor of this
        const ancestors = this.getAncestorTypeList();
        if (ancestors?.find(ancestorType => ancestorType.isEqual(otherType))) {
            return true;
        }
        return false;
    }

    /**
     *  Checks if other type is an descendent of this
     */
    isTypeDescendent(otherType: BscType) {
        if (!isInheritableType(otherType)) {
            return false;
        }
        return otherType.isTypeAncestor(this);
    }

    /**
     * Gets a string representation of the Interface that looks like javascript
     * Useful for debugging
     */
    private toJSString() {
        // eslint-disable-next-line no-bitwise
        const flags = 3 as SymbolTypeFlag; //SymbolTypeFlags.runtime | SymbolTypeFlags.typetime;
        let result = '{';
        const memberSymbols = (this.memberTable?.getAllSymbols(flags) || []).sort((a, b) => a.name.localeCompare(b.name));
        for (const symbol of memberSymbols) {
            let symbolTypeString = symbol.type.toString();
            if (isInheritableType(symbol.type)) {
                symbolTypeString = symbol.type.toJSString();
            }
            result += ' ' + symbol.name + ': ' + symbolTypeString + ';';
        }
        if (memberSymbols.length > 0) {
            result += ' ';
        }
        return result + '}';
    }

    isEqual(targetType: BscType, data: TypeCompatibilityData = {}): boolean {
        if (this === targetType) {
            return true;
        }
        if (isReferenceType(targetType)) {
            const lowerTargetName = (targetType.memberKey ?? targetType.fullName).toLowerCase();
            const myLowerName = this.name.toLowerCase();

            if (myLowerName === lowerTargetName) {
                return true;
            }
            //check non-namespaced version
            if (myLowerName.split('.').pop() === lowerTargetName) {
                return true;
            }
        }
        if (!isInheritableType(targetType)) {
            return false;
        }
        if (!targetType) {
            return false;
        }
        if (this === targetType) {
            return true;
        }
        if (data?.allowNameEquality) {
            const thisKind = (this as any).kind;
            if (thisKind && thisKind === (targetType as any).kind) {
                if (this.toString().toLowerCase() === targetType.toString().toLowerCase()) {
                    return true;
                }
            }
        }

        if (this.isAncestorUnresolvedReferenceType() || targetType.isAncestorUnresolvedReferenceType()) {
            return this.name.toLowerCase() === targetType.name?.toLowerCase() &&
                this.isParentTypeEqual(targetType, data);
        }
        return this.name.toLowerCase() === targetType.name?.toLowerCase() &&
            this.isParentTypeEqual(targetType, data) &&
            this.checkCompatibilityBasedOnMembers(targetType, SymbolTypeFlag.runtime, data) &&
            targetType.checkCompatibilityBasedOnMembers(this, SymbolTypeFlag.runtime, data);
    }

    protected isParentTypeEqual(targetType: BscType, data?: TypeCompatibilityData): boolean {
        if (isInheritableType(targetType)) {
            const targetParent = targetType.parentType;
            if (this.parentType && !targetParent) {
                return false;
            } else if (!this.parentType && !targetParent) {
                return true;
            } else if (!this.parentType && targetParent) {
                return false;
            }
            if (isReferenceType(targetParent) || isReferenceType(this.parentType)) {
                let thisParentName = isReferenceType(this.parentType) ? this.parentType.memberKey ?? this.parentType.fullName : this.parentType.name;
                let targetParentName = isReferenceType(targetParent) ? targetParent.memberKey ?? targetParent.fullName : targetParent.name;
                return thisParentName.toLowerCase() === targetParentName.toLowerCase();
            }
            return this.parentType.isEqual(targetParent, data);
        }
        return false;
    }

    /**
     * Does this type, or any ancestor (looking through type aliases), refer to a type that cannot be resolved?
     */
    public isAncestorUnresolvedReferenceType() {
        if (!this.parentType) {
            return false;
        }
        const seenTypes = new Set<unknown>();
        let currentType = this as BscType;
        for (let hops = 0; currentType && hops < maxParentChainLength && !seenTypes.has(currentType); hops++) {
            seenTypes.add(currentType);
            if (isReferenceType(currentType) && !currentType.isResolvable()) {
                return true;
            }
            currentType = (currentType as InheritableType).parentType;
            for (let aliasHops = 0; isTypeStatementType(currentType) && aliasHops < maxAliasChainLength; aliasHops++) {
                currentType = currentType.wrappedType;
            }
        }
        return false;
    }
}
