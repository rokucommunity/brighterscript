import type { BscType } from './types/BscType';
import type { ExtraSymbolData, GetTypeOptions } from './interfaces';
import { CacheVerifier } from './CacheVerifier';
import type { ReferenceType } from './types/ReferenceType';
import type { UnionType } from './types/UnionType';
import { getUniqueType, maxParentChainLength } from './types/helpers';
import { isAnyReferenceType, isNamespaceType, isReferenceType } from './astUtils/reflection';
import { SymbolTypeFlag } from './SymbolTypeFlag';
import type { UninitializedType } from './types/UninitializedType';
import { createExtraSymbolData } from './interfaces';

/**
 * Stores the types associated with variables and functions in the Brighterscript code
 * Can be part of a hierarchy, so lookups can reference parent scopes
 */
/**
 * Shared by every table that has no pocket tables (see `SymbolTable.pocketTables`)
 */
const NoPocketTables: PocketTable[] = Object.freeze([]) as unknown as PocketTable[];

export class SymbolTable implements SymbolTypeGetter {
    constructor(
        public name: string,
        parentProvider?: SymbolTableProvider
    ) {
        this.resetTypeCache();
        if (parentProvider) {
            this.pushParentProvider(parentProvider);
        }
    }

    /**
     * The map of symbols declared directly in this SymbolTable (excludes parent SymbolTable).
     * Indexed by lower symbol name
     */
    //lazy -- most member tables (ReferenceType, BscType, etc) never get a symbol added
    private symbolMap: Map<string, BscSymbol[]> | undefined = undefined;

    private parentProviders = [] as SymbolTableProvider[];

    private cacheToken: string;

    //lazy -- allocated in setCachedType, most tables never get a type cached
    private typeCache: Array<Map<string, TypeCacheEntry>> | undefined;

    /**
     * Used to invalidate the cache for all symbol tables.
     *
     * This is not the most optimized solution as cache will be shared across all instances of SymbolTable across all programs,
     * but this is the easiest way to handle nested/linked symbol table cache management so we can optimize this in the future some time...
     */
    static cacheVerifier = new CacheVerifier();

    /**
     * Incremented whenever any SymbolTable changes in a way that could change a lookup result (symbols, parents,
     * siblings, pocket tables). Caches of lookup results (eg. ReferenceType resolution) compare against this.
     * Doesn't catch a parent provider closure starting to return a different table - that's what `cacheVerifier` is for
     */
    static mutationCount = 0;

    static referenceTypeFactory: (memberKey: string, fullName: string, flags: SymbolTypeFlag, tableProvider: SymbolTypeGetterProvider) => ReferenceType;
    static unionTypeFactory: (types: BscType[]) => UnionType;
    static uninitializedTypeFactory: () => UninitializedType;

    /**
     * Push a function that will provide a parent SymbolTable when requested
     */
    public pushParentProvider(provider: SymbolTableProvider) {
        SymbolTable.mutationCount++;
        this.cachedCircularReferenceCheck = undefined;
        this.parentProviders.push(provider);
        return () => {
            this.popParentProvider();
        };
    }

    /**
     * Pop the current parentProvider
     */
    public popParentProvider() {
        SymbolTable.mutationCount++;
        this.cachedCircularReferenceCheck = undefined;
        this.parentProviders.pop();
    }

    /**
     * The parent SymbolTable (if there is one)
     */
    public get parent(): SymbolTable | undefined {
        return this.parentProviders[this.parentProviders.length - 1]?.();
    }

    //lazy -- most SymbolTables never get a sibling
    private siblings: Set<SymbolTable> | undefined = undefined;

    /**
     * Add a sibling symbol table (which will be inspected first before walking upward to the parent
     */
    public addSibling(sibling: SymbolTable) {
        SymbolTable.mutationCount++;
        this.siblings ??= new Set();
        this.siblings.add(sibling);
        return () => {
            this.removeSibling(sibling);
        };
    }

    /**
     * Remove a sibling symbol table
     */
    public removeSibling(sibling: SymbolTable) {
        SymbolTable.mutationCount++;
        this.siblings?.delete(sibling);
        //most tables have no siblings, so don't keep an empty Set around once the last one is removed
        if (this.siblings?.size === 0) {
            this.siblings = undefined;
        }
    }

    /**
     * Does the order of symbols in this symbol table matter?
     * Normally, this would only be for symbol tables referencing symbols declared within a function
     */
    public get isOrdered() {
        return this._isOrdered;
    }
    public set isOrdered(value: boolean) {
        SymbolTable.mutationCount++;
        this._isOrdered = value;
    }
    private _isOrdered = false;

