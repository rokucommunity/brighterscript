/* eslint-disable no-bitwise */
import type { Token, Identifier, Locatable, SourceInfo } from '../lexer/Token';
import type { PrintSeparatorToken } from '../lexer/TokenKind';
import { TokenKind } from '../lexer/TokenKind';
import type { Block, NamespaceStatement } from './Statement';
import util from '../util';
import type { BrsTranspileState } from './BrsTranspileState';
import { ParseMode } from './Parser';
import type { WalkOptions, WalkVisitor } from '../astUtils/visitors';
import { WalkMode } from '../astUtils/visitors';
import { walk, InternalWalkMode, walkArray } from '../astUtils/visitors';
import { isAAIndexedMemberExpression, isAALiteralExpression, isAAMemberExpression, isArrayLiteralExpression, isArrayType, isAssociativeArrayType, isCallableType, isCallExpression, isCallfuncExpression, isClassType, isDottedGetExpression, isEnumType, isEscapedCharCodeLiteralExpression, isFunctionExpression, isFunctionStatement, isIndexedGetExpression, isIntegerType, isInterfaceMethodStatement, isInterfaceType, isInvalidType, isLiteralBoolean, isLiteralExpression, isLiteralNumber, isLiteralString, isLongIntegerType, isMethodStatement, isNamespaceStatement, isNativeType, isNewExpression, isPrimitiveType, isReferenceType, isSpreadExpression, isStringType, isTemplateStringExpression, isTypedFunctionTypeExpression, isTypecastExpression, isTypeStatementType, isUnaryExpression, isVariableExpression, isVoidType, isXmlAttributeGetExpression } from '../astUtils/reflection';
import type { GetTypeOptions, TranspileResult, TypedefProvider, ExtraSymbolData, IndexSignature } from '../interfaces';
import { TypeChainEntry } from '../interfaces';
import { VoidType } from '../types/VoidType';
import { DynamicType } from '../types/DynamicType';
import type { BscType } from '../types/BscType';
import type { AstNode } from './AstNode';
import { AstNodeKind, Expression } from './AstNode';
import type { BscSymbol } from '../SymbolTable';
import { SymbolTable } from '../SymbolTable';
import { SourceNode } from 'source-map';
import type { TranspileState } from './TranspileState';
import { StringType } from '../types/StringType';
import { TypePropertyReferenceType } from '../types/ReferenceType';
import { UnionType } from '../types/UnionType';
import { ArrayType } from '../types/ArrayType';
import { AssociativeArrayType } from '../types/AssociativeArrayType';
import { TypedFunctionType } from '../types/TypedFunctionType';
import { InvalidType } from '../types/InvalidType';
import { UninitializedType } from '../types/UninitializedType';
import { SymbolTypeFlag } from '../SymbolTypeFlag';
import { FunctionType } from '../types/FunctionType';
import type { BaseFunctionType } from '../types/BaseFunctionType';
import { brsDocParser } from './BrightScriptDocParser';
import type { BrightScriptDoc } from './BrightScriptDocParser';
import { InlineInterfaceType } from '../types/InlineInterfaceType';
import { IntersectionType } from '../types/IntersectionType';
import type { BrsFile } from '../files/BrsFile';
import { createExtraSymbolData } from '../interfaces';

export type ExpressionVisitor = (expression: Expression, parent: Expression) => void;

export class BinaryExpression extends Expression {
    constructor(options: {
        left: Expression;
        operator: Token;
        right: Expression;
    }) {
        super();
        this.tokens = {
            operator: options.operator
        };
        this.left = options.left;
        this.right = options.right;
        util.setBounds(this, this.left, this.tokens.operator, this.right);
    }
    readonly tokens: {
        readonly operator: Token;
    };

    public readonly left: Expression;
    public readonly right: Expression;

    public readonly kind = AstNodeKind.BinaryExpression;

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    transpile(state: BrsTranspileState): TranspileResult {
        return [
            state.sourceNode(this.left, this.left.transpile(state)),
            ' ',
            state.transpileToken(this.tokens.operator),
            ' ',
            state.sourceNode(this.right, this.right.transpile(state))
        ];
    }

    walk(visitor: WalkVisitor, options: WalkOptions) {
        if (options.walkMode & InternalWalkMode.walkExpressions) {
            walk(this, 'left', visitor, options);
            walk(this, 'right', visitor, options);
        }
    }


    public getType(options: GetTypeOptions): BscType {
        const operatorKind = this.tokens.operator.kind;
        if (options.flags & SymbolTypeFlag.typetime) {
            // eslint-disable-next-line @typescript-eslint/switch-exhaustiveness-check
            switch (operatorKind) {
                case TokenKind.Or:
                    return new UnionType([this.left.getType(options), this.right.getType(options)]);
                case TokenKind.And:
                    return new IntersectionType([this.left.getType(options), this.right.getType(options)]);
                //TODO: Intersection Types?, eg. case TokenKind.And:
            }
        } else if (options.flags & SymbolTypeFlag.runtime) {
            return util.binaryOperatorResultType(
                this.left.getType(options),
                this.tokens.operator,
                this.right.getType(options)) ?? DynamicType.instance;
        }
        return DynamicType.instance;
    }

    get leadingTrivia(): Token[] {
        return this.left.leadingTrivia;
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.nodeToSourceNode(this.left),
            state.tokenToSourceNodeWithTrivia(this.tokens.operator, ' '),
            state.nodeToSourceNode(this.right, ' ')
        );
    }

    public clone() {
        return this.finalizeClone(
            new BinaryExpression({
                left: this.left?.clone(),
                operator: util.cloneToken(this.tokens.operator),
                right: this.right?.clone()
            }),
            ['left', 'right']
        );
    }
}


export class CallExpression extends Expression {
    /**
     * Number of parameters that can be defined on a function
     *
     * Prior to Roku OS 11.5, this was 32
     * As of Roku OS 11.5, this is 63
     */
    static MaximumArguments = 63;

    constructor(options: {
        callee: Expression;
        openingParen?: Token;
        args?: Expression[];
        closingParen?: Token;
        /**
         * The commas between the arguments, where `commas[i]` is the comma after `args[i]`
         */
        commas?: Token[];
    }) {
        super();
        this.tokens = {
            openingParen: options.openingParen,
            closingParen: options.closingParen,
            commas: options.commas
        };
        this.callee = options.callee;
        this.args = options.args ?? [];
        util.setBounds(this, this.callee, this.tokens.openingParen, this.args, this.tokens.closingParen);
    }

    readonly callee: Expression;
    readonly args: Expression[];
    readonly tokens: {
        /**
         * Can either be `(`, or `?(` for optional chaining - defaults to '('
         */
        readonly openingParen?: Token;
        readonly closingParen?: Token;
        /**
         * The commas between the arguments, where `commas[i]` is the comma after `args[i]`
         */
        readonly commas?: Token[];
    };

    public readonly kind = AstNodeKind.CallExpression;

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    /** `a.b()` -> `a.b` (not the args) */
    public get previousInChain() {
        return this.callee;
    }

    transpile(state: BrsTranspileState, nameOverride?: string) {
        let result: TranspileResult = [];

        //transpile the name
        if (nameOverride) {
            result.push(
                //transpile leading comments since we're bypassing callee.transpile (which would normally do this)
                ...state.transpileLeadingCommentsForAstNode(this),
                state.sourceNode(this.callee, nameOverride)
            );
        } else {
            result.push(...this.callee.transpile(state));
        }

        result.push(
            state.transpileToken(this.tokens.openingParen, '(')
        );
        for (let i = 0; i < this.args.length; i++) {
            //add comma between args
            if (i > 0) {
                result.push(', ');
            }
            let arg = this.args[i];
            result.push(...arg.transpile(state));
        }
        result.push(
            state.transpileToken(this.tokens.closingParen, ')')
        );
        return result;
    }

    walk(visitor: WalkVisitor, options: WalkOptions) {
        if (options.walkMode & InternalWalkMode.walkExpressions) {
            walk(this, 'callee', visitor, options);
            walkArray(this.args, visitor, options, this);
        }
    }

    getType(options: GetTypeOptions) {
        let calleeType = this.callee.getType(options);
        while (isTypeStatementType(calleeType)) {
            calleeType = calleeType.wrappedType;
        }
        if (options.ignoreCall) {
            return calleeType;
        }
        if (isNewExpression(this.parent)) {
            return calleeType;
        }

        const specialCaseReturnType = util.getSpecialCaseCallExpressionReturnType(this, options);
        if (specialCaseReturnType) {
            return specialCaseReturnType;
        }
        if (isCallableType(calleeType) && (!isReferenceType(calleeType.returnType) || calleeType.returnType?.isResolvable())) {
            if (isVoidType(calleeType.returnType)) {
                if (options.data?.isBuiltIn) {
                    // built in functions that return `as void` will not initialize the result
                    return UninitializedType.instance;
                }
                // non-built in functions with return type`as void` actually return `invalid`
                return InvalidType.instance;
            }
            return calleeType.returnType;
        }
        if (util.isUnionOfFunctions(calleeType, true)) {
            return util.getReturnTypeOfUnionOfFunctions(calleeType);
        }
        if (!isReferenceType(calleeType) && (calleeType as BaseFunctionType)?.returnType?.isResolvable()) {
            return (calleeType as BaseFunctionType).returnType;
        }
        return new TypePropertyReferenceType(calleeType, 'returnType');
    }

    get leadingTrivia(): Token[] {
        return this.callee.leadingTrivia;
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.nodeToSourceNode(this.callee),
            this.argumentsToSourceNode(state)
        );
    }

    /**
     * Get the SourceNode for just the arguments portion of this call (i.e. `(a, b)`), excluding the callee
     */
    public argumentsToSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.tokenToSourceNodeWithTrivia(this.tokens.openingParen),
            state.nodesToSourceNode(this.args, this.tokens.commas, ', '),
            state.tokenToSourceNodeWithTrivia(this.tokens.closingParen)
        );
    }

    public clone() {
        return this.finalizeClone(
            new CallExpression({
                commas: this.tokens.commas?.map(x => util.cloneToken(x)),
                callee: this.callee?.clone(),
                openingParen: util.cloneToken(this.tokens.openingParen),
                closingParen: util.cloneToken(this.tokens.closingParen),
                args: this.args?.map(e => e?.clone())
            }),
            ['callee', 'args']
        );
    }
}

export class FunctionExpression extends Expression implements TypedefProvider {
    /**
     * The maximum number of distinct variables a single function can hold. Parameters count toward this limit.
     * Each function, including anonymous functions, has its own limit.
     */
    static readonly MaximumVariables = 253;

    /**
     * The maximum number of distinct labels a single function can target with `goto`. Only labels that are the target of a goto count,
     * labels that are never jumped to are unlimited. Each function, including anonymous functions, has its own limit.
     */
    static readonly MaximumGotoLabels = 256;

    constructor(options: {
        functionType?: Token;
        leftParen?: Token;
        parameters?: FunctionParameterExpression[];
        rightParen?: Token;
        as?: Token;
        returnTypeExpression?: TypeExpression;
        body: Block;
        endFunctionType?: Token;
        /**
         * The commas between the parameters, where `commas[i]` is the comma after `parameters[i]`
         */
        commas?: Token[];
    }) {
        super();
        this.tokens = {
            functionType: options.functionType,
            leftParen: options.leftParen,
            rightParen: options.rightParen,
            as: options.as,
            endFunctionType: options.endFunctionType,
            commas: options.commas
        };
        this.parameters = options.parameters ?? [];
        this.body = options.body;
        this.returnTypeExpression = options.returnTypeExpression;

        if (this.body) {
            this.body.parent = this;
        }
        this.symbolTable = new SymbolTable('FunctionExpression', () => this.parent?.getSymbolTable());
        const signature = util.setBounds({} as Locatable,
            this.tokens.functionType,
            this.tokens.leftParen,
            ...this.parameters ?? [],
            this.tokens.rightParen,
            this.tokens.as,
            this.returnTypeExpression
        );
        util.setBounds(this, signature, this.tokens.endFunctionType);
        this.body?.setBoundsBetween(signature, this.tokens.endFunctionType);
    }

    public readonly kind = AstNodeKind.FunctionExpression;

    readonly parameters: FunctionParameterExpression[];
    public readonly body: Block;
    public readonly returnTypeExpression?: TypeExpression;

    readonly tokens: {
        readonly functionType?: Token;
        readonly endFunctionType?: Token;
        readonly leftParen?: Token;
        readonly rightParen?: Token;
        readonly as?: Token;
        /**
         * The commas between the parameters, where `commas[i]` is the comma after `parameters[i]`
         */
        readonly commas?: Token[];
    };

    public get leadingTrivia(): Token[] {
        return this.tokens.functionType?.leadingTrivia;
    }

    public get endTrivia(): Token[] {
        return this.tokens.endFunctionType?.leadingTrivia;
    }

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    transpile(state: BrsTranspileState, name?: Identifier, includeBody = true) {
        let results = [] as TranspileResult;
        //'function'|'sub'
        results.push(
            state.transpileToken(this.tokens.functionType, 'function', false, state.skipLeadingComments)
        );
        //functionName?
        if (name) {
            results.push(
                ' ',
                state.transpileToken(name)
            );
        }
        //leftParen
        results.push(
            state.transpileToken(this.tokens.leftParen, '(')
        );
        //parameters
        for (let i = 0; i < this.parameters.length; i++) {
            let param = this.parameters[i];
            //add commas
            if (i > 0) {
                results.push(', ');
            }
            //add parameter
            results.push(param.transpile(state));
        }
        //right paren
        results.push(
            state.transpileToken(this.tokens.rightParen, ')')
        );
        //as [Type]
        if (this.returnTypeExpression &&(this.requiresReturnType || !state.options.removeParameterTypes)) {
            results.push(
                ' ',
                //as
                state.transpileToken(this.tokens.as, 'as'),
                ' ',
                //return type
                ...this.returnTypeExpression.transpile(state)
            );
        }
        let hasBody = false;
        if (includeBody) {
            state.lineage.unshift(this);
            let body = this.body.transpile(state);
            hasBody = body.length > 0;
            state.lineage.shift();
            util.pushAll(results, body);
        }

        const lastLocatable = hasBody ? this.body : this.returnTypeExpression ?? this.tokens.leftParen ?? this.tokens.functionType;
        results.push(
            ...state.transpileEndBlockToken(lastLocatable, this.tokens.endFunctionType, `end ${this.tokens.functionType?.text ?? 'function'}`)
        );
        return results;
    }

