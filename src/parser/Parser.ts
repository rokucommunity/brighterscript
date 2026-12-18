import type { Token, Identifier, Locatable } from '../lexer/Token';
import { isToken } from '../lexer/Token';
import type { BlockTerminator, PrintSeparatorToken } from '../lexer/TokenKind';
import { Lexer } from '../lexer/Lexer';
import { TranspileState } from './TranspileState';
import {
    AllowedLocalIdentifiers,
    AllowedTypeIdentifiers,
    DeclarableTypes,
    AllowedProperties,
    AssignmentOperators,
    BrighterScriptSourceLiterals,
    DisallowedFunctionIdentifiersText,
    DisallowedLocalIdentifiersText,
    TokenKind,
    BlockTerminators,
    ReservedWords,
    CompoundAssignmentOperators,
    BinaryExpressionOperatorTokens,
    AllowedTriviaTokens
} from '../lexer/TokenKind';
import {
    AliasStatement,
    AssignmentStatement,
    Block,
    Body,
    CatchStatement,
    ContinueStatement,
    ClassStatement,
    ConstStatement,
    ConditionalCompileStatement,
    DimStatement,
    DottedSetStatement,
    EndStatement,
    EnumMemberStatement,
    EnumStatement,
    ExitStatement,
    ExpressionStatement,
    ForEachStatement,
    FieldStatement,
    ForStatement,
    FunctionStatement,
    GotoStatement,
    IfStatement,
    ImportStatement,
    IncrementStatement,
    IndexedSetStatement,
    InterfaceFieldStatement,
    InterfaceIndexSignatureStatement,
    InterfaceMethodStatement,
    InterfaceStatement,
    LabelStatement,
    LibraryStatement,
    MethodStatement,
    NamespaceStatement,
    PrintStatement,
    ReturnStatement,
    SelectCaseStatement,
    CaseStatement,
    StopStatement,
    ThrowStatement,
    TryCatchStatement,
    WhileStatement,
    TypecastStatement,
    ConditionalCompileConstStatement,
    ConditionalCompileErrorStatement,
    AugmentedAssignmentStatement,
    TypeStatement
} from './Statement';
import type { DiagnosticInfo } from '../DiagnosticMessages';
import { DiagnosticMessages } from '../DiagnosticMessages';
import { util } from '../util';
import {
    AAIndexedMemberExpression,
    AALiteralExpression,
    AAMemberExpression,
    AnnotationExpression,
    ArrayLiteralExpression,
    BinaryExpression,
    CallExpression,
    CallfuncExpression,
    DottedGetExpression,
    EscapedCharCodeLiteralExpression,
    FunctionExpression,
    FunctionParameterExpression,
    GroupingExpression,
    IndexedGetExpression,
    LiteralExpression,
    NewExpression,
    NullCoalescingExpression,
    RegexLiteralExpression,
    SourceLiteralExpression,
    TaggedTemplateStringExpression,
    TemplateStringExpression,
    TemplateStringQuasiExpression,
    TernaryExpression,
    TypecastExpression,
    TypeExpression,
    TypedArrayExpression,
    SpreadExpression,
    UnaryExpression,
    VariableExpression,
    XmlAttributeGetExpression,
    PrintSeparatorExpression,
    InlineInterfaceExpression,
    InlineInterfaceMemberExpression,
    InlineInterfaceIndexSignatureExpression,
    TypedFunctionTypeExpression
} from './Expression';
import type { Range } from 'vscode-languageserver';
import type { Logger } from '../logging';
import { createLogger } from '../logging';
import { isAnnotationExpression, isCallExpression, isCallfuncExpression, isDottedGetExpression, isIfStatement, isIndexedGetExpression, isConditionalCompileStatement, isTypecastExpression, isXmlAttributeGetExpression } from '../astUtils/reflection';
import { bscFactory } from '../factory/BscFactory';
import type { Expression, Statement } from './AstNode';
import type { BsDiagnosticInput, DeepWriteable } from '../interfaces';
import { getFirmwareCapabilities } from '../RokuConstants';
import { TokenObject } from '../lexer/TokenObject';

const declarableTypesLower = [...DeclarableTypes].map(tokenKind => tokenKind.toLowerCase());

/**
 * A token kind, or a set of them. The parser's check/consume helpers accept these, so a whole list (eg. `AllowedProperties`) is passed
 * as-is instead of being spread into a new argument array and scanned on every call
 */
type TokenKindMatcher = TokenKind | ReadonlySet<TokenKind>;

/**
 * Does `kind` match any of the given kinds or sets of kinds?
 */
function matchesTokenKind(kind: TokenKind, matchers: TokenKindMatcher[]) {
    for (const matcher of matchers) {
        if (typeof matcher === 'string' ? matcher === kind : matcher.has(kind)) {
            return true;
        }
    }
    return false;
}

/**
 * In plain BrightScript mode, the BrighterScript source literals (eg. `SOURCE_FILE_PATH`) can also be used as regular variables
 */
const AllowedLocalIdentifiersInBrightScriptMode: ReadonlySet<TokenKind> = new Set<TokenKind>([...AllowedLocalIdentifiers, ...BrighterScriptSourceLiterals]);

const NoTokenKinds: ReadonlySet<TokenKind> = new Set<TokenKind>();

/**
 * `CompoundAssignmentOperators` as an array, for spreading into diagnostic messages (spreading a Set goes through its iterator, which is much slower than copying an array)
 */
const CompoundAssignmentOperatorsList: ReadonlyArray<TokenKind> = [...CompoundAssignmentOperators];

export class Parser {
    /**
     * The array of tokens passed to `parse()`
     */
    public tokens = [] as Token[];

    /**
     * The current token index
     */
    public current: number;

    /**
     * The list of statements for the parsed file
     */
    public ast = new Body({ statements: [] });

    public get eofToken(): Token {
        const lastToken = this.tokens?.[this.tokens.length - 1];
        if (lastToken?.kind === TokenKind.Eof) {
            return lastToken;
        }
    }

    /**
     * The top-level symbol table for the body of this file.
     */
    public get symbolTable() {
        return this.ast.symbolTable;
    }

    /**
     * The list of diagnostics found during the parse process
     */
    public diagnostics: BsDiagnosticInput[];

    /**
     * The depth of the calls to function declarations. Helps some checks know if they are at the root or not.
     */
    private namespaceAndFunctionDepth: number;

    /**
     * The options used to parse the file
     */
    public options: ParseOptions;

    /**
     * Whether line continuation after binary operators is allowed.
     * Enabled in BrighterScript mode, or when minFirmwareVersion >= 15.3.
     */
    private allowLineContinuation: boolean;

    /**
     * If line continuation is enabled, consumes all immediately following Newline tokens.
     * Call this after matching a binary operator to allow the right-hand operand on the next line.
     */
    private consumeNewlinesIfAllowed() {
        if (this.allowLineContinuation) {
            while (this.match(TokenKind.Newline)) { }
        }
    }

    private globalTerminators = [] as TokenKind[][];

    /**
     * How many `select case` statements we are currently nested inside of (reset to zero inside function bodies).
     * While greater than zero, every block also stops at `case` and `end select` so that an unterminated inner
     * block (i.e. a missing `end if` while the user is typing) doesn't swallow the rest of the `select case`
     */
    private selectCaseDepth = 0;

    /**
     * A list of identifiers that are permitted to be used as local variables. We store this in a property because we augment the list in the constructor
     * based on the parse mode
     */
    private allowedLocalIdentifiers: ReadonlySet<TokenKind>;

    /**
     * Annotations collected which should be attached to the next statement
     */
    private pendingAnnotations: AnnotationExpression[];

    /**
     * Get the currently active global terminators
     */
    private peekGlobalTerminators() {
        return this.globalTerminators[this.globalTerminators.length - 1] ?? [];
    }

    /**
     * Static wrapper around creating a new parser and parsing a list of tokens
     */
    public static parse(toParse: Token[] | string, options?: ParseOptions): Parser {
        return new Parser().parse(toParse, options);
    }

    /**
     * Parses an array of `Token`s into an abstract syntax tree
     * @param toParse the array of tokens to parse. May not contain any whitespace tokens
     * @returns the same instance of the parser which contains the diagnostics and statements
     */
    public parse(toParse: Token[] | string, options?: ParseOptions) {
        this.logger = options?.logger ?? createLogger();
        options = this.sanitizeParseOptions(options);
        this.options = options;
        //the parser has no `Program` reference, so derive capabilities from the raw version string
        this.allowLineContinuation = options.mode === ParseMode.BrighterScript ||
            getFirmwareCapabilities(this.options.minFirmwareVersion).lineContinuation;

        let tokens: Token[];
        if (typeof toParse === 'string') {
            tokens = Lexer.scan(toParse, {
                trackLocations: options.trackLocations,
                srcPath: options?.srcPath
            }).tokens;
        } else {
            tokens = toParse;
        }
        this.tokens = tokens;
        //when in plain brightscript mode, the BrighterScript source literals can be used as regular variables
        this.allowedLocalIdentifiers = this.options.mode === ParseMode.BrightScript ? AllowedLocalIdentifiersInBrightScriptMode : AllowedLocalIdentifiers;
        this.current = 0;
        this.diagnostics = [];
        this.hasDiscardedDiagnostics = false;
        this.claimedTriviaTokens.clear();
        this.namespaceAndFunctionDepth = 0;
        this.selectCaseDepth = 0;
        this.pendingAnnotations = [];

        if (options.typeOnly) {
            this.ast = new Body({ statements: [this.typeExpression()] });
            if (!this.isAtEnd()) {
                this.diagnostics.push({
                    ...DiagnosticMessages.unexpectedToken(this.peek().text),
                    location: this.peek()
                });
            }
        } else {
            this.ast = this.body();
        }
        //the eof token holds all of the trivia after the last statement
        this.ast.tokens.eof = this.eofToken;
        //when there are syntax errors, some tokens may have been skipped. keep them in the AST so it still represents the full source code
        if (this.diagnostics.length > 0 || this.hasDiscardedDiagnostics) {
            this.reclaimSkippedTokens();
        }
        this.ast.bsConsts = options.bsConsts;
        //now that we've built the AST, link every node to its parent
        this.ast.link();
        return this;
    }

    private logger: Logger;

    /**
     * Set to true whenever diagnostics were discarded during parsing (i.e. errors inside a `#if false` block)
     */
    private hasDiscardedDiagnostics = false;

    /**
     * Trivia tokens that were moved out of the leading trivia of the next token by `claimTriviaToken`
     */
    private claimedTriviaTokens = new Set<Token>();

    /**
     * Remove all diagnostics after the given index (i.e. to ignore errors inside a `#if false` block)
     */
    private discardDiagnosticsAfter(index: number) {
        if (this.diagnostics.length > index) {
            this.diagnostics.splice(index, this.diagnostics.length - index);
            this.hasDiscardedDiagnostics = true;
        }
    }

    /**
     * When the parser recovers from a syntax error, it skips tokens that don't fit into the AST, which means they would be lost
     * when converting the AST back into source code. Move each skipped token (and its leading trivia) into the leading trivia
     * of the next token that is part of the AST, so that `ast.toString()` still produces the original source code.
     */
    private reclaimSkippedTokens() {
        //find every token that is referenced by the AST
        const state = new TranspileState('', {});
        state.writtenTokens = new Set();
        state.nodeToSourceNode(this.ast);

        let skipped: Token[] = [];
        for (const token of this.tokens) {
            if (state.writtenTokens.has(token)) {
                if (skipped.length > 0) {
                    token.leadingTrivia = [...skipped, ...(token.leadingTrivia ?? [])];
                    skipped = [];
                }
                //trivia tokens are already included in the leading trivia of the next non-trivia token
            } else if (!AllowedTriviaTokens.has(token.kind) || this.claimedTriviaTokens.has(token)) {
                //skipped tokens (including trivia tokens that were removed from the leading trivia of the next token by `claimTriviaToken`)
                skipped.push(...(token.leadingTrivia ?? []), token);
                token.leadingTrivia = undefined;
            }
        }
    }

    private body() {
        const parentAnnotations = this.enterAnnotationBlock();

        const statements: Statement[] = [];
        if (this.tokens.length > 0) {
            this.consumeStatementSeparators(true);

            try {
                while (
                    //not at end of tokens
                    !this.isAtEnd() &&
                    //the next token is not one of the end terminators
                    !this.checkAny(...this.peekGlobalTerminators())
                ) {
                    let dec = this.declaration();
                    if (dec) {
                        if (!isAnnotationExpression(dec)) {
                            this.consumePendingAnnotations(dec);
                            statements.push(dec);
                            //ensure statement separator
                            this.consumeStatementSeparators(false);
                        } else {
                            this.consumeStatementSeparators(true);
                        }
                    }
                }
            } catch (parseError) {
                //do nothing with the parse error for now. perhaps we can remove this?
                console.error(parseError);
            }
        }

        this.exitAnnotationBlock(parentAnnotations);
        //construct the body once all of its statements are known, so its bounds are computed from them
        return new Body({ statements: statements });
    }

    private sanitizeParseOptions(options: ParseOptions) {
        options ??= {
            srcPath: undefined
        };
        options.mode ??= ParseMode.BrightScript;
        options.trackLocations ??= true;
        return options;
    }

    /**
     * Determine if the parser is currently parsing tokens at the root level.
     */
    private isAtRootLevel() {
        return this.namespaceAndFunctionDepth === 0;
    }

    /**
     * Throws an error if the input file type is not BrighterScript
     */
    private warnIfNotBrighterScriptMode(featureName: string) {
        if (this.options.mode !== ParseMode.BrighterScript) {
            let diagnostic = {
                ...DiagnosticMessages.bsFeatureNotSupportedInBrsFiles(featureName),
                location: this.peek()
            };
            this.diagnostics.push(diagnostic);
        }
    }

    /**
     * Parse a spread expression (`...operand`) inside an array or AA literal.
     * The current token must be `...`. Whitespace between `...` and its operand is allowed (`[... items]`)
     */
    private spreadExpression() {
        this.warnIfNotBrighterScriptMode('spread operator');
        let dotDotDot = this.advance();
        return new SpreadExpression({ dotDotDot: dotDotDot, expression: this.expression() });
    }

    /**
     * Throws an exception using the last diagnostic message
     */
    private lastDiagnosticAsError() {
        let error = new Error(this.diagnostics[this.diagnostics.length - 1]?.message ?? 'Unknown error');
        (error as any).isDiagnostic = true;
        return error;
    }

    private declaration(): Statement | AnnotationExpression | undefined {
        try {
            if (this.checkAny(TokenKind.HashConst)) {
                return this.conditionalCompileConstStatement();
            }
            if (this.checkAny(TokenKind.HashIf)) {
                return this.conditionalCompileStatement();
            }
            if (this.checkAny(TokenKind.HashError)) {
                return this.conditionalCompileErrorStatement();
            }

            if (this.checkAny(TokenKind.Sub, TokenKind.Function)) {
                return this.functionDeclaration(false);
            }

            if (this.checkLibrary()) {
                return this.libraryStatement();
            }

            if (this.checkAlias()) {
                return this.aliasStatement();
            }
            if (this.checkTypeStatement()) {
                return this.typeStatement();
            }

            if (this.check(TokenKind.Const) && this.checkAnyNext(TokenKind.Identifier, this.allowedLocalIdentifiers)) {
                return this.constDeclaration();
            }

            if (this.check(TokenKind.At) && this.checkNext(TokenKind.Identifier)) {
                return this.annotationExpression();
            }

            //catch certain global terminators to prevent unnecessary lookahead (i.e. like `end namespace`, no need to continue)
            if (this.checkAny(...this.peekGlobalTerminators())) {
                return;
            }

            return this.statement();
        } catch (error: any) {
            //if the error is not a diagnostic, then log the error for debugging purposes
            if (!error.isDiagnostic) {
                this.logger.error(error);
            }
            this.synchronize();
        }
    }

    /**
     * Try to get an identifier. If not found, add diagnostic and return undefined
     */
    private tryIdentifier(...additionalTokenKinds: TokenKindMatcher[]): Identifier | undefined {
        const identifier = this.tryConsume(
            DiagnosticMessages.expectedIdentifier(),
            TokenKind.Identifier,
            ...additionalTokenKinds
        ) as Identifier;
        if (identifier) {
            // force the name into an identifier so the AST makes some sense
            identifier.kind = TokenKind.Identifier;
            return identifier;
        }
    }

    private identifier(...additionalTokenKinds: TokenKindMatcher[]) {
        const identifier = this.consume(
            DiagnosticMessages.expectedIdentifier(),
            TokenKind.Identifier,
            ...additionalTokenKinds
        ) as Identifier;
        // force the name into an identifier so the AST makes some sense
        identifier.kind = TokenKind.Identifier;
        return identifier;
    }

    private enumMemberStatement() {
        const name = this.consume(
            DiagnosticMessages.expectedIdentifier(),
            TokenKind.Identifier,
            AllowedProperties
        ) as Identifier;
        let equalsToken: Token;
        let value: Expression;
        //look for `= SOME_EXPRESSION`
        if (this.check(TokenKind.Equal)) {
            equalsToken = this.advance();
            value = this.expression();
        }
        const statement = new EnumMemberStatement({ name: name, equals: equalsToken, value: value });
        return statement;
    }

    /**
     * Create a new InterfaceMethodStatement. This should only be called from within `interfaceDeclaration`
     */
    private interfaceFieldStatement(optionalKeyword?: Token) {
        const name = this.identifier(AllowedProperties);
        let asToken;
        let typeExpression;
        if (this.check(TokenKind.As)) {
            [asToken, typeExpression] = this.consumeAsTokenAndTypeExpression();
        }
        return new InterfaceFieldStatement({ name: name, as: asToken, typeExpression: typeExpression, optional: optionalKeyword });
    }

    /**
     * Create a new InterfaceIndexSignatureStatement. This should only be called from within `interfaceDeclaration`
     */
    private interfaceIndexSignatureStatement(optionalKeyword?: Token) {
        return new InterfaceIndexSignatureStatement(this.indexSignatureParts(optionalKeyword));
    }