    /**
     * Most tables never get a pocket table, so they all share one frozen empty array until the first one is added.
     * Use `addPocketTable` rather than pushing into this directly
     */
    public pocketTables: PocketTable[] = NoPocketTables;

    public addPocketTable(pocketTable: PocketTable) {
        SymbolTable.mutationCount++;
        pocketTable.table.isPocketTable = true;
        if (this.pocketTables === NoPocketTables) {
            this.pocketTables = [];
        }
        this.pocketTables.push(pocketTable);
        return () => {
            SymbolTable.mutationCount++;
            const index = this.pocketTables.findIndex(pt => pt === pocketTable);
            if (index >= 0) {
                this.pocketTables.splice(index, 1);
            }
        };
    }

    private isPocketTable = false;

    private getCurrentPocketTableDepth() {
        let depth = 0;
        let currentTable: SymbolTable = this;
        while (currentTable.isPocketTable) {
            depth++;
            currentTable = currentTable.parent;
        }
        return depth;
    }

    public getStatementIndexOfPocketTable(symbolTable: SymbolTable) {
        return this.pocketTables.find(pt => pt.table === symbolTable)?.index ?? -1;
    }

    //lazy -- only branch-complement tables ever use this
    private complementsTables: Set<SymbolTable> | undefined = undefined;

    /**
     * This table complements this other table
     * Eg. This is an else branch, it complements a then branch
     */
    public complementOtherTable(otherTable: SymbolTable) {
        SymbolTable.mutationCount++;
        this.complementsTables ??= new Set();
        this.complementsTables.add(otherTable);
    }

    public clearSymbols() {
        SymbolTable.mutationCount++;
        this.symbolMap?.clear();
    }

    /**
     * Checks if the symbol table contains the given symbol by name
     * If the identifier is not in this table, it will check the parent
     *
     * @param name the name to lookup
     * @param bitFlags flags to match (See SymbolTypeFlags)
     * @returns true if this symbol is in the symbol table
     */
    hasSymbol(name: string, bitFlags: SymbolTypeFlag): boolean {
        let currentTable: SymbolTable = this;
        let parentHops = 0;
        const key = name?.toLowerCase();
        let result: BscSymbol[];
        do {
            // look in our map first
            if ((result = currentTable.symbolMap?.get(key))) {
                // eslint-disable-next-line no-bitwise
                if (result.find(symbol => symbol.flags & bitFlags)) {
                    return true;
                }
            }

            //look in pocket tables
            for (let pocket of this.pocketTables) {
                if ((result = pocket.table.symbolMap?.get(key))) {
                    // eslint-disable-next-line no-bitwise
                    if (result.find(symbol => symbol.flags & bitFlags)) {
                        return true;
                    }
                }
            }
            if ((result = currentTable.symbolMap?.get(key))) {
                // eslint-disable-next-line no-bitwise
                if (result.find(symbol => symbol.flags & bitFlags)) {
                    return true;
                }
            }

            //look through any sibling maps next
            if (currentTable.siblings) {
                for (let sibling of currentTable.siblings) {
                    if ((result = sibling.symbolMap?.get(key))) {
                        // eslint-disable-next-line no-bitwise
                        if (result.find(symbol => symbol.flags & bitFlags)) {
                            return true;
                        }
                    }
                }
            }
            currentTable = currentTable.parent;
        } while (currentTable && ++parentHops < maxParentChainLength);
        return false;
    }