    getTypedef(state: BrsTranspileState): TranspileResult {
        let results = [
            new SourceNode(1, 0, null, [
                //'function'|'sub'
                this.tokens.functionType?.text ?? 'function',
                //functionName?
                ...(isFunctionStatement(this.parent) || isMethodStatement(this.parent) ? [' ', this.parent.tokens.name?.text ?? ''] : []),
                //leftParen
                '(',
                //parameters
                ...(
                    this.parameters?.map((param, i) => ([
                        //separating comma
                        i > 0 ? ', ' : '',
                        ...param.getTypedef(state)
                    ])) ?? []
                ) as any,
                //right paren
                ')',
                //as <ReturnType>
                ...(this.returnTypeExpression ? [
                    ' ',
                    this.tokens.as?.text ?? 'as',
                    ' ',
                    ...this.returnTypeExpression.getTypedef(state)
                ] : []),
                '\n',
                state.indent(),
                //'end sub'|'end function'
                this.tokens.endFunctionType?.text ?? `end ${this.tokens.functionType?.text ?? 'function'}`
            ])
        ];
        return results;
    }

    walk(visitor: WalkVisitor, options: WalkOptions) {
        if (options.walkMode & InternalWalkMode.walkExpressions) {
            walkArray(this.parameters, visitor, options, this);
            walk(this, 'returnTypeExpression', visitor, options);
            //This is the core of full-program walking...it allows us to step into sub functions
            if (options.walkMode & InternalWalkMode.recurseChildFunctions) {
                walk(this, 'body', visitor, options);
            }
        }
    }

    public getType(options: GetTypeOptions): TypedFunctionType {
        //if there's a defined return type, use that
        let returnType: BscType;

        const docs = getFunctionDocs(this);

        // resolve return and param types with their own typeChain and data, so they don't leak into this function's (eg. hover name and description)
        const innerOptions = (): GetTypeOptions => ({ ...options, typeChain: undefined, data: createExtraSymbolData() });

        returnType = util.chooseTypeFromCodeOrDocComment(
            this.returnTypeExpression?.getType(innerOptions()),
            docs.getReturnBscType({ ...innerOptions(), tableProvider: () => this.getSymbolTable() }),
            options
        );

        const isSub = this.tokens.functionType?.kind === TokenKind.Sub;
        //if we don't have a return type and this is a sub, set the return type to `void`. else use `dynamic`
        if (!returnType) {
            returnType = isSub ? VoidType.instance : DynamicType.instance;
        }

        const resultType = new TypedFunctionType(returnType);
        resultType.isSub = isSub;
        for (let param of this.parameters) {
            resultType.addParameter(param.tokens.name.text, param.getType(innerOptions()), !!param.defaultValue);
        }
        // Figure out this function's name if we can
        let funcName = '';
        if (isMethodStatement(this.parent) || isInterfaceMethodStatement(this.parent)) {
            funcName = this.parent.getName(ParseMode.BrighterScript);
            if (options.typeChain) {
                // Get the typechain info from the parent class
                this.parent.parent?.getType(options);
            }
        } else if (isFunctionStatement(this.parent)) {
            funcName = this.parent.getName(ParseMode.BrighterScript);
        }
        if (funcName) {
            resultType.setName(funcName);
        }
        options.typeChain?.push(new TypeChainEntry({ name: funcName, type: resultType, data: options.data, astNode: this }));
        return resultType;
    }

    private get requiresReturnType() {
        /**
         * RokuOS methods can be written several different ways:
         * 1. Function() : return withValue
         * 2. Function() as type : return withValue
         * 3. Function() as void : return
         *
         * 4. Sub() : return
         * 5. Sub () as void : return
         * 6. Sub() as type : return withValue
         *
         * Formats (1), (2), and (6) throw a compile error if there IS NOT a return value in the function body.
         * Formats (3), (4), and (5) throw a compile error if there IS a return value in the function body.
         *
         * 7. Additionally, as a special case, the OS requires that `onKeyEvent()` be defined with `as boolean`
         */


        if ((isFunctionStatement(this.parent) || isMethodStatement(this.parent)) && this.parent?.tokens?.name?.text.toLowerCase() === 'onkeyevent') {
            // onKeyEvent() requires 'as Boolean' otherwise RokuOS throws errors
            return true;
        }
        const isSub = this.tokens.functionType?.text.toLowerCase() === 'sub';
        const returnType = this.returnTypeExpression?.getType({ flags: SymbolTypeFlag.typetime });
        const isVoidReturnType = isVoidType(returnType);


        if (isSub && !isVoidReturnType) { // format (6)
            return true;
        } else if (isVoidReturnType) { // format (3)
            return true;
        }

        return false;
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return this.toSourceNodeWithName(state);
    }

    /**
     * Get the SourceNode for this function, optionally including the name of the function (used by `FunctionStatement` and `MethodStatement`)
     */
    public toSourceNodeWithName(state: TranspileState, name?: Identifier, defaultLeadingTrivia = ''): SourceNode {
        const functionType = this.tokens.functionType;
        //the parser adds a `function` keyword with a zero-width location when the keyword is missing. It's not in the source code, so skip it
        const isFunctionTypeDerived = !!functionType?.sourceInfo && functionType.startPosition === functionType.endPosition;
        return state.toSourceNode(
            isFunctionTypeDerived ? undefined : state.tokenToSourceNodeWithTrivia(functionType, defaultLeadingTrivia),
            state.tokenToSourceNodeWithTrivia(name, functionType && !isFunctionTypeDerived ? ' ' : ''),
            state.tokenToSourceNodeWithTrivia(this.tokens.leftParen),
            state.nodesToSourceNode(this.parameters, this.tokens.commas, ', '),
            state.tokenToSourceNodeWithTrivia(this.tokens.rightParen),
            state.tokenToSourceNodeWithTrivia(this.tokens.as, ' '),
            state.nodeToSourceNode(this.returnTypeExpression, ' '),
            state.nodeToSourceNode(this.body),
            state.tokenToSourceNodeWithTrivia(this.tokens.endFunctionType, state.newline)
        );
    }

    public clone() {
        return this.finalizeClone(
            new FunctionExpression({
                commas: this.tokens.commas?.map(x => util.cloneToken(x)),
                parameters: this.parameters?.map(e => e?.clone()),
                body: this.body?.clone(),
                functionType: util.cloneToken(this.tokens.functionType),
                endFunctionType: util.cloneToken(this.tokens.endFunctionType),
                leftParen: util.cloneToken(this.tokens.leftParen),
                rightParen: util.cloneToken(this.tokens.rightParen),
                as: util.cloneToken(this.tokens.as),
                returnTypeExpression: this.returnTypeExpression?.clone()
            }),
            ['body', 'returnTypeExpression']
        );
    }
}

export class FunctionParameterExpression extends Expression {
    constructor(options: {
        name: Identifier;
        equals?: Token;
        defaultValue?: Expression;
        as?: Token;
        typeExpression?: TypeExpression;
    }) {
        super();
        this.tokens = {
            name: options.name,
            equals: options.equals,
            as: options.as
        };
        this.defaultValue = options.defaultValue;
        this.typeExpression = options.typeExpression;
        util.setBounds(this,
            this.tokens.name,
            this.tokens.as,
            this.typeExpression,
            this.tokens.equals,
            this.defaultValue
        );
    }

    public readonly kind = AstNodeKind.FunctionParameterExpression;

    readonly tokens: {
        readonly name: Identifier;
        readonly equals?: Token;
        readonly as?: Token;
    };

    public readonly defaultValue?: Expression;
    public readonly typeExpression?: TypeExpression;

    /**
     * If this parameter has a type designator (i.e. `name$`) and an `as` type that doesn't match it (i.e. `name$ as integer`),
     * get the type the designator implies. The device compiler rejects such a mismatch, so the designator wins:
     * it determines the parameter's type, and the conflicting `as` clause is dropped at transpile.
     * Parameters of function type annotations (i.e. `callback as function(name$ as integer) as void`) are never emitted, so they are ignored.
     * @returns the designator's type when it conflicts with the declared `as` type, otherwise `undefined`
     */
    public getMismatchedTypeDesignatorType(): BscType | undefined {
        if (!this.typeExpression || isTypedFunctionTypeExpression(this.parent)) {
            return undefined;
        }
        const designatorType = util.getTypeDesignatorType(this.tokens.name?.text);
        if (!designatorType) {
            return undefined;
        }
        const declaredType = this.typeExpression.getName(ParseMode.BrighterScript);
        if (declaredType?.toLowerCase() === designatorType.toString()) {
            return undefined;
        }
        return designatorType;
    }

    public getType(options: GetTypeOptions) {
        const docs = getFunctionDocs(this.parent);
        const paramName = this.tokens.name.text;

        //a type designator that conflicts with the `as` type wins, since that's what the device uses
        let paramTypeFromCode = this.getMismatchedTypeDesignatorType() ??
            this.typeExpression?.getType({ ...options, flags: SymbolTypeFlag.typetime, typeChain: undefined }) ??
            util.getDefaultTypeFromValueType(this.defaultValue?.getType({ ...options, flags: SymbolTypeFlag.runtime, typeChain: undefined }));
        if (isInvalidType(paramTypeFromCode) || isVoidType(paramTypeFromCode)) {
            paramTypeFromCode = undefined;
        }
        const paramTypeFromDoc = docs.getParamBscType(paramName, { ...options, fullName: paramName, typeChain: undefined, tableProvider: () => this.getSymbolTable() });
        const paramType = util.chooseTypeFromCodeOrDocComment(paramTypeFromCode, paramTypeFromDoc, options) ?? DynamicType.instance;

        const docDescription = docs.getParam(paramName)?.description;
        if (docDescription) {
            options.data = options.data ?? createExtraSymbolData();
            options.data.description = docDescription;
        }
        options.typeChain?.push(new TypeChainEntry({ name: paramName, type: paramType, data: options.data, astNode: this }));
        return paramType;
    }

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    public transpile(state: BrsTranspileState) {
        let result: TranspileResult = [
            //name
            state.transpileToken(this.tokens.name)
        ];
        //default value
        if (this.defaultValue) {
            result.push(' = ');
            result.push(this.defaultValue.transpile(state));
        }
        //type declaration (omitted when it conflicts with the type designator, since the device rejects that and the designator wins)
        if (this.typeExpression && !state.options.removeParameterTypes && !this.getMismatchedTypeDesignatorType()) {
            result.push(' ');
            result.push(state.transpileToken(this.tokens.as, 'as'));
            result.push(' ');
            result.push(
                ...(this.typeExpression?.transpile(state) ?? [])
            );
        }

        return result;
    }

    public getTypedef(state: BrsTranspileState): TranspileResult {
        const results = [this.tokens.name.text] as TranspileResult;

        if (this.defaultValue) {
            results.push(' = ', ...(this.defaultValue.getTypedef(state) ?? this.defaultValue.transpile(state)));
        }

        if (this.typeExpression) {
            results.push(' as ', ...this.typeExpression.getTypedef(state));
        }

        return results;
    }

    walk(visitor: WalkVisitor, options: WalkOptions) {
        // eslint-disable-next-line no-bitwise
        if (options.walkMode & InternalWalkMode.walkExpressions) {
            walk(this, 'defaultValue', visitor, options);
            walk(this, 'typeExpression', visitor, options);
        }
    }

    get leadingTrivia(): Token[] {
        return this.tokens.name.leadingTrivia;
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.tokenToSourceNodeWithTrivia(this.tokens.name),
            state.tokenToSourceNodeWithTrivia(this.tokens.equals, ' '),
            state.nodeToSourceNode(this.defaultValue, ' '),
            state.tokenToSourceNodeWithTrivia(this.tokens.as, ' '),
            state.nodeToSourceNode(this.typeExpression, ' ')
        );
    }

    public clone() {
        return this.finalizeClone(
            new FunctionParameterExpression({
                name: util.cloneToken(this.tokens.name),
                as: util.cloneToken(this.tokens.as),
                typeExpression: this.typeExpression?.clone(),
                equals: util.cloneToken(this.tokens.equals),
                defaultValue: this.defaultValue?.clone()
            }),
            ['typeExpression', 'defaultValue']
        );
    }
}

export class DottedGetExpression extends Expression {
    constructor(options: {
        obj: Expression;
        name: Identifier;
        /**
         * Can either be `.`, or `?.` for optional chaining - defaults in transpile to '.'
         */
        dot?: Token;
    }) {
        super();
        this.tokens = {
            name: options.name,
            dot: options.dot
        };
        this.obj = options.obj;

        util.setBounds(this, this.obj, this.tokens.dot, this.tokens.name);
    }

    readonly tokens: {
        readonly name: Identifier;
        readonly dot?: Token;
    };
    readonly obj: Expression;

    /**
     * @deprecated use `tokens.name` instead
     */
    public get name(): Identifier {
        return this.tokens.name;
    }

    /**
     * @deprecated use `tokens.dot` instead
     */
    public get dot(): Token | undefined {
        return this.tokens.dot;
    }

    public readonly kind = AstNodeKind.DottedGetExpression;

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    /** `a.b` -> `a` */
    public get previousInChain() {
        return this.obj;
    }

    transpile(state: BrsTranspileState) {
        //if the callee starts with a namespace name, transpile the name
        if (state.file.calleeStartsWithNamespace(this)) {
            return [
                ...state.transpileLeadingCommentsForAstNode(this),
                state.sourceNode(this, this.getName(ParseMode.BrightScript))
            ];
        } else {
            return [
                ...this.obj.transpile(state),
                state.transpileToken(this.tokens.dot, '.'),
                state.transpileToken(this.tokens.name)
            ];
        }
    }

    getTypedef(state: BrsTranspileState) {
        //always transpile the dots for typedefs
        return [
            ...(this.obj.getTypedef ? this.obj.getTypedef(state) : this.obj.transpile(state)),
            state.transpileToken(this.tokens.dot),
            state.transpileToken(this.tokens.name)
        ];
    }

    walk(visitor: WalkVisitor, options: WalkOptions) {
        if (options.walkMode & InternalWalkMode.walkExpressions) {
            walk(this, 'obj', visitor, options);
        }
    }

    getType(options: GetTypeOptions) {
        const objType = this.obj?.getType(options);
        let result = objType?.getMemberType(this.tokens.name?.text, options);

        if (util.isClassUsedAsFunction(result, this, options)) {
            // treat this class constructor as a function
            result = FunctionType.instance;
        }
        options.typeChain?.push(new TypeChainEntry({
            name: this.tokens.name?.text,
            type: result,
            data: options.data,
            locatable: this.tokens.name,
            astNode: this
        }));
        if (result ||
            options.flags & SymbolTypeFlag.typetime ||
            (isPrimitiveType(objType) || isCallableType(objType))) {
            // All types should be known at typeTime, or the obj is well known
            return result;
        }
        // It is possible at runtime that a value has been added dynamically to an object, or something
        // TODO: maybe have a strict flag on this?
        return DynamicType.instance;
    }

    getName(parseMode: ParseMode) {
        return util.getAllDottedGetPartsAsString(this, parseMode);
    }