    /**
     * Parse `[keyName as KeyType] as ValueType`. The current token must be the opening `[`.
     * The key name is a plain identifier (not a parameter), so it never becomes a local variable.
     */
    private indexSignatureParts(optionalKeyword?: Token) {
        const leftBracket = this.advance();
        const keyName = this.identifier(AllowedProperties);
        const keyAs = this.consumeToken(TokenKind.As);
        const keyTypeExpression = this.typeExpression();
        const rightBracket = this.consume(
            DiagnosticMessages.unmatchedLeftToken(leftBracket.text, 'index signature'),
            TokenKind.RightSquareBracket
        );
        let valueAs: Token;
        let valueTypeExpression: TypeExpression;
        if (this.check(TokenKind.As)) {
            [valueAs, valueTypeExpression] = this.consumeAsTokenAndTypeExpression(true);
        }
        return {
            optional: optionalKeyword,
            leftBracket: leftBracket,
            keyName: keyName,
            keyAs: keyAs,
            keyTypeExpression: keyTypeExpression,
            rightBracket: rightBracket,
            as: valueAs,
            valueTypeExpression: valueTypeExpression
        };
    }

    private consumeAsTokenAndTypeExpression(ignoreDiagnostics = false): [Token, TypeExpression] {
        let asToken = this.consumeToken(TokenKind.As);
        let typeExpression: TypeExpression;
        if (asToken) {
            //if there's nothing after the `as`, add a diagnostic and continue
            if (this.checkEndOfStatement()) {
                if (!ignoreDiagnostics) {
                    this.diagnostics.push({
                        ...DiagnosticMessages.expectedIdentifier(asToken.text),
                        location: asToken
                    });
                }
                //consume the statement separator
                this.consumeStatementSeparators();
            } else if (!this.checkAny(TokenKind.Identifier, TokenKind.LeftCurlyBrace, TokenKind.LeftParen, DeclarableTypes, AllowedTypeIdentifiers)) {
                if (!ignoreDiagnostics) {
                    this.diagnostics.push({
                        ...DiagnosticMessages.expectedIdentifier(asToken.text),
                        location: asToken
                    });
                }
            } else {
                typeExpression = this.typeExpression();
            }
        }
        if (this.checkAny(TokenKind.And, TokenKind.Or)) {
            this.warnIfNotBrighterScriptMode('custom types');
        }
        return [asToken, typeExpression];
    }

    /**
     * Create a new InterfaceMethodStatement. This should only be called from within `interfaceDeclaration()`
     */
    private interfaceMethodStatement(optionalKeyword?: Token) {
        const functionType = this.advance();
        const name = this.identifier(AllowedProperties);
        const leftParen = this.consume(DiagnosticMessages.expectedToken(TokenKind.LeftParen), TokenKind.LeftParen);

        let params = [] as FunctionParameterExpression[];
        const commas: Token[] = [];
        if (!this.check(TokenKind.RightParen)) {
            do {
                if (params.length >= CallExpression.MaximumArguments) {
                    this.diagnostics.push({
                        ...DiagnosticMessages.tooManyCallableParameters(params.length, CallExpression.MaximumArguments),
                        location: this.peek()
                    });
                }

                params.push(this.functionParameter());
            } while (this.matchSeparator(TokenKind.Comma, commas));
        }
        const rightParen = this.consumeToken(TokenKind.RightParen);
        // let asToken = null as Token;
        // let returnTypeExpression: TypeExpression;
        let asToken: Token;
        let returnTypeExpression: TypeExpression;
        if (this.check(TokenKind.As)) {
            [asToken, returnTypeExpression] = this.consumeAsTokenAndTypeExpression();
        }

        return new InterfaceMethodStatement({
            functionType: functionType,
            name: name,
            leftParen: leftParen,
            params: params,
            commas: commas,
            rightParen: rightParen,
            as: asToken,
            returnTypeExpression: returnTypeExpression,
            optional: optionalKeyword
        });
    }

    private interfaceDeclaration(): InterfaceStatement {
        this.warnIfNotBrighterScriptMode('interface declarations');

        const parentAnnotations = this.enterAnnotationBlock();

        const interfaceToken = this.consume(
            DiagnosticMessages.expectedKeyword(TokenKind.Interface),
            TokenKind.Interface
        );
        const nameToken = this.identifier(this.allowedLocalIdentifiers);

        let extendsToken: Token;
        let parentInterfaceName: TypeExpression;

        if (this.peek().text.toLowerCase() === 'extends') {
            extendsToken = this.advance();
            if (this.checkEndOfStatement()) {
                this.diagnostics.push({
                    ...DiagnosticMessages.expectedIdentifier(extendsToken.text),
                    location: extendsToken
                });
            } else {
                parentInterfaceName = this.typeExpression();
            }
        }
        this.consumeStatementSeparators();
        //gather up all interface members (Fields, Methods)
        let body = [] as Statement[];
        while (this.checkAny(TokenKind.Comment, TokenKind.Identifier, TokenKind.At, TokenKind.LeftSquareBracket, AllowedProperties)) {
            try {
                //break out of this loop if we encountered the `EndInterface` token not followed by `as`
                if (this.check(TokenKind.EndInterface) && !this.checkNext(TokenKind.As)) {
                    break;
                }

                let decl: Statement;

                //collect leading annotations
                if (this.check(TokenKind.At)) {
                    this.annotationExpression();
                }
                const optionalKeyword = this.consumeTokenIf(TokenKind.Optional);
                //index signatures
                if (this.check(TokenKind.LeftSquareBracket)) {
                    decl = this.interfaceIndexSignatureStatement(optionalKeyword);
                    //fields
                } else if (this.checkAny(TokenKind.Identifier, AllowedProperties) && this.checkAnyNext(TokenKind.As, TokenKind.Newline, TokenKind.Comment)) {
                    decl = this.interfaceFieldStatement(optionalKeyword);
                    //field with name = 'optional'
                } else if (optionalKeyword && this.checkAny(TokenKind.As, TokenKind.Newline, TokenKind.Comment)) {
                    //rewind one place, so that 'optional' is the field name
                    this.current--;
                    decl = this.interfaceFieldStatement();

                    //methods (function/sub keyword followed by opening paren)
                } else if (this.checkAny(TokenKind.Function, TokenKind.Sub) && this.checkAnyNext(TokenKind.Identifier, AllowedProperties)) {
                    decl = this.interfaceMethodStatement(optionalKeyword);

                }
                if (decl) {
                    this.consumePendingAnnotations(decl);
                    body.push(decl);
                } else {
                    //we didn't find a declaration...flag tokens until next line
                    this.flagUntil(TokenKind.Newline, TokenKind.Colon, TokenKind.Eof);
                }
            } catch (e) {
                //throw out any failed members and move on to the next line
                this.flagUntil(TokenKind.Newline, TokenKind.Colon, TokenKind.Eof);
            }

            //ensure statement separator
            this.consumeStatementSeparators();
        }

        //consume the final `end interface` token
        const endInterfaceToken = this.consumeToken(TokenKind.EndInterface);

        const statement = new InterfaceStatement({
            interface: interfaceToken,
            name: nameToken,
            extends: extendsToken,
            parentInterfaceName: parentInterfaceName,
            body: body,
            endInterface: endInterfaceToken
        });
        this.exitAnnotationBlock(parentAnnotations);
        return statement;
    }

    private enumDeclaration(): EnumStatement {
        const enumToken = this.consume(
            DiagnosticMessages.expectedKeyword(TokenKind.Enum),
            TokenKind.Enum
        );
        const nameToken = this.tryIdentifier(this.allowedLocalIdentifiers);

        this.warnIfNotBrighterScriptMode('enum declarations');

        const parentAnnotations = this.enterAnnotationBlock();

        this.consumeStatementSeparators();

        const body: Array<EnumMemberStatement> = [];
        //gather up all members
        while (this.checkAny(TokenKind.Comment, TokenKind.Identifier, TokenKind.At, AllowedProperties)) {
            try {
                let decl: EnumMemberStatement;

                //collect leading annotations
                if (this.check(TokenKind.At)) {
                    this.annotationExpression();
                }

                //members
                if (this.checkAny(TokenKind.Identifier, AllowedProperties)) {
                    decl = this.enumMemberStatement();
                }

                if (decl) {
                    this.consumePendingAnnotations(decl);
                    body.push(decl);
                } else {
                    //we didn't find a declaration...flag tokens until next line
                    this.flagUntil(TokenKind.Newline, TokenKind.Colon, TokenKind.Eof);
                }
            } catch (e) {
                //throw out any failed members and move on to the next line
                this.flagUntil(TokenKind.Newline, TokenKind.Colon, TokenKind.Eof);
            }

            //ensure statement separator
            this.consumeStatementSeparators();
            //break out of this loop if we encountered the `EndEnum` token
            if (this.check(TokenKind.EndEnum)) {
                break;
            }
        }

        //consume the final `end interface` token
        const endEnumToken = this.consumeToken(TokenKind.EndEnum);

        const result = new EnumStatement({
            enum: enumToken,
            name: nameToken,
            body: body,
            endEnum: endEnumToken
        });

        this.exitAnnotationBlock(parentAnnotations);
        return result;
    }

    /**
     * A BrighterScript class declaration
     */
    private classDeclaration(): ClassStatement {
        this.warnIfNotBrighterScriptMode('class declarations');

        const parentAnnotations = this.enterAnnotationBlock();

        let classKeyword = this.consume(
            DiagnosticMessages.expectedKeyword(TokenKind.Class),
            TokenKind.Class
        );
        let extendsKeyword: Token;
        let parentClassName: TypeExpression;

        //get the class name
        let className = this.tryConsume(DiagnosticMessages.expectedIdentifier('class'), TokenKind.Identifier, this.allowedLocalIdentifiers) as Identifier;

        //see if the class inherits from parent
        if (this.peek().text.toLowerCase() === 'extends') {
            extendsKeyword = this.advance();
            if (this.checkEndOfStatement()) {
                this.diagnostics.push({
                    ...DiagnosticMessages.expectedIdentifier(extendsKeyword.text),
                    location: extendsKeyword
                });
            } else {
                parentClassName = this.typeExpression();
            }
        }

        //ensure statement separator
        this.consumeStatementSeparators();

        //gather up all class members (Fields, Methods)
        let body = [] as Statement[];
        while (this.checkAny(TokenKind.Public, TokenKind.Protected, TokenKind.Private, TokenKind.Function, TokenKind.Sub, TokenKind.Comment, TokenKind.Identifier, TokenKind.At, TokenKind.HashIf, AllowedProperties)) {
            try {
                let decl = this.classMemberDeclaration();
                if (decl) {
                    body.push(decl);
                }
            } catch (e) {
                //throw out any failed members and move on to the next line
                this.flagUntil(TokenKind.Newline, TokenKind.Colon, TokenKind.Eof);
            }

            //ensure statement separator
            this.consumeStatementSeparators();
        }

        //at the end of the file, `advance()` returns the previous token, so don't keep it
        const isAtEnd = this.isAtEnd();
        let endingKeyword = this.advance();
        if (endingKeyword.kind !== TokenKind.EndClass) {
            this.diagnostics.push({
                ...DiagnosticMessages.couldNotFindMatchingEndKeyword('class'),
                location: endingKeyword
            });
        }
        if (isAtEnd) {
            endingKeyword = undefined;
        }

        const result = new ClassStatement({
            class: classKeyword,
            name: className,
            body: body,
            endClass: endingKeyword,
            extends: extendsKeyword,
            parentClassName: parentClassName
        });

        this.exitAnnotationBlock(parentAnnotations);
        return result;
    }

    /**
     * Parse a single member (method, field, annotation, or conditional compile block) of a class body
     */
    private classMemberDeclaration(): Statement | undefined {
        //conditional compile blocks can wrap class members
        if (this.check(TokenKind.HashIf)) {
            const conditionalCompile = this.conditionalCompileStatement(() => this.classBodyConditionalCompileBlock());
            //without this, an annotation preceding the `#if` would leak onto whatever member follows the block
            this.consumePendingAnnotations(conditionalCompile);
            return conditionalCompile;
        }

        let decl: Statement;
        let accessModifier: Token;

        if (this.check(TokenKind.At)) {
            this.annotationExpression();
        }

        if (this.checkAny(TokenKind.Public, TokenKind.Protected, TokenKind.Private)) {
            //use actual access modifier
            accessModifier = this.advance();
        }

        let overrideKeyword: Token;
        if (this.peek().text.toLowerCase() === 'override') {
            overrideKeyword = this.advance();
        }
        //methods (function/sub keyword OR identifier followed by opening paren)
        if (this.checkAny(TokenKind.Function, TokenKind.Sub) || (this.checkAny(TokenKind.Identifier, AllowedProperties) && this.checkNext(TokenKind.LeftParen))) {
            const funcDeclaration = this.functionDeclaration(false, false);

            //if we have an overrides keyword AND this method is called 'new', that's not allowed
            if (overrideKeyword && funcDeclaration.tokens.name.text.toLowerCase() === 'new') {
                this.diagnostics.push({
                    ...DiagnosticMessages.cannotUseOverrideKeywordOnConstructorFunction(),
                    location: overrideKeyword
                });
            }

            decl = new MethodStatement({
                modifiers: accessModifier,
                name: funcDeclaration.tokens.name,
                func: funcDeclaration.func,
                override: overrideKeyword
            });

            //fields
        } else if (this.checkAny(TokenKind.Identifier, AllowedProperties)) {

            decl = this.fieldDeclaration(accessModifier);

            //class fields cannot be overridden
            if (overrideKeyword) {
                this.diagnostics.push({
                    ...DiagnosticMessages.classFieldCannotBeOverridden(),
                    location: overrideKeyword
                });
            }

        }

        if (decl) {
            this.consumePendingAnnotations(decl);
        }
        return decl;
    }

    /**
     * Parse the contents of a conditional compile branch inside a class body (class members only).
     * Follows the same token-position contract as `conditionalCompileBlock`: when a branch terminator
     * (`#else if`, `#else`, `#end if`) is found, the parser is rewound to the newline that precedes it.
     */
    private classBodyConditionalCompileBlock(): Block | undefined {
        const parentAnnotations = this.enterAnnotationBlock();

        this.consumeStatementSeparators(true);
        const conditionalEndTokens = [TokenKind.HashElse, TokenKind.HashElseIf, TokenKind.HashEndIf];
        this.globalTerminators.push(conditionalEndTokens);
        const statements: Statement[] = [];
        while (this.checkAny(TokenKind.Public, TokenKind.Protected, TokenKind.Private, TokenKind.Function, TokenKind.Sub, TokenKind.Comment, TokenKind.Identifier, TokenKind.At, TokenKind.HashIf, AllowedProperties)) {
            try {
                let decl = this.classMemberDeclaration();
                if (decl) {
                    statements.push(decl);
                }
            } catch (e) {
                //throw out any failed members and move on to the next line
                this.flagUntil(TokenKind.Newline, TokenKind.Colon, TokenKind.Eof);
            }

            //ensure statement separator
            this.consumeStatementSeparators();
        }
        this.globalTerminators.pop();

        if (this.isAtEnd()) {
            this.exitAnnotationBlock(parentAnnotations);
            return undefined;
        }

        if (this.checkAny(...conditionalEndTokens)) {
            if (this.previous().kind === TokenKind.Newline) {
                //rewind to the preceding newline (callers expect to consume it themselves)
                this.current--;
            }
            this.exitAnnotationBlock(parentAnnotations);
            return new Block({ statements: statements });
        }

        //found something that is neither a class member nor a conditional compile terminator (i.e. `end class`)
        this.diagnostics.push({
            ...DiagnosticMessages.unsafeUnmatchedTerminatorInConditionalCompileBlock(this.peek().text),
            location: this.peek()
        });
        throw this.lastDiagnosticAsError();
    }

    private fieldDeclaration(accessModifier: Token | null) {

        let optionalKeyword = this.consumeTokenIf(TokenKind.Optional);

        if (this.checkAny(TokenKind.Identifier, AllowedProperties)) {
            if (this.check(TokenKind.As)) {
                if (this.checkAnyNext(TokenKind.Comment, TokenKind.Newline)) {
                    // as <EOL>
                    // `as` is the field name
                } else if (this.checkNext(TokenKind.As)) {
                    //  as as ____
                    // first `as` is the field name
                } else if (optionalKeyword) {
                    // optional as ____
                    // optional is the field name, `as` starts type
                    // rewind current token
                    optionalKeyword = null;
                    this.current--;
                }
            }
        } else {
            // no name after `optional` ... optional is the name
            // rewind current token
            optionalKeyword = null;
            this.current--;
        }

        let name = this.consume(
            DiagnosticMessages.expectedIdentifier(),
            TokenKind.Identifier,
            AllowedProperties
        ) as Identifier;

        let asToken: Token;
        let fieldTypeExpression: TypeExpression;
        //look for `as SOME_TYPE`
        if (this.check(TokenKind.As)) {
            [asToken, fieldTypeExpression] = this.consumeAsTokenAndTypeExpression();
        }

        let initialValue: Expression;
        let equal: Token;
        //if there is a field initializer
        if (this.check(TokenKind.Equal)) {
            equal = this.advance();
            initialValue = this.expression();
        }

        return new FieldStatement({
            accessModifier: accessModifier,
            name: name,
            as: asToken,
            typeExpression: fieldTypeExpression,
            equals: equal,
            initialValue: initialValue,
            optional: optionalKeyword
        });
    }

    /**
     * An array of CallExpression for the current function body
     */
    private callExpressions = [];

