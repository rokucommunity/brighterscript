import type { Token } from './Token';

export enum TokenKind {
    // parens (and friends)
    LeftParen = 'LeftParen', // (
    RightParen = 'RightParen', // )
    LeftSquareBracket = 'LeftSquareBracket', // [
    RightSquareBracket = 'RightSquareBracket', // ]
    LeftCurlyBrace = 'LeftCurlyBrace', // {
    RightCurlyBrace = 'RightCurlyBrace', // }

    // operators
    Caret = 'Caret', // ^
    Minus = 'Minus', // -
    Plus = 'Plus', // +
    Star = 'Star', // *
    Forwardslash = 'Forwardslash', // /
    Mod = 'Mod', // mod
    Backslash = 'Backslash', // \

    // postfix operators
    PlusPlus = 'PlusPlus', // ++
    MinusMinus = 'MinusMinus', // --

    // bitshift
    LeftShift = 'LeftShift', // <<
    RightShift = 'RightShift', // >>

    // assignment operators
    MinusEqual = 'MinusEqual', // -=
    PlusEqual = 'PlusEqual', // +=
    StarEqual = 'StarEqual', // *=
    ForwardslashEqual = 'ForwardslashEqual', // /=
    BackslashEqual = 'BackslashEqual', // \=
    LeftShiftEqual = 'LeftShiftEqual', // <<=
    RightShiftEqual = 'RightShiftEqual', // >>=

    // comparators
    Less = 'Less', // <
    LessEqual = 'LessEqual', // <=
    Greater = 'Greater', // >
    GreaterEqual = 'GreaterEqual', // >=
    Equal = 'Equal', // =
    LessGreater = 'LessGreater', // BrightScript uses `<>` for "not equal"

    // literals
    Identifier = 'Identifier',
    StringLiteral = 'StringLiteral',
    TemplateStringQuasi = 'TemplateStringQuasi',
    TemplateStringExpressionBegin = 'TemplateStringExpressionBegin',
    TemplateStringExpressionEnd = 'TemplateStringExpressionEnd',
    IntegerLiteral = 'IntegerLiteral',
    FloatLiteral = 'FloatLiteral',
    DoubleLiteral = 'DoubleLiteral',
    LongIntegerLiteral = 'LongIntegerLiteral',
    EscapedCharCodeLiteral = 'EscapedCharCodeLiteral', //this is used to capture things like `\n`, `\r\n` in template strings
    RegexLiteral = 'RegexLiteral',

    //types
    Void = 'Void',
    Boolean = 'Boolean',
    Integer = 'Integer',
    LongInteger = 'LongInteger',
    Float = 'Float',
    Double = 'Double',
    String = 'String',
    Object = 'Object',
    Interface = 'Interface',
    Invalid = 'Invalid',
    Dynamic = 'Dynamic',

    // other symbols
    Dot = 'Dot', // .
    DotDotDot = 'DotDotDot', // ...
    Comma = 'Comma', // ,
    Colon = 'Colon', // :
    Semicolon = 'Semicolon', // ;
    At = 'At', // @
    Callfunc = 'Callfunc', // @.
    Question = 'Question', // ?
    QuestionQuestion = 'QuestionQuestion', // ??
    BackTick = 'BackTick', // `
    QuestionDot = 'QuestionDot', // ?.
    QuestionLeftSquare = 'QuestionLeftSquare', // ?[
    QuestionLeftParen = 'QuestionLeftParen', // ?(
    QuestionAt = 'QuestionAt', // ?@
    QuestionCallfunc = 'QuestionCallfunc', // ?@.

    // conditional compilation
    HashIf = 'HashIf', // #if
    HashElseIf = 'HashElseIf', // #elseif
    HashElse = 'HashElse', // #else
    HashEndIf = 'HashEndIf', // #endif
    HashConst = 'HashConst', // #const
    HashError = 'HashError', // #error
    HashErrorMessage = 'HashErrorMessage',

