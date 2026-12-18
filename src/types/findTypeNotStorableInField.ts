import { isAnyReferenceType, isArrayType, isAssociativeArrayType, isClassType, isFunctionValueType, isInterfaceType, isIntersectionType, isTypeStatementType, isUnionType } from '../astUtils/reflection';
import { SymbolTable } from '../SymbolTable';
import { SymbolTypeFlag } from '../SymbolTypeFlag';
import type { BscType } from './BscType';

/**
 * A function or class found somewhere inside a type, which means a value of that type can't be stored in a node field
 */
export interface TypeNotStorableInField {
    /**
     * Where it was found, written like an expression starting at the field (i.e. `settings.handlers.onSelect`, `lineup[position]`, `items[index].callback`)
     */
    path: string;
    kind: 'function' | 'class';
}

/**
 * The result of searching one type: where a function or class is, relative to that type (i.e. `.handlers.onSelect`), if there is one
 */
interface SearchResult {
    found?: { pathSuffix: string; kind: 'function' | 'class' };
    /**
     * False when the search was cut short by a cycle back to a type still being searched, so "nothing found" isn't final yet
     */
    isComplete: boolean;
}

/**
 * Results for types that were searched completely (or where something was found), so fields that share types don't search them again.
 * Like other type caches, an entry stays valid until a scope gets linked (new cache token) or any symbol table changes
 */
const resultCache = new WeakMap<BscType, { result: SearchResult; cacheToken: string; mutationCount: number }>();

/**
 * Look for a function or class anywhere inside a type that will be stored in a node field: in members, index signature values,
 * array items, parts of unions and intersections, and members inherited from parent interfaces.
 * Neither can be stored in a node field, however deep in the value they are.
 * Nodes, enums, primitives and built-in objects are not looked into. Each type is visited once, so self-referencing types are fine.
 * @param type the field's type
 * @param fieldName the name of the field, which starts the path of the result
 * @returns the first function or class found, or undefined if there are none
 */
export function findTypeNotStorableInField(type: BscType, fieldName: string): TypeNotStorableInField | undefined {
    const cacheToken = SymbolTable.cacheVerifier?.getToken();
    const mutationCount = SymbolTable.mutationCount;
    //types being searched right now. Reaching one again means a cycle, which can't add anything new
    const inProgress = new Set<BscType>();
    //types already searched during this call where nothing was found, and whether that search was complete
    const searched = new Map<BscType, boolean>();

    function search(searchType: BscType): SearchResult {
        const resolvedType = resolve(searchType);
        if (!resolvedType) {
            return { isComplete: true };
        }
        if (inProgress.has(resolvedType)) {
            return { isComplete: false };
        }
        if (searched.has(resolvedType)) {
            return { isComplete: searched.get(resolvedType) };
        }
        const cached = resultCache.get(resolvedType);
        if (cached && cacheToken && cached.cacheToken === cacheToken && cached.mutationCount === mutationCount) {
            return cached.result;
        }

        inProgress.add(resolvedType);
        const result = searchUncached(resolvedType);
        inProgress.delete(resolvedType);

        if (!result.found) {
            searched.set(resolvedType, result.isComplete);
        }
        //something found is always right, but "nothing found" only is when no cycle cut the search short
        if (cacheToken && (result.found || result.isComplete)) {
            resultCache.set(resolvedType, { result: result, cacheToken: cacheToken, mutationCount: mutationCount });
        }
        return result;
    }

    function searchUncached(resolvedType: BscType): SearchResult {
        if (isFunctionValueType(resolvedType)) {
            return { found: { pathSuffix: '', kind: 'function' }, isComplete: true };
        }
        if (isClassType(resolvedType)) {
            return { found: { pathSuffix: '', kind: 'class' }, isComplete: true };
        }
        const parts = [] as Array<{ type: BscType; pathSuffix: string }>;
        if (isInterfaceType(resolvedType)) {
            //built-in interfaces (like `roAssociativeArray`) have built-in methods, which are fine
            if (resolvedType.isBuiltIn) {
                return { isComplete: true };
            }
            addMembers(resolvedType, parts);
            if (resolvedType.indexSignature) {
                parts.push({ type: resolvedType.indexSignature.valueType, pathSuffix: `[${resolvedType.indexSignature.keyName ?? 'key'}]` });
            }
            if (resolvedType.superInterface) {
                parts.push({ type: resolvedType.superInterface, pathSuffix: '' });
            }
        } else if (isAssociativeArrayType(resolvedType)) {
            addMembers(resolvedType, parts);
        } else if (isArrayType(resolvedType)) {
            for (const innerType of resolvedType.innerTypes) {
                parts.push({ type: innerType, pathSuffix: '[index]' });
            }
        } else if (isUnionType(resolvedType) || isIntersectionType(resolvedType)) {
            for (const innerType of resolvedType.types) {
                parts.push({ type: innerType, pathSuffix: '' });
            }
        }
        //nodes, enums, primitives and everything else hold no functions or classes of their own, so have no parts

        let isComplete = true;
        for (const part of parts) {
            const result = search(part.type);
            if (result.found) {
                return { found: { pathSuffix: part.pathSuffix + result.found.pathSuffix, kind: result.found.kind }, isComplete: true };
            }
            isComplete = isComplete && result.isComplete;
        }
        return { isComplete: isComplete };
    }

    const result = search(type);
    return result.found ? { path: fieldName + result.found.pathSuffix, kind: result.found.kind } : undefined;
}