    private functionDeclaration(isAnonymous: true, checkIdentifier?: boolean, onlyCallableAsMember?: boolean): FunctionExpression;
    private functionDeclaration(isAnonymous: false, checkIdentifier?: boolean, onlyCallableAsMember?: boolean): FunctionStatement;
    private functionDeclaration(isAnonymous: boolean, checkIdentifier = true, onlyCallableAsMember = false) {
        let previousCallExpressions = this.callExpressions;
        this.callExpressions = [];
        try {
            //track depth to help certain statements need to know if they are contained within a function body
            this.namespaceAndFunctionDepth++;
            let functionType: Token;
            if (this.checkAny(TokenKind.Sub, TokenKind.Function)) {
                functionType = this.advance();
            } else {
                this.diagnostics.push({
                    ...DiagnosticMessages.missingCallableKeyword(),
                    location: this.peek()
                });
                //TODO we should probably eliminate this entirely, since it's not present in the source code
                functionType = new TokenObject(
                    TokenKind.Function,
                    'function',
                    //zero-length location means derived (it's not in the source code)
                    this.peek().startPosition,
                    this.peek().startPosition,
                    this.peek().sourceInfo,
                    []
                );
            }
            let isSub = functionType?.kind === TokenKind.Sub;
            let functionTypeText = isSub ? 'sub' : 'function';
            let name: Identifier;
            let leftParen: Token;

            if (isAnonymous) {
                leftParen = this.consume(
                    DiagnosticMessages.expectedToken('('),
                    TokenKind.LeftParen
                );
            } else {
                name = this.consume(
                    DiagnosticMessages.expectedIdentifier(functionTypeText),
                    TokenKind.Identifier,
                    AllowedProperties
                ) as Identifier;
                leftParen = this.consume(
                    DiagnosticMessages.expectedToken('('),
                    TokenKind.LeftParen
                );

                //prevent functions from ending with type designators
                let lastChar = name.text[name.text.length - 1];
                if (['$', '%', '!', '#', '&'].includes(lastChar)) {
                    //don't throw this error; let the parser continue
                    this.diagnostics.push({
                        ...DiagnosticMessages.invalidIdentifier(name.text, lastChar),
                        location: name
                    });
                }

                //flag functions with keywords for names (only for standard functions)
                if (checkIdentifier && DisallowedFunctionIdentifiersText.has(name.text.toLowerCase())) {
                    this.diagnostics.push({
                        ...DiagnosticMessages.cannotUseReservedWordAsIdentifier(name.text),
                        location: name
                    });
                }
            }

            let params = [] as FunctionParameterExpression[];
            const commas: Token[] = [];
            let asToken: Token;
            let typeExpression: TypeExpression;
            if (!this.check(TokenKind.RightParen)) {
                do {
                    params.push(this.functionParameter());
                } while (this.matchSeparator(TokenKind.Comma, commas));
            }
            let rightParen = this.consume(
                DiagnosticMessages.unmatchedLeftToken(leftParen.text, 'function parameter list'),
                TokenKind.RightParen
            );
            if (this.check(TokenKind.As)) {
                [asToken, typeExpression] = this.consumeAsTokenAndTypeExpression();
            }

            params.reduce((haveFoundOptional: boolean, param: FunctionParameterExpression) => {
                if (haveFoundOptional && !param.defaultValue) {
                    this.diagnostics.push({
                        ...DiagnosticMessages.requiredParameterMayNotFollowOptionalParameter(param.tokens.name.text),
                        location: param
                    });
                }

                return haveFoundOptional || !!param.defaultValue;
            }, false);

            this.consumeStatementSeparators(true);


            //support ending the function with `end sub` OR `end function`.
            //a function body is its own world, so don't let an enclosing `select case` end it early on `case`
            const selectCaseDepth = this.selectCaseDepth;
            this.selectCaseDepth = 0;
            let body: Block;
            try {
                body = this.block();
            } finally {
                this.selectCaseDepth = selectCaseDepth;
            }
            //if the parser was unable to produce a block, make an empty one so the AST makes some sense...

            // consume 'end sub' or 'end function' (at the end of the file, `advance()` returns the previous token, so don't keep it)
            const isAtEnd = this.isAtEnd();
            let endFunctionType = this.advance();
            let expectedEndKind = isSub ? TokenKind.EndSub : TokenKind.EndFunction;

            //if `function` is ended with `end sub`, or `sub` is ended with `end function`, then
            //add an error but don't hard-fail so the AST can continue more gracefully
            if (endFunctionType.kind !== expectedEndKind) {
                this.diagnostics.push({
                    ...DiagnosticMessages.closingKeywordMismatch(functionTypeText, endFunctionType.text),
                    location: endFunctionType
                });
            }
            if (isAtEnd) {
                endFunctionType = undefined;
            }

            if (!body) {
                body = new Block({ statements: [] });
            }

            let func = new FunctionExpression({
                parameters: params,
                commas: commas,
                body: body,
                functionType: functionType,
                endFunctionType: endFunctionType,
                leftParen: leftParen,
                rightParen: rightParen,
                as: asToken,
                returnTypeExpression: typeExpression
            });

            if (isAnonymous) {
                return func;
            } else {
                let result = new FunctionStatement({ name: name, func: func });
                return result;
            }
        } finally {
            this.namespaceAndFunctionDepth--;
            //restore the previous CallExpression list
            this.callExpressions = previousCallExpressions;
        }
    }

    private functionParameter(): FunctionParameterExpression {
        if (!this.checkAny(TokenKind.Identifier, this.allowedLocalIdentifiers)) {
            this.diagnostics.push({
                ...DiagnosticMessages.expectedParameterNameButFound(this.peek().text),
                location: this.peek()
            });
            throw this.lastDiagnosticAsError();
        }

        let name = this.advance() as Identifier;
        // force the name into an identifier so the AST makes some sense
        name.kind = TokenKind.Identifier;

        //add diagnostic if name is a reserved word that cannot be used as an identifier
        if (DisallowedLocalIdentifiersText.has(name.text.toLowerCase())) {
            this.diagnostics.push({
                ...DiagnosticMessages.cannotUseReservedWordAsIdentifier(name.text),
                location: name
            });
        }

        let typeExpression: TypeExpression;
        let defaultValue;
        let equalToken: Token;
        // parse argument default value
        if ((equalToken = this.consumeTokenIf(TokenKind.Equal))) {
            // it seems any expression is allowed here -- including ones that operate on other arguments!
            defaultValue = this.expression(false);
        }

        let asToken: Token = null;
        if (this.check(TokenKind.As)) {
            [asToken, typeExpression] = this.consumeAsTokenAndTypeExpression();

        }
        return new FunctionParameterExpression({
            name: name,
            equals: equalToken,
            defaultValue: defaultValue,
            as: asToken,
            typeExpression: typeExpression
        });
    }

    private assignment(allowTypedAssignment = false): AssignmentStatement {
        let name = this.advance() as Identifier;
        //add diagnostic if name is a reserved word that cannot be used as an identifier
        if (DisallowedLocalIdentifiersText.has(name.text.toLowerCase())) {
            this.diagnostics.push({
                ...DiagnosticMessages.cannotUseReservedWordAsIdentifier(name.text),
                location: name
            });
        }
        let asToken: Token;
        let typeExpression: TypeExpression;

        if (allowTypedAssignment) {
            //look for `as SOME_TYPE`
            if (this.check(TokenKind.As)) {
                this.warnIfNotBrighterScriptMode('typed assignment');

                [asToken, typeExpression] = this.consumeAsTokenAndTypeExpression();
            }
        }

        let operator = this.consume(
            DiagnosticMessages.expectedOperator([TokenKind.Equal], name.text),
            ...[TokenKind.Equal]
        );
        let value = this.expression();

        let result = new AssignmentStatement({ equals: operator, name: name, value: value, as: asToken, typeExpression: typeExpression });

        return result;
    }

    private augmentedAssignment(): AugmentedAssignmentStatement {
        let item = this.expression();

        let operator = this.consume(
            DiagnosticMessages.expectedToken(...CompoundAssignmentOperatorsList),
            CompoundAssignmentOperators
        );
        let value = this.expression();

        let result = new AugmentedAssignmentStatement({
            item: item,
            operator: operator,
            value: value
        });

        return result;
    }

    private checkLibrary() {
        let isLibraryToken = this.check(TokenKind.Library);

        //if we are at the top level, any line that starts with "library" should be considered a library statement
        if (this.isAtRootLevel() && isLibraryToken) {
            return true;

            //not at root level, library statements are all invalid here, but try to detect if the tokens look
            //like a library statement (and let the libraryStatement function handle emitting the diagnostics)
        } else if (isLibraryToken && this.checkNext(TokenKind.StringLiteral)) {
            return true;

            //definitely not a library statement
        } else {
            return false;
        }
    }

    private checkAlias() {
        let isAliasToken = this.check(TokenKind.Alias);

        //if we are at the top level, any line that starts with "alias" should be considered a alias statement
        if (this.isAtRootLevel() && isAliasToken) {
            return true;

            //not at root level, alias statements are all invalid here, but try to detect if the tokens look
            //like a alias statement (and let the alias function handle emitting the diagnostics)
        } else if (isAliasToken && this.checkNext(TokenKind.Identifier)) {
            return true;

            //definitely not a alias statement
        } else {
            return false;
        }
    }

    private checkTypeStatement() {
        let isTypeToken = this.check(TokenKind.Type);

        //if we are at the top level, any line that starts with "type" should be considered a type statement
        if (this.isAtRootLevel() && isTypeToken) {
            return true;

            //not at root level, type statements are all invalid here, but try to detect if the tokens look
            //like a type statement (and let the type function handle emitting the diagnostics)
        } else if (isTypeToken && this.checkNext(TokenKind.Identifier)) {
            return true;

            //definitely not a type statement
        } else {
            return false;
        }
    }

    private statement(): Statement | undefined {
        if (this.checkLibrary()) {
            return this.libraryStatement();
        }

        if (this.check(TokenKind.Import)) {
            return this.importStatement();
        }

        if (this.check(TokenKind.Typecast) && this.checkAnyNext(TokenKind.Identifier, this.allowedLocalIdentifiers)) {
            return this.typecastStatement();
        }

        if (this.checkAlias()) {
            return this.aliasStatement();
        }

        if (this.checkTypeStatement()) {
            return this.typeStatement();
        }

        if (this.check(TokenKind.Stop)) {
            return this.stopStatement();
        }

        if (this.check(TokenKind.If)) {
            return this.ifStatement();
        }

        if (this.checkSelectCase()) {
            return this.selectCaseStatement();
        }

        //`case` and `end select` found outside of a `select case` (they could also be local variables, which is fine)
        if (this.checkCaseClause() || this.checkEndSelect()) {
            const token = this.advance();
            this.diagnostics.push({
                ...(token.kind === TokenKind.Case ? DiagnosticMessages.caseOutsideSelectCase() : DiagnosticMessages.endSelectWithoutSelectCase()),
                location: token
            });
            throw this.lastDiagnosticAsError();
        }

        //`try` must be followed by a block, otherwise it could be a local variable
        if (this.check(TokenKind.Try) && this.checkAnyNext(TokenKind.Newline, TokenKind.Colon, TokenKind.Comment)) {
            return this.tryCatchStatement();
        }

        if (this.check(TokenKind.Throw)) {
            return this.throwStatement();
        }

        if (this.checkAny(TokenKind.Print, TokenKind.Question)) {
            return this.printStatement();
        }
        if (this.check(TokenKind.Dim)) {
            return this.dimStatement();
        }

        if (this.check(TokenKind.While)) {
            return this.whileStatement();
        }

        if (this.checkAny(TokenKind.Exit, TokenKind.ExitWhile)) {
            return this.exitStatement();
        }

        if (this.check(TokenKind.For)) {
            return this.forStatement();
        }

        if (this.check(TokenKind.ForEach)) {
            return this.forEachStatement();
        }

        if (this.check(TokenKind.End)) {
            return this.endStatement();
        }

        if (this.match(TokenKind.Return)) {
            return this.returnStatement();
        }

        if (this.check(TokenKind.Goto)) {
            return this.gotoStatement();
        }

        //the continue keyword (followed by `for`, `while`, or a statement separator)
        if (this.check(TokenKind.Continue) && this.checkAnyNext(TokenKind.While, TokenKind.For, TokenKind.Newline, TokenKind.Colon, TokenKind.Comment)) {
            return this.continueStatement();
        }

        //does this line look like a label? (i.e.  `someIdentifier:` )
        if (this.check(TokenKind.Identifier) && this.checkNext(TokenKind.Colon) && this.checkPrevious(TokenKind.Newline)) {
            try {
                return this.labelStatement();
            } catch (err) {
                if (!(err instanceof CancelStatementError)) {
                    throw err;
                }
                //not a label, try something else
            }
        }

        // BrightScript is like python, in that variables can be declared without a `var`,
        // `let`, (...) keyword. As such, we must check the token *after* an identifier to figure
        // out what to do with it.
        if (
            this.checkAny(TokenKind.Identifier, this.allowedLocalIdentifiers)
        ) {
            if (this.checkAnyNext(AssignmentOperators)) {
                if (this.checkAnyNext(CompoundAssignmentOperators)) {
                    return this.augmentedAssignment();
                }
                return this.assignment();
            } else if (this.checkNext(TokenKind.As)) {
                // may be a typed assignment
                const backtrack = this.current;
                let validTypeExpression = false;

                try {
                    // skip the identifier, and check for valid type expression
                    this.advance();
                    const parts = this.consumeAsTokenAndTypeExpression(true);
                    validTypeExpression = !!(parts?.[0] && parts?.[1]);
                } catch (e) {
                    // ignore any errors
                } finally {
                    this.current = backtrack;
                }
                if (validTypeExpression) {
                    // there is a valid 'as' and type expression
                    return this.assignment(true);
                }
            }
        }

        //some BrighterScript keywords are allowed as a local identifiers, so we need to check for them AFTER the assignment check
        if (this.check(TokenKind.Interface)) {
            return this.interfaceDeclaration();
        }

        if (this.check(TokenKind.Class)) {
            return this.classDeclaration();
        }

        if (this.check(TokenKind.Namespace)) {
            return this.namespaceStatement();
        }

        if (this.check(TokenKind.Enum)) {
            return this.enumDeclaration();
        }

        // TODO: support multi-statements
        return this.setStatement();
    }

    private whileStatement(): WhileStatement {
        const whileKeyword = this.advance();
        const condition = this.expression();

        this.consumeStatementSeparators();

        const whileBlock = this.block(TokenKind.EndWhile, TokenKind.Next);
        let endWhile: Token;
        if (whileBlock && this.peek().kind === TokenKind.EndWhile) {
            endWhile = this.advance();
        } else if (whileBlock && this.peek().kind === TokenKind.Next) {
            //recover: a stray `next` is a common mistake when the user means `end while`.
            //emit a targeted diagnostic and consume the `next` so the rest of the file parses cleanly.
            this.diagnostics.push({
                ...DiagnosticMessages.mismatchedEndingToken(['end while'], 'next'),
                location: this.peek()
            });
            endWhile = this.advance();
        } else {
            this.diagnostics.push({
                ...DiagnosticMessages.couldNotFindMatchingEndKeyword('while'),
                location: this.peek()
            });
            if (!whileBlock) {
                throw this.lastDiagnosticAsError();
            }
        }

        return new WhileStatement({
            while: whileKeyword,
            endWhile: endWhile,
            condition: condition,
            body: whileBlock
        });
    }

    private exitStatement(): ExitStatement {
        let exitToken = this.advance();
        if (exitToken.kind === TokenKind.ExitWhile) {
            // `exitwhile` is allowed in code, and means `exit while`
            // use an ExitStatement that is nicer to work with by breaking the `exit` and `while` tokens apart

            const exitText = exitToken.text.substring(0, 4);
            const whileText = exitToken.text.substring(4);
            const originalToken = exitToken;

            exitToken = bscFactory.ast.brs.createToken(TokenKind.Exit, exitText, originalToken);
            exitToken.endPosition = exitToken.startPosition + 4;
            //keep the original token's leading trivia
            exitToken.leadingTrivia = originalToken.leadingTrivia;
            this.tokens[this.current - 1] = exitToken;
            const newLoopToken = bscFactory.ast.brs.createToken(TokenKind.While, whileText, originalToken);
            newLoopToken.startPosition += 4;
            this.tokens.splice(this.current, 0, newLoopToken);
        }

        const loopTypeToken = this.tryConsume(
            DiagnosticMessages.expectedToken(TokenKind.While, TokenKind.For, TokenKind.Select),
            TokenKind.While, TokenKind.For, TokenKind.Select
        );

        return new ExitStatement({
            exit: exitToken,
            loopType: loopTypeToken
        });
    }

    private forStatement(): ForStatement {
        const forToken = this.advance();
        const initializer = this.assignment();

        //TODO: newline allowed?

        const toToken = this.advance();
        const finalValue = this.expression();
        let incrementExpression: Expression | undefined;
        let stepToken: Token | undefined;

        if (this.check(TokenKind.Step)) {
            stepToken = this.advance();
            incrementExpression = this.expression();
        } else {
            // BrightScript for/to/step loops default to a step of 1 if no `step` is provided
        }

        this.consumeStatementSeparators();

        let body = this.block(TokenKind.EndFor, TokenKind.Next, TokenKind.EndWhile);
        let endForToken: Token;
        if (body && this.checkAny(TokenKind.EndFor, TokenKind.Next)) {
            endForToken = this.advance();
        } else if (body && this.peek().kind === TokenKind.EndWhile) {
            //recover: a stray `end while` is a common mistake when the user means `end for`.
            this.diagnostics.push({
                ...DiagnosticMessages.mismatchedEndingToken(['end for', 'next'], 'end while'),
                location: this.peek()
            });
            endForToken = this.advance();
        } else {
            this.diagnostics.push({
                ...DiagnosticMessages.expectedEndForOrNextToTerminateForLoop(forToken.text),
                location: this.peek()
            });
            if (!body) {
                throw this.lastDiagnosticAsError();
            }
        }

        // WARNING: BrightScript doesn't delete the loop initial value after a for/to loop! It just
        // stays around in scope with whatever value it was when the loop exited.
        return new ForStatement({
            for: forToken,
            counterDeclaration: initializer,
            to: toToken,
            finalValue: finalValue,
            body: body,
            endFor: endForToken,
            step: stepToken,
            increment: incrementExpression
        });
    }

    private forEachStatement(): ForEachStatement {
        let forEach = this.advance();
        let name = this.advance();

        let asToken: Token;
        let typeExpression: TypeExpression;

        if (this.check(TokenKind.As)) {
            this.warnIfNotBrighterScriptMode('typed for each loop variable');
            [asToken, typeExpression] = this.consumeAsTokenAndTypeExpression();
        }

        let maybeIn = this.peek();
        if (this.check(TokenKind.Identifier) && maybeIn.text.toLowerCase() === 'in') {
            this.advance();
        } else {
            this.diagnostics.push({
                ...DiagnosticMessages.expectedToken(TokenKind.In),
                location: this.peek()
            });
            throw this.lastDiagnosticAsError();
        }
        maybeIn.kind = TokenKind.In;

        let target = this.expression();
        if (!target) {
            this.diagnostics.push({
                ...DiagnosticMessages.expectedExpressionAfterForEachIn(),
                location: this.peek()
            });
            throw this.lastDiagnosticAsError();
        }

        this.consumeStatementSeparators();

        let body = this.block(TokenKind.EndFor, TokenKind.Next, TokenKind.EndWhile);
        let endFor: Token;
        if (body && this.checkAny(TokenKind.EndFor, TokenKind.Next)) {
            endFor = this.advance();
        } else if (body && this.peek().kind === TokenKind.EndWhile) {
            //recover: a stray `end while` is a common mistake when the user means `end for`.
            this.diagnostics.push({
                ...DiagnosticMessages.mismatchedEndingToken(['end for', 'next'], 'end while'),
                location: this.peek()
            });
            endFor = this.advance();
        } else {
            this.diagnostics.push({
                ...DiagnosticMessages.expectedEndForOrNextToTerminateForLoop(forEach.text),
                location: this.peek()
            });
            throw this.lastDiagnosticAsError();
        }

        return new ForEachStatement({
            forEach: forEach,
            as: asToken,
            typeExpression: typeExpression,
            in: maybeIn,
            endFor: endFor,
            item: name,
            target: target,
            body: body
        });
    }