    get leadingTrivia(): Token[] {
        return this.obj.leadingTrivia;
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.nodeToSourceNode(this.obj),
            state.tokenToSourceNodeWithTrivia(this.tokens.dot),
            state.tokenToSourceNodeWithTrivia(this.tokens.name)
        );
    }

    public clone() {
        return this.finalizeClone(
            new DottedGetExpression({
                obj: this.obj?.clone(),
                dot: util.cloneToken(this.tokens.dot),
                name: util.cloneToken(this.tokens.name)
            }),
            ['obj']
        );
    }
}

export class XmlAttributeGetExpression extends Expression {
    constructor(options: {
        obj: Expression;
        /**
         * Can either be `@`, or `?@` for optional chaining - defaults to '@'
         */
        at?: Token;
        name: Identifier;
    }) {
        super();
        this.obj = options.obj;
        this.tokens = { at: options.at, name: options.name };
        util.setBounds(this, this.obj, this.tokens.at, this.tokens.name);
    }

    public readonly kind = AstNodeKind.XmlAttributeGetExpression;

    public readonly tokens: {
        name: Identifier;
        at?: Token;
    };

    public readonly obj: Expression;

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    /** `a@b` -> `a` */
    public get previousInChain() {
        return this.obj;
    }

    transpile(state: BrsTranspileState) {
        return [
            ...this.obj.transpile(state),
            state.transpileToken(this.tokens.at, '@'),
            state.transpileToken(this.tokens.name)
        ];
    }

    walk(visitor: WalkVisitor, options: WalkOptions) {
        if (options.walkMode & InternalWalkMode.walkExpressions) {
            walk(this, 'obj', visitor, options);
        }
    }

    get leadingTrivia(): Token[] {
        return this.obj.leadingTrivia;
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.nodeToSourceNode(this.obj),
            state.tokenToSourceNodeWithTrivia(this.tokens.at),
            state.tokenToSourceNodeWithTrivia(this.tokens.name)
        );
    }

    public clone() {
        return this.finalizeClone(
            new XmlAttributeGetExpression({
                obj: this.obj?.clone(),
                at: util.cloneToken(this.tokens.at),
                name: util.cloneToken(this.tokens.name)
            }),
            ['obj']
        );
    }
}

export class IndexedGetExpression extends Expression {
    constructor(options: {
        obj: Expression;
        indexes: Expression[];
        /**
         * Can either be `[` or `?[`. If `?.[` is used, this will be `[` and `optionalChainingToken` will be `?.` - defaults to '[' in transpile
         */
        openingSquare?: Token;
        closingSquare?: Token;
        questionDot?: Token;//  ? or ?.
        /**
         * The `.` in `obj.[index]` (an alternate syntax for `obj[index]`)
         */
        dot?: Token;
        /**
         * The commas between the indexes, where `commas[i]` is the comma after `indexes[i]`
         */
        commas?: Token[];
    }) {
        super();
        this.tokens = {
            openingSquare: options.openingSquare,
            closingSquare: options.closingSquare,
            questionDot: options.questionDot,
            dot: options.dot,
            commas: options.commas
        };
        this.obj = options.obj;
        this.indexes = options.indexes;
        util.setBounds(this,
            this.obj,
            this.tokens.openingSquare,
            this.tokens.questionDot,
            this.tokens.openingSquare,
            ...this.indexes ?? [],
            this.tokens.closingSquare
        );
    }

    public readonly kind = AstNodeKind.IndexedGetExpression;

    public readonly obj: Expression;
    public readonly indexes: Expression[];

    readonly tokens: {
        /**
         * Can either be `[` or `?[`. If `?.[` is used, this will be `[` and `optionalChainingToken` will be `?.` - defaults to '[' in transpile
         */
        readonly openingSquare?: Token;
        readonly closingSquare?: Token;
        readonly questionDot?: Token; //  ? or ?.
        /**
         * The `.` in `obj.[index]` (an alternate syntax for `obj[index]`)
         */
        readonly dot?: Token;
        /**
         * The commas between the indexes, where `commas[i]` is the comma after `indexes[i]`
         */
        readonly commas?: Token[];
    };

    /**
     * @deprecated use `tokens.questionDot` instead
     */
    public get questionDotToken(): Token | undefined {
        return this.tokens.questionDot;
    }

    /**
     * @deprecated use `tokens.openingSquare` instead
     */
    public get openingSquare(): Token | undefined {
        return this.tokens.openingSquare;
    }

    /**
     * @deprecated use `indexes[0]` instead
     */
    public get index(): Expression | undefined {
        return this.indexes?.[0];
    }

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    /** `a[i]` -> `a` (not the index) */
    public get previousInChain() {
        return this.obj;
    }

    transpile(state: BrsTranspileState) {
        const result = [];
        result.push(
            ...this.obj.transpile(state),
            this.tokens.questionDot ? state.transpileToken(this.tokens.questionDot) : '',
            state.transpileToken(this.tokens.openingSquare, '[')
        );
        for (let i = 0; i < this.indexes.length; i++) {
            //add comma between indexes
            if (i > 0) {
                result.push(', ');
            }
            let index = this.indexes[i];
            result.push(
                ...(index?.transpile(state) ?? [])
            );
        }
        result.push(
            state.transpileToken(this.tokens.closingSquare, ']')
        );
        return result;
    }

    walk(visitor: WalkVisitor, options: WalkOptions) {
        if (options.walkMode & InternalWalkMode.walkExpressions) {
            walk(this, 'obj', visitor, options);
            walkArray(this.indexes, visitor, options, this);
        }
    }

    getType(options: GetTypeOptions): BscType {
        const objType = this.obj.getType(options);
        if (isArrayType(objType)) {
            // This is used on an array. What is the default type of that array?
            return objType.defaultType;
        }
        return super.getType(options);
    }

    get leadingTrivia(): Token[] {
        return this.obj.leadingTrivia;
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.nodeToSourceNode(this.obj),
            state.tokenToSourceNodeWithTrivia(this.tokens.questionDot),
            state.tokenToSourceNodeWithTrivia(this.tokens.dot),
            state.tokenToSourceNodeWithTrivia(this.tokens.openingSquare),
            state.nodesToSourceNode(this.indexes, this.tokens.commas, ', '),
            state.tokenToSourceNodeWithTrivia(this.tokens.closingSquare)
        );
    }

    public clone() {
        return this.finalizeClone(
            new IndexedGetExpression({
                commas: this.tokens.commas?.map(x => util.cloneToken(x)),
                obj: this.obj?.clone(),
                questionDot: util.cloneToken(this.tokens.questionDot),
                dot: util.cloneToken(this.tokens.dot),
                openingSquare: util.cloneToken(this.tokens.openingSquare),
                indexes: this.indexes?.map(x => x?.clone()),
                closingSquare: util.cloneToken(this.tokens.closingSquare)
            }),
            ['obj', 'indexes']
        );
    }
}

export class GroupingExpression extends Expression {
    constructor(options: {
        leftParen?: Token;
        rightParen?: Token;
        expression: Expression;
    }) {
        super();
        this.tokens = {
            rightParen: options.rightParen,
            leftParen: options.leftParen
        };
        this.expression = options.expression;
        util.setBounds(this, this.tokens.leftParen, this.expression, this.tokens.rightParen);
    }

    public readonly tokens: {
        readonly leftParen?: Token;
        readonly rightParen?: Token;
    };
    public readonly expression: Expression;

    public readonly kind = AstNodeKind.GroupingExpression;

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    transpile(state: BrsTranspileState) {
        if (isTypecastExpression(this.expression)) {
            return this.expression.transpile(state);
        }
        return [
            state.transpileToken(this.tokens.leftParen, '('),
            ...this.expression.transpile(state),
            state.transpileToken(this.tokens.rightParen, ')')
        ];
    }

    walk(visitor: WalkVisitor, options: WalkOptions) {
        if (options.walkMode & InternalWalkMode.walkExpressions) {
            walk(this, 'expression', visitor, options);
        }
    }

    getType(options: GetTypeOptions) {
        return this.expression.getType(options);
    }

    get leadingTrivia(): Token[] {
        return this.tokens.leftParen?.leadingTrivia;
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.tokenToSourceNodeWithTrivia(this.tokens.leftParen),
            state.nodeToSourceNode(this.expression),
            state.tokenToSourceNodeWithTrivia(this.tokens.rightParen)
        );
    }

    public clone() {
        return this.finalizeClone(
            new GroupingExpression({
                leftParen: util.cloneToken(this.tokens.leftParen),
                expression: this.expression?.clone(),
                rightParen: util.cloneToken(this.tokens.rightParen)
            }),
            ['expression']
        );
    }
}

export class LiteralExpression extends Expression {
    constructor(options: {
        value: Token;
    }) {
        super();
        this.tokens = {
            value: options.value
        };
        util.setBounds(this, this.tokens.value);
    }

    public readonly tokens: {
        readonly value: Token;
    };

    public readonly kind = AstNodeKind.LiteralExpression;

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    public getType(options?: GetTypeOptions) {
        return util.tokenToBscType(this.tokens.value);
    }

    transpile(state: BrsTranspileState) {
        let text: string;
        if (this.tokens.value.kind === TokenKind.TemplateStringQuasi) {
            //wrap quasis with quotes (and escape inner quotemarks)
            text = `"${this.tokens.value.text.replace(/"/g, '""')}"`;

        } else if (this.tokens.value.kind === TokenKind.StringLiteral) {
            text = this.tokens.value.text;
            //add trailing quotemark if it's missing. We will have already generated a diagnostic for this.
            if (text.endsWith('"') === false) {
                text += '"';
            }
        } else {
            text = this.tokens.value.text;
        }

        return [
            state.transpileToken({ ...this.tokens.value, text: text })
        ];
    }

    walk(visitor: WalkVisitor, options: WalkOptions) {
        //nothing to walk
    }

    get leadingTrivia(): Token[] {
        return this.tokens.value.leadingTrivia;
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.tokenToSourceNodeWithTrivia(this.tokens.value);
    }

    public clone() {
        return this.finalizeClone(
            new LiteralExpression({
                value: util.cloneToken(this.tokens.value)
            })
        );
    }
}

/**
 * The print statement can have a mix of expressions and separators. These separators represent actual output to the screen,
 * so this AstNode represents those separators (comma, semicolon, and whitespace)
 */
export class PrintSeparatorExpression extends Expression {
    constructor(options: {
        separator: PrintSeparatorToken;
    }) {
        super();
        this.tokens = {
            separator: options.separator
        };
        util.setBounds(this, this.tokens.separator);
    }

    public readonly tokens: {
        readonly separator: PrintSeparatorToken;
    };

    public readonly kind = AstNodeKind.PrintSeparatorExpression;

    public startPosition: number;
    public endPosition: number;
    public sourceInfo: SourceInfo | undefined;

    transpile(state: BrsTranspileState) {
        return [
            util.getLeadingWhitespace(this.tokens.separator),
            ...state.transpileToken(this.tokens.separator)
        ];
    }

    walk(visitor: WalkVisitor, options: WalkOptions) {
        //nothing to walk
    }

    get leadingTrivia(): Token[] {
        return this.tokens.separator.leadingTrivia;
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.tokenToSourceNodeWithTrivia(this.tokens.separator);
    }

    public clone() {
        return new PrintSeparatorExpression({
            separator: util.cloneToken(this.tokens?.separator)
        });
    }
}


/**
 * This is a special expression only used within template strings. It exists so we can prevent producing lots of empty strings
 * during template string transpile by identifying these expressions explicitly and skipping the bslib_toString around them
 */
export class EscapedCharCodeLiteralExpression extends Expression {
    constructor(options: {
        value: Token & { charCode: number };
    }) {
        super();
        this.tokens = { value: options.value };
        util.setBounds(this, this.tokens.value);
    }

    public readonly kind = AstNodeKind.EscapedCharCodeLiteralExpression;

    public readonly tokens: {
        readonly value: Token & { charCode: number };
    };

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    transpile(state: BrsTranspileState) {
        return [
            state.sourceNode(this, `chr(${this.tokens.value.charCode})`)
        ];
    }

    walk(visitor: WalkVisitor, options: WalkOptions) {
        //nothing to walk
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.tokenToSourceNodeWithTrivia(this.tokens.value);
    }

    public clone() {
        return this.finalizeClone(
            new EscapedCharCodeLiteralExpression({
                value: util.cloneToken(this.tokens.value)
            })
        );
    }
}

export class ArrayLiteralExpression extends Expression {
    constructor(options: {
        elements: Array<Expression>;
        open?: Token;
        close?: Token;
        /**
         * The commas between the elements, where `commas[i]` is the comma after `elements[i]` (elements separated by newlines have no comma)
         */
        commas?: Token[];
    }) {
        super();
        this.tokens = {
            open: options.open,
            close: options.close,
            commas: options.commas
        };
        this.elements = options.elements;
        util.setBounds(this, this.tokens.open, this.elements, this.tokens.close);
    }

    public readonly elements: Array<Expression>;

    public readonly tokens: {
        readonly open?: Token;
        readonly close?: Token;
        /**
         * The commas between the elements, where `commas[i]` is the comma after `elements[i]` (elements separated by newlines have no comma)
         */
        readonly commas?: Token[];
    };

    public readonly kind = AstNodeKind.ArrayLiteralExpression;

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    transpile(state: BrsTranspileState) {
        let result: TranspileResult = [];
        result.push(
            state.transpileToken(this.tokens.open, '[')
        );
        let hasChildren = this.elements.length > 0;
        state.blockDepth++;

        for (let i = 0; i < this.elements.length; i++) {
            let previousElement = this.elements[i - 1];
            let element = this.elements[i];

            if (util.isLeadingCommentOnSameLine(previousElement ?? this.tokens.open, element)) {
                result.push(' ');
            } else {
                result.push(
                    '\n',
                    state.indent()
                );
            }
            result.push(
                ...element.transpile(state)
            );
        }
        state.blockDepth--;
        //add a newline between open and close if there are elements
        const lastLocatable = this.elements[this.elements.length - 1] ?? this.tokens.open;
        result.push(...state.transpileEndBlockToken(lastLocatable, this.tokens.close, ']', hasChildren));

        return result;
    }

    walk(visitor: WalkVisitor, options: WalkOptions) {
        if (options.walkMode & InternalWalkMode.walkExpressions) {
            walkArray(this.elements, visitor, options, this);
        }
    }

    getType(options: GetTypeOptions): BscType {
        const innerTypes: BscType[] = [];
        for (const element of this.elements) {
            const type = element.getType(options);
            //a spread array contributes its element types, not the array type itself
            if (isSpreadExpression(element) && isArrayType(type)) {
                innerTypes.push(...type.innerTypes);
            } else {
                innerTypes.push(type);
            }
        }
        return new ArrayType(...innerTypes);
    }
    get leadingTrivia(): Token[] {
        return this.tokens.open?.leadingTrivia;
    }