/**
 * What to use instead of a built-in `if*` interface in a field type, by the interface's lowercase name.
 * These interfaces only describe methods, which several kinds of value share (i.e. both `roAssociativeArray` and `roSGNode` are `ifAssociativeArray`),
 * so they have no SceneGraph field type of their own
 */
const builtInInterfaceReplacements: Record<string, string> = {
    ifassociativearray: `'roAssociativeArray' (or 'roSGNode' for a node)`,
    ifarray: `'roArray'`,
    ifarrayget: `'roArray'`,
    ifarrayset: `'roArray'`,
    ifarrayjoin: `'roArray'`,
    ifarraysort: `'roArray'`,
    ifarraysizeinfo: `'roArray'`,
    ifstring: `'string'`,
    ifstringops: `'string'`,
    ifint: `'integer'`,
    ifintops: `'integer'`,
    iflongint: `'longinteger'`,
    iffloat: `'float'`,
    ifboolean: `'boolean'`,
    ifsgnodechildren: `'roSGNode'`,
    ifsgnodedict: `'roSGNode'`,
    ifsgnodefield: `'roSGNode'`,
    ifsgnodefocus: `'roSGNode'`,
    ifsgnodeboundingrect: `'roSGNode'`
};

/**
 * A built-in interface in a field type (i.e. `ifAssociativeArray`) that has a type to use in its place
 */
export interface FieldTypeReplacement {
    /**
     * The built-in interface, as Roku names it (i.e. `ifAssociativeArray`)
     */
    interfaceName: string;
    /**
     * What to use instead, ready to put in a message (i.e. `'roAssociativeArray' (or 'roSGNode' for a node)`)
     */
    replacement: string;
}

/**
 * Find a built-in `if*` interface that keeps a field type from having a SceneGraph field type, either the type itself
 * or an interface it extends (directly or through type aliases), and what to use instead
 * @param type the field's type
 */
export function findFieldTypeReplacement(type: BscType): FieldTypeReplacement | undefined {
    const visited = new Set<BscType>();
    let current = resolve(type);
    while (isInterfaceType(current) && !visited.has(current)) {
        visited.add(current);
        if (current.isBuiltIn) {
            const replacement = builtInInterfaceReplacements[current.name.toLowerCase()];
            return replacement ? { interfaceName: current.name, replacement: replacement } : undefined;
        }
        current = current.superInterface ? resolve(current.superInterface) : undefined;
    }
    return undefined;
}

/**
 * Add a type's own members: inherited ones are found through its parent, and built-in ones are fine
 */
function addMembers(typeWithMembers: BscType, parts: Array<{ type: BscType; pathSuffix: string }>) {
    for (const symbol of typeWithMembers.memberTable.getOwnSymbols(SymbolTypeFlag.runtime)) {
        parts.push({ type: symbol.type, pathSuffix: `.${symbol.name}` });
    }
}

/**
 * Unwrap references and type statements. Bounded, in case a reference somehow resolves back to itself
 */
function resolve(type: BscType): BscType | undefined {
    for (let i = 0; i < 100; i++) {
        if (isAnyReferenceType(type)) {
            if (!type.isResolvable()) {
                return undefined;
            }
            type = (type as any).getTarget?.();
        } else if (isTypeStatementType(type)) {
            type = type.wrappedType;
        } else {
            return type;
        }
    }
    return undefined;
}