    private namespaceStatement(): NamespaceStatement | undefined {
        this.warnIfNotBrighterScriptMode('namespace');
        let keyword = this.advance();

        this.namespaceAndFunctionDepth++;

        let name = this.identifyingExpression();
        //set the current namespace name

        this.globalTerminators.push([TokenKind.EndNamespace]);
        let body = this.body();
        this.globalTerminators.pop();

        let endKeyword: Token;
        if (this.check(TokenKind.EndNamespace)) {
            endKeyword = this.advance();
        } else {
            //the `end namespace` keyword is missing. add a diagnostic, but keep parsing
            this.diagnostics.push({
                ...DiagnosticMessages.couldNotFindMatchingEndKeyword('namespace'),
                location: keyword
            });
        }

        this.namespaceAndFunctionDepth--;

        let result = new NamespaceStatement({
            namespace: keyword,
            nameExpression: name,
            body: body,
            endNamespace: endKeyword
        });

        result.body.symbolTable.name += `: namespace '${result.name}'`;
        return result;
    }

    /**
     * Get an expression with identifiers separated by periods. Useful for namespaces and class extends
     */
    private identifyingExpression(allowedTokenKinds?: ReadonlySet<TokenKind>): DottedGetExpression | VariableExpression {
        allowedTokenKinds = allowedTokenKinds ?? this.allowedLocalIdentifiers;
        let firstIdentifier = this.consume(
            DiagnosticMessages.expectedIdentifier(this.previous()?.text),
            TokenKind.Identifier,
            allowedTokenKinds
        ) as Identifier;

        let expr: DottedGetExpression | VariableExpression;

        if (firstIdentifier) {
            // force it into an identifier so the AST makes some sense
            firstIdentifier.kind = TokenKind.Identifier;
            const varExpr = new VariableExpression({ name: firstIdentifier });
            expr = varExpr;

            //consume multiple dot identifiers (i.e. `Name.Space.Can.Have.Many.Parts`)
            while (this.check(TokenKind.Dot)) {
                let dot = this.tryConsume(
                    DiagnosticMessages.unexpectedToken(this.peek().text),
                    TokenKind.Dot
                );
                if (!dot) {
                    break;
                }
                let identifier = this.tryConsume(
                    DiagnosticMessages.expectedIdentifier(),
                    TokenKind.Identifier,
                    allowedTokenKinds,
                    AllowedProperties
                ) as Identifier;

                if (!identifier) {
                    break;
                }
                // force it into an identifier so the AST makes some sense
                identifier.kind = TokenKind.Identifier;
                expr = new DottedGetExpression({ obj: expr, name: identifier, dot: dot });
            }
        }
        return expr;
    }
    /**
     * Add an 'unexpected token' diagnostic for any token found between current and the first stopToken found.
     */
    private flagUntil(...stopTokens: TokenKind[]) {
        //never run past the start of the next `case` in a `select case` (i.e. when recovering from a broken line)
        while (!this.checkAny(...stopTokens) && !this.isAtEnd() && !this.checkSelectCaseTerminator()) {
            let token = this.advance();
            this.diagnostics.push({
                ...DiagnosticMessages.unexpectedToken(token.text),
                location: token
            });
        }
    }

    /**
     * Consume tokens until one of the `stopTokenKinds` is encountered
     * @param stopTokenKinds a list of tokenKinds where any tokenKind in this list will result in a match
     * @returns - the list of tokens consumed, EXCLUDING the `stopTokenKind` (you can use `this.peek()` to see which one it was)
     */
    private consumeUntil(...stopTokenKinds: TokenKind[]) {
        let result = [] as Token[];
        //take tokens until we encounter one of the stopTokenKinds (or the end of the file, otherwise this would loop forever)
        while (!this.isAtEnd() && !stopTokenKinds.includes(this.peek().kind)) {
            result.push(this.advance());
        }
        return result;
    }

    private constDeclaration(): ConstStatement | undefined {
        this.warnIfNotBrighterScriptMode('const declaration');
        const constToken = this.advance();
        const nameToken = this.identifier(this.allowedLocalIdentifiers);
        const equalToken = this.consumeToken(TokenKind.Equal);
        const expression = this.expression();
        const statement = new ConstStatement({
            const: constToken,
            name: nameToken,
            equals: equalToken,
            value: expression
        });
        return statement;
    }

    private libraryStatement(): LibraryStatement | undefined {
        let libStatement = new LibraryStatement({
            library: this.advance(),
            //grab the next token only if it's a string
            filePath: this.tryConsume(
                DiagnosticMessages.expectedStringLiteralAfterKeyword('library'),
                TokenKind.StringLiteral
            )
        });

        return libStatement;
    }

    private importStatement() {
        this.warnIfNotBrighterScriptMode('import statements');
        let importStatement = new ImportStatement({
            import: this.advance(),
            //grab the next token only if it's a string
            path: this.tryConsume(
                DiagnosticMessages.expectedStringLiteralAfterKeyword('import'),
                TokenKind.StringLiteral
            )
        });

        return importStatement;
    }

    private typecastStatement() {
        this.warnIfNotBrighterScriptMode('typecast statements');
        const typecastToken = this.advance();
        const typecastExpr = this.expression();
        if (isTypecastExpression(typecastExpr)) {
            return new TypecastStatement({
                typecast: typecastToken,
                typecastExpression: typecastExpr
            });
        }
        this.diagnostics.push({
            ...DiagnosticMessages.expectedIdentifier('typecast'),
            location: util.setBounds({} as Locatable, typecastToken, this.peek())
        });
        throw this.lastDiagnosticAsError();
    }

    private aliasStatement(): AliasStatement | undefined {
        this.warnIfNotBrighterScriptMode('alias statements');
        const aliasToken = this.advance();
        const name = this.tryConsume(
            DiagnosticMessages.expectedIdentifier('alias'),
            TokenKind.Identifier
        );
        const equals = this.tryConsume(
            DiagnosticMessages.expectedToken(TokenKind.Equal),
            TokenKind.Equal
        );
        let value = this.identifyingExpression();

        let aliasStmt = new AliasStatement({
            alias: aliasToken,
            name: name,
            equals: equals,
            value: value

        });

        return aliasStmt;
    }

    private typeStatement(): TypeStatement | undefined {
        this.warnIfNotBrighterScriptMode('type statements');
        const typeToken = this.advance();
        const name = this.tryConsume(
            DiagnosticMessages.expectedIdentifier('type'),
            TokenKind.Identifier
        );
        const equals = this.tryConsume(
            DiagnosticMessages.expectedToken(TokenKind.Equal),
            TokenKind.Equal
        );
        let value = this.typeExpression();

        let typeStmt = new TypeStatement({
            type: typeToken,
            name: name,
            equals: equals,
            value: value

        });

        return typeStmt;
    }

    private annotationExpression() {
        const atToken = this.advance();
        const identifier = this.tryConsume(DiagnosticMessages.expectedIdentifier(), TokenKind.Identifier, AllowedProperties);
        if (identifier) {
            identifier.kind = TokenKind.Identifier;
        }
        let annotation = new AnnotationExpression({ at: atToken, name: identifier });
        this.pendingAnnotations.push(annotation);

        //optional arguments
        if (this.check(TokenKind.LeftParen)) {
            let leftParen = this.advance();
            annotation.call = this.finishCall(leftParen, annotation, false);
            //the call needs the annotation as its callee, so it can't be passed to the constructor. Include it in the bounds now that it exists
            util.setBounds(annotation, annotation.tokens.at, annotation.tokens.name, annotation.call);
        }
        return annotation;
    }

    private ternaryExpression(test?: Expression): TernaryExpression {
        this.warnIfNotBrighterScriptMode('ternary operator');
        if (!test) {
            test = this.expression();
        }
        const questionMarkToken = this.advance();

        //consume newlines or comments
        while (this.checkAny(TokenKind.Newline, TokenKind.Comment)) {
            this.advance();
        }

        let consequent: Expression;
        try {
            consequent = this.expression();
        } catch { }

        //consume newlines or comments
        while (this.checkAny(TokenKind.Newline, TokenKind.Comment)) {
            this.advance();
        }

        const colonToken = this.claimTriviaToken(this.tryConsumeToken(TokenKind.Colon));

        //consume newlines
        while (this.checkAny(TokenKind.Newline, TokenKind.Comment)) {
            this.advance();
        }
        let alternate: Expression;
        try {
            alternate = this.expression();
        } catch { }

        return new TernaryExpression({
            test: test,
            questionMark: questionMarkToken,
            consequent: consequent,
            colon: colonToken,
            alternate: alternate
        });
    }

    private nullCoalescingExpression(test: Expression): NullCoalescingExpression {
        this.warnIfNotBrighterScriptMode('null coalescing operator');
        const questionQuestionToken = this.advance();
        const alternate = this.expression();
        return new NullCoalescingExpression({
            consequent: test,
            questionQuestion: questionQuestionToken,
            alternate: alternate
        });
    }

    private regexLiteralExpression() {
        this.warnIfNotBrighterScriptMode('regular expression literal');
        return new RegexLiteralExpression({
            regexLiteral: this.advance()
        });
    }

    private templateString(isTagged: boolean): TemplateStringExpression | TaggedTemplateStringExpression {
        this.warnIfNotBrighterScriptMode('template string');

        //get the tag name
        let tagName: Identifier;
        if (isTagged) {
            tagName = this.consume(DiagnosticMessages.expectedIdentifier(), TokenKind.Identifier, AllowedProperties) as Identifier;
            // force it into an identifier so the AST makes some sense
            tagName.kind = TokenKind.Identifier;
        }

        let quasis = [] as TemplateStringQuasiExpression[];
        let expressions: Expression[] = [];
        let openingBacktick = this.peek();
        this.advance();
        let currentQuasiExpressionParts: Array<LiteralExpression | EscapedCharCodeLiteralExpression> = [];
        const expressionBegins: Token[] = [];
        const expressionEnds: Token[] = [];
        while (!this.isAtEnd() && !this.check(TokenKind.BackTick)) {
            let next = this.peek();
            if (next.kind === TokenKind.TemplateStringQuasi) {
                //a quasi can actually be made up of multiple quasis when it includes char literals
                currentQuasiExpressionParts.push(
                    new LiteralExpression({ value: next })
                );
                this.advance();
            } else if (next.kind === TokenKind.EscapedCharCodeLiteral) {
                currentQuasiExpressionParts.push(
                    new EscapedCharCodeLiteralExpression({ value: next as Token & { charCode: number } })
                );
                this.advance();
            } else {
                //finish up the current quasi
                quasis.push(
                    new TemplateStringQuasiExpression({ expressions: currentQuasiExpressionParts })
                );
                currentQuasiExpressionParts = [];

                if (next.kind === TokenKind.TemplateStringExpressionBegin) {
                    expressionBegins[expressions.length] = this.advance();
                }
                //now keep this expression
                expressions.push(this.expression());
                if (!this.isAtEnd() && this.check(TokenKind.TemplateStringExpressionEnd)) {
                    //TODO is it an error if this is not present?
                    expressionEnds[expressions.length - 1] = this.advance();
                } else {
                    this.diagnostics.push({
                        ...DiagnosticMessages.unterminatedTemplateExpression(),
                        location: util.setBounds({} as Locatable, openingBacktick, this.peek())
                    });
                    throw this.lastDiagnosticAsError();
                }
            }
        }

        //store the final set of quasis
        quasis.push(
            new TemplateStringQuasiExpression({ expressions: currentQuasiExpressionParts })
        );

        if (this.isAtEnd()) {
            //error - missing backtick
            this.diagnostics.push({
                ...DiagnosticMessages.unterminatedTemplateString(),
                location: util.setBounds({} as Locatable, openingBacktick, this.peek())
            });
            throw this.lastDiagnosticAsError();

        } else {
            let closingBacktick = this.advance();
            if (isTagged) {
                return new TaggedTemplateStringExpression({
                    tagName: tagName,
                    openingBacktick: openingBacktick,
                    quasis: quasis,
                    expressions: expressions,
                    closingBacktick: closingBacktick,
                    expressionBegins: expressionBegins,
                    expressionEnds: expressionEnds
                });
            } else {
                return new TemplateStringExpression({
                    openingBacktick: openingBacktick,
                    quasis: quasis,
                    expressions: expressions,
                    closingBacktick: closingBacktick,
                    expressionBegins: expressionBegins,
                    expressionEnds: expressionEnds
                });
            }
        }
    }

    /**
     * Tokens that can start a `select` subject when the optional `case` keyword is omitted (i.e. `select value`).
     * This is intentionally narrow so that `select` can still be used as a variable or function (i.e. `select = 1`, `select(1)`, `select.name`)
     */
    private static selectSubjectStartTokens = [
        TokenKind.Identifier,
        TokenKind.StringLiteral,
        TokenKind.IntegerLiteral,
        TokenKind.FloatLiteral,
        TokenKind.DoubleLiteral,
        TokenKind.LongIntegerLiteral,
        TokenKind.True,
        TokenKind.False,
        TokenKind.Invalid,
        TokenKind.Not
    ];

    /**
     * Does the current token start a `select case` statement
     */
    private checkSelectCase() {
        return this.check(TokenKind.Select) && this.checkAnyNext(TokenKind.Case, ...Parser.selectSubjectStartTokens);
    }

    /**
     * Tokens that, when found right after `case` or `end select`, mean the keyword is actually being used as a variable (i.e. `case = 1`, `case.name = 1`)
     */
    private static keywordAsVariableTokens: ReadonlySet<TokenKind> = new Set<TokenKind>([
        ...AssignmentOperators,
        TokenKind.Dot,
        TokenKind.QuestionDot,
        TokenKind.LeftSquareBracket,
        TokenKind.QuestionLeftSquare,
        TokenKind.PlusPlus,
        TokenKind.MinusMinus,
        TokenKind.Callfunc,
        TokenKind.QuestionCallfunc,
        TokenKind.QuestionAt
    ]);

    /**
     * Does the current token start a `case` clause (as opposed to a variable named `case`)
     */
    private checkCaseClause() {
        return this.check(TokenKind.Case) && !this.checkAnyNext(Parser.keywordAsVariableTokens);
    }

    /**
     * Is the current token `end select` (as opposed to a variable named `endselect`)
     */
    private checkEndSelect() {
        return this.check(TokenKind.EndSelect) && !this.checkAnyNext(Parser.keywordAsVariableTokens);
    }

    /**
     * When inside a `select case`, every block ends at the next `case` or `end select`
     */
    private checkSelectCaseTerminator() {
        return this.selectCaseDepth > 0 && (this.checkCaseClause() || this.checkEndSelect());
    }

    private selectCaseStatement(): SelectCaseStatement {
        this.warnIfNotBrighterScriptMode('select case statements');
        const selectToken = this.advance();
        const caseToken = this.consumeTokenIf(TokenKind.Case);

        let subject: Expression | undefined;
        let leadingStatements: Block | undefined;
        const cases = [] as CaseStatement[];
        let endSelectToken: Token | undefined;

        this.selectCaseDepth++;
        try {
            if (this.checkEndOfStatement()) {
                this.diagnostics.push({
                    ...DiagnosticMessages.expectedExpressionAfterSelectCase(),
                    location: util.setBounds({} as Locatable, selectToken, caseToken)
                });
            } else {
                subject = this.tryExpressionForRestOfLine();
                //anything left over on this line is unexpected (i.e. `select case a b`)
                this.flagUntil(TokenKind.Newline, TokenKind.Colon, TokenKind.Comment);
            }

            //anything between `select case` and the first `case` is invalid (comments are fine, but those are trivia on the first `case`)
            const leadingBlock = this.block();
            if (leadingBlock?.statements.length > 0) {
                leadingStatements = leadingBlock;
                for (const statement of leadingBlock.statements) {
                    this.diagnostics.push({
                        ...DiagnosticMessages.statementBeforeFirstCase(),
                        location: statement
                    });
                }
            }

            while (this.checkCaseClause()) {
                cases.push(this.caseStatement());
            }
        } finally {
            this.selectCaseDepth--;
        }

        if (this.checkEndSelect()) {
            endSelectToken = this.advance();
        } else {
            this.diagnostics.push({
                ...DiagnosticMessages.couldNotFindMatchingEndKeyword('select'),
                location: selectToken
            });
            //we hit the end of the enclosing function. Give back the statement separator so the function can end cleanly
            if (this.checkAny(TokenKind.EndSub, TokenKind.EndFunction) && this.checkAnyPrevious(TokenKind.Newline, TokenKind.Colon)) {
                this.current--;
            }
        }

        return new SelectCaseStatement({
            select: selectToken,
            case: caseToken,
            endSelect: endSelectToken,
            subject: subject,
            leadingStatements: leadingStatements,
            cases: cases
        });
    }

    /**
     * Parses a single `case` or `case else` branch of a `select case` statement
     */
    private caseStatement(): CaseStatement {
        const caseToken = this.advance();
        const elseToken = this.consumeTokenIf(TokenKind.Else);
        const values = [] as Expression[];
        const commas = [] as Token[];

        if (elseToken) {
            //nothing should follow `case else` on this line
            this.flagUntil(TokenKind.Newline, TokenKind.Colon, TokenKind.Comment);

        } else if (this.checkEndOfStatement()) {
            //the values may start on the next line, since a `case` with no values can't be anything else
            if (!this.tryCaseValuesOnNextLine(values, commas)) {
                this.diagnostics.push({
                    ...DiagnosticMessages.expectedCaseValue(caseToken.text),
                    location: caseToken
                });
            }

        } else {
            this.caseValues(values, commas);
        }

        const body = this.block() ?? new Block({ statements: [] });

        return new CaseStatement({
            case: caseToken,
            else: elseToken,
            values: values,
            commas: commas,
            body: body
        });
    }