    get endTrivia(): Token[] {
        return this.tokens.close?.leadingTrivia;
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.tokenToSourceNodeWithTrivia(this.tokens.open),
            state.nodesToSourceNode(this.elements, this.tokens.commas, ', '),
            state.tokenToSourceNodeWithTrivia(this.tokens.close)
        );
    }

    public clone() {
        return this.finalizeClone(
            new ArrayLiteralExpression({
                commas: this.tokens.commas?.map(x => util.cloneToken(x)),
                elements: this.elements?.map(e => e?.clone()),
                open: util.cloneToken(this.tokens.open),
                close: util.cloneToken(this.tokens.close)
            }),
            ['elements']
        );
    }
}

export class AAMemberExpression extends Expression {
    constructor(options: {
        key: Token;
        colon?: Token;
        /** The expression evaluated to determine the member's initial value. */
        value: Expression;
        comma?: Token;
    }) {
        super();
        this.tokens = {
            key: options.key,
            colon: options.colon,
            comma: options.comma
        };
        this.value = options.value;
        util.setBounds(this, this.tokens.key, this.tokens.colon, this.value);
    }

    public readonly kind = AstNodeKind.AAMemberExpression;

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    public readonly tokens: {
        readonly key: Token;
        readonly colon?: Token;
        readonly comma?: Token;
    };

    /** The expression evaluated to determine the member's initial value. */
    public readonly value: Expression;

    transpile(state: BrsTranspileState) {
        return [];
    }

    walk(visitor: WalkVisitor, options: WalkOptions) {
        walk(this, 'value', visitor, options);
    }

    getType(options: GetTypeOptions): BscType {
        return this.value.getType(options);
    }

    get leadingTrivia(): Token[] {
        return this.tokens.key.leadingTrivia;
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.tokenToSourceNodeWithTrivia(this.tokens.key),
            state.tokenToSourceNodeWithTrivia(this.tokens.colon),
            state.nodeToSourceNode(this.value, ' '),
            state.tokenToSourceNodeWithTrivia(this.tokens.comma)
        );
    }

    public clone() {
        return this.finalizeClone(
            new AAMemberExpression({
                key: util.cloneToken(this.tokens.key),
                colon: util.cloneToken(this.tokens.colon),
                value: this.value?.clone(),
                comma: util.cloneToken(this.tokens.comma)
            }),
            ['value']
        );
    }
}

export class AAIndexedMemberExpression extends Expression {
    constructor(options: {
        leftBracket?: Token;
        key: Expression;
        rightBracket?: Token;
        colon?: Token;
        /** The expression evaluated to determine the member's initial value. */
        value: Expression;
        comma?: Token;
    }) {
        super();
        this.key = options.key;
        this.tokens = {
            leftBracket: options.leftBracket,
            rightBracket: options.rightBracket,
            colon: options.colon,
            comma: options.comma
        };
        this.value = options.value;
        util.setBounds(this, this.tokens.leftBracket, this.key, this.tokens.rightBracket, this.tokens.colon, this.value, this.tokens.comma);
    }

    public readonly tokens: {
        readonly leftBracket?: Token;
        readonly rightBracket?: Token;
        readonly colon?: Token;
        readonly comma?: Token;
    };

    public key: Expression;
    /** The expression evaluated to determine the member's initial value. */
    public value: Expression;


    public readonly kind = AstNodeKind.AAIndexedMemberExpression;

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    transpile(state: BrsTranspileState) {
        return [];
    }

    walk(visitor: WalkVisitor, options: WalkOptions) {
        walk(this, 'key', visitor, options);
        walk(this, 'value', visitor, options);
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.tokenToSourceNodeWithTrivia(this.tokens.leftBracket),
            state.nodeToSourceNode(this.key),
            state.tokenToSourceNodeWithTrivia(this.tokens.rightBracket),
            state.tokenToSourceNodeWithTrivia(this.tokens.colon),
            state.nodeToSourceNode(this.value, ' '),
            state.tokenToSourceNodeWithTrivia(this.tokens.comma)
        );
    }

    public clone() {
        return this.finalizeClone(
            new AAIndexedMemberExpression({
                leftBracket: util.cloneToken(this.tokens.leftBracket),
                key: this.key?.clone(),
                rightBracket: util.cloneToken(this.tokens.rightBracket),
                colon: util.cloneToken(this.tokens.colon),
                value: this.value?.clone(),
                comma: util.cloneToken(this.tokens.comma)
            }),
            ['key', 'value']
        );
    }
}

export class AALiteralExpression extends Expression {
    constructor(options: {
        readonly elements: Array<AAMemberExpression | AAIndexedMemberExpression | SpreadExpression>;
        readonly open?: Token;
        readonly close?: Token;
    }
    ) {
        super();
        this.tokens = {
            open: options.open,
            close: options.close
        };
        this.elements = options.elements;
        util.setBounds(this, this.tokens.open, this.elements, this.tokens.close);
    }

    public readonly elements: Array<AAMemberExpression | AAIndexedMemberExpression | SpreadExpression>;
    public readonly tokens: {
        readonly open?: Token;
        readonly close?: Token;
    };

    public readonly kind = AstNodeKind.AALiteralExpression;

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    transpile(state: BrsTranspileState) {
        let result: TranspileResult = [];
        //open curly
        result.push(
            state.transpileToken(this.tokens.open, '{')
        );
        state.blockDepth++;
        //the most recently transpiled member (spread members are skipped, so this is not necessarily `elements[i - 1]`)
        let previousElement: AAMemberExpression | AAIndexedMemberExpression | undefined;
        for (const element of this.elements) {
            //spread members are lowered to statements before transpile; any left over were already flagged by validation
            if (isSpreadExpression(element)) {
                continue;
            }

            if (!previousElement) {
                //add newline if the first child isn't a comment starting on the same line as opening curly
                if (!util.isLeadingCommentOnSameLine(this.tokens.open, element)) {
                    result.push('\n');
                }
            } else if (!util.isLeadingCommentOnSameLine(previousElement, element)) {
                //add a newline between members (skipped when this member is a same-line comment)
                result.push('\n');
            }

            //don't indent if comment is same-line
            if (util.isLeadingCommentOnSameLine(this.tokens.open, element) ||
                util.isLeadingCommentOnSameLine(previousElement, element)) {
                result.push(' ');
            } else {
                //indent line
                result.push(state.indent());
            }

            //key
            if (isAAIndexedMemberExpression(element)) {
                //computed key: transpile the resolved expression (pre-transpile overrides it to a literal)
                result.push(...element.key.transpile(state));
            } else {
                result.push(
                    state.transpileToken(element.tokens.key)
                );
            }
            //colon
            result.push(
                state.transpileToken(element.tokens.colon, ':'),
                ' '
            );
            //value
            result.push(...element.value.transpile(state));

            previousElement = element;
        }
        state.blockDepth--;

        const hasChildren = !!previousElement;
        result.push(...state.transpileEndBlockToken(previousElement ?? this.tokens.open, this.tokens.close, '}', hasChildren));

        return result;
    }

    walk(visitor: WalkVisitor, options: WalkOptions) {
        if (options.walkMode & InternalWalkMode.walkExpressions) {
            walkArray(this.elements, visitor, options, this);
        }
    }

    getType(options: GetTypeOptions): BscType {
        const resultType = new AssociativeArrayType();
        resultType.addBuiltInInterfaces();
        //once a spread is involved, a later key replaces an earlier one (as it does at runtime) instead of widening it
        let sawSpread = false;
        const setMember = (name: string, data: ExtraSymbolData, type: BscType) => {
            if (sawSpread) {
                resultType.getMemberTable().removeSymbol(name);
            }
            resultType.addMember(name, data, type, SymbolTypeFlag.runtime);
        };
        for (const element of this.elements) {
            if (isAAMemberExpression(element)) {
                let memberName = element.tokens?.key?.text ?? '';
                if (element.tokens.key.kind === TokenKind.StringLiteral) {
                    memberName = memberName.replace(/"/g, ''); // remove quotes if it was a stringLiteral
                }
                if (memberName) {
                    setMember(memberName, { definingNode: element }, element.getType(options));
                }
            } else if (isSpreadExpression(element)) {
                //a spread contributes the known members of the AA or interface being spread
                sawSpread = true;
                const spreadType = element.getType(options);
                let members: BscSymbol[] = [];
                if (isAssociativeArrayType(spreadType)) {
                    //own members only: the built-in roAssociativeArray methods already come from addBuiltInInterfaces
                    members = spreadType.getMemberTable().getOwnSymbols(SymbolTypeFlag.runtime);
                } else if (isInterfaceType(spreadType)) {
                    members = spreadType.getMemberTable().getAllSymbols(SymbolTypeFlag.runtime);
                }
                for (const member of members) {
                    setMember(member.name, member.data, member.type);
                }
            }
        }
        return resultType;
    }

    public get leadingTrivia(): Token[] {
        return this.tokens.open?.leadingTrivia;
    }

    public get endTrivia(): Token[] {
        return this.tokens.close?.leadingTrivia;
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.tokenToSourceNodeWithTrivia(this.tokens.open),
            state.statementsToSourceNode(this.elements),
            state.tokenToSourceNodeWithTrivia(this.tokens.close, state.newline)
        );
    }

    public clone() {
        return this.finalizeClone(
            new AALiteralExpression({
                elements: this.elements?.map(e => e?.clone()),
                open: util.cloneToken(this.tokens.open),
                close: util.cloneToken(this.tokens.close)
            }),
            ['elements']
        );
    }
}

export class SpreadExpression extends Expression {
    constructor(options: {
        dotDotDot: Token;
        expression: Expression;
        /**
         * The comma after this spread, when it's a member of an AA literal (i.e. `{ ...a, b: 1 }`). Arrays and calls keep their commas themselves
         */
        comma?: Token;
    }) {
        super();
        this.tokens = {
            dotDotDot: options.dotDotDot,
            comma: options.comma
        };
        this.expression = options.expression;
        util.setBounds(this, this.tokens.dotDotDot, this.expression);
    }

    public readonly kind = AstNodeKind.SpreadExpression;

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    public readonly tokens: {
        readonly dotDotDot: Token;
        /**
         * The comma after this spread, when it's a member of an AA literal (i.e. `{ ...a, b: 1 }`). Arrays and calls keep their commas themselves
         */
        readonly comma?: Token;
    };

    public readonly expression: Expression;

    transpile(state: BrsTranspileState) {
        return this.expression.transpile(state);
    }

    walk(visitor: WalkVisitor, options: WalkOptions) {
        if (options.walkMode & InternalWalkMode.walkExpressions) {
            walk(this, 'expression', visitor, options);
        }
    }

    getType(options: GetTypeOptions): BscType {
        return this.expression.getType(options);
    }

    public get leadingTrivia(): Token[] {
        return this.tokens.dotDotDot?.leadingTrivia;
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.tokenToSourceNodeWithTrivia(this.tokens.dotDotDot),
            state.nodeToSourceNode(this.expression),
            state.tokenToSourceNodeWithTrivia(this.tokens.comma)
        );
    }

    public clone() {
        return this.finalizeClone(
            new SpreadExpression({
                dotDotDot: util.cloneToken(this.tokens.dotDotDot),
                comma: util.cloneToken(this.tokens.comma),
                expression: this.expression?.clone()
            }),
            ['expression']
        );
    }
}

export class UnaryExpression extends Expression {
    constructor(options: {
        operator: Token;
        right: Expression;
    }) {
        super();
        this.tokens = {
            operator: options.operator
        };
        this.right = options.right;
        util.setBounds(this, this.tokens.operator, this.right);
    }

    public readonly kind = AstNodeKind.UnaryExpression;

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    public readonly tokens: {
        readonly operator: Token;
    };
    public readonly right: Expression;

    transpile(state: BrsTranspileState) {
        let separatingWhitespace: string | undefined;
        if (isVariableExpression(this.right)) {
            separatingWhitespace = util.getLeadingWhitespace(this.right.tokens.name);
        } else if (isLiteralExpression(this.right)) {
            separatingWhitespace = util.getLeadingWhitespace(this.right.tokens.value);
        } else {
            separatingWhitespace = ' ';
        }

        return [
            state.transpileToken(this.tokens.operator),
            separatingWhitespace,
            ...this.right.transpile(state)
        ];
    }

    walk(visitor: WalkVisitor, options: WalkOptions) {
        if (options.walkMode & InternalWalkMode.walkExpressions) {
            walk(this, 'right', visitor, options);
        }
    }

    getType(options: GetTypeOptions): BscType {
        return util.unaryOperatorResultType(this.tokens.operator, this.right.getType(options));
    }

    public get leadingTrivia(): Token[] {
        return this.tokens.operator.leadingTrivia;
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.tokenToSourceNodeWithTrivia(this.tokens.operator),
            //`not` is a word, so it must be separated from its operand
            state.nodeToSourceNode(this.right, this.tokens.operator?.kind === TokenKind.Not ? ' ' : '')
        );
    }

    public clone() {
        return this.finalizeClone(
            new UnaryExpression({
                operator: util.cloneToken(this.tokens.operator),
                right: this.right?.clone()
            }),
            ['right']
        );
    }
}

export class VariableExpression extends Expression {
    constructor(options: {
        name: Identifier;
    }) {
        super();
        this.tokens = {
            name: options.name
        };
        util.setBounds(this, this.tokens.name);
    }

    public readonly tokens: {
        readonly name: Identifier;
    };

    public readonly kind = AstNodeKind.VariableExpression;

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    /**
     * @deprecated use `tokens.name` instead
     */
    public get name(): Identifier {
        return this.tokens.name;
    }

    public getName(parseMode?: ParseMode) {
        return this.tokens.name.text;
    }

    transpile(state: BrsTranspileState) {
        let result: TranspileResult = [];
        const namespace = this.findAncestor<NamespaceStatement>(isNamespaceStatement);
        //if the callee is the name of a known namespace function (but not a namespaced const's reference to the outer symbol of the same name)
        if (namespace && !util.getSelfNamedConstOfInitializer(this) && util.isCalleeMemberOfNamespace(this.tokens.name.text, this, namespace)) {
            result.push(
                //transpile leading comments since the token isn't being transpiled directly
                ...state.transpileLeadingCommentsForAstNode(this),
                state.sourceNode(this, [
                    namespace.getName(ParseMode.BrightScript),
                    '_',
                    this.getName(ParseMode.BrightScript)
                ])
            );
            //transpile  normally
        } else {
            result.push(
                state.transpileToken(this.tokens.name)
            );
        }
        return result;
    }

    getTypedef(state: BrsTranspileState) {
        return [
            state.transpileToken(this.tokens.name)
        ];
    }

    walk(visitor: WalkVisitor, options: WalkOptions) {
        //nothing to walk
    }