    // keywords
    // canonical source: https://sdkdocs.roku.com/display/sdkdoc/Reserved+Words
    And = 'And',
    Box = 'Box',
    CreateObject = 'CreateObject',
    Dim = 'Dim',
    Each = 'Each',
    Else = 'Else',
    Then = 'Then',
    End = 'End',
    EndFunction = 'EndFunction',
    EndFor = 'EndFor',
    EndIf = 'EndIf',
    EndSub = 'EndSub',
    EndWhile = 'EndWhile',
    Eval = 'Eval',
    Exit = 'Exit',
    ExitWhile = 'ExitWhile',
    False = 'False',
    For = 'For',
    ForEach = 'ForEach',
    Function = 'Function',
    GetGlobalAA = 'GetGlobalAA',
    GetLastRunCompileError = 'GetLastRunCompileError',
    GetLastRunRunTimeError = 'GetLastRunRunTimeError',
    Goto = 'Goto',
    If = 'If',
    In = 'In',
    Let = 'Let',
    Next = 'Next',
    Not = 'Not',
    ObjFun = 'ObjFun',
    Or = 'Or',
    Pos = 'Pos',
    Print = 'Print',
    Rem = 'Rem',
    Return = 'Return',
    Step = 'Step',
    Stop = 'Stop',
    Sub = 'Sub',
    Tab = 'Tab',
    To = 'To',
    True = 'True',
    Type = 'Type',
    While = 'While',
    Try = 'Try',
    Catch = 'Catch',
    EndTry = 'EndTry',
    Throw = 'Throw',

    //misc
    Library = 'Library',
    Dollar = '$',

    //brighterscript keywords
    Class = 'Class',
    EndClass = 'EndClass',
    Namespace = 'Namespace',
    EndNamespace = 'EndNamespace',
    Enum = 'Enum',
    EndEnum = 'EndEnum',
    Public = 'Public',
    Protected = 'Protected',
    Private = 'Private',
    Optional = 'Optional',
    As = 'As',
    New = 'New',
    Override = 'Override',
    Import = 'Import',
    EndInterface = 'EndInterface',
    Const = 'Const',
    Continue = 'Continue',
    Typecast = 'Typecast',
    Alias = 'Alias',
    Select = 'Select',
    Case = 'Case',
    EndSelect = 'EndSelect',

    //brighterscript source literals
    LineNumLiteral = 'LineNumLiteral',
    SourceFilePathLiteral = 'SourceFilePathLiteral',
    SourceLineNumLiteral = 'SourceLineNumLiteral',
    FunctionNameLiteral = 'FunctionNameLiteral',
    SourceFunctionNameLiteral = 'SourceFunctionNameLiteral',
    SourceNamespaceNameLiteral = 'SourceNamespaceNameLiteral',
    SourceNamespaceRootNameLiteral = 'SourceNamespaceRootNameLiteral',
    SourceLocationLiteral = 'SourceLocationLiteral',
    PkgPathLiteral = 'PkgPathLiteral',
    PkgLocationLiteral = 'PkgLocationLiteral',

    //comments
    Comment = 'Comment',

    // structural
    Whitespace = 'Whitespace',
    Newline = 'Newline',
    /**
     * A character the lexer does not recognize. These are only ever included in leading trivia (never in the token list),
     * so the parser ignores them, but they are kept so the source code can be rebuilt from the AST
     */
    UnexpectedCharacter = 'UnexpectedCharacter',
    Eof = 'Eof'
}

/**
 * The set of all reserved words in the reference BrightScript runtime. These can't be used for any
 * other purpose within a BrightScript file.
 * @see https://sdkdocs.roku.com/display/sdkdoc/Reserved+Words
 */
export const ReservedWords = new Set([
    'and',
    'box',
    'createobject',
    'dim',
    'each',
    'else',
    'endsub',
    'endwhile',
    'eval',
    'exit',
    'exitwhile',
    'false',
    'for',
    'function',
    'getglobalaa',
    'getlastruncompileerror',
    'getlastrunruntimeerror',
    'goto',
    'if',
    'invalid',
    'let',
    'next',
    'not',
    'objfun',
    'or',
    'pos',
    'print',
    'rem',
    'return',
    'run',
    'step',
    'stop',
    'sub',
    'tab',
    'then',
    'throw',
    'to',
    'true',
    'type',
    'while'
]);