    /**
     * Look for a `case` value list on the line after a bare `case`. The next line only counts when the whole line is a
     * value list, so anything else (i.e. `print "x"`, or the next `case`) is left alone for the case body.
     * @returns true if values were found (and added to `values`)
     */
    private tryCaseValuesOnNextLine(values: Expression[], commas: Token[]) {
        if (!this.checkAny(TokenKind.Newline, TokenKind.Comment)) {
            return false;
        }
        const startIndex = this.current;
        const diagnosticCount = this.diagnostics.length;
        while (this.checkAny(TokenKind.Newline, TokenKind.Comment)) {
            this.advance();
        }
        if (!this.isAtEnd() && !this.checkSelectCaseTerminator() && !this.checkAny(TokenKind.Colon, TokenKind.EndSub, TokenKind.EndFunction)) {
            const foundValues = [] as Expression[];
            const foundCommas = [] as Token[];
            this.caseValues(foundValues, foundCommas);
            if (foundValues.length > 0 && this.diagnostics.length === diagnosticCount && this.checkEndOfStatement()) {
                values.push(...foundValues);
                commas.push(...foundCommas);
                return true;
            }
        }
        //not a value list. Pretend we never looked
        this.current = startIndex;
        this.diagnostics.length = diagnosticCount;
        return false;
    }

    /**
     * Parse a comma-separated list of case values, which may span multiple lines as long as each line ends with a comma
     */
    private caseValues(values: Expression[], commas: Token[]) {
        while (true) {
            const value = this.tryExpressionForRestOfLine();
            if (!value) {
                break;
            }
            values.push(value);
            if (!this.check(TokenKind.Comma)) {
                this.flagUntil(TokenKind.Newline, TokenKind.Colon, TokenKind.Comment);
                break;
            }
            const comma = this.advance();
            commas[values.length - 1] = comma;
            while (this.checkAny(TokenKind.Newline, TokenKind.Comment)) {
                this.advance();
            }
            //a trailing comma with nothing after it (i.e. the user is still typing, or the next line is the case body)
            if (this.isAtEnd() || this.check(TokenKind.Colon) || this.checkSelectCaseTerminator() || this.checkAny(TokenKind.EndSub, TokenKind.EndFunction)) {
                this.diagnostics.push({
                    ...DiagnosticMessages.expectedCaseValue(comma.text),
                    location: comma
                });
                break;
            }
        }
    }

    /**
     * Parse an expression. If it fails, skip the rest of the line (the failure already added a diagnostic) and return undefined
     * so that the enclosing statement can keep going
     */
    private tryExpressionForRestOfLine(): Expression | undefined {
        try {
            return this.expression();
        } catch (error) {
            this.rethrowNonDiagnosticError(error);
            //skip the rest of the line, but never past the start of the next case
            while (!this.isAtEnd() && !this.checkAny(TokenKind.Newline, TokenKind.Colon, TokenKind.Comment) && !this.checkSelectCaseTerminator()) {
                this.advance();
            }
        }
    }

    private tryCatchStatement(): TryCatchStatement {
        const tryToken = this.advance();
        let endTryToken: Token;
        let catchStmt: CatchStatement;
        //ensure statement separator
        this.consumeStatementSeparators();

        let tryBranch = this.block(TokenKind.Catch, TokenKind.EndTry);

        const peek = this.peek();
        if (peek.kind !== TokenKind.Catch) {
            this.diagnostics.push({
                ...DiagnosticMessages.expectedCatchBlockInTryCatch(),
                location: this.peek()
            });
        } else {
            const catchToken = this.advance();

            //get the exception variable as an expression
            let exceptionVariableExpression: Expression;
            //if we consumed any statement separators, that means we don't have an exception variable
            if (this.consumeStatementSeparators(true)) {
                //no exception variable. That's fine in BrighterScript but not in brightscript. But that'll get caught by the validator later...
            } else {
                exceptionVariableExpression = this.expression(true);
                this.consumeStatementSeparators();
            }

            const catchBranch = this.block(TokenKind.EndTry);
            catchStmt = new CatchStatement({
                catch: catchToken,
                exceptionVariableExpression: exceptionVariableExpression,
                catchBranch: catchBranch
            });
        }
        if (this.peek().kind !== TokenKind.EndTry) {
            this.diagnostics.push({
                ...DiagnosticMessages.expectedTerminator('end try', 'try-catch'),
                location: this.peek()
            });
        } else {
            endTryToken = this.advance();
        }

        const statement = new TryCatchStatement({
            try: tryToken,
            tryBranch: tryBranch,
            catchStatement: catchStmt,
            endTry: endTryToken
        }
        );
        return statement;
    }

    private throwStatement() {
        const throwToken = this.advance();
        let expression: Expression;
        if (this.checkAny(TokenKind.Newline, TokenKind.Colon)) {
            this.diagnostics.push({
                ...DiagnosticMessages.missingExceptionExpressionAfterThrowKeyword(),
                location: throwToken
            });
        } else {
            expression = this.expression();
        }
        return new ThrowStatement({ throw: throwToken, expression: expression });
    }

    private dimStatement() {
        const dim = this.advance();

        let identifier = this.tryConsume(DiagnosticMessages.expectedIdentifier('dim'), TokenKind.Identifier, this.allowedLocalIdentifiers) as Identifier;
        // force to an identifier so the AST makes some sense
        if (identifier) {
            identifier.kind = TokenKind.Identifier;
        }

        let leftSquareBracket = this.tryConsume(DiagnosticMessages.expectedToken('['), TokenKind.LeftSquareBracket);

        let expressions: Expression[] = [];
        const commas: Token[] = [];
        let expression: Expression;
        do {
            try {
                expression = this.expression();
                expressions.push(expression);
                if (this.check(TokenKind.Comma)) {
                    commas[expressions.length - 1] = this.advance();
                } else {
                    // will also exit for right square braces
                    break;
                }
            } catch (error) {
            }
        } while (expression);

        if (expressions.length === 0) {
            this.diagnostics.push({
                ...DiagnosticMessages.missingExpressionsInDimStatement(),
                location: this.peek()
            });
        }
        let rightSquareBracket = this.tryConsume(DiagnosticMessages.unmatchedLeftToken('[', 'dim identifier'), TokenKind.RightSquareBracket);
        return new DimStatement({
            dim: dim,
            name: identifier,
            openingSquare: leftSquareBracket,
            dimensions: expressions,
            commas: commas,
            closingSquare: rightSquareBracket
        });
    }

    private nestedInlineConditionalCount = 0;

    private ifStatement(incrementNestedCount = true): IfStatement {
        // a colon before `if` is allowed for a single-line `if` (`x = 1 : if x then print x`), but is a syntax error on device
        // for a multi-line `if`. We don't know which kind this is until after the condition, so just remember the colon for now
        let colonBeforeIf: Token | undefined;
        if (this.current > 1) {
            const prev = this.previous();
            if (prev.kind === TokenKind.Colon && this.tokens[this.current - 2].kind !== TokenKind.Then && this.nestedInlineConditionalCount === 0) {
                colonBeforeIf = prev;
            }
        }

        const ifToken = this.advance();

        const condition = this.expression();
        let thenBranch: Block;
        let elseBranch: IfStatement | Block | undefined;

        let thenToken: Token | undefined;
        let endIfToken: Token | undefined;
        let elseToken: Token | undefined;

        //optional `then`
        if (this.check(TokenKind.Then)) {
            thenToken = this.advance();
        }

        //is it inline or multi-line if?
        const isInlineIfThen = !this.checkAny(TokenKind.Newline, TokenKind.Colon, TokenKind.Comment);

        if (colonBeforeIf && !isInlineIfThen) {
            this.diagnostics.push({
                ...DiagnosticMessages.unexpectedColonBeforeIfStatement(),
                location: colonBeforeIf
            });
        }

        if (isInlineIfThen) {
            /*** PARSE INLINE IF STATEMENT ***/
            if (!incrementNestedCount) {
                this.nestedInlineConditionalCount++;
            }

            thenBranch = this.inlineConditionalBranch(TokenKind.Else, TokenKind.EndIf);

            if (!thenBranch) {
                this.diagnostics.push({
                    ...DiagnosticMessages.expectedStatement(ifToken.text, 'statement'),
                    location: this.peek()
                });
                throw this.lastDiagnosticAsError();
            } else {
                this.ensureInline(thenBranch.statements);
            }

            //else branch
            if (this.check(TokenKind.Else)) {
                elseToken = this.advance();

                if (this.check(TokenKind.If)) {
                    // recurse-read `else if`
                    elseBranch = this.ifStatement(false);

                    //no multi-line if chained with an inline if
                    if (!elseBranch.isInline) {
                        this.diagnostics.push({
                            ...DiagnosticMessages.expectedInlineIfStatement(),
                            location: elseBranch
                        });
                    }

                } else if (this.checkAny(TokenKind.Newline, TokenKind.Colon)) {
                    //expecting inline else branch
                    this.diagnostics.push({
                        ...DiagnosticMessages.expectedInlineIfStatement(),
                        location: this.peek()
                    });
                    throw this.lastDiagnosticAsError();
                } else {
                    elseBranch = this.inlineConditionalBranch(TokenKind.Else, TokenKind.EndIf);

                    if (elseBranch) {
                        this.ensureInline(elseBranch.statements);
                    }
                }

                if (!elseBranch) {
                    //missing `else` branch
                    this.diagnostics.push({
                        ...DiagnosticMessages.expectedStatement('else', 'statement'),
                        location: this.peek()
                    });
                    throw this.lastDiagnosticAsError();
                }
            }

            if (!elseBranch || !isIfStatement(elseBranch)) {
                //enforce newline at the end of the inline if statement
                const peek = this.peek();
                if (peek.kind !== TokenKind.Newline && peek.kind !== TokenKind.Comment && peek.kind !== TokenKind.Else && !this.isAtEnd()) {
                    //ignore last error if it was about a colon
                    if (this.previous().kind === TokenKind.Colon) {
                        this.discardDiagnosticsAfter(this.diagnostics.length - 1);
                        this.current--;
                    }
                    //newline is required
                    this.diagnostics.push({
                        ...DiagnosticMessages.expectedFinalNewline(),
                        location: this.peek()
                    });
                }
            }
            this.nestedInlineConditionalCount--;
        } else {
            /*** PARSE MULTI-LINE IF STATEMENT ***/

            thenBranch = this.blockConditionalBranch(ifToken);

            //ensure newline/colon before next keyword
            this.ensureNewLineOrColon();

            //else branch
            if (this.check(TokenKind.Else)) {
                elseToken = this.advance();

                if (this.check(TokenKind.If)) {
                    // recurse-read `else if`
                    elseBranch = this.ifStatement();

                } else {
                    elseBranch = this.blockConditionalBranch(ifToken);

                    //ensure newline/colon before next keyword
                    this.ensureNewLineOrColon();
                }
            }

            if (!isIfStatement(elseBranch)) {
                if (this.check(TokenKind.EndIf)) {
                    endIfToken = this.advance();

                } else {
                    //missing endif
                    this.diagnostics.push({
                        ...DiagnosticMessages.expectedTerminator('end if', 'if'),
                        location: ifToken
                    });
                }
            }
        }

        return new IfStatement({
            if: ifToken,
            then: thenToken,
            endIf: endIfToken,
            else: elseToken,
            condition: condition,
            thenBranch: thenBranch,
            elseBranch: elseBranch
        });
    }

    //consume a `then` or `else` branch block of an `if` statement
    private blockConditionalBranch(ifToken: Token) {
        //keep track of the current error count, because if the then branch fails,
        //we will trash them in favor of a single error on if
        let diagnosticsLengthBeforeBlock = this.diagnostics.length;

        // we're parsing a multi-line ("block") form of the BrightScript if/then and must find
        // a trailing "end if" or "else if"
        let branch = this.block(TokenKind.EndIf, TokenKind.Else);

        if (!branch) {
            //throw out any new diagnostics created as a result of a `then` block parse failure.
            //the block() function will discard the current line, so any discarded diagnostics will
            //resurface if they are legitimate, and not a result of a malformed if statement
            this.discardDiagnosticsAfter(diagnosticsLengthBeforeBlock);

            //this whole if statement is bogus...add error to the if token and hard-fail
            this.diagnostics.push({
                ...DiagnosticMessages.expectedTerminator(['end if', 'else if', 'else'], 'then', 'block'),
                location: ifToken
            });
            throw this.lastDiagnosticAsError();
        }
        return branch;
    }

    /**
     * Parse a `#if` statement
     * @param branchBlockParser optional function used to parse the contents of each branch. When omitted,
     *                          branches are parsed as regular statement blocks. (Class bodies pass a parser
     *                          that only allows class members.)
     */
    private conditionalCompileStatement(branchBlockParser?: () => Block | undefined): ConditionalCompileStatement {
        const hashIfToken = this.advance();
        let notToken: Token | undefined;

        if (this.check(TokenKind.Not)) {
            notToken = this.advance();
        }

        if (!this.checkAny(TokenKind.True, TokenKind.False, TokenKind.Identifier)) {
            this.diagnostics.push({
                ...DiagnosticMessages.invalidHashIfValue(),
                location: this.peek()
            });
        }


        //if the condition is missing, this could be a trivia token like a newline, so make sure it's not included twice in the AST
        const condition = this.claimTriviaToken(this.advance());

        let thenBranch: Block;
        let elseBranch: ConditionalCompileStatement | Block | undefined;

        let hashEndIfToken: Token | undefined;
        let hashElseToken: Token | undefined;

        thenBranch = this.blockConditionalCompileBranch(hashIfToken, branchBlockParser);

        this.ensureNewLine();
        this.advance();

        //else branch
        if (this.check(TokenKind.HashElseIf)) {
            // recurse-read `#else if`
            elseBranch = this.conditionalCompileStatement(branchBlockParser);

        } else if (this.check(TokenKind.HashElse)) {
            hashElseToken = this.advance();
            elseBranch = this.blockConditionalCompileBranch(hashIfToken, branchBlockParser);
            this.ensureNewLine();
            this.advance();
        }

        if (!isConditionalCompileStatement(elseBranch)) {

            if (this.check(TokenKind.HashEndIf)) {
                hashEndIfToken = this.advance();

            } else {
                //missing #endif
                this.diagnostics.push({
                    ...DiagnosticMessages.expectedTerminator('#end if', '#if'),
                    location: hashIfToken
                });
            }
        }

        return new ConditionalCompileStatement({
            hashIf: hashIfToken,
            hashElse: hashElseToken,
            hashEndIf: hashEndIfToken,
            not: notToken,
            condition: condition,
            thenBranch: thenBranch,
            elseBranch: elseBranch
        });
    }

    //consume a conditional compile branch block of an `#if` statement
    private blockConditionalCompileBranch(hashIfToken: Token, branchBlockParser?: () => Block | undefined) {
        //keep track of the current error count, because if the then branch fails,
        //we will trash them in favor of a single error on if
        let diagnosticsLengthBeforeBlock = this.diagnostics.length;

        //parsing until trailing "#end if", "#else", "#else if"
        let branch = branchBlockParser ? branchBlockParser() : this.conditionalCompileBlock();

        if (!branch) {
            //throw out any new diagnostics created as a result of a `then` block parse failure.
            //the block() function will discard the current line, so any discarded diagnostics will
            //resurface if they are legitimate, and not a result of a malformed if statement
            this.discardDiagnosticsAfter(diagnosticsLengthBeforeBlock);

            //this whole if statement is bogus...add error to the if token and hard-fail
            this.diagnostics.push({
                ...DiagnosticMessages.expectedTerminator(['#end if', '#else if', '#else'], 'conditional compilation', 'block'),
                location: hashIfToken
            });
            throw this.lastDiagnosticAsError();
        }
        return branch;
    }

    /**
     * Parses a block, looking for a specific terminating TokenKind to denote completion.
     * Always looks for `#end if` or `#else`
     */
    private conditionalCompileBlock(): Block | undefined {
        const parentAnnotations = this.enterAnnotationBlock();

        this.consumeStatementSeparators(true);
        const unsafeTerminators = BlockTerminators;
        const conditionalEndTokens = [TokenKind.HashElse, TokenKind.HashElseIf, TokenKind.HashEndIf];
        const terminators = [...conditionalEndTokens, ...unsafeTerminators];
        this.globalTerminators.push(conditionalEndTokens);
        const statements: Statement[] = [];
        while (!this.isAtEnd() && !this.checkAny(...terminators)) {
            //grab the location of the current token
            let loopCurrent = this.current;
            let dec = this.declaration();
            if (dec) {
                if (!isAnnotationExpression(dec)) {
                    this.consumePendingAnnotations(dec);
                    statements.push(dec);
                }

                const peekKind = this.peek().kind;
                if (conditionalEndTokens.includes(peekKind)) {
                    // current conditional compile branch was closed by other statement, rewind to preceding newline
                    this.current--;
                }
                //ensure statement separator
                this.consumeStatementSeparators();

            } else {
                //something went wrong. reset to the top of the loop
                this.current = loopCurrent;

                //scrap the entire line (hopefully whatever failed has added a diagnostic)
                this.consumeUntil(TokenKind.Newline, TokenKind.Colon, TokenKind.Eof);

                //trash the next token. this prevents an infinite loop. not exactly sure why we need this,
                //but there's already an error in the file being parsed, so just leave this line here
                this.advance();

                //consume potential separators
                this.consumeStatementSeparators(true);
            }
        }
        this.globalTerminators.pop();


        if (this.isAtEnd()) {
            return undefined;
            // TODO: Figure out how to handle unterminated blocks well
        } else {
            //did we  hit an unsafe terminator?
            //if so, we need to restore the statement separator
            let prev = this.previous();
            let prevKind = prev.kind;
            let peek = this.peek();
            let peekKind = this.peek().kind;
            if (
                (peekKind === TokenKind.HashEndIf || peekKind === TokenKind.HashElse || peekKind === TokenKind.HashElseIf) &&
                (prevKind === TokenKind.Newline)
            ) {
                this.current--;
            } else if (unsafeTerminators.has(peekKind) &&
                (prevKind === TokenKind.Newline || prevKind === TokenKind.Colon)
            ) {
                this.diagnostics.push({
                    ...DiagnosticMessages.unsafeUnmatchedTerminatorInConditionalCompileBlock(peek.text),
                    location: peek
                });
                throw this.lastDiagnosticAsError();
            } else {
                return undefined;
            }
        }
        this.exitAnnotationBlock(parentAnnotations);
        return new Block({ statements: statements });
    }