    getType(options: GetTypeOptions) {
        let resultType: BscType = util.tokenToBscType(this.tokens.name);
        const nameKey = this.getName();
        if (!resultType) {
            //a namespaced const can't refer to itself by name (i.e. `namespace promises: const chain = chain`), so look up the outer symbol instead
            const getTable = util.getSelfNamedConstOfInitializer(this) ? () => this.getRoot().getSymbolTable() : () => this.getSymbolTable();
            const symbolTable = getTable();
            resultType = symbolTable?.getSymbolType(nameKey, {
                ...options,
                statementIndex: this.statementIndex,
                fullName: nameKey,
                tableProvider: getTable
            });

            if (util.isClassUsedAsFunction(resultType, this, options)) {
                resultType = FunctionType.instance;
            }

        }
        options?.typeChain?.push(new TypeChainEntry({ name: nameKey, type: resultType, data: options.data, astNode: this }));
        return resultType;
    }

    get leadingTrivia(): Token[] {
        return this.tokens.name.leadingTrivia;
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.tokenToSourceNodeWithTrivia(this.tokens.name);
    }

    public clone() {
        return this.finalizeClone(
            new VariableExpression({
                name: util.cloneToken(this.tokens.name)
            })
        );
    }
}

export class SourceLiteralExpression extends Expression {
    constructor(options: {
        value: Token;
    }) {
        super();
        this.tokens = {
            value: options.value
        };
        util.setBounds(this, this.tokens.value);
    }

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    public readonly kind = AstNodeKind.SourceLiteralExpression;

    public readonly tokens: {
        readonly value: Token;
    };

    /**
     * Find the index of the function in its parent
     */
    private findFunctionIndex(parentFunction: FunctionExpression, func: FunctionExpression) {
        let index = -1;
        parentFunction.findChild((node) => {
            if (isFunctionExpression(node)) {
                index++;
                if (node === func) {
                    return true;
                }
            }
        }, {
            walkMode: WalkMode.visitAllRecursive
        });
        return index;
    }

    private getFunctionName(state: BrsTranspileState, parseMode: ParseMode) {
        let func = this.findAncestor(isFunctionExpression);
        let nameParts = [] as TranspileResult;
        let parentFunction: FunctionExpression;
        while ((parentFunction = func.findAncestor<FunctionExpression>(isFunctionExpression))) {
            let index = this.findFunctionIndex(parentFunction, func);
            nameParts.unshift(`anon${index}`);
            func = parentFunction;
        }
        //get the index of this function in its parent
        if (isFunctionStatement(func.parent)) {
            nameParts.unshift(
                func.parent.getName(parseMode)
            );
        }
        return nameParts.join('$');
    }

    /**
     * Get the line number from our token or from the closest ancestor that has a range
     */
    private getClosestLineNumber() {
        let node: AstNode = this;
        while (node) {
            if (util.getLocation(node)?.range) {
                return util.getLocation(node).range.start.line + 1;
            }
            node = node.parent;
        }
        return -1;
    }

    transpile(state: BrsTranspileState) {
        let text: string;
        switch (this.tokens.value.kind) {
            case TokenKind.SourceFilePathLiteral:
                const pathUrl = util.fileUrl(state.srcPath);
                text = `"${pathUrl.substring(0, 4)}" + "${pathUrl.substring(4)}"`;
                break;
            case TokenKind.SourceLineNumLiteral:
                //TODO find first parent that has range, or default to -1
                text = `${this.getClosestLineNumber()}`;
                break;
            case TokenKind.FunctionNameLiteral:
                text = `"${this.getFunctionName(state, ParseMode.BrightScript)}"`;
                break;
            case TokenKind.SourceFunctionNameLiteral:
                text = `"${this.getFunctionName(state, ParseMode.BrighterScript)}"`;
                break;
            case TokenKind.SourceNamespaceNameLiteral:
                let namespaceParts = this.getFunctionName(state, ParseMode.BrighterScript).split('.');
                namespaceParts.pop(); // remove the function name

                text = `"${namespaceParts.join('.')}"`;
                break;
            case TokenKind.SourceNamespaceRootNameLiteral:
                let namespaceRootParts = this.getFunctionName(state, ParseMode.BrighterScript).split('.');
                namespaceRootParts.pop(); // remove the function name

                let rootNamespace = namespaceRootParts.shift() ?? '';
                text = `"${rootNamespace}"`;
                break;
            case TokenKind.SourceLocationLiteral:
                const locationUrl = util.fileUrl(state.srcPath);
                //TODO find first parent that has range, or default to -1
                text = `"${locationUrl.substring(0, 4)}" + "${locationUrl.substring(4)}:${this.getClosestLineNumber()}"`;
                break;
            case TokenKind.PkgPathLiteral:
                text = `"${util.sanitizePkgPath(state.file.pkgPath)}"`;
                break;
            case TokenKind.PkgLocationLiteral:
                text = `"${util.sanitizePkgPath(state.file.pkgPath)}:" + str(LINE_NUM)`;
                break;
            case TokenKind.LineNumLiteral:
            default:
                //use the original text (because it looks like a variable)
                text = this.tokens.value.text;
                break;

        }
        return [
            state.sourceNode(this, text)
        ];
    }

    walk(visitor: WalkVisitor, options: WalkOptions) {
        //nothing to walk
    }

    get leadingTrivia(): Token[] {
        return this.tokens.value.leadingTrivia;
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.tokenToSourceNodeWithTrivia(this.tokens.value);
    }

    public clone() {
        return this.finalizeClone(
            new SourceLiteralExpression({
                value: util.cloneToken(this.tokens.value)
            })
        );
    }
}

/**
 * This expression transpiles and acts exactly like a CallExpression,
 * except we need to uniquely identify these statements so we can
 * do more type checking.
 */
export class NewExpression extends Expression {
    constructor(options: {
        new?: Token;
        call: CallExpression;
    }) {
        super();
        this.tokens = {
            new: options.new
        };
        this.call = options.call;
        util.setBounds(this, this.tokens.new, this.call);
    }

    public readonly kind = AstNodeKind.NewExpression;

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    public readonly tokens: {
        readonly new?: Token;
    };
    public readonly call: CallExpression;

    /**
     * The name of the class to initialize (with optional namespace prefixed)
     */
    public get className() {
        //the parser guarantees the callee of a new statement's call object will be
        //either a VariableExpression or a DottedGet
        return this.call.callee as (VariableExpression | DottedGetExpression);
    }


    /** `new Alpha.Beta()` -> `Alpha.Beta()` */
    public get previousInChain() {
        return this.call;
    }

    public transpile(state: BrsTranspileState) {
        const namespace = this.findAncestor(isNamespaceStatement);
        const cls = state.file.getClassFileLink(
            this.className.getName(ParseMode.BrighterScript),
            namespace?.getName(ParseMode.BrighterScript)
        )?.item;
        //new statements within a namespace block can omit the leading namespace if the class resides in that same namespace.
        //So we need to figure out if this is a namespace-omitted class, or if this class exists without a namespace.
        return this.call.transpile(state, cls?.getName(ParseMode.BrightScript));
    }

    walk(visitor: WalkVisitor, options: WalkOptions) {
        if (options.walkMode & InternalWalkMode.walkExpressions) {
            walk(this, 'call', visitor, options);
        }
    }

    getType(options: GetTypeOptions) {
        const result = this.call.getType(options);
        if (options.typeChain) {
            // modify last typechain entry to show it is a new ...()
            const lastEntry = options.typeChain[options.typeChain.length - 1];
            if (lastEntry) {
                lastEntry.astNode = this;
            }
        }
        return result;
    }

    get leadingTrivia(): Token[] {
        return this.tokens.new.leadingTrivia;
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.tokenToSourceNodeWithTrivia(this.tokens.new),
            state.nodeToSourceNode(this.call, ' ')
        );
    }

    public clone() {
        return this.finalizeClone(
            new NewExpression({
                new: util.cloneToken(this.tokens.new),
                call: this.call?.clone()
            }),
            ['call']
        );
    }
}

export class CallfuncExpression extends Expression {
    constructor(options: {
        callee: Expression;
        operator?: Token;
        methodName: Identifier;
        openingParen?: Token;
        args?: Expression[];
        closingParen?: Token;
        /**
         * The commas between the arguments, where `commas[i]` is the comma after `args[i]`
         */
        commas?: Token[];
    }) {
        super();
        this.tokens = {
            operator: options.operator,
            methodName: options.methodName,
            openingParen: options.openingParen,
            closingParen: options.closingParen,
            commas: options.commas
        };
        this.callee = options.callee;
        this.args = options.args ?? [];

        util.setBounds(this,
            this.callee,
            this.tokens.operator,
            this.tokens.methodName,
            this.tokens.openingParen,
            ...this.args ?? [],
            this.tokens.closingParen
        );
    }

    public readonly callee: Expression;
    public readonly args: Expression[];

    public readonly tokens: {
        readonly operator: Token;
        readonly methodName: Identifier;
        readonly openingParen?: Token;
        readonly closingParen?: Token;
        /**
         * The commas between the arguments, where `commas[i]` is the comma after `args[i]`
         */
        readonly commas?: Token[];
    };

    public readonly kind = AstNodeKind.CallfuncExpression;

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    /** `a@.b()` -> `a` (not the args) */
    public get previousInChain() {
        return this.callee;
    }

    public transpile(state: BrsTranspileState) {
        let result = [] as TranspileResult;
        result.push(
            ...this.callee.transpile(state),
            //`?@.` is the optional chaining form of `@.`, so it becomes `?.callfunc`
            state.sourceNode(this.tokens.operator, this.tokens.operator?.kind === TokenKind.QuestionCallfunc ? '?.callfunc' : '.callfunc'),
            //this is `?(` when the call itself is optional (i.e. `node@.doSomething?()`)
            state.transpileToken(this.tokens.openingParen, '('),
            //the name of the function
            state.sourceNode(this.tokens.methodName, ['"', this.tokens.methodName.text, '"'])
        );
        if (this.args?.length > 0) {
            result.push(', ');
            //transpile args
            for (let i = 0; i < this.args.length; i++) {
                //add comma between args
                if (i > 0) {
                    result.push(', ');
                }
                let arg = this.args[i];
                result.push(...arg.transpile(state));
            }
        } else if (state.options.legacyCallfuncHandling) {
            result.push(', ', 'invalid');
        }

        result.push(
            state.transpileToken(this.tokens.closingParen, ')')
        );
        return result;
    }

    walk(visitor: WalkVisitor, options: WalkOptions) {
        if (options.walkMode & InternalWalkMode.walkExpressions) {
            walk(this, 'callee', visitor, options);
            walkArray(this.args, visitor, options, this);
        }
    }

    getType(options: GetTypeOptions) {
        const result = util.getCallFuncType(this, this.tokens.methodName, options) ?? DynamicType.instance;
        return result;
    }

    get leadingTrivia(): Token[] {
        return this.callee.leadingTrivia;
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.nodeToSourceNode(this.callee),
            state.tokenToSourceNodeWithTrivia(this.tokens.operator),
            state.tokenToSourceNodeWithTrivia(this.tokens.methodName),
            state.tokenToSourceNodeWithTrivia(this.tokens.openingParen),
            state.nodesToSourceNode(this.args, this.tokens.commas, ', '),
            state.tokenToSourceNodeWithTrivia(this.tokens.closingParen)
        );
    }

    public clone() {
        return this.finalizeClone(
            new CallfuncExpression({
                commas: this.tokens.commas?.map(x => util.cloneToken(x)),
                callee: this.callee?.clone(),
                operator: util.cloneToken(this.tokens.operator),
                methodName: util.cloneToken(this.tokens.methodName),
                openingParen: util.cloneToken(this.tokens.openingParen),
                args: this.args?.map(e => e?.clone()),
                closingParen: util.cloneToken(this.tokens.closingParen)
            }),
            ['callee', 'args']
        );
    }
}

/**
 * Since template strings can contain newlines, we need to concatenate multiple strings together with chr() calls.
 * This is a single expression that represents the string contatenation of all parts of a single quasi.
 */
export class TemplateStringQuasiExpression extends Expression {
    constructor(options: {
        expressions: Array<LiteralExpression | EscapedCharCodeLiteralExpression>;
    }) {
        super();
        this.expressions = options.expressions;
        util.setBounds(this,
            ...this.expressions ?? []
        );
    }

    public readonly expressions: Array<LiteralExpression | EscapedCharCodeLiteralExpression>;
    public readonly kind = AstNodeKind.TemplateStringQuasiExpression;

    readonly startPosition: number;
    readonly endPosition: number;
    readonly sourceInfo: SourceInfo | undefined;

    transpile(state: BrsTranspileState, skipEmptyStrings = true) {
        let result = [] as TranspileResult;
        let plus = '';
        for (let expression of this.expressions) {
            //skip empty strings
            //TODO what does an empty string literal expression look like?
            if (expression.tokens.value.text === '' && skipEmptyStrings === true) {
                continue;
            }
            result.push(
                plus,
                ...expression.transpile(state)
            );
            plus = ' + ';
        }
        return result;
    }

    walk(visitor: WalkVisitor, options: WalkOptions) {
        if (options.walkMode & InternalWalkMode.walkExpressions) {
            walkArray(this.expressions, visitor, options, this);
        }
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.nodesToSourceNode(this.expressions);
    }

    public clone() {
        return this.finalizeClone(
            new TemplateStringQuasiExpression({
                expressions: this.expressions?.map(e => e?.clone())
            }),
            ['expressions']
        );
    }
}

/**
 * Get the SourceNode for the quasis and expressions of a template string, interleaving the quasis with the expressions
 * (i.e. `quasi0 ${expression0} quasi1 ${expression1} quasi2`)
 */
function templateStringPartsToSourceNode(state: TranspileState, quasis: TemplateStringQuasiExpression[], expressions: Expression[], expressionBegins: Token[], expressionEnds: Token[]) {
    const chunks: SourceNode[] = [];
    for (let i = 0; i < (quasis?.length ?? 0); i++) {
        chunks.push(state.nodeToSourceNode(quasis[i]));
        if (expressions?.[i]) {
            chunks.push(
                state.tokenToSourceNodeWithTrivia(expressionBegins?.[i] ?? { text: '${' }),
                state.nodeToSourceNode(expressions[i]),
                state.tokenToSourceNodeWithTrivia(expressionEnds?.[i] ?? { text: '}' })
            );
        }
    }
    return state.toSourceNode(...chunks);
}