    /**
     * Gets the name/type pair for a given named variable or function name
     * If the identifier is not in this table, it will check the parent
     *
     * @param  name the name to lookup
     * @param bitFlags flags to match
     * @returns An array of BscSymbols - one for each time this symbol had a type implicitly defined
     */
    getSymbol(name: string, bitFlags: SymbolTypeFlag, additionalOptions: GetSymbolAdditionalOptions = {}): BscSymbol[] {
        let currentTable: SymbolTable = this;
        let parentHops = 0;
        let previousTable: SymbolTable;
        const key = name?.toLowerCase();
        let result: BscSymbol[];
        let memberOfAncestor = false;
        //only clone the symbol when we actually need to attach the `memberOfAncestor` flag
        //(i.e., we walked up to a parent table). Returning the original reference for own-table
        //hits keeps identity stable, which downstream consumers (and one symbol-table spec)
        //rely on.
        const addAncestorInfo = (symbol: BscSymbol) => (memberOfAncestor
            ? { ...symbol, data: { ...symbol.data, memberOfAncestor: true } }
            : symbol);
        let maxStatementIndex = Number.isInteger(additionalOptions?.maxStatementIndex) ? additionalOptions.maxStatementIndex : Number.MAX_SAFE_INTEGER;
        do {

            if (previousTable) {
                maxStatementIndex = currentTable.isOrdered ? currentTable.getStatementIndexOfPocketTable(previousTable) : Number.MAX_SAFE_INTEGER;
            }

            // look in our map first
            let currentResults = currentTable.symbolMap?.get(key);
            if (currentResults) {
                if (currentTable.isOrdered) {
                    const lookupFilter = this.getSymbolLookupFilter(currentTable, maxStatementIndex, memberOfAncestor);
                    // eslint-disable-next-line no-bitwise
                    currentResults = currentResults.filter(symbol => (symbol.flags & bitFlags) && lookupFilter(symbol));
                } else {
                    //statement order doesn't matter here, so only the flags need checking
                    // eslint-disable-next-line no-bitwise
                    currentResults = currentResults.filter(symbol => symbol.flags & bitFlags);
                }
            }

            let precedingAssignmentIndex = -1;
            if (currentResults?.length > 0 && currentTable.isOrdered && maxStatementIndex >= 0) {
                this.sortSymbolsByAssignmentOrderInPlace(currentResults);
                const lastResult = currentResults[currentResults.length - 1];
                currentResults = [lastResult];
                precedingAssignmentIndex = lastResult.data?.definingNode?.statementIndex ?? -1;
            }

            if (result?.length > 0) {
                // we already have results from a deeper pocketTable
                if (currentResults?.length > 0) {
                    result.push(...currentResults);
                }
            } else if (currentResults?.length > 0) {
                result = currentResults;
            }

            //with no pocket tables, augmenting would just hand back `result` as exhaustive, so skip the allocations
            let needCheckParent = false;
            if (currentTable.pocketTables.length > 0) {
                let depth = additionalOptions?.depth ?? currentTable.getCurrentPocketTableDepth();
                const augmentationResult = currentTable.augmentSymbolResultsWithPocketTableResults(name, bitFlags, result, {
                    ...additionalOptions,
                    depth: depth,
                    maxStatementIndex: maxStatementIndex,
                    precedingAssignmentIndex: precedingAssignmentIndex
                });
                result = augmentationResult.symbols;
                needCheckParent = (!augmentationResult.exhaustive && depth > 0);
            }

            if (result?.length > 0 && !needCheckParent) {
                if (memberOfAncestor) {
                    result = result.map(addAncestorInfo);
                }
                break;
            }

            if (additionalOptions?.ignoreParentsAndSiblings) {
                break;
            }
            //look through any sibling maps next
            if (currentTable.siblings) {
                for (let sibling of currentTable.siblings) {
                    result = sibling.getSymbol(key, bitFlags);
                    if (result?.length > 0) {
                        return result.map(addAncestorInfo);
                    }
                }
            }
            previousTable = currentTable;
            currentTable = currentTable.parent;
            memberOfAncestor = true;
        } while (currentTable && ++parentHops < maxParentChainLength);
        return result;
    }

    private augmentSymbolResultsWithPocketTableResults(name: string, bitFlags: SymbolTypeFlag, result: BscSymbol[], additionalOptions: { precedingAssignmentIndex?: number } & GetSymbolAdditionalOptions = {}): { symbols: BscSymbol[]; exhaustive: boolean } {
        let pocketTableResults: BscSymbol[] = [];
        let pocketTablesWeFoundSomethingIn = this.getSymbolDataFromPocketTables(name, bitFlags, additionalOptions);
        let pocketTablesAreExhaustive = false;
        const depth = additionalOptions.depth ?? 0;
        for (let i = 0; i < pocketTablesWeFoundSomethingIn.length; i++) {
            let tableData = pocketTablesWeFoundSomethingIn[i];
            let pocketTable = tableData.pocketTable;
            pocketTableResults.push(...tableData.results);
            if (pocketTable.willAlwaysBeExecuted) {
                // remove all results before this
                pocketTableResults = [...tableData.results];
                pocketTablesAreExhaustive = true;
            }
            if (i === 0) {
                continue;
            }
            if (pocketTable.table.complementsTables?.size > 0) {
                let tableSatisfied = true;
                let allPossibleSatisfiedResults: BscSymbol[] = [];
                // need to check if all tables this complements are satisfied
                for (const otherTable of pocketTable.table.complementsTables) {
                    const foundTableData = pocketTablesWeFoundSomethingIn.find((ptd => {
                        return otherTable === ptd.pocketTable.table;
                    }));
                    if (foundTableData) {
                        allPossibleSatisfiedResults.push(...foundTableData.results);
                    } else {
                        tableSatisfied = false;
                        break;
                    }
                }
                if (tableSatisfied) {
                    // remove all results before this
                    pocketTableResults = [...allPossibleSatisfiedResults, ...tableData.results];
                    pocketTablesAreExhaustive = true;
                }
            }
        }

        if (pocketTablesAreExhaustive) {
            result = pocketTableResults;
        } else {
            // we need to take into account the types before the pocket tables
            if (!result) {
                // there was no result before the pocket tables
                if (pocketTableResults.length > 0) {
                    if (depth === 0) {
                        // we got pocket tables results, and this is the top recursion
                        // add uninitialized
                        result = [{ name: name, type: SymbolTable.uninitializedTypeFactory(), data: createExtraSymbolData(), flags: bitFlags }, ...pocketTableResults];
                    } else {
                        //just return pocket table results:
                        result = pocketTableResults;
                    }
                } else {
                    // result should be undefined
                }
            } else {
                // just add any pocket table results....
                result.push(...pocketTableResults);
            }
        }
        // Do the results cover all possible execution paths?
        const areResultsExhaustive = pocketTablesAreExhaustive || pocketTablesWeFoundSomethingIn.length === 0;
        return { symbols: result, exhaustive: areResultsExhaustive };
    }