    private conditionalCompileConstStatement() {
        const hashConstToken = this.advance();

        const constName = this.peek();
        //disallow using keywords for const names
        if (ReservedWords.has(constName?.text.toLowerCase())) {
            this.diagnostics.push({
                ...DiagnosticMessages.cannotUseReservedWordAsIdentifier(constName?.text),
                location: constName
            });

            this.lastDiagnosticAsError();
            return;
        }
        const assignment = this.assignment();
        if (assignment) {
            // check for something other than #const <name> = <true|false>
            if (assignment.tokens.as || assignment.typeExpression) {
                this.diagnostics.push({
                    ...DiagnosticMessages.unexpectedToken(assignment.tokens.as?.text || assignment.typeExpression?.getName(ParseMode.BrighterScript)),
                    location: util.firstLocatable<Locatable>(assignment.tokens.as, assignment.typeExpression)
                });
                this.lastDiagnosticAsError();
            }
        } else {
            return undefined;
        }

        if (!this.check(TokenKind.Newline)) {
            this.diagnostics.push({
                ...DiagnosticMessages.unexpectedToken(this.peek().text),
                location: this.peek()
            });
            throw this.lastDiagnosticAsError();
        }

        return new ConditionalCompileConstStatement({ hashConst: hashConstToken, assignment: assignment });
    }

    private conditionalCompileErrorStatement() {
        const hashErrorToken = this.advance();
        const tokensUntilEndOfLine = this.consumeUntil(TokenKind.Newline);
        //the lexer produces a single token for the whole message, so use it directly to keep its location and leading whitespace
        const message = tokensUntilEndOfLine.length === 1
            ? tokensUntilEndOfLine[0]
            : bscFactory.ast.brs.createToken(TokenKind.HashErrorMessage, tokensUntilEndOfLine.map(t => t.text).join(' '));
        return new ConditionalCompileErrorStatement({ hashError: hashErrorToken, message: message });
    }

    private ensureNewLine() {
        //ensure newline before next keyword
        if (!this.check(TokenKind.Newline)) {
            this.diagnostics.push({
                ...DiagnosticMessages.unexpectedToken(this.peek().text),
                location: this.peek()
            });
            throw this.lastDiagnosticAsError();
        }
    }

    private ensureNewLineOrColon(silent = false) {
        const prev = this.previous().kind;
        if (prev !== TokenKind.Newline && prev !== TokenKind.Colon) {
            if (!silent) {
                this.diagnostics.push({
                    ...DiagnosticMessages.expectedNewlineOrColon(),
                    location: this.peek()
                });
            }
            return false;
        }
        return true;
    }

    //ensure each statement of an inline block is single-line
    private ensureInline(statements: Statement[]) {
        for (const stat of statements) {
            if (isIfStatement(stat) && !stat.isInline) {
                this.diagnostics.push({
                    ...DiagnosticMessages.expectedInlineIfStatement(),
                    location: stat
                });
            }
        }
    }

    //consume inline branch of an `if` statement
    private inlineConditionalBranch(...additionalTerminators: BlockTerminator[]): Block | undefined {
        let statements: Statement[] = [];
        //attempt to get the next statement without using `this.declaration`
        //which seems a bit hackish to get to work properly
        let statement = this.statement();
        if (!statement) {
            return undefined;
        }
        statements.push(statement);

        //look for colon statement separator
        let foundColon = false;
        while (this.match(TokenKind.Colon)) {
            foundColon = true;
        }

        //if a colon was found, add the next statement or err if unexpected
        if (foundColon) {
            if (!this.checkAny(TokenKind.Newline, ...additionalTerminators)) {
                //if not an ending keyword, add next statement
                let extra = this.inlineConditionalBranch(...additionalTerminators);
                if (!extra) {
                    return undefined;
                }
                statements.push(...extra.statements);
            } else {
                //error: colon before next keyword
                const colon = this.previous();
                this.diagnostics.push({
                    ...DiagnosticMessages.unexpectedToken(colon.text),
                    location: colon
                });
            }
        }
        return new Block({ statements: statements });
    }

    private expressionStatement(expr: Expression): ExpressionStatement | IncrementStatement {
        let expressionStart = this.peek();

        if (this.checkAny(TokenKind.PlusPlus, TokenKind.MinusMinus)) {
            let operator = this.advance();

            if (this.checkAny(TokenKind.PlusPlus, TokenKind.MinusMinus)) {
                this.diagnostics.push({
                    ...DiagnosticMessages.unexpectedOperator(),
                    location: this.peek()
                });
                throw this.lastDiagnosticAsError();
            } else if (isCallExpression(expr)) {
                this.diagnostics.push({
                    ...DiagnosticMessages.unexpectedOperator(),
                    location: expressionStart
                });
                throw this.lastDiagnosticAsError();
            }

            const result = new IncrementStatement({ value: expr, operator: operator });
            return result;
        }

        if (isCallExpression(expr) || isCallfuncExpression(expr)) {
            return new ExpressionStatement({ expression: expr });
        }

        if (this.checkAny(BinaryExpressionOperatorTokens)) {
            expr = new BinaryExpression({ left: expr, operator: this.advance(), right: this.expression() });
        }


        //you're not allowed to do dottedGet or XmlAttrGet after a function call
        if (isDottedGetExpression(expr)) {
            this.diagnostics.push({
                ...DiagnosticMessages.propAccessNotPermittedAfterFunctionCallInExpressionStatement('Property'),
                location: util.setBounds({} as Locatable, expr.tokens.dot, expr.tokens.name)
            });
            //we can recover gracefully here even though it's invalid syntax
            return new ExpressionStatement({ expression: expr });

            //you're not allowed to do indexedGet expressions after a function call
        } else if (isIndexedGetExpression(expr)) {
            this.diagnostics.push({
                ...DiagnosticMessages.propAccessNotPermittedAfterFunctionCallInExpressionStatement('Index'),
                location: util.setBounds({} as Locatable, expr.tokens.openingSquare, ...expr.indexes, expr.tokens.closingSquare)
            });
            //we can recover gracefully here even though it's invalid syntax
            return new ExpressionStatement({ expression: expr });
            //you're not allowed to do XmlAttrGet after a function call
        } else if (isXmlAttributeGetExpression(expr)) {
            this.diagnostics.push({
                ...DiagnosticMessages.propAccessNotPermittedAfterFunctionCallInExpressionStatement('XML attribute'),
                location: util.setBounds({} as Locatable, expr.tokens.at, expr.tokens.name)
            });
            //we can recover gracefully here even though it's invalid syntax
            return new ExpressionStatement({ expression: expr });
        }


        //at this point, it's probably an error. However, we recover a little more gracefully by creating an assignment
        this.diagnostics.push({
            ...DiagnosticMessages.expectedStatement(),
            location: expressionStart
        });
        return new ExpressionStatement({ expression: expr });
    }

    private setStatement(): DottedSetStatement | IndexedSetStatement | ExpressionStatement | IncrementStatement | AssignmentStatement | AugmentedAssignmentStatement {
        /**
         * Attempts to find an expression-statement or an increment statement.
         * While calls are valid expressions _and_ statements, increment (e.g. `foo++`)
         * statements aren't valid expressions. They _do_ however fall under the same parsing
         * priority as standalone function calls though, so we can parse them in the same way.
         */
        let expr = this.call();
        if (this.check(TokenKind.Equal) && !(isCallExpression(expr))) {
            let left = expr;
            let operator = this.advance();
            let right = this.expression();

            // Create a dotted or indexed "set" based on the left-hand side's type
            if (isIndexedGetExpression(left)) {
                return new IndexedSetStatement({
                    obj: left.obj,
                    indexes: left.indexes,
                    commas: left.tokens.commas,
                    dot: left.tokens.dot,
                    value: right,
                    openingSquare: left.tokens.openingSquare,
                    closingSquare: left.tokens.closingSquare,
                    equals: operator
                });
            } else if (isDottedGetExpression(left)) {
                return new DottedSetStatement({
                    obj: left.obj,
                    name: left.tokens.name,
                    value: right,
                    dot: left.tokens.dot,
                    equals: operator
                });
            }
        } else if (this.checkAny(CompoundAssignmentOperators) && !(isCallExpression(expr))) {
            let left = expr;
            let operator = this.advance();
            let right = this.expression();
            return new AugmentedAssignmentStatement({
                item: left,
                operator: operator,
                value: right
            });
        }
        return this.expressionStatement(expr);
    }

    private printStatement(): PrintStatement {
        let printKeyword = this.advance();

        let values: Expression[] = [];

        while (!this.checkEndOfStatement()) {
            if (this.checkAny(TokenKind.Semicolon, TokenKind.Comma)) {
                values.push(new PrintSeparatorExpression({ separator: this.advance() as PrintSeparatorToken }));
            } else if (this.check(TokenKind.Else)) {
                break; // inline branch
            } else {
                values.push(this.expression());
            }
        }

        //print statements can be empty, so look for empty print conditions
        if (!values.length) {
            //this literal is not actually in the source code, so give it a zero-width location to mark it as derived
            const endOfStatementLocation: Locatable = {
                startPosition: printKeyword.endPosition,
                endPosition: printKeyword.endPosition,
                sourceInfo: printKeyword.sourceInfo
            };
            let emptyStringLiteral = bscFactory.ast.brs.createStringLiteral('', endOfStatementLocation);
            values.push(emptyStringLiteral);
        }

        let last = values[values.length - 1];
        if (isToken(last)) {
            // TODO: error, expected value
        }

        return new PrintStatement({ print: printKeyword, expressions: values });
    }

    /**
     * Parses a return statement with an optional return value.
     * @returns an AST representation of a return statement.
     */
    private returnStatement(): ReturnStatement {
        let options = { return: this.previous() };

        if (this.checkEndOfStatement()) {
            return new ReturnStatement(options);
        }

        let toReturn = this.check(TokenKind.Else) ? undefined : this.expression();
        return new ReturnStatement({ ...options, value: toReturn });
    }

    /**
     * Parses a `label` statement
     * @returns an AST representation of an `label` statement.
     */
    private labelStatement() {
        let options = {
            name: this.advance(),
            colon: this.advance()
        };

        //label must be alone on its line, this is probably not a label
        if (!this.checkAny(TokenKind.Newline, TokenKind.Comment)) {
            //rewind and cancel
            this.current -= 2;
            throw new CancelStatementError();
        }
        this.claimTriviaToken(options.colon);

        return new LabelStatement(options);
    }

    /**
     * Parses a `continue` statement
     */
    private continueStatement() {
        return new ContinueStatement({
            continue: this.advance(),
            loopType: this.tryConsume(
                DiagnosticMessages.expectedToken(TokenKind.While, TokenKind.For),
                TokenKind.While, TokenKind.For
            )
        });
    }

    /**
     * Parses a `goto` statement
     * @returns an AST representation of an `goto` statement.
     */
    private gotoStatement() {
        let tokens = {
            goto: this.advance(),
            label: this.consume(
                DiagnosticMessages.expectedLabelIdentifierAfterGotoKeyword(),
                TokenKind.Identifier
            )
        };

        return new GotoStatement(tokens);
    }

    /**
     * Parses an `end` statement
     * @returns an AST representation of an `end` statement.
     */
    private endStatement() {
        let options = { end: this.advance() };

        return new EndStatement(options);
    }
    /**
     * Parses a `stop` statement
     * @returns an AST representation of a `stop` statement
     */
    private stopStatement() {
        let options = { stop: this.advance() };

        return new StopStatement(options);
    }

    /**
     * Parses a block, looking for a specific terminating TokenKind to denote completion.
     * Always looks for `end sub`/`end function` to handle unterminated blocks.
     * @param terminators the token(s) that signifies the end of this block; all other terminators are
     *                    ignored.
     */
    private block(...terminators: BlockTerminator[]): Block | undefined {
        const parentAnnotations = this.enterAnnotationBlock();

        this.consumeStatementSeparators(true);
        const statements: Statement[] = [];
        const flatGlobalTerminators = this.globalTerminators.flat().flat();
        while (!this.isAtEnd() && !this.checkAny(TokenKind.EndSub, TokenKind.EndFunction, ...terminators, ...flatGlobalTerminators) && !this.checkSelectCaseTerminator()) {
            //grab the location of the current token
            let loopCurrent = this.current;
            let dec = this.declaration();
            if (dec) {
                if (!isAnnotationExpression(dec)) {
                    this.consumePendingAnnotations(dec);
                    statements.push(dec);

                    //ensure statement separator. An unterminated inner block (i.e. an `if` missing its `end if`) that stopped at the
                    //next `case` already consumed the separator, so don't complain about it a second time
                    this.consumeStatementSeparators(
                        this.checkSelectCaseTerminator() && this.checkAnyPrevious(TokenKind.Newline, TokenKind.Colon)
                    );
                } else {
                    //annotations may share a line with the next annotation or the statement they decorate (i.e. `@inject m.child = {}`)
                    this.consumeStatementSeparators(true);
                }

            } else {
                //something went wrong. reset to the top of the loop
                this.current = loopCurrent;

                //scrap the entire line (hopefully whatever failed has added a diagnostic)
                this.consumeUntil(TokenKind.Newline, TokenKind.Colon, TokenKind.Eof);

                //trash the next token. this prevents an infinite loop. not exactly sure why we need this,
                //but there's already an error in the file being parsed, so just leave this line here
                this.advance();

                //consume potential separators
                this.consumeStatementSeparators(true);
            }
        }

        if (this.isAtEnd()) {
            return undefined;
            // TODO: Figure out how to handle unterminated blocks well
        } else if (terminators.length > 0) {
            //did we hit end-sub / end-function while looking for some other terminator?
            //if so, we need to restore the statement separator
            let prev = this.previous().kind;
            let peek = this.peek().kind;
            if (
                (peek === TokenKind.EndSub || peek === TokenKind.EndFunction) &&
                (prev === TokenKind.Newline || prev === TokenKind.Colon)
            ) {
                this.current--;
            }
        }

        this.exitAnnotationBlock(parentAnnotations);
        return new Block({ statements: statements });
    }

    /**
     * Attach pending annotations to the provided statement,
     * and then reset the annotations array
     */
    consumePendingAnnotations(statement: Statement) {
        if (this.pendingAnnotations.length) {
            statement.annotations = this.pendingAnnotations;
            this.pendingAnnotations = [];
        }
    }

    enterAnnotationBlock() {
        const pending = this.pendingAnnotations;
        this.pendingAnnotations = [];
        return pending;
    }

    exitAnnotationBlock(parentAnnotations: AnnotationExpression[]) {
        // non consumed annotations are an error
        if (this.pendingAnnotations.length) {
            for (const annotation of this.pendingAnnotations) {
                this.diagnostics.push({
                    ...DiagnosticMessages.unusedAnnotation(),
                    location: annotation
                });
            }
        }
        this.pendingAnnotations = parentAnnotations;
    }

    private expression(findTypecast = true): Expression {
        let expression = this.anonymousFunction();
        let asToken: Token;
        let typeExpression: TypeExpression;
        if (findTypecast) {
            do {
                if (this.check(TokenKind.As)) {
                    this.warnIfNotBrighterScriptMode('type cast');
                    // Check if this expression is wrapped in any type casts
                    // allows for multiple casts:
                    // myVal = foo() as dynamic as string
                    [asToken, typeExpression] = this.consumeAsTokenAndTypeExpression();
                    if (asToken && typeExpression) {
                        expression = new TypecastExpression({ obj: expression, as: asToken, typeExpression: typeExpression });
                    }
                } else {
                    break;
                }

            } while (asToken && typeExpression);
        }
        return expression;
    }

    private anonymousFunction(): Expression {
        if (this.checkAny(TokenKind.Sub, TokenKind.Function)) {
            const func = this.functionDeclaration(true);
            //if there's an open paren after this, this is an IIFE
            if (this.check(TokenKind.LeftParen)) {
                return this.finishCall(this.advance(), func);
            } else {
                return func;
            }
        }

        let expr = this.boolean();

        if (this.check(TokenKind.Question)) {
            return this.ternaryExpression(expr);
        } else if (this.check(TokenKind.QuestionQuestion)) {
            return this.nullCoalescingExpression(expr);
        } else {
            return expr;
        }
    }

    private boolean(): Expression {
        let expr = this.booleanAnd();

        while (this.match(TokenKind.Or)) {
            let operator = this.previous();
            this.consumeNewlinesIfAllowed();
            let right = this.booleanAnd();
            expr = new BinaryExpression({ left: expr, operator: operator, right: right });
        }

        return expr;
    }

    private booleanAnd(): Expression {
        let expr = this.relational();

        while (this.match(TokenKind.And)) {
            let operator = this.previous();
            this.consumeNewlinesIfAllowed();
            let right = this.relational();
            expr = new BinaryExpression({ left: expr, operator: operator, right: right });
        }

        return expr;
    }

    private relational(): Expression {
        let expr = this.additive();

        while (
            this.matchAny(
                TokenKind.Equal,
                TokenKind.LessGreater,
                TokenKind.Greater,
                TokenKind.GreaterEqual,
                TokenKind.Less,
                TokenKind.LessEqual
            )
        ) {
            let operator = this.previous();
            this.consumeNewlinesIfAllowed();
            let right = this.additive();
            expr = new BinaryExpression({ left: expr, operator: operator, right: right });
        }

        return expr;
    }

    // TODO: bitshift

    private additive(): Expression {
        let expr = this.multiplicative();

        while (this.matchAny(TokenKind.Plus, TokenKind.Minus)) {
            let operator = this.previous();
            this.consumeNewlinesIfAllowed();
            let right = this.multiplicative();
            expr = new BinaryExpression({ left: expr, operator: operator, right: right });
        }

        return expr;
    }

    private multiplicative(): Expression {
        let expr = this.exponential();

        while (this.matchAny(
            TokenKind.Forwardslash,
            TokenKind.Backslash,
            TokenKind.Star,
            TokenKind.Mod,
            TokenKind.LeftShift,
            TokenKind.RightShift
        )) {
            let operator = this.previous();
            this.consumeNewlinesIfAllowed();
            let right = this.exponential();
            expr = new BinaryExpression({ left: expr, operator: operator, right: right });
        }

        return expr;
    }