export class TemplateStringExpression extends Expression {
    constructor(options: {
        openingBacktick?: Token;
        quasis: TemplateStringQuasiExpression[];
        expressions: Expression[];
        closingBacktick?: Token;
        /**
         * The `${` tokens, where `expressionBegins[i]` is the token before `expressions[i]`
         */
        expressionBegins?: Token[];
        /**
         * The `}` tokens, where `expressionEnds[i]` is the token after `expressions[i]`
         */
        expressionEnds?: Token[];
    }) {
        super();
        this.tokens = {
            openingBacktick: options.openingBacktick,
            closingBacktick: options.closingBacktick,
            expressionBegins: options.expressionBegins,
            expressionEnds: options.expressionEnds
        };
        this.quasis = options.quasis;
        this.expressions = options.expressions;
        util.setBounds(this,
            this.tokens.openingBacktick,
            this.quasis?.[0],
            this.quasis?.[this.quasis?.length - 1],
            this.tokens.closingBacktick
        );
    }

    public readonly kind = AstNodeKind.TemplateStringExpression;

    public readonly tokens: {
        readonly openingBacktick?: Token;
        readonly closingBacktick?: Token;
        /**
         * The `${` tokens, where `expressionBegins[i]` is the token before `expressions[i]`
         */
        readonly expressionBegins?: Token[];
        /**
         * The `}` tokens, where `expressionEnds[i]` is the token after `expressions[i]`
         */
        readonly expressionEnds?: Token[];
    };
    public readonly quasis: TemplateStringQuasiExpression[];
    public readonly expressions: Expression[];

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    public getType(options: GetTypeOptions) {
        return StringType.instance;
    }

    transpile(state: BrsTranspileState) {
        //if this is essentially just a normal brightscript string but with backticks, transpile it as a normal string without parens
        if (this.expressions.length === 0 && this.quasis.length === 1 && this.quasis[0].expressions.length === 1) {
            return this.quasis[0].transpile(state);
        }
        let result: TranspileResult = ['('];
        let plus = '';
        //helper function to figure out when to include the plus
        function add(...items: TranspileResult) {
            if (items.length > 0) {
                result.push(
                    plus,
                    ...items
                );
            }
            //set the plus after the first occurance of a nonzero length set of items
            if (plus === '' && items.length > 0) {
                plus = ' + ';
            }
        }

        for (let i = 0; i < this.quasis.length; i++) {
            let quasi = this.quasis[i];
            let expression = this.expressions[i];

            add(
                ...quasi.transpile(state)
            );
            if (expression) {
                //skip the toString wrapper around certain expressions
                if (
                    isEscapedCharCodeLiteralExpression(expression) ||
                    (isLiteralExpression(expression) && isStringType(expression.getType()))
                ) {
                    add(
                        ...expression.transpile(state)
                    );

                    //wrap all other expressions with a bslib_toString call to prevent runtime type mismatch errors
                } else {
                    add(
                        state.bslibPrefix + '_toString(',
                        ...expression.transpile(state),
                        ')'
                    );
                }
            }
        }
        //the expression should be wrapped in parens so it can be used line a single expression at runtime
        result.push(')');

        return result;
    }

    walk(visitor: WalkVisitor, options: WalkOptions) {
        if (options.walkMode & InternalWalkMode.walkExpressions) {
            //walk the quasis and expressions in left-to-right order
            for (let i = 0; i < this.quasis?.length; i++) {
                walk(this.quasis, i, visitor, options, this);

                //this skips the final loop iteration since we'll always have one more quasi than expression
                if (this.expressions[i]) {
                    walk(this.expressions, i, visitor, options, this);
                }
            }
        }
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.tokenToSourceNodeWithTrivia(this.tokens.openingBacktick),
            templateStringPartsToSourceNode(state, this.quasis, this.expressions, this.tokens.expressionBegins, this.tokens.expressionEnds),
            state.tokenToSourceNodeWithTrivia(this.tokens.closingBacktick)
        );
    }

    public clone() {
        return this.finalizeClone(
            new TemplateStringExpression({
                expressionEnds: this.tokens.expressionEnds?.map(x => util.cloneToken(x)),
                expressionBegins: this.tokens.expressionBegins?.map(x => util.cloneToken(x)),
                openingBacktick: util.cloneToken(this.tokens.openingBacktick),
                quasis: this.quasis?.map(e => e?.clone()),
                expressions: this.expressions?.map(e => e?.clone()),
                closingBacktick: util.cloneToken(this.tokens.closingBacktick)
            }),
            ['quasis', 'expressions']
        );
    }
}

export class TaggedTemplateStringExpression extends Expression {
    constructor(options: {
        tagName: Identifier;
        openingBacktick?: Token;
        quasis: TemplateStringQuasiExpression[];
        expressions: Expression[];
        closingBacktick?: Token;
        /**
         * The `${` tokens, where `expressionBegins[i]` is the token before `expressions[i]`
         */
        expressionBegins?: Token[];
        /**
         * The `}` tokens, where `expressionEnds[i]` is the token after `expressions[i]`
         */
        expressionEnds?: Token[];
    }) {
        super();
        this.tokens = {
            tagName: options.tagName,
            openingBacktick: options.openingBacktick,
            closingBacktick: options.closingBacktick,
            expressionBegins: options.expressionBegins,
            expressionEnds: options.expressionEnds
        };
        this.quasis = options.quasis;
        this.expressions = options.expressions;

        util.setBounds(this,
            this.tokens.tagName,
            this.tokens.openingBacktick,
            this.quasis?.[0],
            this.quasis?.[this.quasis?.length - 1],
            this.tokens.closingBacktick
        );
    }

    public readonly kind = AstNodeKind.TaggedTemplateStringExpression;

    public readonly tokens: {
        readonly tagName: Identifier;
        readonly openingBacktick?: Token;
        readonly closingBacktick?: Token;
        /**
         * The `${` tokens, where `expressionBegins[i]` is the token before `expressions[i]`
         */
        readonly expressionBegins?: Token[];
        /**
         * The `}` tokens, where `expressionEnds[i]` is the token after `expressions[i]`
         */
        readonly expressionEnds?: Token[];
    };

    public readonly quasis: TemplateStringQuasiExpression[];
    public readonly expressions: Expression[];

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    transpile(state: BrsTranspileState) {
        let result = [] as TranspileResult;
        result.push(
            state.transpileToken(this.tokens.tagName),
            '(['
        );

        //add quasis as the first array
        for (let i = 0; i < this.quasis.length; i++) {
            let quasi = this.quasis[i];
            //separate items with a comma
            if (i > 0) {
                result.push(
                    ', '
                );
            }
            result.push(
                ...quasi.transpile(state, false)
            );
        }
        result.push(
            '], ['
        );

        //add expressions as the second array
        for (let i = 0; i < this.expressions.length; i++) {
            let expression = this.expressions[i];
            if (i > 0) {
                result.push(
                    ', '
                );
            }
            result.push(
                ...expression.transpile(state)
            );
        }
        result.push(
            state.sourceNode(this.tokens.closingBacktick, '])')
        );
        return result;
    }

    walk(visitor: WalkVisitor, options: WalkOptions) {
        if (options.walkMode & InternalWalkMode.walkExpressions) {
            //walk the quasis and expressions in left-to-right order
            for (let i = 0; i < this.quasis?.length; i++) {
                walk(this.quasis, i, visitor, options, this);

                //this skips the final loop iteration since we'll always have one more quasi than expression
                if (this.expressions[i]) {
                    walk(this.expressions, i, visitor, options, this);
                }
            }
        }
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.tokenToSourceNodeWithTrivia(this.tokens.tagName),
            state.tokenToSourceNodeWithTrivia(this.tokens.openingBacktick),
            templateStringPartsToSourceNode(state, this.quasis, this.expressions, this.tokens.expressionBegins, this.tokens.expressionEnds),
            state.tokenToSourceNodeWithTrivia(this.tokens.closingBacktick)
        );
    }

    public clone() {
        return this.finalizeClone(
            new TaggedTemplateStringExpression({
                expressionEnds: this.tokens.expressionEnds?.map(x => util.cloneToken(x)),
                expressionBegins: this.tokens.expressionBegins?.map(x => util.cloneToken(x)),
                tagName: util.cloneToken(this.tokens.tagName),
                openingBacktick: util.cloneToken(this.tokens.openingBacktick),
                quasis: this.quasis?.map(e => e?.clone()),
                expressions: this.expressions?.map(e => e?.clone()),
                closingBacktick: util.cloneToken(this.tokens.closingBacktick)
            }),
            ['quasis', 'expressions']
        );
    }
}

export class AnnotationExpression extends Expression {
    constructor(options: {
        at?: Token;
        name: Token;
        call?: CallExpression;
    }) {
        super();
        this.tokens = {
            at: options.at,
            name: options.name
        };
        this.call = options.call;
        this.name = this.tokens.name.text;
        //the parser assigns `call` after construction (since the call needs this annotation as its callee), and updates the bounds then
        util.setBounds(this, this.tokens.at, this.tokens.name, this.call);
    }

    public readonly kind = AstNodeKind.AnnotationExpression;

    public readonly tokens: {
        readonly at: Token;
        readonly name: Token;
    };

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    public readonly name: string;

    public call: CallExpression;

    /**
     * Convert annotation arguments to JavaScript types
     * @param strict If false, keep Expression objects not corresponding to JS types
     */
    getArguments(strict = true): ExpressionValue[] {
        if (!this.call) {
            return [];
        }
        return this.call.args.map(e => expressionToValue(e, strict));
    }

    public get leadingTrivia(): Token[] {
        return this.tokens.at?.leadingTrivia;
    }

    transpile(state: BrsTranspileState) {
        //transpile only our leading comments
        return state.transpileComments(this.leadingTrivia);
    }

    walk(visitor: WalkVisitor, options: WalkOptions) {
        //nothing to walk
    }
    getTypedef(state: BrsTranspileState) {
        return [
            '@',
            this.name,
            ...(this.call?.transpile(state) ?? [])
        ];
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.tokenToSourceNodeWithTrivia(this.tokens.at),
            state.tokenToSourceNodeWithTrivia(this.tokens.name),
            //the call's callee is this annotation, so only write the arguments
            this.call?.argumentsToSourceNode(state)
        );
    }

    public clone() {
        const clone = this.finalizeClone(
            new AnnotationExpression({
                at: util.cloneToken(this.tokens.at),
                name: util.cloneToken(this.tokens.name)
            })
        );
        //the call's callee is the annotation itself, so it can't be cloned directly (that would recurse forever)
        if (this.call) {
            clone.call = new CallExpression({
                callee: clone,
                openingParen: util.cloneToken(this.call.tokens.openingParen),
                args: this.call.args?.map(x => x?.clone()),
                commas: this.call.tokens.commas?.map(x => util.cloneToken(x)),
                closingParen: util.cloneToken(this.call.tokens.closingParen)
            });
        }
        return clone;
    }
}

export class TernaryExpression extends Expression {
    constructor(options: {
        test: Expression;
        questionMark?: Token;
        consequent?: Expression;
        colon?: Token;
        alternate?: Expression;
    }) {
        super();
        this.tokens = {
            questionMark: options.questionMark,
            colon: options.colon
        };
        this.test = options.test;
        this.consequent = options.consequent;
        this.alternate = options.alternate;
        util.setBounds(this,
            this.test,
            this.tokens.questionMark,
            this.consequent,
            this.tokens.colon,
            this.alternate
        );
    }

    public readonly kind = AstNodeKind.TernaryExpression;

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    public readonly tokens: {
        readonly questionMark?: Token;
        readonly colon?: Token;
    };

    public readonly test: Expression;
    public readonly consequent?: Expression;
    public readonly alternate?: Expression;

    transpile(state: BrsTranspileState) {
        let result = [] as TranspileResult;
        const file = state.file;
        let consequentInfo = util.getExpressionInfo(this.consequent!, file);
        let alternateInfo = util.getExpressionInfo(this.alternate!, file);

        //get all unique variable names used in the consequent and alternate, and sort them alphabetically so the output is consistent
        let allUniqueVarNames = [...new Set([...consequentInfo.uniqueVarNames, ...alternateInfo.uniqueVarNames])].sort();
        //discard names of global functions that cannot be passed by reference
        allUniqueVarNames = allUniqueVarNames.filter(name => {
            return !nonReferenceableFunctions.has(name.toLowerCase());
        });

        let mutatingExpressions = [
            ...consequentInfo.expressions,
            ...alternateInfo.expressions
        ].filter(e => e instanceof CallExpression || e instanceof CallfuncExpression || e instanceof DottedGetExpression || isIndexedGetExpression(e) || isXmlAttributeGetExpression(e));

        if (mutatingExpressions.length > 0) {
            result.push(
                state.sourceNode(
                    this.tokens.questionMark,
                    //write all the scope variables as parameters.
                    //TODO handle when there are more than 31 parameters
                    `(function(${['__bsCondition', ...allUniqueVarNames].join(', ')})`
                ),
                state.newline,
                //double indent so our `end function` line is still indented one at the end
                state.indent(2),
                state.sourceNode(this.test, `if __bsCondition then`),
                state.newline,
                state.indent(1),
                state.sourceNode(this.consequent ?? this.tokens.questionMark, 'return '),
                ...this.consequent?.transpile(state) ?? [state.sourceNode(this.tokens.questionMark, 'invalid')],
                state.newline,
                state.indent(-1),
                state.sourceNode(this.consequent ?? this.tokens.questionMark, 'else'),
                state.newline,
                state.indent(1),
                state.sourceNode(this.consequent ?? this.tokens.questionMark, 'return '),
                ...this.alternate?.transpile(state) ?? [state.sourceNode(this.consequent ?? this.tokens.questionMark, 'invalid')],
                state.newline,
                state.indent(-1),
                state.sourceNode(this.tokens.questionMark, 'end if'),
                state.newline,
                state.indent(-1),
                state.sourceNode(this.tokens.questionMark, 'end function)('),
                ...this.test.transpile(state),
                state.sourceNode(this.tokens.questionMark, `${['', ...allUniqueVarNames].join(', ')})`)
            );
            state.blockDepth--;
        } else {
            result.push(
                state.sourceNode(this.test, state.bslibPrefix + `_ternary(`),
                ...this.test.transpile(state),
                state.sourceNode(this.test, `, `),
                ...this.consequent?.transpile(state) ?? ['invalid'],
                `, `,
                ...this.alternate?.transpile(state) ?? ['invalid'],
                `)`
            );
        }
        return result;
    }

    public walk(visitor: WalkVisitor, options: WalkOptions) {
        if (options.walkMode & InternalWalkMode.walkExpressions) {
            walk(this, 'test', visitor, options);
            walk(this, 'consequent', visitor, options);
            walk(this, 'alternate', visitor, options);
        }
    }