/**
 * The set of keywords in the reference BrightScript runtime. Any of these that *are not* reserved
 * words can be used within a BrightScript file for other purposes, e.g. `tab`.
 *
 * Unfortunately there's no canonical source for this!
 */
export const Keywords: Record<string, TokenKind> = {
    as: TokenKind.As,
    and: TokenKind.And,
    continue: TokenKind.Continue,
    dim: TokenKind.Dim,
    end: TokenKind.End,
    then: TokenKind.Then,
    else: TokenKind.Else,
    void: TokenKind.Void,
    boolean: TokenKind.Boolean,
    integer: TokenKind.Integer,
    longinteger: TokenKind.LongInteger,
    float: TokenKind.Float,
    double: TokenKind.Double,
    string: TokenKind.String,
    object: TokenKind.Object,
    interface: TokenKind.Interface,
    dynamic: TokenKind.Dynamic,
    endfor: TokenKind.EndFor,
    'end for': TokenKind.EndFor,
    endfunction: TokenKind.EndFunction,
    'end function': TokenKind.EndFunction,
    endif: TokenKind.EndIf,
    'end if': TokenKind.EndIf,
    endsub: TokenKind.EndSub,
    'end sub': TokenKind.EndSub,
    endwhile: TokenKind.EndWhile,
    'end while': TokenKind.EndWhile,
    exit: TokenKind.Exit,
    exitwhile: TokenKind.ExitWhile,
    false: TokenKind.False,
    for: TokenKind.For,
    'for each': TokenKind.ForEach, // note: 'foreach' (no space) is *not* a keyword
    function: TokenKind.Function,
    goto: TokenKind.Goto,
    if: TokenKind.If,
    invalid: TokenKind.Invalid,
    let: TokenKind.Let,
    mod: TokenKind.Mod,
    next: TokenKind.Next,
    not: TokenKind.Not,
    or: TokenKind.Or,
    print: TokenKind.Print,
    rem: TokenKind.Rem,
    return: TokenKind.Return,
    step: TokenKind.Step,
    stop: TokenKind.Stop,
    sub: TokenKind.Sub,
    to: TokenKind.To,
    true: TokenKind.True,
    while: TokenKind.While,
    library: TokenKind.Library,
    class: TokenKind.Class,
    endclass: TokenKind.EndClass,
    'end class': TokenKind.EndClass,
    enum: TokenKind.Enum,
    endenum: TokenKind.EndEnum,
    'end enum': TokenKind.EndEnum,
    public: TokenKind.Public,
    protected: TokenKind.Protected,
    private: TokenKind.Private,
    new: TokenKind.New,
    override: TokenKind.Override,
    optional: TokenKind.Optional,
    namespace: TokenKind.Namespace,
    endnamespace: TokenKind.EndNamespace,
    'end namespace': TokenKind.EndNamespace,
    import: TokenKind.Import,
    'line_num': TokenKind.LineNumLiteral,
    'source_file_path': TokenKind.SourceFilePathLiteral,
    'source_line_num': TokenKind.SourceLineNumLiteral,
    'function_name': TokenKind.FunctionNameLiteral,
    'source_function_name': TokenKind.SourceFunctionNameLiteral,
    'source_namespace_name': TokenKind.SourceNamespaceNameLiteral,
    'source_namespace_root_name': TokenKind.SourceNamespaceRootNameLiteral,
    'source_location': TokenKind.SourceLocationLiteral,
    'pkg_path': TokenKind.PkgPathLiteral,
    'pkg_location': TokenKind.PkgLocationLiteral,
    try: TokenKind.Try,
    catch: TokenKind.Catch,
    endtry: TokenKind.EndTry,
    'end try': TokenKind.EndTry,
    throw: TokenKind.Throw,
    'end interface': TokenKind.EndInterface,
    endinterface: TokenKind.EndInterface,
    const: TokenKind.Const,
    typecast: TokenKind.Typecast,
    alias: TokenKind.Alias,
    type: TokenKind.Type,
    select: TokenKind.Select,
    case: TokenKind.Case,
    endselect: TokenKind.EndSelect,
    'end select': TokenKind.EndSelect
};
//hide the constructor prototype method because it causes issues
Keywords.constructor = undefined;