    private getSymbolDataFromPocketTables(name: string, bitFlags: SymbolTypeFlag, additionalOptions: { precedingAssignmentIndex?: number } & GetSymbolAdditionalOptions = {}): Array<{ pocketTable: PocketTable; results: BscSymbol[] }> {
        const possiblePocketTables = this.getPossiblePocketTables({ statementIndex: additionalOptions.maxStatementIndex }, additionalOptions.precedingAssignmentIndex);
        const depth = additionalOptions.depth ?? 0;

        const pocketTablesWeFoundSomethingIn = new Array<{ pocketTable: PocketTable; results: BscSymbol[] }>();
        for (const pocketTable of possiblePocketTables) {
            const pocketTableTypes = pocketTable.table.getSymbol(name, bitFlags, {
                ignoreParentsAndSiblings: true,
                maxStatementIndex: Number.MAX_SAFE_INTEGER,
                depth: depth + 1
            });
            if (pocketTableTypes?.length > 0) {
                if (pocketTable.table.isOrdered) {
                    const lastResult = pocketTableTypes[pocketTableTypes.length - 1];
                    pocketTablesWeFoundSomethingIn.push({ pocketTable: pocketTable, results: [lastResult] });
                } else {
                    pocketTablesWeFoundSomethingIn.push({ pocketTable: pocketTable, results: pocketTableTypes });
                }
            }
        }
        return pocketTablesWeFoundSomethingIn;
    }


    /**
     * Adds a new symbol to the table
     */
    addSymbol(name: string, data: ExtraSymbolData, type: BscType, bitFlags: SymbolTypeFlag) {
        if (!name) {
            return;
        }
        SymbolTable.mutationCount++;
        const key = name?.toLowerCase();
        this.symbolMap ??= new Map();
        if (!this.symbolMap.has(key)) {
            this.symbolMap.set(key, []);
        }
        this.symbolMap.get(key)?.push({
            name: name,
            data: data,
            type: type,
            flags: bitFlags
        });
    }

    /**
     * Removes a new symbol from the table
     */
    removeSymbol(name: string) {
        SymbolTable.mutationCount++;
        this.symbolMap?.delete(name.toLowerCase());
    }

    public getSymbolTypes(name: string, options: GetSymbolTypeOptions, sortByStatementIndex = false): TypeCacheEntry[] {
        const symbolArray = this.getSymbol(name, options.flags, {
            ignoreParentsAndSiblings: options.ignoreParentTables,
            maxStatementIndex: Number.isInteger(options.statementIndex) ? options.statementIndex as number : -1
        });
        if (!symbolArray) {
            return undefined;
        }
        let symbols: TypeCacheEntry[] = symbolArray?.map(symbol => ({ type: symbol.type, data: symbol.data, flags: symbol.flags }));

        if (sortByStatementIndex) {
            this.sortSymbolsByAssignmentOrderInPlace(symbols);
        }
        return symbols;
    }