    get leadingTrivia(): Token[] {
        return this.test.leadingTrivia;
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.nodeToSourceNode(this.test),
            state.tokenToSourceNodeWithTrivia(this.tokens.questionMark, ' '),
            state.nodeToSourceNode(this.consequent, ' '),
            state.tokenToSourceNodeWithTrivia(this.tokens.colon, ' '),
            state.nodeToSourceNode(this.alternate, ' ')
        );
    }

    public clone() {
        return this.finalizeClone(
            new TernaryExpression({
                test: this.test?.clone(),
                questionMark: util.cloneToken(this.tokens.questionMark),
                consequent: this.consequent?.clone(),
                colon: util.cloneToken(this.tokens.colon),
                alternate: this.alternate?.clone()
            }),
            ['test', 'consequent', 'alternate']
        );
    }
}

export class NullCoalescingExpression extends Expression {
    constructor(options: {
        consequent: Expression;
        questionQuestion?: Token;
        alternate: Expression;
    }) {
        super();
        this.tokens = {
            questionQuestion: options.questionQuestion
        };
        this.consequent = options.consequent;
        this.alternate = options.alternate;
        util.setBounds(this,
            this.consequent,
            this.tokens.questionQuestion,
            this.alternate
        );
    }

    public readonly kind = AstNodeKind.NullCoalescingExpression;

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    public readonly tokens: {
        readonly questionQuestion?: Token;
    };

    public readonly consequent: Expression;
    public readonly alternate: Expression;

    /**
     * Does either side contain a call, callfunc, dotted get, indexed get, or xml attribute get? Those may have side effects or crash,
     * so they can't be passed to `bslib_coalesce()` (which evaluates both sides up front) and the alternate must only be evaluated when needed.
     */
    public hasMutatingExpression(file: BrsFile) {
        return [
            ...util.getExpressionInfo(this.consequent, file).expressions,
            ...util.getExpressionInfo(this.alternate, file).expressions
        ].some(e => isCallExpression(e) || isCallfuncExpression(e) || isDottedGetExpression(e) || isIndexedGetExpression(e) || isXmlAttributeGetExpression(e));
    }

    transpile(state: BrsTranspileState) {
        let result = [] as TranspileResult;
        let consequentInfo = util.getExpressionInfo(this.consequent, state.file);
        let alternateInfo = util.getExpressionInfo(this.alternate, state.file);

        //get all unique variable names used in the consequent and alternate, and sort them alphabetically so the output is consistent
        let allUniqueVarNames = [...new Set([...consequentInfo.uniqueVarNames, ...alternateInfo.uniqueVarNames])].sort();
        //discard names of global functions that cannot be passed by reference
        allUniqueVarNames = allUniqueVarNames.filter(name => {
            return !nonReferenceableFunctions.has(name.toLowerCase());
        });

        if (this.hasMutatingExpression(state.file)) {
            result.push(
                `(function(`,
                //write all the scope variables as parameters.
                //TODO handle when there are more than 31 parameters
                allUniqueVarNames.join(', '),
                ')',
                state.newline,
                //double indent so our `end function` line is still indented one at the end
                state.indent(2),
                //evaluate the consequent exactly once, and then use it in the following condition
                `__bsConsequent = `,
                ...this.consequent.transpile(state),
                state.newline,
                state.indent(),
                `if __bsConsequent <> invalid then`,
                state.newline,
                state.indent(1),
                'return __bsConsequent',
                state.newline,
                state.indent(-1),
                'else',
                state.newline,
                state.indent(1),
                'return ',
                ...this.alternate.transpile(state),
                state.newline,
                state.indent(-1),
                'end if',
                state.newline,
                state.indent(-1),
                'end function)(',
                allUniqueVarNames.join(', '),
                ')'
            );
            state.blockDepth--;
        } else {
            result.push(
                state.bslibPrefix + `_coalesce(`,
                ...this.consequent.transpile(state),
                ', ',
                ...this.alternate.transpile(state),
                ')'
            );
        }
        return result;
    }

    public walk(visitor: WalkVisitor, options: WalkOptions) {
        if (options.walkMode & InternalWalkMode.walkExpressions) {
            walk(this, 'consequent', visitor, options);
            walk(this, 'alternate', visitor, options);
        }
    }

    get leadingTrivia(): Token[] {
        return this.consequent.leadingTrivia;
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.nodeToSourceNode(this.consequent),
            state.tokenToSourceNodeWithTrivia(this.tokens.questionQuestion, ' '),
            state.nodeToSourceNode(this.alternate, ' ')
        );
    }

    public clone() {
        return this.finalizeClone(
            new NullCoalescingExpression({
                consequent: this.consequent?.clone(),
                questionQuestion: util.cloneToken(this.tokens.questionQuestion),
                alternate: this.alternate?.clone()
            }),
            ['consequent', 'alternate']
        );
    }
}

export class RegexLiteralExpression extends Expression {
    constructor(options: {
        regexLiteral: Token;
    }) {
        super();
        this.tokens = {
            regexLiteral: options.regexLiteral
        };
        util.setBounds(this, this.tokens.regexLiteral);
    }

    public readonly kind = AstNodeKind.RegexLiteralExpression;
    public readonly tokens: {
        readonly regexLiteral: Token;
    };

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    public transpile(state: BrsTranspileState): TranspileResult {
        let text = this.tokens.regexLiteral?.text ?? '';
        let flags = '';
        //get any flags from the end
        const flagMatch = /\/([a-z]+)$/i.exec(text);
        if (flagMatch) {
            text = text.substring(0, flagMatch.index + 1);
            flags = flagMatch[1];
        }
        let pattern = text
            //remove leading and trailing slashes
            .substring(1, text.length - 1)
            //escape quotemarks
            .split('"').join('" + chr(34) + "');

        return [
            state.sourceNode(this.tokens.regexLiteral, [
                'CreateObject("roRegex", ',
                `"${pattern}", `,
                `"${flags}"`,
                ')'
            ])
        ];
    }

    walk(visitor: WalkVisitor, options: WalkOptions) {
        //nothing to walk
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.tokenToSourceNodeWithTrivia(this.tokens.regexLiteral);
    }

    public clone() {
        return this.finalizeClone(
            new RegexLiteralExpression({
                regexLiteral: util.cloneToken(this.tokens.regexLiteral)
            })
        );
    }

    get leadingTrivia(): Token[] {
        return this.tokens.regexLiteral?.leadingTrivia;
    }
}

// eslint-disable-next-line @typescript-eslint/consistent-indexed-object-style
type ExpressionValue = string | number | boolean | Expression | ExpressionValue[] | { [key: string]: ExpressionValue } | null;

/**
 * Doc comment of the function or method that declares `func`.
 * Anonymous functions and function type expressions have none, rather than inheriting an enclosing function's.
 */
function getFunctionDocs(func: AstNode): BrightScriptDoc {
    const declaration = func?.parent;
    const isDeclared = isFunctionStatement(declaration) || isMethodStatement(declaration);
    return brsDocParser.parseNode(isDeclared ? declaration : undefined);
}

function expressionToValue(expr: Expression, strict: boolean): ExpressionValue {
    if (!expr) {
        return null;
    }
    if (isUnaryExpression(expr) && isLiteralNumber(expr.right)) {
        return numberExpressionToValue(expr.right, expr.tokens.operator.text);
    }
    if (isLiteralString(expr)) {
        //remove leading and trailing quotes
        return expr.tokens.value.text.replace(/^"/, '').replace(/"$/, '');
    }
    if (isLiteralNumber(expr)) {
        return numberExpressionToValue(expr);
    }

    if (isLiteralBoolean(expr)) {
        return expr.tokens.value.text.toLowerCase() === 'true';
    }
    if (isArrayLiteralExpression(expr)) {
        return expr.elements
            .map(e => expressionToValue(e, strict));
    }
    if (isAALiteralExpression(expr)) {
        return expr.elements.reduce((acc, e) => {
            if (isAAMemberExpression(e)) {
                acc[e.tokens.key.text] = expressionToValue(e.value, strict);
            }
            return acc;
        }, {});
    }
    //for annotations, we only support serializing pure string values
    if (isTemplateStringExpression(expr)) {
        if (expr.quasis?.length === 1 && expr.expressions.length === 0) {
            return expr.quasis[0].expressions.map(x => x.tokens.value.text).join('');
        }
    }
    return strict ? null : expr;
}

function numberExpressionToValue(expr: LiteralExpression, operator = '') {
    if (isIntegerType(expr.getType()) || isLongIntegerType(expr.getType())) {
        return parseInt(operator + expr.tokens.value.text);
    } else {
        return parseFloat(operator + expr.tokens.value.text);
    }
}

export class TypeExpression extends Expression implements TypedefProvider {
    constructor(options: {
        /**
         * The standard AST expression that represents the type for this TypeExpression.
         */
        expression: Expression;
        /**
         * An already-known type for this TypeExpression, bypassing resolution of `expression`
         * via symbol table lookup. Useful when `expression` is not attached to (or can't resolve
         * against) a real symbol table - e.g. a type reference synthesized for a detached AST node.
         */
        resolvedType?: BscType;
    }) {
        super();
        this.expression = options.expression;
        this.resolvedType = options.resolvedType;
        util.setBounds(this, this.expression);
    }

    public readonly kind = AstNodeKind.TypeExpression;

    /**
     * The standard AST expression that represents the type for this TypeExpression.
     */
    public readonly expression: Expression;

    /**
     * An already-known type for this TypeExpression. When set, `getType()` returns this
     * directly instead of resolving `expression` via symbol table lookup.
     */
    public readonly resolvedType?: BscType;

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    public transpile(state: BrsTranspileState): TranspileResult {
        //roku built-in names (rosgnode*, etc.) collapse to `dynamic` at transpile.
        //Check before isNativeType, since unresolved built-ins resolve to DynamicType
        //(a native type) which would otherwise pass-through their original text.
        const name = this.getName(ParseMode.BrighterScript);
        if (name && util.isBuiltInType(name)) {
            return ['dynamic'];
        }
        const exprType = this.getType({ flags: SymbolTypeFlag.typetime });
        if (isNativeType(exprType)) {
            return this.expression.transpile(state);
        }
        return [exprType.toTypeString()];
    }
    public walk(visitor: WalkVisitor, options: WalkOptions) {
        if (options.walkMode & InternalWalkMode.walkExpressions) {
            walk(this, 'expression', visitor, options);
        }
    }

    public getType(options: GetTypeOptions): BscType {
        return this.resolvedType ?? this.expression.getType({ ...options, flags: SymbolTypeFlag.typetime });
    }

    getTypedef(state: TranspileState): TranspileResult {
        // classes and enums always know their own fully-namespace-qualified name, regardless
        // of how they were referenced in source (bare same-namespace shorthand, fully-qualified,
        // etc.) - use that instead of the raw written text, which would otherwise be flattened
        // to the type's compiled runtime symbol name (e.g. `Namespace_Type`) for class references
        const exprType = this.getType({ flags: SymbolTypeFlag.typetime });
        if (isClassType(exprType) || isEnumType(exprType)) {
            return [exprType.toString()];
        }
        // TypeDefs should pass through any valid type names
        return this.expression.getTypedef
            ? this.expression.getTypedef(state as BrsTranspileState)
            : this.expression.transpile(state as BrsTranspileState);
    }

    getName(parseMode = ParseMode.BrighterScript): string {
        const dottedName = util.getAllDottedGetPartsAsString(this.expression, parseMode);
        if (dottedName !== undefined) {
            return dottedName;
        }
        //complex types (unions/intersections, inline interfaces, typed arrays, typed function
        //types, groupings) aren't dotted-get chains, so reconstruct their written name instead
        return util.getTypeExpressionName(this.expression, parseMode);
    }

    getNameParts(): string[] {
        //TODO: really, this code is only used to get Namespaces. It could be more clear.
        return util.getAllDottedGetParts(this.expression).map(x => x.text);
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.nodeToSourceNode(this.expression);
    }

    public clone() {
        return this.finalizeClone(
            new TypeExpression({
                expression: this.expression?.clone(),
                resolvedType: this.resolvedType
            }),
            ['expression']
        );
    }
}

export class TypecastExpression extends Expression {
    constructor(options: {
        obj: Expression;
        as?: Token;
        typeExpression?: TypeExpression;
    }) {
        super();
        this.tokens = {
            as: options.as
        };
        this.obj = options.obj;
        this.typeExpression = options.typeExpression;
        util.setBounds(this,
            this.obj,
            this.tokens.as,
            this.typeExpression
        );
    }

    public readonly kind = AstNodeKind.TypecastExpression;

    public readonly obj: Expression;

    public readonly tokens: {
        readonly as?: Token;
    };

    public typeExpression?: TypeExpression;

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    public transpile(state: BrsTranspileState): TranspileResult {
        return this.obj.transpile(state);
    }
    public walk(visitor: WalkVisitor, options: WalkOptions) {
        if (options.walkMode & InternalWalkMode.walkExpressions) {
            walk(this, 'obj', visitor, options);
            walk(this, 'typeExpression', visitor, options);
        }
    }

    public getType(options: GetTypeOptions): BscType {
        const result = this.typeExpression.getType(options);
        if (options.typeChain) {
            // modify last typechain entry to show it is a typecast
            const lastEntry = options.typeChain[options.typeChain.length - 1];
            if (lastEntry) {
                lastEntry.astNode = this;
            }
        }
        return result;
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.nodeToSourceNode(this.obj),
            state.tokenToSourceNodeWithTrivia(this.tokens.as, ' '),
            state.nodeToSourceNode(this.typeExpression, ' ')
        );
    }

    public clone() {
        return this.finalizeClone(
            new TypecastExpression({
                obj: this.obj?.clone(),
                as: util.cloneToken(this.tokens.as),
                typeExpression: this.typeExpression?.clone()
            }),
            ['obj', 'typeExpression']
        );
    }
}

export class TypedArrayExpression extends Expression {
    constructor(options: {
        innerType: Expression;
        leftBracket?: Token;
        rightBracket?: Token;
    }) {
        super();
        this.tokens = {
            leftBracket: options.leftBracket,
            rightBracket: options.rightBracket
        };
        this.innerType = options.innerType;
        util.setBounds(this,
            this.innerType,
            this.tokens.leftBracket,
            this.tokens.rightBracket
        );
    }

    public readonly tokens: {
        readonly leftBracket?: Token;
        readonly rightBracket?: Token;
    };

    public readonly innerType: Expression;

    public readonly kind = AstNodeKind.TypedArrayExpression;

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    public transpile(state: BrsTranspileState): TranspileResult {
        //typed arrays (e.g. `float[]`, `float[][][]`) collapse to `dynamic` since
        //BrightScript has no array-of-T type at the language level.
        return ['dynamic'];
    }

    public walk(visitor: WalkVisitor, options: WalkOptions) {
        if (options.walkMode & InternalWalkMode.walkExpressions) {
            walk(this, 'innerType', visitor, options);
        }
    }