/**
 * The TokenKinds that represent a reserved word. To check whether a token is a reserved word, use `ReservedTokenKinds.has(token.kind)`
 * (tokens don't store it, which saves a field on every token). Checking the kind is also cheaper than lowercasing the token's text and
 * looking it up in `ReservedWords`
 */
export const ReservedTokenKinds: ReadonlySet<TokenKind> = new Set<TokenKind>(
    Object.entries(Keywords)
        .filter(([text]) => ReservedWords.has(text))
        .map(([, kind]) => kind)
);

/** Set of all keywords that end blocks. */
export type BlockTerminator =
    | TokenKind.Else
    | TokenKind.EndFor
    | TokenKind.Next
    | TokenKind.EndIf
    | TokenKind.EndWhile
    | TokenKind.EndSub
    | TokenKind.EndFunction
    | TokenKind.EndNamespace
    | TokenKind.EndInterface
    | TokenKind.Catch
    | TokenKind.EndTry
    | TokenKind.EndSelect;

/** Set of keywords that end non-conditional compilation blocks. */
export const BlockTerminators: ReadonlySet<TokenKind> = new Set<TokenKind>([
    TokenKind.Else,
    TokenKind.EndFor,
    TokenKind.Next,
    TokenKind.EndIf,
    TokenKind.EndWhile,
    TokenKind.EndSub,
    TokenKind.EndFunction,
    TokenKind.EndNamespace,
    TokenKind.EndInterface,
    TokenKind.Catch,
    TokenKind.EndTry,
    TokenKind.EndSelect
]);

/** The set of operators valid for use in assignment statements. */
export const AssignmentOperators: ReadonlySet<TokenKind> = new Set<TokenKind>([
    TokenKind.Equal,
    TokenKind.MinusEqual,
    TokenKind.PlusEqual,
    TokenKind.StarEqual,
    TokenKind.ForwardslashEqual,
    TokenKind.BackslashEqual,
    TokenKind.LeftShiftEqual,
    TokenKind.RightShiftEqual
]);

export const CompoundAssignmentOperators: ReadonlySet<TokenKind> = new Set<TokenKind>([
    TokenKind.MinusEqual,
    TokenKind.PlusEqual,
    TokenKind.StarEqual,
    TokenKind.ForwardslashEqual,
    TokenKind.BackslashEqual,
    TokenKind.LeftShiftEqual,
    TokenKind.RightShiftEqual
]);

