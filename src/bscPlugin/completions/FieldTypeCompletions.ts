import type { CompletionItem, Range } from 'vscode-languageserver';
import { CompletionItemKind } from 'vscode-languageserver';
import { isBrsFile, isComponentType, isEnumType, isInterfaceType, isNamespaceType, isTypeStatementType } from '../../astUtils/reflection';
import { SGFieldTypes } from '../../parser/SGTypes';
import type { BscSymbol } from '../../SymbolTable';
import { SymbolTypeFlag } from '../../SymbolTypeFlag';
import type { BscType } from '../../types/BscType';
import { findTypeNotStorableInField } from '../../types/findTypeNotStorableInField';
import type { XmlScope } from '../../XmlScope';

/**
 * Get the completions for the value of a `<field type="|">` in a component's `<interface>`.
 *
 * - The built-in SceneGraph field types (`string`, `assocarray`, `node`, ...) are always offered.
 * - In a BrighterScript project, the BrighterScript types visible to the component are offered too. That's only the
 *   types in the component's own scope (its scripts, what they import, and its parent components) instead of every type in the
 *   program, and only the ones that can actually be stored in a field (no classes, no functions, etc.).
 * - After a `.`, the members of the namespace to the left are offered instead (BrighterScript projects only).
 *
 * @param scope the scope of the component that declares the field
 * @param isBrighterScriptProject whether custom (BrighterScript) field types are allowed in this program
 * @param textBeforeCursor the field type text before the cursor (`Profile[] or Alp` for `Profile[] or Alp|`)
 * @param range the range that should be replaced by the completion when the cursor is on a (partial) type name
 * (the whole name, so the part after the cursor is replaced too). The caller works out the range of the last segment after the last dot
 */
export function getFieldTypeCompletions(scope: XmlScope | undefined, isBrighterScriptProject: boolean, textBeforeCursor: string, range?: Range): CompletionItem[] {
    //the (possibly dotted) name right before the cursor
    const name = /[\w$]+(?:\.[\w$]*)*$|\.$|$/.exec(textBeforeCursor)[0];
    const parts = name.split('.');
    const namespaceParts = parts.slice(0, -1);

    //type names that are only valid at the start of a name, not after something like `Alpha.`
    if (namespaceParts.length === 0) {
        const result = new Map<string, CompletionItem>();
        for (const fieldType of SGFieldTypes) {
            result.set(fieldType.toLowerCase(), {
                label: fieldType,
                kind: CompletionItemKind.Keyword,
                detail: 'SceneGraph field type',
                //standard field types go first
                sortText: '0' + fieldType,
                textEdit: range ? { range: range, newText: fieldType } : undefined
            });
        }
        if (isBrighterScriptProject && scope) {
            for (const item of getScopeTypeCompletions(scope, undefined, range)) {
                //a custom type shadows nothing: the standard field types win
                if (!result.has(item.label.toLowerCase())) {
                    result.set(item.label.toLowerCase(), item);
                }
            }
        }
        return [...result.values()];
    }

    //namespaces only exist in BrighterScript projects
    if (!isBrighterScriptProject || !scope) {
        return [];
    }
    return getScopeTypeCompletions(scope, namespaceParts, range);
}

/**
 * Get completions for the types in this component's scope that can be used as a field type
 * @param scope the scope of the component that declares the field
 * @param namespaceParts the names of the namespace to look inside of (i.e. `['Alpha', 'Beta']` for `Alpha.Beta.|`). Leave empty for the top level
 * @param range the range the completions replace
 */
function getScopeTypeCompletions(scope: XmlScope, namespaceParts: string[] | undefined, range?: Range): CompletionItem[] {
    const result: CompletionItem[] = [];
    scope.linkSymbolTable();
    try {
        let symbols: BscSymbol[] = scope.symbolTable.getAllSymbols(SymbolTypeFlag.typetime);
        //types declared in the scope's files (including the files they import, and the parent components' files)
        for (const file of scope.getAllFiles()) {
            if (isBrsFile(file)) {
                symbols.push(...file.ast.getSymbolTable().getOwnSymbols(SymbolTypeFlag.typetime));
            }
        }

        const namespaceNames: string[] = [];
        for (const namespacePart of namespaceParts ?? []) {
            namespaceNames.push(namespacePart.toLowerCase());
            const namespaceType = symbols.find(symbol => symbol.name.toLowerCase() === namespacePart.toLowerCase() && isNamespaceType(symbol.type))?.type;
            if (!isNamespaceType(namespaceType)) {
                return [];
            }
            symbols = [
                ...namespaceType.getMemberTable().getAllSymbols(SymbolTypeFlag.typetime),
                //the types declared in the `namespace` statements themselves
                ...(scope.namespaceLookup.get(namespaceNames.join('.'))?.symbolTable.getOwnSymbols(SymbolTypeFlag.typetime) ?? [])
            ];
        }

        const isTopLevel = !namespaceParts?.length;
        const seen = new Set<string>();
        for (const symbol of symbols) {
            const nameLower = symbol.name.toLowerCase();
            if (seen.has(nameLower) || !isOfferedAsFieldType(symbol, isTopLevel)) {
                continue;
            }
            seen.add(nameLower);
            const type = symbol.type;
            const isNamespace = isNamespaceType(type);
            result.push({
                label: symbol.name,
                kind: getCompletionKind(type),
                detail: isNamespace ? undefined : type.toString(),
                //project types first, then built-in SceneGraph node types
                sortText: (isBuiltInNode(symbol) ? '2' : '1') + symbol.name,
                textEdit: range ? { range: range, newText: symbol.name } : undefined
            });
        }
    } finally {
        scope.unlinkSymbolTable();
    }
    return result;
}

function getCompletionKind(type: BscType) {
    if (isNamespaceType(type)) {
        return CompletionItemKind.Module;
    }
    return isEnumType(type) ? CompletionItemKind.Enum : CompletionItemKind.Interface;
}

function isBuiltInNode(symbol: BscSymbol) {
    return /^rosgnode/i.test(symbol.name);
}

/**
 * Can this symbol be used as (or, for a namespace, lead to) a field type?
 */
function isOfferedAsFieldType(symbol: BscSymbol, isTopLevel: boolean): boolean {
    const type = symbol.type;
    if (!type) {
        return false;
    }
    if (isNamespaceType(type)) {
        return true;
    }
    if (!(isInterfaceType(type) || isEnumType(type) || isTypeStatementType(type) || isComponentType(type))) {
        return false;
    }
    //built-in interfaces (`ifArray`, `roDateTime`, etc.) are noise, so only offer the SceneGraph nodes (`roSGNodeLabel`)
    //(names like `roDateTime` and `ifArray`: a lower-case `ro` or `if` prefix followed by an upper-case letter)
    if (isTopLevel && /^(if|ro)[A-Z]/.test(symbol.name) && !isBuiltInNode(symbol)) {
        return false;
    }
    return isStorableInField(type, symbol.name);
}

function isStorableInField(type: BscType, name: string) {
    //a type with no matching SceneGraph field type (or with a function or class somewhere inside) is flagged as an error when used, so don't offer it
    return !!type.toSceneGraphTypeString() && !findTypeNotStorableInField(type, name);
}