    getSymbolType(name: string, options: GetSymbolTypeOptions): BscType {
        const cacheEntry = options.ignoreCacheForRetrieval ? undefined : this.getCachedType(name, options);
        let resolvedType = cacheEntry?.type;
        let doSetCache = !resolvedType;
        const originalIsReferenceType = isAnyReferenceType(resolvedType);
        let data = cacheEntry?.data || {} as ExtraSymbolData;
        let foundFlags: SymbolTypeFlag = cacheEntry?.flags;
        if (!resolvedType || originalIsReferenceType) {
            let symbolTypes: TypeCacheEntry[];
            symbolTypes = this.getSymbolTypes(name, { ...options, statementIndex: options.statementIndex });
            data = symbolTypes?.[0]?.data;
            foundFlags = symbolTypes?.[0]?.flags;
            resolvedType = getUniqueType(symbolTypes?.map(symbol => symbol.type), SymbolTable.unionTypeFactory);
        }
        if (!resolvedType && options.fullName && options.tableProvider) {
            resolvedType = SymbolTable.referenceTypeFactory(name, options.fullName, options.flags, options.tableProvider);
        }
        const resolvedTypeIsReference = isAnyReferenceType(resolvedType);
        const newNonReferenceType = originalIsReferenceType && !isAnyReferenceType(resolvedType) && resolvedType;
        doSetCache = doSetCache && (options.onlyCacheResolvedTypes ? !resolvedTypeIsReference : true);
        if (doSetCache || newNonReferenceType) {
            this.setCachedType(name, { type: resolvedType, data: data, flags: foundFlags }, options);
        }
        options.data ??= createExtraSymbolData();
        if (options.data) {
            options.data.definingNode = data?.definingNode;
            options.data.description = data?.description;
            options.data.flags = foundFlags ?? options.flags;
            options.data.memberOfAncestor = data?.memberOfAncestor;
            options.data.doNotMerge = data?.doNotMerge;
            options.data.isAlias = data?.isAlias;
            options.data.isInstance = data?.isInstance;
            options.data.isFromDocComment = data?.isFromDocComment;
            options.data.isBuiltIn = data?.isBuiltIn;
            options.data.isFromCallFunc = data?.isFromCallFunc;
            options.data.isFromTypeStatement = data?.isFromTypeStatement;
            options.data.isFromIndexSignature = data?.isFromIndexSignature;
        }
        return resolvedType;
    }

    isSymbolTypeInstance(name: string) {
        const data: ExtraSymbolData = {};
        this.getSymbolType(name, { flags: SymbolTypeFlag.runtime, data: data });
        return data?.isInstance;
    }

    /**
     * Adds all the symbols from another table to this one.
     * Source symbols are shared by reference (not cloned) since BscSymbol is treated as immutable.
     * The destination still owns its own array per key, so subsequent addSymbol calls on either
     * table do not leak across.
     */
    mergeSymbolTable(symbolTable: SymbolTable) {
        SymbolTable.mutationCount++;
        if (symbolTable.symbolMap) {
            for (const [key, sourceSymbols] of symbolTable.symbolMap) {
                //skip symbols flagged `doNotMerge` (e.g. typecast/alias bindings) so they stay
                //local to their declaring block instead of bleeding into sibling tables that
                //share the same merge target (e.g. the per-namespace aggregate symbol table).
                const symbolsToMerge = sourceSymbols.filter(symbol => !symbol.data?.doNotMerge);
                if (symbolsToMerge.length === 0) {
                    continue;
                }
                this.symbolMap ??= new Map();
                let destSymbols = this.symbolMap.get(key);
                if (!destSymbols) {
                    destSymbols = [];
                    this.symbolMap.set(key, destSymbols);
                }
                destSymbols.push(...symbolsToMerge);
            }
        }

        for (let pocketTable of symbolTable.pocketTables) {
            this.mergeSymbolTable(pocketTable.table);
        }
    }

    mergeNamespaceSymbolTables(symbolTable: SymbolTable) {
        const disposables = [] as Array<() => void>;
        if (symbolTable.symbolMap) {
            for (let [_name, value] of symbolTable.symbolMap) {
                const symbol = value[0];
                if (symbol) {
                    if (symbol.data?.doNotMerge) {
                        continue;
                    }
                    const existingRuntimeType = this.getSymbolType(symbol.name, { flags: symbol.flags });

                    if (isNamespaceType(existingRuntimeType) && isNamespaceType(symbol.type)) {
                        disposables.push(...existingRuntimeType.memberTable.mergeNamespaceSymbolTables(symbol.type.memberTable));
                    } else {
                        this.addSymbol(
                            symbol.name,
                            symbol.data,
                            symbol.type,
                            symbol.flags
                        );
                        disposables.push(() => this.removeSymbol(symbol.name));
                    }
                }
            }
        }

        if (symbolTable.siblings) {
            for (let siblingTable of symbolTable.siblings) {
                disposables.push(...this.mergeNamespaceSymbolTables(siblingTable));
            }
        }
        return disposables;
    }