/** List of TokenKinds that are permitted as property names. */
export const AllowedProperties: ReadonlySet<TokenKind> = new Set<TokenKind>([
    TokenKind.As,
    TokenKind.And,
    TokenKind.Box,
    TokenKind.CreateObject,
    TokenKind.Dim,
    TokenKind.Then,
    TokenKind.Else,
    TokenKind.End,
    TokenKind.EndFunction,
    TokenKind.EndFor,
    TokenKind.EndIf,
    TokenKind.EndSub,
    TokenKind.EndWhile,
    TokenKind.Eval,
    TokenKind.Exit,
    TokenKind.ExitWhile,
    TokenKind.False,
    TokenKind.For,
    TokenKind.ForEach,
    TokenKind.Function,
    TokenKind.GetGlobalAA,
    TokenKind.GetLastRunCompileError,
    TokenKind.GetLastRunRunTimeError,
    TokenKind.Goto,
    TokenKind.If,
    TokenKind.In,
    TokenKind.Invalid,
    TokenKind.Let,
    TokenKind.Mod,
    TokenKind.Next,
    TokenKind.Not,
    TokenKind.ObjFun,
    TokenKind.Or,
    TokenKind.Pos,
    TokenKind.Print,
    TokenKind.Rem,
    TokenKind.Return,
    TokenKind.Step,
    TokenKind.Stop,
    TokenKind.Sub,
    TokenKind.Tab,
    TokenKind.To,
    TokenKind.True,
    TokenKind.Type,
    TokenKind.While,
    TokenKind.Library,
    TokenKind.Void,
    TokenKind.Boolean,
    TokenKind.Integer,
    TokenKind.LongInteger,
    TokenKind.Float,
    TokenKind.Double,
    TokenKind.String,
    TokenKind.Object,
    TokenKind.Interface,
    TokenKind.Dynamic,
    TokenKind.Void,
    TokenKind.As,
    TokenKind.Public,
    TokenKind.Protected,
    TokenKind.Private,
    TokenKind.Class,
    TokenKind.New,
    TokenKind.Override,
    TokenKind.Optional,
    TokenKind.Namespace,
    TokenKind.EndNamespace,
    TokenKind.Import,
    TokenKind.LineNumLiteral,
    TokenKind.SourceFilePathLiteral,
    TokenKind.SourceLineNumLiteral,
    TokenKind.FunctionNameLiteral,
    TokenKind.SourceFunctionNameLiteral,
    TokenKind.SourceNamespaceNameLiteral,
    TokenKind.SourceNamespaceRootNameLiteral,
    TokenKind.SourceLocationLiteral,
    TokenKind.PkgPathLiteral,
    TokenKind.PkgLocationLiteral,
    TokenKind.Try,
    TokenKind.Catch,
    TokenKind.EndTry,
    TokenKind.Throw,
    TokenKind.EndInterface,
    TokenKind.Const,
    TokenKind.Continue,
    TokenKind.Typecast,
    TokenKind.Alias,
    TokenKind.Type,
    TokenKind.Select,
    TokenKind.Case,
    TokenKind.EndSelect
]);

/** List of TokenKind that are allowed as local var identifiers. */
export const AllowedLocalIdentifiers: ReadonlySet<TokenKind> = new Set<TokenKind>([
    TokenKind.EndFor,
    TokenKind.ForEach,
    TokenKind.Void,
    TokenKind.Boolean,
    TokenKind.Integer,
    TokenKind.LongInteger,
    TokenKind.Float,
    TokenKind.Double,
    TokenKind.String,
    TokenKind.Object,
    TokenKind.Interface,
    TokenKind.Dynamic,
    TokenKind.Void,
    TokenKind.As,
    TokenKind.Library,
    TokenKind.Public,
    TokenKind.Protected,
    TokenKind.Private,
    TokenKind.Class,
    TokenKind.New,
    TokenKind.Override,
    TokenKind.Optional,
    TokenKind.Namespace,
    TokenKind.EndNamespace,
    TokenKind.Import,
    TokenKind.Try,
    TokenKind.Catch,
    TokenKind.EndTry,
    TokenKind.Const,
    TokenKind.Continue,
    TokenKind.In,
    TokenKind.Typecast,
    TokenKind.Alias,
    TokenKind.Type,
    TokenKind.Select,
    TokenKind.Case,
    TokenKind.EndSelect
]);

export const BrighterScriptSourceLiterals: ReadonlySet<TokenKind> = new Set<TokenKind>([
    TokenKind.SourceFilePathLiteral,
    TokenKind.SourceLineNumLiteral,
    TokenKind.FunctionNameLiteral,
    TokenKind.SourceFunctionNameLiteral,
    TokenKind.SourceNamespaceNameLiteral,
    TokenKind.SourceNamespaceRootNameLiteral,
    TokenKind.SourceLocationLiteral,
    TokenKind.PkgPathLiteral,
    TokenKind.PkgLocationLiteral
]);

/**
 * List of string versions of TokenKind and various globals that are NOT allowed as local var identifiers.
 * Used to throw more helpful "you can't use a reserved word as an identifier" errors.
 */