    public getType(options: GetTypeOptions): BscType {
        return new ArrayType(this.innerType.getType(options));
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.nodeToSourceNode(this.innerType),
            state.tokenToSourceNodeWithTrivia(this.tokens.leftBracket),
            state.tokenToSourceNodeWithTrivia(this.tokens.rightBracket)
        );
    }

    public clone() {
        return this.finalizeClone(
            new TypedArrayExpression({
                innerType: this.innerType?.clone(),
                leftBracket: util.cloneToken(this.tokens.leftBracket),
                rightBracket: util.cloneToken(this.tokens.rightBracket)
            }),
            ['innerType']
        );
    }
}

export class InlineInterfaceExpression extends Expression {
    constructor(options: {
        open?: Token;
        members: InlineInterfaceMemberExpression[];
        indexSignatures?: InlineInterfaceIndexSignatureExpression[];
        close?: Token;
        /**
         * The commas between the members and index signatures, where `commas[i]` is the comma after the i-th item of `getItemsInSourceOrder()`
         * (items separated by newlines have no comma)
         */
        commas?: Token[];
    }) {
        super();
        this.tokens = {
            open: options.open,
            close: options.close,
            commas: options.commas
        };
        this.members = options.members;
        this.indexSignatures = options.indexSignatures ?? [];
        util.setBounds(this,
            this.tokens.open,
            ...this.members,
            ...this.indexSignatures,
            this.tokens.close
        );
    }

    public readonly tokens: {
        readonly open?: Token;
        readonly close?: Token;
        /**
         * The commas between the members and index signatures, where `commas[i]` is the comma after the i-th item of `getItemsInSourceOrder()`
         * (items separated by newlines have no comma)
         */
        readonly commas?: Token[];
    };

    public readonly members: InlineInterfaceMemberExpression[];

    /**
     * The index signatures declared in this inline interface. These are kept apart from `members` because they have no member name
     */
    public readonly indexSignatures: InlineInterfaceIndexSignatureExpression[];

    public readonly kind = AstNodeKind.InlineInterfaceExpression;

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    get leadingTrivia(): Token[] {
        return this.tokens.open?.leadingTrivia;
    }

    public transpile(state: BrsTranspileState): TranspileResult {
        return [this.getType({ flags: SymbolTypeFlag.typetime }).toTypeString()];
    }

    public walk(visitor: WalkVisitor, options: WalkOptions) {
        if (options.walkMode & InternalWalkMode.walkExpressions) {
            walkArray(this.members, visitor, options, this);
            walkArray(this.indexSignatures, visitor, options, this);
        }
    }

    public getType(options: GetTypeOptions): BscType {
        const resultType = new InlineInterfaceType();
        resultType.indexSignature = this.indexSignatures[0]?.getIndexSignature({ ...options, typeChain: undefined });
        for (const member of this.members) {
            let memberName = member.tokens?.name?.text ?? '';
            if (member.tokens.name.kind === TokenKind.StringLiteral) {
                memberName = memberName.replace(/"/g, ''); // remove quotes if it was a stringLiteral
            }
            if (memberName) {
                const memberType = member?.getType({ ...options, typeChain: undefined }); // no typechain info needed
                let flag = SymbolTypeFlag.runtime;
                if (member.isOptional) {
                    flag |= SymbolTypeFlag.optional;
                }
                resultType.addMember(memberName, { definingNode: member }, memberType, flag);
            }
        }
        return resultType;
    }

    /**
     * Get the members and index signatures in the order they appear in the source code. Items without a location (i.e. added by a plugin) come last.
     * `tokens.commas` is indexed by this order
     */
    public getItemsInSourceOrder(): Array<InlineInterfaceMemberExpression | InlineInterfaceIndexSignatureExpression> {
        const items: Array<InlineInterfaceMemberExpression | InlineInterfaceIndexSignatureExpression> = [...this.members ?? []];
        if (this.indexSignatures?.length > 0) {
            items.push(...this.indexSignatures);
            //sort is stable, so items without a location keep their relative order at the end
            items.sort((a, b) => {
                if (!a.sourceInfo || !b.sourceInfo) {
                    return (a.sourceInfo ? 0 : 1) - (b.sourceInfo ? 0 : 1);
                }
                return a.startPosition - b.startPosition;
            });
        }
        return items;
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.tokenToSourceNodeWithTrivia(this.tokens.open),
            state.nodesToSourceNode(this.getItemsInSourceOrder(), this.tokens.commas, ', '),
            state.tokenToSourceNodeWithTrivia(this.tokens.close)
        );
    }

    public clone() {
        return this.finalizeClone(
            new InlineInterfaceExpression({
                commas: this.tokens.commas?.map(x => util.cloneToken(x)),
                open: util.cloneToken(this.tokens.open),
                members: this.members?.map(x => x?.clone()),
                indexSignatures: this.indexSignatures?.map(x => x?.clone()),
                close: util.cloneToken(this.tokens.close)
            }),
            ['members', 'indexSignatures']
        );
    }
}

export class InlineInterfaceMemberExpression extends Expression {
    constructor(options: {
        optional?: Token;
        name: Token;
        as?: Token;
        typeExpression?: TypeExpression;
    }) {
        super();
        this.tokens = {
            name: options.name,
            as: options.as,
            optional: options.optional
        };
        this.typeExpression = options.typeExpression;
        util.setBounds(this,
            this.tokens.optional,
            this.tokens.name,
            this.tokens.as,
            this.typeExpression
        );
    }

    public readonly kind = AstNodeKind.InlineInterfaceMemberExpression;

    readonly tokens: {
        readonly optional?: Token;
        readonly name: Token;
        readonly as?: Token;
    };

    public readonly typeExpression?: TypeExpression;

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    get leadingTrivia(): Token[] {
        return this.tokens.optional?.leadingTrivia ?? this.tokens.name.leadingTrivia;
    }

    public transpile(state: BrsTranspileState): TranspileResult {
        throw new Error('Method not implemented.');
    }

    public walk(visitor: WalkVisitor, options: WalkOptions) {
        if (options.walkMode & InternalWalkMode.walkExpressions) {
            walk(this, 'typeExpression', visitor, options);
        }
    }

    public getType(options: GetTypeOptions): BscType {
        return this.typeExpression?.getType(options) ?? DynamicType.instance;
    }

    public get isOptional() {
        return !!this.tokens.optional;
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.tokenToSourceNodeWithTrivia(this.tokens.optional),
            state.tokenToSourceNodeWithTrivia(this.tokens.name, this.tokens.optional ? ' ' : ''),
            state.tokenToSourceNodeWithTrivia(this.tokens.as, ' '),
            state.nodeToSourceNode(this.typeExpression, ' ')
        );
    }

    public clone() {
        return this.finalizeClone(
            new InlineInterfaceMemberExpression({
                typeExpression: this.typeExpression?.clone(),
                as: util.cloneToken(this.tokens.as),
                name: util.cloneToken(this.tokens.name),
                optional: util.cloneToken(this.tokens.optional)
            }),
            ['typeExpression']
        );
    }
}

/**
 * An index signature in an inline interface type, i.e. `{ [key as string] as integer }`
 */
export class InlineInterfaceIndexSignatureExpression extends Expression {
    constructor(options: {
        optional?: Token;
        leftBracket?: Token;
        keyName: Identifier;
        keyAs?: Token;
        keyTypeExpression?: TypeExpression;
        rightBracket?: Token;
        as?: Token;
        valueTypeExpression?: TypeExpression;
    }) {
        super();
        this.tokens = {
            optional: options.optional,
            leftBracket: options.leftBracket,
            keyName: options.keyName,
            keyAs: options.keyAs,
            rightBracket: options.rightBracket,
            as: options.as
        };
        this.keyTypeExpression = options.keyTypeExpression;
        this.valueTypeExpression = options.valueTypeExpression;
        util.setBounds(this,
            this.tokens.optional,
            this.tokens.leftBracket,
            this.tokens.keyName,
            this.tokens.keyAs,
            this.keyTypeExpression,
            this.tokens.rightBracket,
            this.tokens.as,
            this.valueTypeExpression
        );
    }

    public readonly kind = AstNodeKind.InlineInterfaceIndexSignatureExpression;

    readonly tokens: {
        readonly optional?: Token;
        readonly leftBracket?: Token;
        readonly keyName: Identifier;
        readonly keyAs?: Token;
        readonly rightBracket?: Token;
        readonly as?: Token;
    };

    public readonly keyTypeExpression?: TypeExpression;

    public readonly valueTypeExpression?: TypeExpression;

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    get leadingTrivia(): Token[] {
        return this.tokens.optional?.leadingTrivia ?? this.tokens.leftBracket?.leadingTrivia;
    }

    public transpile(state: BrsTranspileState): TranspileResult {
        throw new Error('Method not implemented.');
    }

    public walk(visitor: WalkVisitor, options: WalkOptions) {
        if (options.walkMode & InternalWalkMode.walkExpressions) {
            walk(this, 'keyTypeExpression', visitor, options);
            walk(this, 'valueTypeExpression', visitor, options);
        }
    }

    public getType(options: GetTypeOptions): BscType {
        return this.valueTypeExpression?.getType(options) ?? DynamicType.instance;
    }

    /**
     * Builds the index signature this expression declares, for the inline interface type that owns it
     */
    public getIndexSignature(options: GetTypeOptions): IndexSignature {
        return {
            keyName: this.tokens.keyName?.text,
            keyType: this.keyTypeExpression?.getType(options) ?? StringType.instance,
            valueType: this.getType(options),
            definingNode: this
        };
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.tokenToSourceNodeWithTrivia(this.tokens.optional),
            state.tokenToSourceNodeWithTrivia(this.tokens.leftBracket, this.tokens.optional ? ' ' : ''),
            state.tokenToSourceNodeWithTrivia(this.tokens.keyName),
            state.tokenToSourceNodeWithTrivia(this.tokens.keyAs, ' '),
            state.nodeToSourceNode(this.keyTypeExpression, ' '),
            state.tokenToSourceNodeWithTrivia(this.tokens.rightBracket),
            state.tokenToSourceNodeWithTrivia(this.tokens.as, ' '),
            state.nodeToSourceNode(this.valueTypeExpression, ' ')
        );
    }

    public clone() {
        return this.finalizeClone(
            new InlineInterfaceIndexSignatureExpression({
                optional: util.cloneToken(this.tokens.optional),
                leftBracket: util.cloneToken(this.tokens.leftBracket),
                keyName: util.cloneToken(this.tokens.keyName),
                keyAs: util.cloneToken(this.tokens.keyAs),
                keyTypeExpression: this.keyTypeExpression?.clone(),
                rightBracket: util.cloneToken(this.tokens.rightBracket),
                as: util.cloneToken(this.tokens.as),
                valueTypeExpression: this.valueTypeExpression?.clone()
            }),
            ['keyTypeExpression', 'valueTypeExpression']
        );
    }
}

export class TypedFunctionTypeExpression extends Expression {
    constructor(options: {
        functionType?: Token;
        leftParen?: Token;
        params?: FunctionParameterExpression[];
        rightParen?: Token;
        as?: Token;
        returnType?: TypeExpression;

        /**
         * The commas between the parameters, where `commas[i]` is the comma after `params[i]`
         */
        commas?: Token[];
    }) {
        super();
        this.tokens = {
            functionType: options.functionType,
            leftParen: options.leftParen,
            rightParen: options.rightParen,
            as: options.as,
            commas: options.commas
        };
        this.params = options.params;
        this.returnType = options.returnType;
        util.setBounds(this,
            this.tokens.functionType,
            this.tokens.leftParen,
            ...this.params,
            this.tokens.rightParen,
            this.tokens.as,
            this.returnType
        );
    }

    public readonly kind = AstNodeKind.TypedFunctionTypeExpression;

    public readonly tokens: {
        readonly functionType?: Token;
        readonly leftParen?: Token;
        readonly rightParen?: Token;
        readonly as?: Token;
        /**
         * The commas between the parameters, where `commas[i]` is the comma after `params[i]`
         */
        readonly commas?: Token[];
    };

    public readonly params: FunctionParameterExpression[];
    public readonly returnType?: TypeExpression;

    public readonly startPosition: number;
    public readonly endPosition: number;
    public readonly sourceInfo: SourceInfo | undefined;

    public transpile(state: BrsTranspileState): TranspileResult {
        return [this.getType({ flags: SymbolTypeFlag.typetime }).toTypeString()];
    }

    public getTypedef(state: BrsTranspileState): TranspileResult {
        //preserve the full signature (param names/types, return type) in typedefs,
        //rather than the generic runtime type name used by `transpile()`
        return [this.getType({ flags: SymbolTypeFlag.typetime }).toString()];
    }

    public walk(visitor: WalkVisitor, options: WalkOptions) {
        if (options.walkMode & InternalWalkMode.walkExpressions) {
            walkArray(this.params, visitor, options, this);
            walk(this, 'returnType', visitor, options);
        }
    }

    public getType(options: GetTypeOptions): BscType {
        const returnType = this.returnType?.getType({ ...options, typeChain: undefined }) ?? DynamicType.instance;
        const functionType = new TypedFunctionType(returnType);
        for (const param of this.params) {
            functionType.addParameter(param.tokens.name.text, param.getType({ ...options, typeChain: undefined }), !!param.defaultValue);
        }
        functionType.setSub(this.tokens.functionType?.kind === TokenKind.Sub);

        options.typeChain?.push(new TypeChainEntry({
            name: '',
            type: functionType,
            astNode: this,
            data: options.data
        }));

        return functionType;
    }

    public toSourceNode(state: TranspileState): SourceNode {
        return state.toSourceNode(
            state.tokenToSourceNodeWithTrivia(this.tokens.functionType),
            state.tokenToSourceNodeWithTrivia(this.tokens.leftParen),
            state.nodesToSourceNode(this.params, this.tokens.commas, ', '),
            state.tokenToSourceNodeWithTrivia(this.tokens.rightParen),
            state.tokenToSourceNodeWithTrivia(this.tokens.as, ' '),
            state.nodeToSourceNode(this.returnType, ' ')
        );
    }

    public clone() {
        return this.finalizeClone(
            new TypedFunctionTypeExpression({
                commas: this.tokens.commas?.map(x => util.cloneToken(x)),
                functionType: util.cloneToken(this.tokens.functionType),
                leftParen: util.cloneToken(this.tokens.leftParen),
                params: this.params?.map(x => x?.clone()),
                rightParen: util.cloneToken(this.tokens.rightParen),
                as: util.cloneToken(this.tokens.as),
                returnType: this.returnType?.clone()
            }),
            ['params', 'returnType']
        );
    }
}


/**
 * A list of names of functions that are restricted from being stored to a
 * variable, property, or passed as an argument. (i.e. `type` or `createobject`).
 * Names are stored in lower case.
 */
const nonReferenceableFunctions: ReadonlySet<string> = new Set([
    'createobject',
    'type',
    'getglobalaa',
    'box',
    'run',
    'eval',
    'getlastruncompileerror',
    'getlastrunruntimeerror',
    'tab',
    'pos'
]);
