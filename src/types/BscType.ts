import type { BscSymbol, GetSymbolTypeOptions, SymbolTableProvider } from '../SymbolTable';
import { SymbolTable } from '../SymbolTable';
import { SymbolTypeFlag } from '../SymbolTypeFlag';
import { BuiltInInterfaceAdder } from './BuiltInInterfaceAdder';
import type { ExtraSymbolData, TypeCompatibilityData } from '../interfaces';
import { isArrayType, isInheritableType, isInterfaceType, isReferenceType } from '../astUtils/reflection';
import { TypesCreated } from './helpers';
import type { BscTypeKind } from './BscTypeKind';

export abstract class BscType {

    /**
     * Lazy -- most types (ReferenceType, UnionType, TypedFunctionType, etc) never have their member table accessed,
     * so only allocate it on first use
     */
    public get memberTable(): SymbolTable {
        if (!this._memberTable) {
            this._memberTable = new SymbolTable(this.__identifier);
        }
        return this._memberTable;
    }
    private _memberTable: SymbolTable;

    /**
     * Computed on demand (it's only used for debugging and SymbolTable names) rather than storing a new string on every type
     */
    protected get __identifier(): string {
        return `${this.constructor.name}${this.__identifierName ? ': ' + this.__identifierName : ''}`;
    }
    private readonly __identifierName: string;

    protected hasAddedBuiltInInterfaces = false;
    public isBuiltIn = false;

    public readonly kind: BscTypeKind = null;

    constructor(name = '') {
        this.__identifierName = name;
        if (TypesCreated[this.constructor.name] === undefined) {
            TypesCreated[this.constructor.name] = 0;
        }
        TypesCreated[this.constructor.name]++;
    }

    pushMemberProvider(provider: SymbolTableProvider) {
        this.memberTable.pushParentProvider(provider);
    }

    popMemberProvider() {
        this.memberTable.popParentProvider();
    }

    getBuiltInMemberTable(): SymbolTable {
        return this.memberTable;
    }

    addMember(name: string, data: ExtraSymbolData, type: BscType, flags: SymbolTypeFlag) {
        this.memberTable.addSymbol(name, data, type, flags);
    }

    getMemberType(name: string, options: GetSymbolTypeOptions) {
        this.addBuiltInInterfaces();
        return this.memberTable.getSymbolType(name, options);
    }

    getMemberTable() {
        this.addBuiltInInterfaces();
        return this.memberTable;
    }

    addCallFuncMember(name: string, data: ExtraSymbolData, type: BscType, flags: SymbolTypeFlag) {
        throw new Error('Method not implemented.');
    }

    getCallFuncTable(): SymbolTable {
        throw new Error('Method not implemented.');
    }

    getCallFuncType(name: string, options: GetSymbolTypeOptions): BscType {
        return undefined;
    }

    isResolvable(): boolean {
        return true;
    }

    /**
     * Check if this type can be assigned to the target type
     * @param targetType the type that we're trying to assign this type to
     * @deprecated
     */
    isAssignableTo(targetType: BscType): boolean {
        return targetType.isTypeCompatible(this);
    }

    /**
     * Check if a different type can be assigned to this type - eg. does the other type convert into this type?
     * @param _otherType the type to check if it can be used as this type, or can automatically be converted into this type
     */
    isTypeCompatible(_otherType: BscType, data?: TypeCompatibilityData): boolean {
        throw new Error('Method not implemented.');
    }
    toString(): string {
        throw new Error('Method not implemented.');
    }
    toTypeString(): string {
        throw new Error('Method not implemented.');
    }

    isEqual(targetType: BscType, data: TypeCompatibilityData = {}): boolean {
        throw new Error('Method not implemented.');
    }