export const DisallowedLocalIdentifiers: ReadonlySet<TokenKind> = new Set<TokenKind>([
    TokenKind.And,
    TokenKind.Box,
    TokenKind.CreateObject,
    TokenKind.Dim,
    TokenKind.Each,
    TokenKind.Else,
    TokenKind.End,
    TokenKind.EndFunction,
    TokenKind.EndIf,
    TokenKind.EndSub,
    TokenKind.EndWhile,
    TokenKind.Eval,
    TokenKind.Exit,
    TokenKind.ExitWhile,
    TokenKind.False,
    TokenKind.For,
    TokenKind.Function,
    TokenKind.GetGlobalAA,
    TokenKind.GetLastRunCompileError,
    TokenKind.GetLastRunRunTimeError,
    TokenKind.Goto,
    TokenKind.If,
    TokenKind.Invalid,
    TokenKind.Let,
    TokenKind.Next,
    TokenKind.Not,
    TokenKind.ObjFun,
    TokenKind.Or,
    TokenKind.Pos,
    TokenKind.Print,
    //technically you aren't allowed to make a local var for Rem, but it's a comment so that'll never actually cause a compile error
    TokenKind.Rem,
    TokenKind.Return,
    TokenKind.Step,
    TokenKind.Sub,
    TokenKind.Tab,
    TokenKind.Then,
    TokenKind.To,
    TokenKind.True,
    TokenKind.Type,
    TokenKind.While,
    TokenKind.LineNumLiteral,
    TokenKind.SourceFilePathLiteral,
    TokenKind.SourceLineNumLiteral,
    TokenKind.FunctionNameLiteral,
    TokenKind.SourceFunctionNameLiteral,
    TokenKind.SourceNamespaceNameLiteral,
    TokenKind.SourceNamespaceRootNameLiteral,
    TokenKind.SourceLocationLiteral,
    TokenKind.PkgPathLiteral,
    TokenKind.PkgLocationLiteral,
    TokenKind.Throw
]);

export const DisallowedLocalIdentifiersText = new Set([
    'run',
    ...[...DisallowedLocalIdentifiers].map(x => x.toLowerCase())
]);

/**
 * Reserved BrightScript builtins that cannot be referenced — they compile only when invoked as a function call.
 * Any non-call reference (e.g. `x = type`, `print foo(ObjFun)`) is a device compile error
 * (most produce `Syntax Error. Builtin function call expected`, hex code &h9d;
 * `createobject` and `tab` produce a generic `Syntax Error` &h02 with the same outcome).
 * Names are lowercased for case-insensitive matching.
 */
export const UnreferencableBuiltins = new Set([
    'box',
    'createobject',
    'eval',
    'getglobalaa',
    'getlastruncompileerror',
    'getlastrunruntimeerror',
    'objfun',
    'pos',
    'run',
    'tab',
    'type'
]);

/**
 * List of string versions of TokenKind and various globals that are NOT allowed as scope function names.
 * Used to throw more helpful "you can't use a reserved word as a function name" errors.
 */
export const DisallowedFunctionIdentifiers: ReadonlySet<TokenKind> = new Set<TokenKind>([
    TokenKind.And,
    TokenKind.CreateObject,
    TokenKind.Dim,
    TokenKind.Each,
    TokenKind.Else,
    TokenKind.End,
    TokenKind.EndFunction,
    TokenKind.EndIf,
    TokenKind.EndSub,
    TokenKind.EndWhile,
    TokenKind.Exit,
    TokenKind.ExitWhile,
    TokenKind.False,
    TokenKind.For,
    TokenKind.Function,
    TokenKind.Goto,
    TokenKind.If,
    TokenKind.Invalid,
    TokenKind.Let,
    TokenKind.Next,
    TokenKind.Not,
    TokenKind.ObjFun,
    TokenKind.Or,
    TokenKind.Print,
    TokenKind.Rem,
    TokenKind.Return,
    TokenKind.Step,
    TokenKind.Sub,
    TokenKind.Tab,
    TokenKind.Then,
    TokenKind.To,
    TokenKind.True,
    TokenKind.Type,
    TokenKind.While,
    TokenKind.Throw
]);

