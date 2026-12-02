import type { TypeCompatibilityData } from '../interfaces';
import { isDynamicType, isUninitializedType, isVoidType } from '../astUtils/reflection';
import { BscType } from './BscType';
import { BscTypeKind } from './BscTypeKind';
import { BuiltInInterfaceAdder } from './BuiltInInterfaceAdder';
import type { GetSymbolTypeOptions } from '../SymbolTable';

export class DynamicType extends BscType {

    public readonly kind = BscTypeKind.DynamicType;

    public static readonly instance = new DynamicType();

    public isBuiltIn = true;

    get returnType() {
        return DynamicType.instance;
    }

    public isAssignableTo(targetType: BscType) {
        //everything can be dynamic, so as long as a type is provided, this is true
        return !!targetType;
    }

    /**
     * The dynamic type is convertible to everything.
     */
    public isTypeCompatible(targetType: BscType, data?: TypeCompatibilityData) {
        //everything can be dynamic, so as long as a type is provided, this is true
        if (isVoidType(targetType) || isUninitializedType(targetType)) {
            return false;
        }
        return !!targetType;
    }

    public toString() {
        return 'dynamic';
    }

    public toTypeString(): string {
        return this.toString();
    }

    public isEqual(targetType: BscType) {
        return isDynamicType(targetType);
    }

    getMemberType(memberName: string, options: GetSymbolTypeOptions) {
        //the member of a dynamic value is not described by whatever was looked up before it in a chain
        if (options?.data) {
            options.data.definingNode = undefined;
            options.data.description = undefined;
            options.data.isFromIndexSignature = false;
        }
        return DynamicType.instance;
    }

    getCallFuncType(name: string, options: GetSymbolTypeOptions) {
        return DynamicType.instance;
    }


}

BuiltInInterfaceAdder.primitiveTypeInstanceCache.set('dynamic', DynamicType.instance);