    /**
     * Get list of symbols declared directly in this SymbolTable (excludes parent SymbolTable).
     */
    public getOwnSymbols(bitFlags: SymbolTypeFlag): BscSymbol[] {
        let symbols: BscSymbol[] = this.symbolMap ? [].concat(...this.symbolMap.values()) : [];
        // eslint-disable-next-line no-bitwise
        symbols = symbols.filter(symbol => symbol.flags & bitFlags);
        return symbols;
    }


    /**
     * Whether the parent chain loops back to this table. Like a ReferenceType resolution, it stays valid until a scope
     * gets linked (new cache token) or any symbol table changes, because an unresolved parent can resolve later
     */
    private cachedCircularReferenceCheck: CircularReferenceCheckCacheEntry | undefined = undefined;

    private hasCircularReferenceWithAncestor() {
        const cacheToken = SymbolTable.cacheVerifier?.getToken();
        const cachedCheck = this.cachedCircularReferenceCheck;
        if (cachedCheck && cachedCheck.cacheToken === cacheToken && cachedCheck.mutationCount === SymbolTable.mutationCount) {
            return cachedCheck.hasCircularReference;
        }
        const mutationCount = SymbolTable.mutationCount;
        let foundCircReference = false;
        //an ancestor chain can loop back onto an ancestor without including this table, so stop at any table seen twice
        const visitedTables = new Set<SymbolTable>();
        let ancestor = this.parent;
        while (!foundCircReference && ancestor && !visitedTables.has(ancestor)) {
            foundCircReference = ancestor === this;
            visitedTables.add(ancestor);
            ancestor = ancestor.parent;
        }
        this.cachedCircularReferenceCheck = cacheToken ? {
            hasCircularReference: foundCircReference,
            cacheToken: cacheToken,
            mutationCount: mutationCount
        } : undefined;
        return foundCircReference;
    }

    /**
     * Get list of all symbols declared in this SymbolTable (includes parent SymbolTable).
     * The result is a new array the caller owns
     */
    public getAllSymbols(bitFlags: SymbolTypeFlag): BscSymbol[] {
        return [...this.getCachedAllSymbols(bitFlags)];
    }

    /**
     * Gets the result of `getAllSymbols(bitFlags)`, reusing this table's previous result while no symbol table has changed
     * (see `mutationCount`) and the cache token is unchanged. A table without siblings builds its result from its parent's
     * cached result, so tables along one parent chain each collect their own symbols only once.
     * The returned array is shared, so it must not be modified or handed out
     */
    private getCachedAllSymbols(bitFlags: SymbolTypeFlag): BscSymbol[] {
        const cacheToken = SymbolTable.cacheVerifier?.getToken();
        if (this.allSymbolsCache &&
            (this.allSymbolsCache.token !== cacheToken || this.allSymbolsCache.mutationCount !== SymbolTable.mutationCount)
        ) {
            this.allSymbolsCache = undefined;
        }
        let symbols = this.allSymbolsCache?.symbolsByFlags.get(bitFlags);
        if (symbols) {
            return symbols;
        }
        //read before building, so a change made while building leaves the result invalid
        const mutationCount = SymbolTable.mutationCount;
        symbols = this.siblings?.size > 0 ? this.buildAllSymbols(bitFlags) : this.buildAllSymbolsFromParent(bitFlags);
        if (cacheToken) {
            this.allSymbolsCache ??= {
                token: cacheToken,
                mutationCount: mutationCount,
                symbolsByFlags: new Map()
            };
            this.allSymbolsCache.symbolsByFlags.set(bitFlags, symbols);
        }
        return symbols;
    }

    private allSymbolsCache: AllSymbolsCache | undefined = undefined;

    /**
     * Builds the result of `getAllSymbols` from this table's own symbols and the cached result of its parent.
     * Only gives the same result as `buildAllSymbols` for a table without siblings
     */
    private buildAllSymbolsFromParent(bitFlags: SymbolTypeFlag): BscSymbol[] {
        const symbolsMap = new Map<string, BscSymbol>();
        for (const symbol of this.getOwnSymbols(bitFlags)) {
            const lowerSymbolName = symbol.name.toLowerCase();
            if (!symbolsMap.has(lowerSymbolName)) {
                symbolsMap.set(lowerSymbolName, symbol);
            }
        }
        const symbols = [...symbolsMap.values()];
        const parent = this.parent;
        if (parent && !this.hasCircularReferenceWithAncestor()) {
            for (const parentSymbol of parent.getCachedAllSymbols(bitFlags)) {
                if (!symbolsMap.has(parentSymbol.name.toLowerCase())) {
                    symbols.push(parentSymbol);
                }
            }
        }
        return symbols;
    }