export const DisallowedFunctionIdentifiersText = new Set([
    'run',
    ...[...DisallowedFunctionIdentifiers].map(x => x.toLowerCase())
]);

/**
 * Top-level function names reserved by the Roku OS to identify system services implemented in BrightScript.
 * Declaring one without the required manifest entries and credentials makes the device abort compilation and
 * exit the channel with EXIT_APP_ERROR and no other explanation. Names are lowercased for case-insensitive matching.
 */
export const ReservedSystemFunctionNames = new Set([
    'runservice'
]);


/** List of TokenKind that are used as declared types on parameters/functions in Brightscript*/
export const DeclarableTypes: ReadonlySet<TokenKind> = new Set<TokenKind>([
    TokenKind.Boolean,
    TokenKind.Integer,
    TokenKind.LongInteger,
    TokenKind.Float,
    TokenKind.Double,
    TokenKind.String,
    TokenKind.Object,
    TokenKind.Dynamic,
    TokenKind.Void,
    TokenKind.Function
]);

/** List of TokenKind that will not break parsing a TypeExpression in Brighterscript*/
export const AllowedTypeIdentifiers: ReadonlySet<TokenKind> = new Set<TokenKind>([
    ...[...AllowedProperties].filter(tokenKind => tokenKind !== TokenKind.Invalid)
]);


/**
 * The tokens that might preceed a regex literal
 */
export const PreceedingRegexTypes = new Set([
    TokenKind.Print,
    TokenKind.Question,
    TokenKind.QuestionQuestion,
    TokenKind.LeftSquareBracket,
    TokenKind.LeftParen,
    TokenKind.LeftCurlyBrace,
    TokenKind.Caret,
    TokenKind.Minus,
    TokenKind.Plus,
    TokenKind.Star,
    TokenKind.Forwardslash,
    TokenKind.Mod,
    TokenKind.Backslash,
    TokenKind.LeftShift,
    TokenKind.RightShift,
    TokenKind.MinusEqual,
    TokenKind.PlusEqual,
    TokenKind.StarEqual,
    TokenKind.ForwardslashEqual,
    TokenKind.BackslashEqual,
    TokenKind.LeftShiftEqual,
    TokenKind.RightShiftEqual,
    TokenKind.Less,
    TokenKind.LessEqual,
    TokenKind.Greater,
    TokenKind.GreaterEqual,
    TokenKind.Equal,
    TokenKind.LessGreater,
    TokenKind.And,
    TokenKind.Or,
    TokenKind.If,
    TokenKind.Not,
    TokenKind.To,
    TokenKind.Newline,
    TokenKind.Throw,
    TokenKind.Return,
    TokenKind.Colon,
    TokenKind.Semicolon,
    TokenKind.Comma,
    TokenKind.DotDotDot,
    //a regex may open a template string expression (i.e. `${/hello/g}`)
    TokenKind.TemplateStringExpressionBegin
]);

/**
 * The tokens that may be in leading trivia
 */
export const AllowedTriviaTokens: ReadonlySet<TokenKind> = new Set<TokenKind>([
    TokenKind.Newline,
    TokenKind.Whitespace,
    TokenKind.Comment,
    TokenKind.Colon,
    TokenKind.UnexpectedCharacter
]);


/**
 * Tokens that can be used between expressions in a print statement
 */
export type PrintSeparatorToken = Token & {
    kind: TokenKind.Comma | TokenKind.Semicolon;
};

/**
 * The tokens that may be in a binary expression
 */
export const BinaryExpressionOperatorTokens: ReadonlySet<TokenKind> = new Set<TokenKind>([
    TokenKind.Equal,
    TokenKind.LessGreater,
    TokenKind.Greater,
    TokenKind.GreaterEqual,
    TokenKind.Less,
    TokenKind.LessEqual,
    TokenKind.And,
    TokenKind.Or,
    TokenKind.Plus,
    TokenKind.Minus,
    TokenKind.Star,
    TokenKind.RightShift,
    TokenKind.LeftShift,
    TokenKind.Forwardslash,
    TokenKind.Mod,
    TokenKind.Backslash,
    TokenKind.Caret
]);