    checkCompatibilityBasedOnMembers(targetType: BscType, flags: SymbolTypeFlag, data: TypeCompatibilityData = {}, memberTable?: SymbolTable, targetMemberTable?: SymbolTable) {
        if (!targetType) {
            return false;
        }
        let isSuperSet = true;
        data.missingFields ||= [];
        data.fieldMismatches ||= [];
        data.depth = data.depth ? data.depth + 1 : 1;
        //data.chain ||= [];
        this.addBuiltInInterfaces();
        targetType.addBuiltInInterfaces();

        if (this === targetType) {
            return true;
        }

        if (isReferenceType(targetType) && !targetType.isResolvable()) {
            data.unresolveableTarget = targetType.fullName;
            // we can't resolve the other type. Assume it does not fail on member checks
            return true;
        }

        if (data.depth > 16) {
            // some sort of circular reference
            return false;
        }
        const mySymbols = (memberTable ?? this.getMemberTable())?.getAllSymbols(flags);
        const targetTable = (targetMemberTable ?? targetType.getMemberTable());
        for (const memberSymbol of mySymbols) {
            const targetTypesOfSymbol = targetTable
                .getSymbolTypes(memberSymbol.name, { flags: flags })
                ?.map(symbol => symbol.type);
            if (!targetTypesOfSymbol || targetTypesOfSymbol.length === 0) {
                // eslint-disable-next-line no-bitwise
                if (!(memberSymbol.flags & SymbolTypeFlag.optional) && !this.isAccessorOfTargetInterface(memberSymbol, targetType)) {
                    data.missingFields.push({ name: memberSymbol.name, expectedType: memberSymbol.type });
                    isSuperSet = false;
                }

            } else {
                isSuperSet =
                    (targetTypesOfSymbol ?? []).reduce((superSetSoFar, typeOfTargetSymbol) => {
                        if (!superSetSoFar) {
                            return superSetSoFar;
                        }
                        const typesAreInheritableWithSameName = isInheritableType(memberSymbol.type) && isInheritableType(typeOfTargetSymbol) &&
                            memberSymbol.type.name.toLowerCase() === typeOfTargetSymbol.name.toLowerCase();

                        let typesAreArraysWithSameDefaultOrUnknownDefault = false;
                        if (isArrayType(memberSymbol.type) && isArrayType(typeOfTargetSymbol)) {
                            if (memberSymbol.type.defaultType.isResolvable() && typeOfTargetSymbol.defaultType.isResolvable()) {
                                typesAreArraysWithSameDefaultOrUnknownDefault = memberSymbol.type.defaultType.isEqual(typeOfTargetSymbol.defaultType);
                            } else {
                                typesAreArraysWithSameDefaultOrUnknownDefault = true;
                            }
                        }
                        const myMemberAllowsTargetType = typesAreInheritableWithSameName || typesAreArraysWithSameDefaultOrUnknownDefault || memberSymbol.type?.isTypeCompatible(typeOfTargetSymbol, { depth: data.depth });
                        if (!myMemberAllowsTargetType) {
                            data.fieldMismatches.push({ name: memberSymbol.name, expectedType: memberSymbol.type, actualType: targetType.getMemberType(memberSymbol.name, { flags: flags }) });
                        }
                        return superSetSoFar && myMemberAllowsTargetType;
                    }, true) && isSuperSet;
            }

        }
        data.depth = 0;
        return isSuperSet;
    }

    /**
     * A built-in interface accessor member (e.g. `ifAssociativeArray`) is satisfied by a value of that interface type itself,
     * since every value can be accessed as an interface it is. Built-in interface types do not list themselves as members.
     */
    private isAccessorOfTargetInterface(memberSymbol: BscSymbol, targetType: BscType) {
        return !!memberSymbol.data?.isBuiltIn &&
            isInterfaceType(memberSymbol.type) &&
            memberSymbol.type.isBuiltIn &&
            memberSymbol.type.name.toLowerCase() === memberSymbol.name.toLowerCase() &&
            memberSymbol.type.isEqual(targetType);
    }

    addBuiltInInterfaces() {
        if (!this.hasAddedBuiltInInterfaces) {
            BuiltInInterfaceAdder.addBuiltInInterfacesToType(this);
        }
        this.hasAddedBuiltInInterfaces = true;
    }

    /**
     * The level of priority of this type when in a binary operation
     * For example Float is higher priority than integer, so Float + Int => Float
     * Lower numbers have higher priority
     */
    readonly binaryOpPriorityLevel: number = 0;
}
