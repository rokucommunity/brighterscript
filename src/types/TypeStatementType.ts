import { BscType } from './BscType';
import type { GetTypeOptions, TypeCompatibilityData } from '../interfaces';
import { BscTypeKind } from './BscTypeKind';
import { isCallableType } from '../astUtils/reflection';
import { SymbolTable } from '../SymbolTable';

export class TypeStatementType extends BscType {

    public kind: BscTypeKind = BscTypeKind.TypeStatementType;

    constructor(public name: string, public wrappedType: BscType) {
        super();
    }

    public isTypeCompatible(targetType: BscType, data?: TypeCompatibilityData) {
        data = data || {};
        if (!data.expectedType) {
            data.expectedType = this;
        }

        return this.wrappedType.isTypeCompatible(targetType, data);
    }

    public toString() {
        return this.name;
    }

    public toTypeString(): string {
        return this.wrappedType.toTypeString();
    }

    public toSceneGraphTypeString() {
        return this.wrappedType.toSceneGraphTypeString();
    }

    public isEqual(targetType: BscType) {
        return this.wrappedType.isEqual(targetType);
    }

    getMemberType(memberName: string, options: GetTypeOptions) {
        return this.wrappedType.getMemberType(memberName, options);
    }

    getIndexSignature() {
        if (this.isGettingIndexSignature) {
            return undefined;
        }
        this.isGettingIndexSignature = true;
        try {
            return this.wrappedType.getIndexSignature();
        } finally {
            this.isGettingIndexSignature = false;
        }
    }

    private isGettingIndexSignature = false;

    getMemberTable() {
        return this.memberTable;
    }

    /**
     * An alias has no members of its own. Types that inherit from an alias read the table of the type it stands for.
     * Aliases that lead back to themselves have no members
     */
    public get memberTable(): SymbolTable {
        if (this.isGettingMemberTable) {
            this.emptyMemberTable ??= new SymbolTable(`TypeStatementType: ${this.name}`);
            return this.emptyMemberTable;
        }
        this.isGettingMemberTable = true;
        try {
            return this.wrappedType.getMemberTable();
        } finally {
            this.isGettingMemberTable = false;
        }
    }

    private isGettingMemberTable = false;
    private emptyMemberTable: SymbolTable;

    addBuiltInInterfaces() {
        if (!this.hasAddedBuiltInInterfaces) {
            this.wrappedType.addBuiltInInterfaces();
            this.hasAddedBuiltInInterfaces = true;
        }
    }

    getCallFuncType(name: string, options: GetTypeOptions): BscType {
        return this.wrappedType.getCallFuncType(name, options);
    }


    getCallFuncTable() {
        return this.wrappedType.getCallFuncTable();
    }

    get returnType() {
        if (isCallableType(this.wrappedType)) {
            return this.wrappedType.returnType;
        }
        return undefined;
    }

}