    private exponential(): Expression {
        let expr = this.prefixUnary();

        while (this.match(TokenKind.Caret)) {
            let operator = this.previous();
            this.consumeNewlinesIfAllowed();
            let right = this.prefixUnary();
            expr = new BinaryExpression({ left: expr, operator: operator, right: right });
        }

        return expr;
    }

    private prefixUnary(): Expression {
        const nextKind = this.peek().kind;
        if (nextKind === TokenKind.Not) {
            this.current++; //advance
            let operator = this.previous();
            let right = this.relational();
            return new UnaryExpression({ operator: operator, right: right });
        } else if (nextKind === TokenKind.Minus || nextKind === TokenKind.Plus) {
            this.current++; //advance
            let operator = this.previous();
            let right = (nextKind as any) === TokenKind.Not
                ? this.boolean()
                : this.prefixUnary();
            return new UnaryExpression({ operator: operator, right: right });
        }
        return this.call();
    }

    private indexedGet(expr: Expression) {
        let openingSquare = this.previous();
        let questionDotToken = this.getMatchingTokenAtOffset(-2, TokenKind.QuestionDot);
        //the optional `.` in `obj.[index]`
        let dotToken = this.getMatchingTokenAtOffset(-2, TokenKind.Dot);
        let indexes: Expression[] = [];
        const commas: Token[] = [];


        //consume leading newlines
        while (this.match(TokenKind.Newline)) { }

        try {
            indexes.push(
                this.expression()
            );
            //consume additional indexes separated by commas
            while (this.check(TokenKind.Comma)) {
                commas[indexes.length - 1] = this.advance();
                indexes.push(
                    this.expression()
                );
            }
        } catch (error) {
            this.rethrowNonDiagnosticError(error);
        }
        //consume trailing newlines
        while (this.match(TokenKind.Newline)) { }

        const closingSquare = this.tryConsume(
            DiagnosticMessages.unmatchedLeftToken(openingSquare.text, 'array or object index'),
            TokenKind.RightSquareBracket
        );

        return new IndexedGetExpression({
            obj: expr,
            indexes: indexes,
            commas: commas,
            openingSquare: openingSquare,
            closingSquare: closingSquare,
            questionDot: questionDotToken,
            dot: dotToken
        });
    }

    private newExpression() {
        this.warnIfNotBrighterScriptMode(`using 'new' keyword to construct a class`);
        let newToken = this.advance();

        let nameExpr = this.identifyingExpression();
        let leftParen = this.tryConsume(
            DiagnosticMessages.unexpectedToken(this.peek().text),
            TokenKind.LeftParen,
            TokenKind.QuestionLeftParen
        );

        if (!leftParen) {
            // new expression without a following call expression
            // wrap the name in an expression
            const endOfStatementLocation = util.setBounds({} as Locatable, newToken, this.peek());
            const exprStmt = nameExpr ?? bscFactory.ast.brs.createStringLiteral('', endOfStatementLocation);
            return new ExpressionStatement({ expression: exprStmt });
        }

        let call = this.finishCall(leftParen, nameExpr);
        //pop the call from the  callExpressions list because this is technically something else
        this.callExpressions.pop();
        let result = new NewExpression({ new: newToken, call: call });
        return result;
    }

    /**
     * A callfunc expression (i.e. `node@.someFunctionOnNode()`)
     */
    private callfunc(callee: Expression): Expression {
        this.warnIfNotBrighterScriptMode('callfunc operator');
        let operator = this.previous();
        let methodName = this.tryConsume(DiagnosticMessages.expectedIdentifier(), TokenKind.Identifier, AllowedProperties);
        let openParen: Token;
        let call: CallExpression;
        if (methodName) {
            // force it into an identifier so the AST makes some sense
            methodName.kind = TokenKind.Identifier;
            openParen = this.tryConsume(DiagnosticMessages.expectedToken(TokenKind.LeftParen), TokenKind.LeftParen, TokenKind.QuestionLeftParen);
            if (openParen) {
                call = this.finishCall(openParen, callee, false);
            }
        }
        return new CallfuncExpression({
            callee: callee,
            operator: operator,
            methodName: methodName as Identifier,
            openingParen: openParen,
            args: call?.args,
            commas: call?.tokens?.commas,
            closingParen: call?.tokens?.closingParen
        });
    }

    private call(): Expression {
        if (this.check(TokenKind.New) && this.checkAnyNext(TokenKind.Identifier, this.allowedLocalIdentifiers)) {
            return this.newExpression();
        }
        let expr = this.primary();

        while (true) {
            if (this.matchAny(TokenKind.LeftParen, TokenKind.QuestionLeftParen)) {
                expr = this.finishCall(this.previous(), expr);
            } else if (this.matchAny(TokenKind.LeftSquareBracket, TokenKind.QuestionLeftSquare) || this.matchSequence(TokenKind.QuestionDot, TokenKind.LeftSquareBracket)) {
                expr = this.indexedGet(expr);
            } else if (this.matchAny(TokenKind.Callfunc, TokenKind.QuestionCallfunc)) {
                expr = this.callfunc(expr);
            } else if (this.matchAny(TokenKind.Dot, TokenKind.QuestionDot)) {
                if (this.match(TokenKind.LeftSquareBracket)) {
                    expr = this.indexedGet(expr);
                } else {
                    let dot = this.previous();
                    let name = this.tryConsume(
                        DiagnosticMessages.expectedIdentifier(),
                        TokenKind.Identifier,
                        AllowedProperties
                    );
                    if (!name) {
                        break;
                    }

                    // force it into an identifier so the AST makes some sense
                    name.kind = TokenKind.Identifier;
                    expr = new DottedGetExpression({ obj: expr, name: name as Identifier, dot: dot });
                }

            } else if (this.checkAny(TokenKind.At, TokenKind.QuestionAt)) {
                let dot = this.advance();
                let name = this.tryConsume(
                    DiagnosticMessages.expectedAttributeNameAfterAtSymbol(),
                    TokenKind.Identifier,
                    AllowedProperties
                );

                if (!name) {
                    break;
                }
                // force it into an identifier so the AST makes some sense
                name.kind = TokenKind.Identifier;
                expr = new XmlAttributeGetExpression({ obj: expr, name: name as Identifier, at: dot });
                //only allow a single `@` expression
                break;

            } else {
                break;
            }
        }

        return expr;
    }

    private finishCall(openingParen: Token, callee: Expression, addToCallExpressionList = true) {
        let args = [] as Expression[];
        const commas: Token[] = [];
        this.consumeNewlinesIfAllowed();

        if (!this.check(TokenKind.RightParen)) {
            do {
                this.consumeNewlinesIfAllowed();

                if (args.length >= CallExpression.MaximumArguments) {
                    this.diagnostics.push({
                        ...DiagnosticMessages.tooManyCallableArguments(args.length, CallExpression.MaximumArguments),
                        location: this.peek()
                    });
                    throw this.lastDiagnosticAsError();
                }
                //if a newline appears where we'd next read an argument and line continuation isn't
                //allowed in this mode, peek past the newlines: if the following token can't begin an
                //argument expression (e.g. `end function`, `end sub`, EOF), this is clearly an
                //unclosed-paren situation and we swallow the newlines so the diagnostic from
                //expression() reports the surprising token rather than the newline itself.
                if (!this.allowLineContinuation && this.check(TokenKind.Newline)) {
                    let lookahead = this.current;
                    while (this.tokens[lookahead]?.kind === TokenKind.Newline) {
                        lookahead++;
                    }
                    const followingKind = this.tokens[lookahead]?.kind;
                    if (followingKind === TokenKind.EndFunction || followingKind === TokenKind.EndSub || followingKind === TokenKind.Eof) {
                        while (this.match(TokenKind.Newline)) { }
                    }
                }
                try {
                    args.push(this.expression());
                } catch (error) {
                    this.rethrowNonDiagnosticError(error);
                    // we were unable to get an expression, so don't continue
                    break;
                }
            } while (this.matchSeparator(TokenKind.Comma, commas));
        }

        this.consumeNewlinesIfAllowed();

        //if no closing `)` is in sight (e.g. we hit a newline that line-continuation is not allowed
        //to swallow), consume newlines anyway as part of error recovery so the unmatched-left-token
        //diagnostic points at the surprising token (e.g. `end sub`) rather than the `\n`. This also
        //ensures the surrounding block sees a non-separator next token and emits its own
        //`expectedNewlineOrColon` diagnostic.
        const recoveredFromMissingRightParen = !this.check(TokenKind.RightParen);
        if (recoveredFromMissingRightParen) {
            while (this.match(TokenKind.Newline)) { }
        }

        const closingParen = this.tryConsume(
            DiagnosticMessages.unmatchedLeftToken(openingParen.text, 'function call arguments'),
            TokenKind.RightParen
        );

        let expression = new CallExpression({
            callee: callee,
            openingParen: openingParen,
            args: args,
            commas: commas,
            closingParen: closingParen
        });
        if (addToCallExpressionList) {
            this.callExpressions.push(expression);
        }
        return expression;
    }

    /**
     * Creates a TypeExpression, which wraps standard ASTNodes that represent a BscType
     */
    private typeExpression(): TypeExpression {
        const changedTokens: { token: Token; oldKind: TokenKind }[] = [];
        try {
            // handle types with 'and'/'or' operators
            const expressionsWithOperator: { expression: Expression; operator?: Token }[] = [];

            // find all expressions and operators
            let expr: Expression = this.getTypeExpressionPart(changedTokens);
            while (this.options.mode === ParseMode.BrighterScript && this.matchAny(TokenKind.Or, TokenKind.And)) {
                let operator = this.previous();
                expressionsWithOperator.push({ expression: expr, operator: operator });
                expr = this.getTypeExpressionPart(changedTokens);
            }
            // add last expression
            expressionsWithOperator.push({ expression: expr });

            // handle expressions with order of operations - first "and", then "or"
            const combineExpressions = (opToken: TokenKind) => {
                let exprWithOp = expressionsWithOperator[0];
                let index = 0;
                while (exprWithOp?.operator) {
                    if (exprWithOp.operator.kind === opToken) {
                        const nextExpr = expressionsWithOperator[index + 1];
                        const combinedExpr = new BinaryExpression({ left: exprWithOp.expression, operator: exprWithOp.operator, right: nextExpr.expression });
                        // replace the two expressions with the combined one
                        expressionsWithOperator.splice(index, 2, { expression: combinedExpr, operator: nextExpr.operator });
                        exprWithOp = expressionsWithOperator[index];
                    } else {
                        index++;
                        exprWithOp = expressionsWithOperator[index];
                    }
                }
            };

            combineExpressions(TokenKind.And);
            combineExpressions(TokenKind.Or);

            if (expressionsWithOperator[0]?.expression) {
                return new TypeExpression({ expression: expressionsWithOperator[0].expression });
            }

        } catch (error) {
            // Something went wrong - reset the kind to what it was previously
            for (const changedToken of changedTokens) {
                changedToken.token.kind = changedToken.oldKind;
            }
            throw error;
        }
    }

    /**
     * Gets a single "part" of a type of a potential Union type
     * Note: this does not NEED to be part of a union type, but the logic is the same
     *
     * @param changedTokens an array that is modified with any tokens that have been changed from their default kind to identifiers - eg. when a keyword is used as type
     * @returns an expression that was successfully parsed
     */
    private getTypeExpressionPart(changedTokens: { token: Token; oldKind: TokenKind }[]) {
        let expr: VariableExpression | DottedGetExpression | TypedArrayExpression | InlineInterfaceExpression | GroupingExpression | TypedFunctionTypeExpression;

        if (this.checkAny(TokenKind.Sub, TokenKind.Function) && this.checkNext(TokenKind.LeftParen)) {
            // this is a tyyed function type expression, eg. "function(type1, type2) as type3"
            this.warnIfNotBrighterScriptMode('typed function types');
            expr = this.typedFunctionTypeExpression();
        } else if (this.checkAny(DeclarableTypes)) {
            // if this is just a type, just use directly
            expr = new VariableExpression({ name: this.advance() as Identifier });
        } else {
            if (this.options.mode === ParseMode.BrightScript && !declarableTypesLower.includes(this.peek()?.text?.toLowerCase())) {
                //inline interfaces have their own diagnostic ('inline interface'); let `{`
                //flow through to the matcher below so it fires the more-specific warning.
                if (!this.check(TokenKind.LeftCurlyBrace)) {
                    // custom types arrays not allowed in Brightscript
                    this.warnIfNotBrighterScriptMode('custom types');
                    this.advance(); // skip custom type token
                    return expr;
                }
            }

            if (this.match(TokenKind.LeftCurlyBrace)) {
                expr = this.inlineInterface();
            } else if (this.match(TokenKind.LeftParen)) {
                // this is a grouping type expression, ie. "(typeExpr)"
                let left = this.previous();
                let typeExpr = this.typeExpression();
                let right = this.consume(
                    DiagnosticMessages.unmatchedLeftToken(left.text, 'type expression'),
                    TokenKind.RightParen
                );
                expr = new GroupingExpression({ leftParen: left, rightParen: right, expression: typeExpr });
            } else {
                if (this.checkAny(AllowedTypeIdentifiers)) {
                    // Since the next token is allowed as a type identifier, change the kind
                    let nextToken = this.peek();
                    changedTokens.push({ token: nextToken, oldKind: nextToken.kind });
                    nextToken.kind = TokenKind.Identifier;
                }
                expr = this.identifyingExpression(AllowedTypeIdentifiers);
            }
        }

        //Check if it has square brackets, thus making it an array
        if (expr && this.check(TokenKind.LeftSquareBracket)) {
            if (this.options.mode === ParseMode.BrightScript) {
                // typed arrays not allowed in Brightscript
                this.warnIfNotBrighterScriptMode('typed arrays');
                return expr;
            }

            // Check if it is an array - that is, if it has `[]` after the type
            // eg. `string[]` or `SomeKlass[]`
            // This is while loop, so it supports multidimensional arrays (eg. integer[][])
            while (this.check(TokenKind.LeftSquareBracket)) {
                const leftBracket = this.advance();
                if (this.check(TokenKind.RightSquareBracket)) {
                    const rightBracket = this.advance();
                    expr = new TypedArrayExpression({ innerType: expr, leftBracket: leftBracket, rightBracket: rightBracket });
                }
            }
        }

        return expr;
    }

    private typedFunctionTypeExpression() {
        const funcOrSub = this.advance();
        const openParen = this.consume(DiagnosticMessages.expectedToken(TokenKind.LeftParen), TokenKind.LeftParen);
        const params: FunctionParameterExpression[] = [];
        const commas: Token[] = [];

        if (!this.check(TokenKind.RightParen)) {
            do {
                if (params.length >= CallExpression.MaximumArguments) {
                    this.diagnostics.push({
                        ...DiagnosticMessages.tooManyCallableParameters(params.length, CallExpression.MaximumArguments),
                        location: this.peek()
                    });
                }

                params.push(this.functionParameter());
            } while (this.matchSeparator(TokenKind.Comma, commas));
        }

        const closeParen = this.consume(
            DiagnosticMessages.unmatchedLeftToken(openParen.text, 'function type expression'),
            TokenKind.RightParen
        );

        let asToken: Token;
        let returnType: TypeExpression;

        if (this.check(TokenKind.As)) {
            [asToken, returnType] = this.consumeAsTokenAndTypeExpression();
        }
        return new TypedFunctionTypeExpression({
            functionType: funcOrSub,
            leftParen: openParen,
            params: params,
            commas: commas,
            rightParen: closeParen,
            as: asToken,
            returnType: returnType
        });

    }


    private inlineInterface() {
        let expr: InlineInterfaceExpression;
        const openToken = this.previous();
        this.warnIfNotBrighterScriptMode('inline interface');
        const members: InlineInterfaceMemberExpression[] = [];
        const indexSignatures: InlineInterfaceIndexSignatureExpression[] = [];
        //the commas between the members and index signatures (in source order), where `commas[i]` is the comma after the i-th item
        const commas: Token[] = [];
        while (this.match(TokenKind.Newline)) { }
        while (this.checkAny(TokenKind.Identifier, AllowedProperties, TokenKind.StringLiteral, TokenKind.Optional, TokenKind.LeftSquareBracket)) {
            //`optional` followed by `[` can only be a (disallowed) optional index signature, never a member named `optional`
            if (this.check(TokenKind.LeftSquareBracket) || (this.check(TokenKind.Optional) && this.checkNext(TokenKind.LeftSquareBracket))) {
                const optionalKeyword = this.consumeTokenIf(TokenKind.Optional);
                const indexSignature = new InlineInterfaceIndexSignatureExpression(this.indexSignatureParts(optionalKeyword));
                indexSignatures.push(indexSignature);
            } else {
                members.push(this.inlineInterfaceMember());
            }
            const itemIndex = members.length + indexSignatures.length - 1;
            while (this.matchAny(TokenKind.Comma, TokenKind.Newline)) {
                //keep the first comma after each item
                if (this.checkPrevious(TokenKind.Comma) && !commas[itemIndex]) {
                    commas[itemIndex] = this.previous();
                }
            }
        }
        if (!this.check(TokenKind.RightCurlyBrace)) {
            this.diagnostics.push({
                ...DiagnosticMessages.expectedParameterNameButFound(this.peek().text),
                location: this.peek()
            });
            throw this.lastDiagnosticAsError();
        }
        const closeToken = this.advance();

        expr = new InlineInterfaceExpression({ open: openToken, members: members, indexSignatures: indexSignatures, commas: commas, close: closeToken });
        return expr;
    }