    private buildAllSymbols(bitFlags: SymbolTypeFlag): BscSymbol[] {
        //gather every symbol from this table, its siblings, and its ancestors first, unfiltered.
        //Filtering (and deduping) is deferred to a single pass at the end - since filter/dedup both
        //distribute over concatenation, doing it once here produces the same result as doing it at
        //every level of the recursion, without the redundant repeated passes over the same symbols
        const symbols = this.collectAllSymbolsUnfiltered();
        // eslint-disable-next-line no-bitwise
        const filteredSymbols = symbols.filter(symbol => symbol.flags & bitFlags);

        //remove duplicate symbols
        const symbolsMap = new Map<string, BscSymbol>();
        for (const symbol of filteredSymbols) {
            const lowerSymbolName = symbol.name.toLowerCase();
            if (!symbolsMap.has(lowerSymbolName)) {
                symbolsMap.set(lowerSymbolName, symbol);
            }
        }
        return [...symbolsMap.values()];
    }

    /**
     * Appends the symbols of this table, then its siblings, then its ancestors to `symbols`.
     * Everything goes into the one array so a deep ancestor chain is not copied again at every level
     */
    private collectAllSymbolsUnfiltered(symbols: BscSymbol[] = []): BscSymbol[] {
        if (this.symbolMap) {
            for (const namedSymbols of this.symbolMap.values()) {
                for (const symbol of namedSymbols) {
                    symbols.push(symbol);
                }
            }
        }
        //look through any sibling maps next
        if (this.siblings) {
            for (let sibling of this.siblings) {
                sibling.collectAllSymbolsUnfiltered(symbols);
            }
        }

        const parent = this.parent;
        if (parent && !this.hasCircularReferenceWithAncestor()) {
            parent.collectAllSymbolsUnfiltered(symbols);
        }
        return symbols;
    }

    private resetTypeCache() {
        this.typeCache = undefined;
        this.cacheToken = SymbolTable.cacheVerifier?.getToken();
    }

    getCachedType(name: string, options: GetTypeOptions): TypeCacheEntry {
        if (SymbolTable.cacheVerifier) {
            if (!SymbolTable.cacheVerifier?.checkToken(this.cacheToken)) {
                // we have a bad token
                this.resetTypeCache();
                return;
            }
        } else {
            // no cache verifier
            return;
        }
        const cacheKey = this.getCacheKey(name, options);
        return this.typeCache?.[options.flags]?.get(cacheKey);
    }

    setCachedType(name: string, cacheEntry: TypeCacheEntry, options: GetTypeOptions) {
        if (!cacheEntry || !cacheEntry.type) {
            return;
        }
        if (SymbolTable.cacheVerifier) {
            if (!SymbolTable.cacheVerifier?.checkToken(this.cacheToken)) {
                // we have a bad token - remove all other caches
                this.resetTypeCache();
            }
        } else {
            // no cache verifier
            return;
        }
        //only runtime (1), typetime (2) and both (3) are cached
        if (!(options.flags >= 1 && options.flags <= 3)) {
            return;
        }
        //one map per flag value, each created on first use: most tables only ever cache for one of them
        this.typeCache ??= [undefined, undefined, undefined, undefined];
        let cache = this.typeCache[options.flags];
        const cacheKey = this.getCacheKey(name, options);
        let existingCachedValue = cache?.get(cacheKey);
        if (isReferenceType(cacheEntry.type) && !isReferenceType(existingCachedValue)) {
            // No need to overwrite a non-referenceType with a referenceType
            return;
        }
        if (!cache) {
            cache = new Map<string, TypeCacheEntry>();
            this.typeCache[options.flags] = cache;
        }
        return cache.set(cacheKey, cacheEntry);
    }

    private getCacheKey(name: string, options?: { statementIndex?: number | 'end' }) {
        return this.isOrdered ? `${name.toLowerCase()}@${options.statementIndex ?? '*'}` : `${name.toLowerCase()}`;
    }

    /**
     * Serialize this SymbolTable to JSON (useful for debugging reasons)
     */
    private toJSON() {
        return {
            name: this.name,
            siblings: this.siblings ? [...this.siblings].map(sibling => sibling.toJSON()) : [],
            parent: this.parent?.toJSON(),
            symbols: [
                ...new Set(
                    (this.symbolMap ? [...this.symbolMap.entries()] : []).map(([key, symbols]) => {
                        return symbols.map(x => {
                            return { name: x.name, type: (x.type as any)?.__identifier };
                        });
                    }).flat().sort()
                )
            ]
        };
    }


