export * from './ProgramBuilder';
export * from './Program';
export * from './Scope';
export * from './files/BrsFile';
export * from './files/XmlFile';
export * from './util';
export * from './Watcher';
export * from './interfaces';
export * from './LanguageServer';
export * from './XmlScope';
export * from './lexer/TokenKind';
export * from './lexer/Token';
export * from './lexer/Lexer';
export * from './parser/Parser';
export * from './parser/AstNode';
export type {
    ExpressionVisitor,
    BinaryExpression, CallExpression, FunctionExpression, FunctionParameterExpression,
    DottedGetExpression, XmlAttributeGetExpression, IndexedGetExpression, GroupingExpression,
    LiteralExpression, PrintSeparatorExpression, EscapedCharCodeLiteralExpression,
    ArrayLiteralExpression, AAMemberExpression, AAIndexedMemberExpression, AALiteralExpression,
    UnaryExpression, VariableExpression, SourceLiteralExpression, NewExpression,
    CallfuncExpression, TemplateStringQuasiExpression, TemplateStringExpression,
    TaggedTemplateStringExpression, AnnotationExpression, TernaryExpression,
    NullCoalescingExpression, RegexLiteralExpression, TypeExpression, TypecastExpression,
    TypedArrayExpression, InlineInterfaceExpression, InlineInterfaceMemberExpression,
    TypedFunctionTypeExpression,
    SpreadExpression, InlineInterfaceIndexSignatureExpression
} from './parser/Expression';
export type {
    MemberStatement,
    EmptyStatement, Body, AssignmentStatement, AugmentedAssignmentStatement, Block,
    ExpressionStatement, ExitStatement, FunctionStatement, IfStatement, IncrementStatement,
    PrintStatement, DimStatement, GotoStatement, LabelStatement, ReturnStatement,
    EndStatement, StopStatement, ForStatement, ForEachStatement, WhileStatement,
    DottedSetStatement, IndexedSetStatement, LibraryStatement, NamespaceStatement,
    ImportStatement, InterfaceStatement, InterfaceFieldStatement, InterfaceMethodStatement,
    ClassStatement, MethodStatement, FieldStatement, TryCatchStatement, CatchStatement,
    ThrowStatement, EnumStatement, EnumMemberStatement, ConstStatement, ContinueStatement,
    TypecastStatement, ConditionalCompileErrorStatement, AliasStatement,
    ConditionalCompileStatement, ConditionalCompileConstStatement, TypeStatement,
    InterfaceIndexSignatureStatement, SelectCaseStatement, CaseStatement
} from './parser/Statement';
export * from './parser/BrightScriptDocParser';
export * from './BsConfig';
export * from './deferred';
export * from './astUtils/visitors';
export * from './astUtils/stackedVisitor';
export * from './astUtils/reflection';
export { BscFactory } from './factory/BscFactory';
export * from './factory/AstFactory';
export * from './factory/BrsFactory';
export * from './factory/SGXmlFactory';
export * from './factory/FileFactory';
export * from './factory/PluginFactoryRegistry';
export * from './astUtils/xml';
export * from './astUtils/Editor';
export * from './files/BscFile';
export * from './parser/BrsTranspileState';
export * from './astUtils/Editor';
export * from './SymbolTable';
export * from './types';
export * from './Cache';
export * from './BusyStatusTracker';
export * from './Logger';
export type {
    SGToken, SGReferences, SGInterfaceMember,
    SGAttribute, SGElement, SGProlog, SGNode, SGChildren, SGCustomization,
    SGScript, SGInterfaceField, SGInterfaceFunction, SGInterface, SGComponent, SGAst
} from './parser/SGTypes';
export { SGFieldType, SGFieldTypes } from './parser/SGTypes';
export * from './parser/SGParser';
export * from './SymbolTypeFlag';
export * from './CodeActionUtil';
export * from './DependencyGraph';
export * from './PluginInterface';

// convenience exports from related libraries
export {
    Diagnostic,
    Range,
    Location,
    Position,
    CancellationToken, CancellationTokenSource,
    DiagnosticRelatedInformation,
    DiagnosticSeverity, DiagnosticTag,
    SemanticTokenTypes,
    CodeAction,
    CodeDescription,
    URI
} from 'vscode-languageserver';
export type {
    RawSourceMap,
    StartOfSourceMap,
    CodeWithSourceMap
} from 'source-map';
export {
    SourceNode,
    SourceMapConsumer
} from 'source-map';