    private inlineInterfaceMember(): InlineInterfaceMemberExpression {
        let optionalKeyword = this.consumeTokenIf(TokenKind.Optional);

        if (this.checkAny(TokenKind.Identifier, AllowedProperties, TokenKind.StringLiteral)) {
            if (this.check(TokenKind.As)) {
                if (this.checkAnyNext(TokenKind.Comment, TokenKind.Newline)) {
                    // as <EOL>
                    // `as` is the field name
                } else if (this.checkNext(TokenKind.As)) {
                    //  as as ____
                    // first `as` is the field name
                } else if (optionalKeyword) {
                    // optional as ____
                    // optional is the field name, `as` starts type
                    // rewind current token
                    optionalKeyword = null;
                    this.current--;
                }
            }
        } else {
            // no name after `optional` ... optional is the name
            // rewind current token
            optionalKeyword = null;
            this.current--;
        }

        if (!this.checkAny(TokenKind.Identifier, this.allowedLocalIdentifiers, TokenKind.StringLiteral)) {
            this.diagnostics.push({
                ...DiagnosticMessages.expectedIdentifier(this.peek().text),
                location: this.peek()
            });
            throw this.lastDiagnosticAsError();
        }
        let name: Token;
        if (this.checkAny(TokenKind.Identifier, AllowedProperties)) {
            name = this.identifier(AllowedProperties);
        } else {
            name = this.advance();
        }

        let typeExpression: TypeExpression;

        let asToken: Token = null;
        if (this.check(TokenKind.As)) {
            [asToken, typeExpression] = this.consumeAsTokenAndTypeExpression();

        }
        return new InlineInterfaceMemberExpression({
            name: name,
            as: asToken,
            typeExpression: typeExpression,
            optional: optionalKeyword
        });
    }

    private primary(): Expression {
        switch (true) {
            case this.matchAny(
                TokenKind.False,
                TokenKind.True,
                TokenKind.Invalid,
                TokenKind.IntegerLiteral,
                TokenKind.LongIntegerLiteral,
                TokenKind.FloatLiteral,
                TokenKind.DoubleLiteral,
                TokenKind.StringLiteral
            ):
                return new LiteralExpression({ value: this.previous() });

            //capture source literals (LINE_NUM if brightscript, or a bunch of them if brighterscript)
            case this.matchAny(TokenKind.LineNumLiteral, this.options.mode === ParseMode.BrightScript ? NoTokenKinds : BrighterScriptSourceLiterals):
                return new SourceLiteralExpression({ value: this.previous() });

            //template string
            case this.check(TokenKind.BackTick):
                return this.templateString(false);

            //tagged template string (currently we do not support spaces between the identifier and the backtick)
            case this.checkAny(TokenKind.Identifier, AllowedLocalIdentifiers) && this.checkNext(TokenKind.BackTick):
                return this.templateString(true);

            //inside a `select case`, a `case` at the start of a line is always the next case, even when the previous line
            //ended with a dangling operator (i.e. `select case a +`). Don't treat it as a variable named `case`
            case this.checkSelectCaseTerminator() && this.checkAnyPrevious(TokenKind.Newline, TokenKind.Colon):
                this.diagnostics.push({
                    ...DiagnosticMessages.unexpectedToken(this.peek().text),
                    location: this.peek()
                });
                throw this.lastDiagnosticAsError();

            case this.matchAny(TokenKind.Identifier, this.allowedLocalIdentifiers):
                return new VariableExpression({ name: this.previous() as Identifier });

            case this.match(TokenKind.LeftParen):
                let left = this.previous();
                let expr = this.expression();
                let right = this.consume(
                    DiagnosticMessages.unmatchedLeftToken(left.text, 'expression'),
                    TokenKind.RightParen
                );
                return new GroupingExpression({ leftParen: left, rightParen: right, expression: expr });

            case this.matchAny(TokenKind.LeftSquareBracket):
                return this.arrayLiteral();

            case this.match(TokenKind.LeftCurlyBrace):
                return this.aaLiteral();

            case this.matchAny(TokenKind.Pos, TokenKind.Tab):
                let token = Object.assign(this.previous(), {
                    kind: TokenKind.Identifier
                }) as Identifier;
                return new VariableExpression({ name: token });

            case this.checkAny(TokenKind.Function, TokenKind.Sub):
                return this.anonymousFunction();

            case this.check(TokenKind.RegexLiteral):
                return this.regexLiteralExpression();

            default:
                //if we found an expected terminator, don't throw a diagnostic...just return undefined
                if (this.checkAny(...this.peekGlobalTerminators())) {
                    //don't throw a diagnostic, just return undefined

                    //something went wrong...throw an error so the upstream processor can scrap this line and move on
                } else {
                    this.diagnostics.push({
                        ...DiagnosticMessages.unexpectedToken(this.peek().text),
                        location: this.peek()
                    });
                    throw this.lastDiagnosticAsError();
                }
        }
    }

    private arrayLiteral() {
        let elements: Array<Expression> = [];
        const commas: Token[] = [];
        let openingSquare = this.previous();

        let parseArrayElement = () => {
            if (this.check(TokenKind.DotDotDot)) {
                return this.spreadExpression();
            }
            return this.expression();
        };

        while (this.match(TokenKind.Newline)) {
        }
        let closingSquare: Token;

        if (!this.match(TokenKind.RightSquareBracket)) {
            try {
                elements.push(parseArrayElement());

                while (this.matchAny(TokenKind.Comma, TokenKind.Newline, TokenKind.Comment)) {
                    if (this.checkPrevious(TokenKind.Comma)) {
                        commas[elements.length - 1] = this.previous();
                    }

                    while (this.match(TokenKind.Newline)) {

                    }

                    if (this.check(TokenKind.RightSquareBracket)) {
                        break;
                    }

                    elements.push(parseArrayElement());
                }
            } catch (error: any) {
                this.rethrowNonDiagnosticError(error);
            }

            closingSquare = this.tryConsume(
                DiagnosticMessages.unmatchedLeftToken(openingSquare.text, 'array literal'),
                TokenKind.RightSquareBracket
            );
        } else {
            closingSquare = this.previous();
        }

        //this.consume("Expected newline or ':' after array literal", TokenKind.Newline, TokenKind.Colon, TokenKind.Eof);
        return new ArrayLiteralExpression({ elements: elements, commas: commas, open: openingSquare, close: closingSquare });
    }

    private aaLiteral() {
        let openingBrace = this.previous();
        let members: Array<AAMemberExpression | AAIndexedMemberExpression | SpreadExpression> = [];

        let key = () => {
            let result = {
                colon: null as Token,
                keyToken: null as Token,
                key: null as Expression,
                leftBracket: null as Token,
                rightBracket: null as Token,
                range: null as Range
            };
            if (this.check(TokenKind.LeftSquareBracket)) {
                // Computed key: [expr]
                result.leftBracket = this.advance();
                result.key = this.expression();
                result.rightBracket = this.tryConsumeToken(TokenKind.RightSquareBracket);
            } else if (this.checkAny(TokenKind.Identifier, AllowedProperties)) {
                result.keyToken = this.identifier(AllowedProperties);
            } else if (this.check(TokenKind.StringLiteral)) {
                result.keyToken = this.advance();
            } else {
                this.diagnostics.push({
                    ...DiagnosticMessages.unexpectedAAKey(),
                    location: this.peek()
                });
                throw this.lastDiagnosticAsError();
            }

            result.colon = this.claimTriviaToken(this.consume(
                DiagnosticMessages.expectedColonBetweenAAKeyAndvalue(),
                TokenKind.Colon
            ));
            result.range = util.createBoundingRange(result.keyToken ?? result.leftBracket, result.colon);
            return result;
        };

        let parseAAMember = () => {
            if (this.check(TokenKind.DotDotDot)) {
                const spread = this.spreadExpression();
                members.push(spread);
                return spread;
            }
            let k = key();
            let expr = this.expression();
            let member = k.key
                ? new AAIndexedMemberExpression({ leftBracket: k.leftBracket, key: k.key, rightBracket: k.rightBracket, colon: k.colon, value: expr })
                : new AAMemberExpression({
                    key: k.keyToken,
                    colon: k.colon,
                    value: expr
                });
            members.push(member);
            return member;
        };

        while (this.match(TokenKind.Newline)) { }
        let closingBrace: Token;
        if (!this.match(TokenKind.RightCurlyBrace)) {
            let lastAAMember: AAMemberExpression | AAIndexedMemberExpression | SpreadExpression;
            try {
                lastAAMember = parseAAMember();

                while (this.matchAny(TokenKind.Comma, TokenKind.Newline, TokenKind.Colon, TokenKind.Comment)) {
                    // collect comma at end of expression
                    if (lastAAMember && this.checkPrevious(TokenKind.Comma)) {
                        (lastAAMember as DeepWriteable<AAMemberExpression>).tokens.comma = this.previous();
                    }

                    this.consumeStatementSeparators(true);

                    if (this.check(TokenKind.RightCurlyBrace)) {
                        break;
                    }
                    lastAAMember = parseAAMember();
                }
            } catch (error: any) {
                this.rethrowNonDiagnosticError(error);
            }

            closingBrace = this.tryConsume(
                DiagnosticMessages.unmatchedLeftToken(openingBrace.text, 'associative array literal'),
                TokenKind.RightCurlyBrace
            );
        } else {
            closingBrace = this.previous();
        }

        const aaExpr = new AALiteralExpression({ elements: members, open: openingBrace, close: closingBrace });
        return aaExpr;
    }

    /**
     * Pop token if we encounter specified token
     */
    private match(tokenKind: TokenKind) {
        if (this.check(tokenKind)) {
            this.current++; //advance
            return true;
        }
        return false;
    }

    /**
     * Some trivia tokens (i.e. `:`) are also meaningful tokens in certain places (like `{ key: value }`, `a ? b : c`, and `label:`).
     * The lexer adds these to the leading trivia of the next token, so when one is used as a real token, move it (and any trivia before it)
     * out of the next token's leading trivia so it is not included twice when rebuilding the source code from the AST.
     * @param token a token that was just consumed
     */
    private claimTriviaToken<T extends Token>(token: T): T {
        if (!token || !AllowedTriviaTokens.has(token.kind)) {
            return token;
        }
        //find the next token that could own this trivia token
        for (let i = this.tokens.indexOf(token, this.current - 1) + 1; i < this.tokens.length; i++) {
            const owner = this.tokens[i];
            if (!AllowedTriviaTokens.has(owner.kind)) {
                const index = owner.leadingTrivia?.indexOf(token) ?? -1;
                if (index >= 0) {
                    token.leadingTrivia = owner.leadingTrivia.slice(0, index);
                    owner.leadingTrivia = owner.leadingTrivia.slice(index + 1);
                    this.claimedTriviaTokens.add(token);
                }
                break;
            }
        }
        return token;
    }

    /**
     * Pop token if we encounter the specified token, and store it in `separators` at the index matching the item it follows
     * (i.e. the comma after the 2nd argument is stored at index 1)
     * @param tokenKind the kind of separator token to look for
     * @param separators the list of separators to store the token in
     */
    private matchSeparator(tokenKind: TokenKind, separators: Token[]) {
        if (this.check(tokenKind)) {
            //the separator belongs to the item that was just parsed. Items that fail to parse don't get a separator
            separators.push(this.advance());
            return true;
        }
        return false;
    }

    /**
     * Pop token if we encounter a token in the specified list
     * @param tokenKinds a list of tokenKinds where any tokenKind in this list will result in a match
     */
    private matchAny(...tokenKinds: TokenKindMatcher[]) {
        const nextKind = this.peek().kind;
        if (nextKind !== TokenKind.Eof && matchesTokenKind(nextKind, tokenKinds)) {
            this.current++; //advance
            return true;
        }
        return false;
    }

    /**
     * If the next series of tokens matches the given set of tokens, pop them all
     * @param tokenKinds a list of tokenKinds used to match the next set of tokens
     */
    private matchSequence(...tokenKinds: TokenKind[]) {
        const endIndex = this.current + tokenKinds.length;
        for (let i = 0; i < tokenKinds.length; i++) {
            if (tokenKinds[i] !== this.tokens[this.current + i]?.kind) {
                return false;
            }
        }
        this.current = endIndex;
        return true;
    }

    /**
     * Get next token matching a specified list, or fail with an error
     */
    private consume(diagnosticInfo: DiagnosticInfo, ...tokenKinds: TokenKindMatcher[]): Token {
        let token = this.tryConsume(diagnosticInfo, ...tokenKinds);
        if (token) {
            return token;
        } else {
            let error = new Error(diagnosticInfo.message);
            (error as any).isDiagnostic = true;
            throw error;
        }
    }

    /**
     * Consume next token IF it matches the specified kind. Otherwise, do nothing and return undefined
     */
    private consumeTokenIf(tokenKind: TokenKind) {
        if (this.match(tokenKind)) {
            return this.previous();
        }
    }

    private consumeToken(tokenKind: TokenKind) {
        return this.consume(
            DiagnosticMessages.expectedToken(tokenKind),
            tokenKind
        );
    }

    /**
     * Consume, or add a message if not found. But then continue and return undefined
     */
    private tryConsume(diagnostic: DiagnosticInfo, ...tokenKinds: TokenKindMatcher[]): Token | undefined {
        const nextKind = this.peek().kind;
        let foundTokenKind = matchesTokenKind(nextKind, tokenKinds);

        if (foundTokenKind) {
            return this.advance();
        }
        this.diagnostics.push({
            ...diagnostic,
            location: this.peek()
        });
    }

    private tryConsumeToken(tokenKind: TokenKind) {
        return this.tryConsume(
            DiagnosticMessages.expectedToken(tokenKind),
            tokenKind
        );
    }

    private consumeStatementSeparators(optional = false) {
        //a comment or EOF mark the end of the statement
        if (this.isAtEnd() || this.check(TokenKind.Comment)) {
            return true;
        }
        let consumed = false;
        //consume any newlines and colons
        while (this.matchAny(TokenKind.Newline, TokenKind.Colon)) {
            consumed = true;
        }
        if (!optional && !consumed) {
            this.diagnostics.push({
                ...DiagnosticMessages.expectedNewlineOrColon(),
                location: this.peek()
            });
        }
        return consumed;
    }

    private advance(): Token {
        if (!this.isAtEnd()) {
            this.current++;
        }
        return this.previous();
    }

    private checkEndOfStatement(): boolean {
        const nextKind = this.peek().kind;
        return [TokenKind.Colon, TokenKind.Newline, TokenKind.Comment, TokenKind.Eof].includes(nextKind);
    }

    private checkPrevious(tokenKind: TokenKind): boolean {
        return this.previous()?.kind === tokenKind;
    }

    private checkAnyPrevious(...tokenKinds: TokenKindMatcher[]): boolean {
        return matchesTokenKind(this.previous()?.kind, tokenKinds);
    }

    /**
     * Check that the next token kind is the expected kind
     * @param tokenKind the expected next kind
     * @returns true if the next tokenKind is the expected value
     */
    private check(tokenKind: TokenKind): boolean {
        const nextKind = this.peek().kind;
        if (nextKind === TokenKind.Eof) {
            return false;
        }
        return nextKind === tokenKind;
    }

    private checkAny(...tokenKinds: TokenKindMatcher[]): boolean {
        const nextKind = this.peek().kind;
        if (nextKind === TokenKind.Eof) {
            return false;
        }
        return matchesTokenKind(nextKind, tokenKinds);
    }

    private checkNext(tokenKind: TokenKind): boolean {
        if (this.isAtEnd()) {
            return false;
        }
        return this.peekNext().kind === tokenKind;
    }

    private checkAnyNext(...tokenKinds: TokenKindMatcher[]): boolean {
        if (this.isAtEnd()) {
            return false;
        }
        const nextKind = this.peekNext().kind;
        return matchesTokenKind(nextKind, tokenKinds);
    }

    private isAtEnd(): boolean {
        const peekToken = this.peek();
        return !peekToken || peekToken.kind === TokenKind.Eof;
    }

    private peekNext(): Token {
        if (this.isAtEnd()) {
            return this.peek();
        }
        return this.tokens[this.current + 1];
    }

    private peek(): Token {
        return this.tokens[this.current];
    }

    private previous(): Token {
        return this.tokens[this.current - 1];
    }

    /**
     * Sometimes we catch an error that is a diagnostic.
     * If that's the case, we want to continue parsing.
     * Otherwise, re-throw the error
     *
     * @param error error caught in a try/catch
     */
    private rethrowNonDiagnosticError(error) {
        if (!error.isDiagnostic) {
            throw error;
        }
    }

    /**
     * Get the token that is {offset} indexes away from {this.current}
     * @param offset the number of index steps away from current index to fetch
     * @param tokenKinds the desired token must match one of these
     * @example
     * getToken(-1); //returns the previous token.
     * getToken(0);  //returns current token.
     * getToken(1);  //returns next token
     */
    private getMatchingTokenAtOffset(offset: number, ...tokenKinds: TokenKind[]): Token {
        const token = this.tokens[this.current + offset];
        if (tokenKinds.includes(token.kind)) {
            return token;
        }
    }

    private synchronize() {
        this.advance(); // skip the erroneous token

        while (!this.isAtEnd()) {
            if (this.ensureNewLineOrColon(true)) {
                // end of statement reached
                return;
            }

            switch (this.peek().kind) { //eslint-disable-line @typescript-eslint/switch-exhaustiveness-check
                case TokenKind.Namespace:
                case TokenKind.Class:
                case TokenKind.Function:
                case TokenKind.Sub:
                case TokenKind.If:
                case TokenKind.For:
                case TokenKind.ForEach:
                case TokenKind.While:
                case TokenKind.Print:
                case TokenKind.Return:
                    // start parsing again from the next block starter or obvious
                    // expression start
                    return;
            }

            this.advance();
        }
    }


    public dispose() {
    }
}

export enum ParseMode {
    BrightScript = 'BrightScript',
    BrighterScript = 'BrighterScript'
}

export interface ParseOptions {
    /**
     * The parse mode. When in 'BrightScript' mode, no BrighterScript syntax is allowed, and will emit diagnostics.
     */
    mode?: ParseMode;
    /**
     * A logger that should be used for logging. If omitted, a default logger is used
     */
    logger?: Logger;
    /**
     * Path to the file where this source code originated
     */
    srcPath?: string;
    /**
     * Should locations be tracked. If false, the `range` property will be omitted
     * @default true
     */
    trackLocations?: boolean;
    /**
     * A map of BrightScript constants. If a constant is present in this map, it will be treated as a compile-time constant.
     */
    bsConsts?: Map<string, boolean>;

    /**
     * The minimum Roku firmware version required to run this project.
     * When set to '15.3' or higher, line continuation (multi-line expressions in `.brs` files)
     * is enabled even in BrightScript mode because Roku OS 15.3 added native support for it.
     * Should be a semver-compatible string (e.g. '15.3.0').
     */
    minFirmwareVersion?: string;
    /**
     * When true, the parser will only parse types, and will not attempt to parse expressions or statements.
     * This is used when parsing the type of field in XML.
     * In this case, there will be one TypeExpression in the Ast.statements array
     */
    typeOnly?: boolean;
}


class CancelStatementError extends Error {
    constructor() {
        super('CancelStatement');
    }
}