    private sortSymbolsByAssignmentOrderInPlace(symbols: { data?: ExtraSymbolData }[]) {
        symbols.sort((a, b) => {
            if (!Number.isInteger(a.data?.definingNode?.statementIndex)) {
                return -1;
            }
            if (!Number.isInteger(b.data?.definingNode?.statementIndex)) {
                return 1;
            }
            if (b.data.definingNode.statementIndex > a.data.definingNode.statementIndex) {
                return -1;
            }
            if (b.data.definingNode.statementIndex < a.data.definingNode.statementIndex) {
                return 1;
            }
            return -1;
        });
        return symbols;
    }


    private getPossiblePocketTables(options: { statementIndex?: number | 'end' }, precedingAssignmentIndex = -1) {
        if (!this.isOrdered) {
            return this.pocketTables;
        }
        const pocketTablesBetweenAssignmentAndPosition = this.pocketTables.filter(pt => {
            //read once: `index` is a getter that tracks the current AST
            const pocketIndex = pt.index;
            const isBeforePosition = options.statementIndex === 'end' ? true : options.statementIndex > pocketIndex;
            let isAfterPrecedingAssignment = true;
            if (Number.isInteger(precedingAssignmentIndex)) {
                isAfterPrecedingAssignment = precedingAssignmentIndex < pocketIndex;
            }
            return isAfterPrecedingAssignment && isBeforePosition;
        });
        return pocketTablesBetweenAssignmentAndPosition;
    }

    private getSymbolLookupFilter(currentTable: SymbolTable, maxAllowedStatementIndex: number, memberOfAncestor: boolean) {
        return (t: BscSymbol) => {
            if (!currentTable.isOrdered) {
                // order doesn't matter for current table
                return true;
            }

            if (maxAllowedStatementIndex >= 0 && t.data?.definingNode) {
                if (memberOfAncestor) {
                    // if we've already gone up a level, it's possible to have a variable assigned and used
                    // in the same statement, eg. for loop
                    return t.data.definingNode.statementIndex <= maxAllowedStatementIndex;

                } else {
                    return t.data.definingNode.statementIndex < maxAllowedStatementIndex;
                }
            }
            return true;
        };
    }
}

/**
 * A symbol entry stored in a SymbolTable.
 * Treated as immutable once added: range and type must not be reassigned, and the object
 * may be shared by reference across multiple symbol tables (e.g. via mergeSymbolTable).
 */
export interface BscSymbol {
    name: string;
    data: ExtraSymbolData;
    type: BscType;
    flags: SymbolTypeFlag;
}

export interface BscSymbolWithSource extends BscSymbol {
    comesFromAncestor: boolean; // this symbol comes from an ancestor symbol table
}

export interface SymbolTypeGetter {
    name: string;
    getSymbolType(name: string, options: GetSymbolTypeOptions): BscType;
    setCachedType(name: string, cacheEntry: TypeCacheEntry, options: GetSymbolTypeOptions);
    addSibling(symbolTable: SymbolTable);
}

/**
 * A function that returns a symbol table.
 */
export type SymbolTableProvider = () => SymbolTable;

/**
 * A function that returns a symbol types getter - smaller interface used in types
 */
export type SymbolTypeGetterProvider = () => SymbolTypeGetter;


export interface GetSymbolTypeOptions extends GetTypeOptions {
    fullName?: string;
    tableProvider?: SymbolTableProvider;
}

export interface TypeCacheEntry {
    type: BscType;
    data?: ExtraSymbolData;
    flags?: SymbolTypeFlag;
}

export interface PocketTable {
    table: SymbolTable;
    /**
     * The index of the statement that contains this table within its parent block.
     * Should reflect the current AST (not a snapshot), since AST edits can shift statements after linking
     */
    readonly index: number;
    /**
     * Will the code this pocket table represents always be executed?
     * Eg. Conditional Compile blocks will always be executed because only valid #if blocks are validated
     */
    willAlwaysBeExecuted?: boolean;
}

interface CircularReferenceCheckCacheEntry {
    hasCircularReference: boolean;
    cacheToken: string;
    mutationCount: number;
}

interface AllSymbolsCache {
    token: string;
    mutationCount: number;
    /**
     * The deduplicated result of `getAllSymbols` by its `bitFlags`
     */
    symbolsByFlags: Map<SymbolTypeFlag, BscSymbol[]>;
}

export interface GetSymbolAdditionalOptions {
    ignoreParentsAndSiblings?: boolean;
    precedingAssignmentIndex?: number;
    maxStatementIndex?: number;
    depth?: number;
}