/**
 * Token kinds whose source text is invariant (always the same character sequence).
 * For these kinds the lexer can use the canonical string here instead of allocating
 * a fresh substring/slice per token, which dramatically reduces per-token wrapper
 * allocations across an entire build. Excludes any kind whose text could legitimately
 * vary by case (keywords like `Function`/`function`) or content (identifiers, literals,
 * comments, whitespace, multi-form sequences like Newline).
 */
export const FixedTokenText: Partial<Record<TokenKind, string>> = {
    [TokenKind.LeftParen]: '(',
    [TokenKind.RightParen]: ')',
    [TokenKind.LeftSquareBracket]: '[',
    [TokenKind.RightSquareBracket]: ']',
    [TokenKind.LeftCurlyBrace]: '{',
    [TokenKind.RightCurlyBrace]: '}',
    [TokenKind.Caret]: '^',
    [TokenKind.Minus]: '-',
    [TokenKind.Plus]: '+',
    [TokenKind.Star]: '*',
    [TokenKind.Forwardslash]: '/',
    [TokenKind.Backslash]: '\\',
    [TokenKind.PlusPlus]: '++',
    [TokenKind.MinusMinus]: '--',
    [TokenKind.LeftShift]: '<<',
    [TokenKind.RightShift]: '>>',
    [TokenKind.MinusEqual]: '-=',
    [TokenKind.PlusEqual]: '+=',
    [TokenKind.StarEqual]: '*=',
    [TokenKind.ForwardslashEqual]: '/=',
    [TokenKind.BackslashEqual]: '\\=',
    [TokenKind.LeftShiftEqual]: '<<=',
    [TokenKind.RightShiftEqual]: '>>=',
    [TokenKind.Less]: '<',
    [TokenKind.LessEqual]: '<=',
    [TokenKind.Greater]: '>',
    [TokenKind.GreaterEqual]: '>=',
    [TokenKind.Equal]: '=',
    [TokenKind.LessGreater]: '<>',
    [TokenKind.Dot]: '.',
    [TokenKind.DotDotDot]: '...',
    [TokenKind.Comma]: ',',
    [TokenKind.Colon]: ':',
    [TokenKind.Semicolon]: ';',
    [TokenKind.At]: '@',
    [TokenKind.Callfunc]: '@.',
    [TokenKind.Question]: '?',
    [TokenKind.QuestionQuestion]: '??',
    [TokenKind.BackTick]: '`',
    [TokenKind.QuestionDot]: '?.',
    [TokenKind.QuestionLeftSquare]: '?[',
    [TokenKind.QuestionLeftParen]: '?(',
    [TokenKind.QuestionAt]: '?@',
    [TokenKind.QuestionCallfunc]: '?@.',
    [TokenKind.Dollar]: '$',
    [TokenKind.Eof]: ''
};

/**
 * Lazy intern table for `Newline` and `Whitespace` token text. Real source uses
 * a small number of unique values for each (3 valid newline forms, ~50 typical
 * indent patterns), so canonicalizing on first sight collapses per-token sliced
 * string wrappers without the per-call overhead that a full token-text interner
 * would incur on the unbounded `Identifier` and literal token kinds.
 *
 * Measured across 1078 real files this settles at ~32 entries / ~2.3 KB. But the
 * table is module-scope and lives for the whole process, which matters for the
 * language server: a single generated or minified file whose every line has a
 * distinct indent width can add thousands of entries (a synthetic 5000-line file
 * with unique indents grows it to ~8.9 MB), and nothing would ever release them.
 * `LEXER_TEXT_CACHE_MAX_ENTRIES` caps that worst case. Interning is a pure
 * optimization, so once the cap is hit the lexer simply stops interning new text
 * and keeps using the sliced string; behavior is identical either way.
 */
export const LEXER_TEXT_CACHE_MAX_ENTRIES = 512;
export const LexerTextCache = new Map<string, string>();
