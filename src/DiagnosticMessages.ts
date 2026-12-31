import type { Position } from 'vscode-languageserver';
import { DiagnosticSeverity, DiagnosticTag } from 'vscode-languageserver';
import type { BsDiagnostic, DiagnosticCode, TypeCompatibilityData } from './interfaces';
import { TokenKind } from './lexer/TokenKind';
import util from './util';
import { SymbolTypeFlag } from './SymbolTypeFlag';
import type { BscType } from './types/BscType';
import type { FieldTypeReplacement, TypeNotStorableInField } from './types/findTypeNotStorableInField';


export const DiagnosticCodeRegex = /^[a-z](?:[a-z0-9]*(?:-[a-z0-9]+)*)*$/;

/**
 * An object that keeps track of all possible error messages.
 */
export let DiagnosticMessages = {
    //this one won't be used much, we just need a catchall object for the code since we pass through the message from the parser
    genericParserMessage: (message: string) => ({
        message: message,
        legacyCode: 1000,
        severity: DiagnosticSeverity.Error,
        code: 'generic-parser-message'
    }),
    /**
     *
     * @param name for local vars, it's the var name. for namespaced parts, it's the specific part that's unknown (`alpha.beta.charlie` would result in "cannot find name 'charlie')
     * @param fullName if a namespaced name, this is the full name `alpha.beta.charlie`, otherwise it's the same as `name`
     * @param typeName if 'name' refers to a member, what is the the type it is a member of?
     * @param typeDescriptor defaults to 'type' ... could also be 'namespace', etc.
     */
    cannotFindName: (name: string, fullName?: string, typeName?: string, typeDescriptor = 'type') => ({
        message: `Cannot find name '${name}'${typeName ? ` for ${typeDescriptor} '${typeName}'` : ''}`,
        legacyCode: 1001,
        data: {
            name: name,
            fullName: fullName ?? name,
            typeName: typeName ? typeName : undefined
        },
        severity: DiagnosticSeverity.Error,
        code: 'cannot-find-name'
    }),
    mismatchArgumentCount: (expectedCount: number | string, actualCount: number) => ({
        message: `Expected ${expectedCount} arguments, but got ${actualCount}.`,
        legacyCode: 1002,
        severity: DiagnosticSeverity.Error,
        code: 'incorrect-argument-count'
    }),
    duplicateFunctionImplementation: (functionName: string) => ({
        message: `Duplicate function implementation for '${functionName}'.`,
        legacyCode: 1003,
        severity: DiagnosticSeverity.Error,
        code: 'duplicate-function'
    }),
    referencedFileDoesNotExist: () => ({
        message: `Referenced file does not exist.`,
        legacyCode: 1004,
        severity: DiagnosticSeverity.Error,
        code: 'file-not-found'
    }),
    xmlComponentMissingComponentDeclaration: () => ({
        message: `Missing a component declaration.`,
        legacyCode: 1005,
        severity: DiagnosticSeverity.Error,
        code: 'missing-component-element'
    }),
    xmlComponentMissingNameAttribute: () => ({
        message: `Component must have a name attribute.`,
        legacyCode: 1006,
        severity: DiagnosticSeverity.Error,
        code: 'missing-name-attribute'
    }),
    __unused45: () => ({
        message: `Component is mising "extends" attribute and will automatically extend "Group" by default`,
        legacyCode: 1007,
        severity: DiagnosticSeverity.Warning,
        code: 'missing-extends-attribute'
    }),
    syntaxError: (message: string) => ({
        //generic catchall xml parse error
        message: message,
        legacyCode: 1008,
        severity: DiagnosticSeverity.Error,
        code: 'syntax-error'
    }),
    __unused46: (parentComponentName: string) => ({
        message: `Unnecessary script import: Script is already imported in ancestor component '${parentComponentName}'.`,
        legacyCode: 1009,
        severity: DiagnosticSeverity.Warning,
        code: 'redundant-import'
    }),
    overridesAncestorFunction: (callableName: string, currentScopeName: string, parentFilePath: string, parentScopeName: string) => ({
        message: `Function '${callableName}' included in '${currentScopeName}' overrides function in '${parentFilePath}' included in '${parentScopeName}'.`,
        legacyCode: 1010,
        severity: DiagnosticSeverity.Hint,
        code: 'overrides-ancestor-function'
    }),
    localVarFunctionShadowsParentFunction: (scopeName: 'stdlib' | 'scope') => ({
        message: `Local variable function has same name as ${scopeName} function and will never be called.`,
        legacyCode: 1011,
        severity: DiagnosticSeverity.Warning,
        code: 'variable-shadows-function'
    }),
    scriptImportCaseMismatch: (correctFilePath: string, correctUri?: string) => ({
        message: `Script import path does not match casing of actual file path '${correctFilePath}'.`,
        legacyCode: 1012,
        data: {
            correctFilePath: correctUri ?? correctFilePath
        },
        severity: DiagnosticSeverity.Warning,
        code: 'import-case-mismatch'
    }),
    fileNotReferencedByAnyOtherFile: () => ({
        message: `This file is not referenced by any other file in the project.`,
        legacyCode: 1013,
        severity: DiagnosticSeverity.Warning,
        code: 'file-not-referenced'
    }),
    unknownDiagnosticCode: (theUnknownCode: number | string) => ({
        message: `Unknown diagnostic code ${theUnknownCode}`,
        legacyCode: 1014,
        severity: DiagnosticSeverity.Warning,
        code: 'unknown-diagnostic-code'
    }),
    scriptSrcCannotBeEmpty: () => ({
        message: `Script import cannot be empty or whitespace`,
        legacyCode: 1015,
        severity: DiagnosticSeverity.Error,
        code: 'invalid-import-path'
    }),
    expectedIdentifier: (preceedingTokenText?: string) => {
        let message = `Expected identifier`;
        if (preceedingTokenText) {
            message += ` after '${preceedingTokenText}'`;
        }
        return {
            message: message,
            legacyCode: 1016,
            severity: DiagnosticSeverity.Error,
            code: 'expected-identifier'
        };
    },
    missingCallableKeyword: () => ({
        message: `Expected 'function' or 'sub' to precede identifier`,
        legacyCode: 1017,
        severity: DiagnosticSeverity.Error,
        code: 'expected-leading-keyword'
    }),
    __unused12: () => ({
        message: `Expected valid type to follow 'as' keyword`,
        legacyCode: 1018,
        severity: DiagnosticSeverity.Error,
        code: 'expected-valid-type'
    }),
    bsFeatureNotSupportedInBrsFiles: (featureName) => ({
        message: `BrighterScript feature '${featureName}' is not supported in standard BrightScript files`,
        legacyCode: 1019,
        severity: DiagnosticSeverity.Error,
        code: 'bs-feature-not-supported'
    }),
    __ununsed12: () => ({
        message: `'brsconfig.json' is deprecated. Please rename to 'bsconfig.json'`,
        legacyCode: 1020,
        severity: DiagnosticSeverity.Warning,
        code: 'brsconfig-deprecated'
    }),
    bsConfigJsonHasSyntaxErrors: (message: string) => ({
        message: `Encountered syntax errors in bsconfig.json: ${message}`,
        legacyCode: 1021,
        severity: DiagnosticSeverity.Error,
        code: 'bsconfig-syntax-errors'
    }),
    itemIsDeprecated: (itemName?: string, deprecatedDescription?: string) => {
        itemName ??= 'Item';
        return {
            message: `${itemName} has been deprecated${deprecatedDescription ? ': ' + deprecatedDescription : ''} `,
            legacyCode: 1022,
            severity: DiagnosticSeverity.Hint,
            code: 'item-deprecated'
        };
    },
    cannotUseOverrideKeywordOnConstructorFunction: () => ({
        message: 'Override keyword is not allowed on class constructor method',
        legacyCode: 1023,
        severity: DiagnosticSeverity.Error,
        code: 'override-keyword-on-constructor'
    }),
    unexpectedStatementLocation: (statementKeyword: string, locationText: string) => ({
        message: `'${statementKeyword}' statement must be declared ${locationText}`,
        legacyCode: 1024,
        severity: DiagnosticSeverity.Error,
        code: 'unexpected-statement-location'
    }),
    __unused8: (methodName: string, className: string) => ({
        message: `Method '${methodName}' does not exist on type '${className}'`,
        legacyCode: 1025,
        severity: DiagnosticSeverity.Error
    }),
    duplicateIdentifier: (memberName: string) => ({
        message: `Duplicate identifier '${memberName}'`,
        legacyCode: 1026,
        severity: DiagnosticSeverity.Error,
        code: 'duplicate-identifier'
    }),
    missingOverrideKeyword: (ancestorClassName: string) => ({
        message: `Method has no override keyword but is declared in ancestor class '${ancestorClassName}'`,
        legacyCode: 1027,
        severity: DiagnosticSeverity.Error,
        code: 'missing-override-keyword'
    }),
    nameCollision: (thisThingKind: string, thatThingKind: string, thatThingName: string) => ({
        message: `${thisThingKind} has same name as ${thatThingKind} '${thatThingName}'`,
        legacyCode: 1028,
        severity: DiagnosticSeverity.Error,
        code: 'name-collision'
    }),
    __unused9: (className: string, scopeName: string) => ({
        message: `Class '${className}' could not be found when this file is included in scope '${scopeName}'`,
        legacyCode: 1029,
        severity: DiagnosticSeverity.Error,
        data: {
            className: className
        }
    }),
    __unused27: () => ({
        message: `Expected identifier in class body`,
        legacyCode: 1030,
        severity: DiagnosticSeverity.Error,
        code: 'expected-identifier-in-body'
    }),
    expressionIsNotConstructable: (expressionType: string) => ({
        message: `Cannot use the 'new' keyword here because '${expressionType}' is not a constructable type`,
        legacyCode: 1031,
        severity: DiagnosticSeverity.Error,
        code: 'not-constructable'
    }),
    expectedKeyword: (kind: TokenKind) => ({
        message: `Expected '${kind}' keyword`,
        legacyCode: 1032,
        severity: DiagnosticSeverity.Error,
        code: 'expected-keyword'
    }),
    __unused28: (callableType: string) => ({
        message: `Expected '(' after ${callableType}`,
        legacyCode: 1033,
        severity: DiagnosticSeverity.Error,
        code: 'expected-left-paren-after-callable'
    }),
    __unused29: (callableType: string) => ({
        message: `Expected ${callableType} name after '${callableType}' keyword`,
        legacyCode: 1034,
        severity: DiagnosticSeverity.Error,
        code: 'expected-name-after-callable'
    }),
    __unused30: (callableType: string) => ({
        message: `Expected '(' after ${callableType} name`,
        legacyCode: 1035,
        severity: DiagnosticSeverity.Error,
        code: 'expected-left-paren-after-callable-name'
    }),
    tooManyCallableParameters: (actual: number, max: number) => ({
        message: `Cannot have more than ${max} parameters but found ${actual})`,
        legacyCode: 1036,
        severity: DiagnosticSeverity.Error,
        code: 'exceeds-max-parameter-count'
    }),
    __unused: (typeText: string) => ({
        message: `Function return type '${typeText}' is invalid`,
        legacyCode: 1037,
        severity: DiagnosticSeverity.Error
    }),
    requiredParameterMayNotFollowOptionalParameter: (parameterName: string) => ({
        message: `Required parameter '${parameterName}' must be declared before any optional parameters`,
        legacyCode: 1038,
        severity: DiagnosticSeverity.Error,
        code: 'required-parameter-before-optional'
    }),
    expectedNewlineOrColon: () => ({
        message: `Expected newline or ':' at the end of a statement`,
        legacyCode: 1039,
        severity: DiagnosticSeverity.Error,
        code: 'expected-statement-separator'
    }),
    invalidIdentifier: (name: string, character: string) => ({
        message: `Identifier '${name}' may not contain the character '${character}'`,
        legacyCode: 1040,
        severity: DiagnosticSeverity.Error,
        code: 'invalid-identifier'
    }),
    __unused31: (callableType: string) => ({
        message: `Expected 'end ${callableType}' to terminate ${callableType} block`,
        legacyCode: 1041,
        severity: DiagnosticSeverity.Error,
        code: 'closing-keyword-mismatch'
    }),
    closingKeywordMismatch: (expectedCallableType: string, actualCallableType: string) => {
        let message = `Expected 'end ${expectedCallableType?.replace(/^end\s*/, '')}' to terminate ${expectedCallableType} block`;
        if (actualCallableType) {
            message += ` but found 'end ${actualCallableType?.replace(/^end\s*/, '')}' instead.`;
        }
        return {
            message: message,
            legacyCode: 1042,
            severity: DiagnosticSeverity.Error,
            code: 'closing-keyword'
        };
    },
    expectedParameterNameButFound: (text: string) => ({
        message: `Expected parameter name, but found '${text ?? ''}'`,
        legacyCode: 1043,
        severity: DiagnosticSeverity.Error,
        code: 'expected-parameter-name'
    }),
    __unused2: (parameterName: string, typeText: string) => ({
        message: `Function parameter '${parameterName}' is of invalid type '${typeText}'`,
        legacyCode: 1044,
        severity: DiagnosticSeverity.Error
    }),
    cannotUseReservedWordAsIdentifier: (name: string) => ({
        message: `Cannot use reserved word '${name}' as an identifier`,
        legacyCode: 1045,
        severity: DiagnosticSeverity.Error,
        code: 'cannot-use-reserved-word'
    }),
    expectedOperator: (operators: TokenKind[], name: string) => {
        operators = Array.isArray(operators) ? operators : [];
        let message = `Expected operator ('${operators.join(`', '`)}')`;
        if (name) {
            message += ` after idenfifier '${name}'`;
        }
        return {
            message: message,
            legacyCode: 1046,
            severity: DiagnosticSeverity.Error,
            code: 'expected-operator'
        };
    },
    expectedInlineIfStatement: () => ({
        message: `If/else statement within an inline if should be also inline`,
        legacyCode: 1047,
        severity: DiagnosticSeverity.Error,
        code: 'malformed-inline-if'
    }),
    expectedFinalNewline: () => ({
        message: `Expected newline at the end of an inline if statement`,
        legacyCode: 1048,
        severity: DiagnosticSeverity.Error,
        code: 'expected-final-newline'
    }),
    couldNotFindMatchingEndKeyword: (keyword: string) => ({
        message: `Could not find matching 'end ${keyword}'`,
        legacyCode: 1049,
        severity: DiagnosticSeverity.Error,
        code: 'expected-end-keyword'
    }),
    expectedCatchBlockInTryCatch: () => ({
        message: `Expected 'catch' block in 'try' statement`,
        legacyCode: 1050,
        severity: DiagnosticSeverity.Error,
        code: 'expected-catch'
    }),
    expectedEndForOrNextToTerminateForLoop: (forLoopNameText: string = TokenKind.For) => ({
        message: `Expected 'end for' or 'next' to terminate '${forLoopNameText}' loop`,
        legacyCode: 1051,
        severity: DiagnosticSeverity.Error,
        code: 'expected-loop-terminator'
    }),
    __unused32: (name: string) => ({
        message: `Expected 'in' after 'for each ${name}'`,
        legacyCode: 1052,
        severity: DiagnosticSeverity.Error,
        code: 'expected-in-for-each'
    }),
    expectedExpressionAfterForEachIn: () => ({
        message: `Expected expression after 'in' keyword from 'for each' statement`,
        legacyCode: 1053,
        severity: DiagnosticSeverity.Error,
        code: 'expected-loop-expression'
    }),
    unexpectedColonBeforeIfStatement: () => ({
        message: `Colon before a multi-line 'if' statement is not allowed`,
        legacyCode: 1054,
        severity: DiagnosticSeverity.Error,
        code: 'unexpected-leading-colon'
    }),
    expectedStringLiteralAfterKeyword: (keyword: string) => ({
        message: `Expected string literal after '${keyword}' keyword`,
        legacyCode: 1055,
        severity: DiagnosticSeverity.Error,
        code: 'expected-string-literal'
    }),
    keywordMustBeDeclaredAtRootLevel: (keyword: string) => ({
        message: `${keyword} must be declared at the root level`,
        legacyCode: 1056,
        severity: DiagnosticSeverity.Error,
        code: 'keyword-must-be-root-level'
    }),
    __unused5: () => ({
        message: `'library' statement must be declared at the top of the file`,
        legacyCode: 1057,
        severity: DiagnosticSeverity.Error
    }),
    expectedTerminator: (expectedTerminators: string[] | string, statementType: string, blockDescriptor: 'block' | 'statement' = 'statement') => ({
        message: `Expected ${getPossibilitiesString(expectedTerminators)} to terminate '${statementType}' ${blockDescriptor}`,
        severity: DiagnosticSeverity.Error,
        code: 'expected-terminator'
    }),
    __unused14: () => ({
        message: `Expected 'end if', 'else if', or 'else' to terminate 'then' block`,
        legacyCode: 1058,
        severity: DiagnosticSeverity.Error,
        code: 'expected-terminator-on-then'
    }),
    __unused15: () => ({
        message: `Expected 'end try' to terminate 'try-catch' statement`,
        legacyCode: 1059,
        severity: DiagnosticSeverity.Error,
        code: 'expected-terminator-on-try-catch'
    }),
    __unused16: (startingPosition: Position) => ({
        message: `Expected 'end if' to close 'if' statement started at ${startingPosition?.line + 1}:${startingPosition?.character + 1} `,
        legacyCode: 1060,
        severity: DiagnosticSeverity.Error,
        code: 'expected-terminator-on-if'
    }),
    expectedStatement: (conditionType?: string, extraDetail?: string) => {
        let message = 'Expected statement';
        if (conditionType) {
            message += ` to follow '${conditionType?.toLowerCase()}'`;
        }
        if (extraDetail) {
            message += ` ${extraDetail}`;
        }
        return {
            message: message,
            severity: DiagnosticSeverity.Error,
            code: 'expected-statement'
        };
    },
    __unused18: (conditionType: string) => ({
        message: `Expected a statement to follow '${conditionType?.toLowerCase()} ...condition... then'`,
        legacyCode: 1061,
        severity: DiagnosticSeverity.Error,
        code: 'expected-statement-after-conditional'
    }),
    __unused19: () => ({
        message: `Expected a statement to follow 'else'`,
        legacyCode: 1062,
        severity: DiagnosticSeverity.Error,
        code: 'expected-statement-after-else'
    }),
    unexpectedOperator: () => ({
        message: `Unexpected operator`,
        legacyCode: 1063,
        severity: DiagnosticSeverity.Error,
        code: 'unexpected-operator'
    }),
    __unused13: () => ({
        message: `Increment / decrement operators are not allowed on function calls`,
        legacyCode: 1064,
        severity: DiagnosticSeverity.Error,
        code: 'increment-decrement-on-function-call'
    }),
    xmlUnexpectedTag: (tagName: string) => ({
        message: `Unexpected tag '${tagName}'`,
        legacyCode: 1065,
        severity: DiagnosticSeverity.Error,
        code: 'unexpected-tag'
    }),
    expectedStatementOrFunctionCallButReceivedExpression: (expressionType = 'expression') => ({
        message: `Expected statement or function call but instead found ${expressionType}`,
        legacyCode: 1066,
        severity: DiagnosticSeverity.Error,
        code: 'expected-statement-or-function-call-not-expression'
    }),
    xmlFunctionNotFound: (name: string) => ({
        message: `Cannot find function with name '${name}' in component scope`,
        legacyCode: 1067,
        severity: DiagnosticSeverity.Error,
        code: 'function-not-found'
    }),
    xmlInvalidFieldType: (name: string) => ({
        message: `Invalid field type '${name}'`,
        legacyCode: 1068,
        severity: DiagnosticSeverity.Error,
        code: 'invalid-field-type'
    }),
    xmlUnexpectedChildren: (tagName: string) => ({
        message: `Tag '${tagName}' should not have children`,
        legacyCode: 1069,
        severity: DiagnosticSeverity.Error,
        code: 'unexpected-children'
    }),
    xmlTagMissingAttribute: (tagName: string, attrName: string) => ({
        message: `Tag '${tagName}' must have a '${attrName}' attribute`,
        legacyCode: 1070,
        severity: DiagnosticSeverity.Error,
        code: 'expected-attribute'
    }),
    expectedLabelIdentifierAfterGotoKeyword: () => ({
        message: `Expected label identifier after 'goto' keyword`,
        legacyCode: 1071,
        severity: DiagnosticSeverity.Error,
        code: 'expected-label'
    }),
    __unused26: () => ({
        message: `Expected ']' after array or object index`,
        legacyCode: 1072,
        severity: DiagnosticSeverity.Error,
        code: 'expected-right-brace'
    }),
    __unused21: () => ({
        message: `Expected property name after '.'`,
        legacyCode: 1073,
        severity: DiagnosticSeverity.Error,
        code: 'expected-property-name'
    }),
    tooManyCallableArguments: (actual: number, max: number) => ({
        message: `Cannot have more than ${max} arguments but found ${actual} `,
        legacyCode: 1074,
        severity: DiagnosticSeverity.Error,
        code: 'exceeds-max-argument-count'
    }),
    /**
     * @param unmatchedToken Should be one of '(', '[', or '{'
     * @param afterDetail any additional message to describe what came before the unmatched token
     */
    unmatchedLeftToken: (unmatchedToken: string, afterDetail = '') => {
        let matchingToken = '';
        switch (unmatchedToken) {
            case '(':
                matchingToken = ')';
                break;
            case '[':
                matchingToken = ']';
                break;
            case '{':
                matchingToken = '}';
                break;
        }
        let message = `Unmatched '${unmatchedToken}'`;
        if (matchingToken) {
            message += `: expected '${matchingToken}'`;
        }
        if (afterDetail) {
            message += ` after ${afterDetail}`;
        }
        return {
            message: message,
            legacyCode: 1075,
            severity: DiagnosticSeverity.Error,
            code: 'unmatched-left-token'
        };
    },
    __unused23: () => ({
        message: `Unmatched '(': expected ')' after expression`,
        legacyCode: 1076,
        severity: DiagnosticSeverity.Error,
        code: 'unmatched-left-paren'
    }),
    __unused24: () => ({
        message: `Unmatched '[': expected ']' after array literal`,
        legacyCode: 1077,
        severity: DiagnosticSeverity.Error,
        code: 'unmatched-left-brace'
    }),
    unexpectedAAKey: () => ({
        message: `Expected identifier or string as associative array key`,
        legacyCode: 1078,
        severity: DiagnosticSeverity.Error,
        code: 'invalid-aa-key'
    }),
    expectedColonBetweenAAKeyAndvalue: () => ({
        message: `Expected ':' between associative array key and value`,
        legacyCode: 1079,
        severity: DiagnosticSeverity.Error,
        code: 'expected-aa-separator'
    }),
    __unused25: () => ({
        message: `Unmatched '{': expected '}' after associative array literal`,
        legacyCode: 1080,
        severity: DiagnosticSeverity.Error,
        code: 'unmatched-left-curly'
    }),
    unexpectedToken: (text: string) => ({
        message: `Unexpected token '${text}'`,
        legacyCode: 1081,
        severity: DiagnosticSeverity.Error,
        code: 'unexpected-token'
    }),
    /**
     * Used in the lexer anytime we encounter an unsupported character
     */
    unexpectedCharacter: (text: string) => ({
        message: `Unexpected character '${text}'(char code ${text?.charCodeAt(0)})`,
        legacyCode: 1082,
        severity: DiagnosticSeverity.Error,
        code: 'unexpected-character'
    }),
    unterminatedString: () => ({
        message: `Unterminated string literal`,
        legacyCode: 1083,
        severity: DiagnosticSeverity.Error,
        code: 'unterminated-string'
    }),
    __unused33: () => ({
        message: `Unterminated string at end of file`,
        legacyCode: 1084,
        severity: DiagnosticSeverity.Error,
        code: 'unterminated-string-at-end-of-file'
    }),
    __unused44: () => ({
        message: `Fractional hex literals are not supported`,
        legacyCode: 1085,
        severity: DiagnosticSeverity.Error,
        code: 'fractional-hex-literal'
    }),
    unexpectedConditionalCompilationString: () => ({
        message: `Unknown conditional compile keyword`,
        legacyCode: 1086,
        severity: DiagnosticSeverity.Error,
        code: 'unknown-conditional-compile-keyword'
    }),
    duplicateConstDeclaration: (name: string) => ({
        message: `Attempting to redeclare #const with name '${name}'`,
        legacyCode: 1087,
        severity: DiagnosticSeverity.Error,
        code: 'duplicate-const-declaration'
    }),
    __unused34: (name: string) => ({
        message: `Attempting to create #const alias of '${name}', but no such #const exists`,
        legacyCode: 1088,
        severity: DiagnosticSeverity.Error,
        code: 'const-alias-does-not-exist'
    }),
    invalidHashConstValue: () => ({
        message: '#const value must be `true` or `false`',
        legacyCode: 1089,
        severity: DiagnosticSeverity.Error,
        code: 'invalid-hash-const-value'
    }),
    hashConstDoesNotExist: () => ({
        message: `Referenced #const does not exist`,
        legacyCode: 1090,
        severity: DiagnosticSeverity.Error,
        code: 'hash-const-does-not-exist'
    }),
    invalidHashIfValue: () => ({
        message: '#if and #else if conditions must be `true`, `false`, or a #const name, optionally preceded by `not`',
        legacyCode: 1091,
        severity: DiagnosticSeverity.Error,
        code: 'invalid-hash-if-value'
    }),
    /**
     * Treat #error directives like diagnostics, because the presence of `#error` even inside a runtime logical block that evaluates to false will 100% cause a compile error.
     */
    hashError: (message: string) => ({
        message: `#error ${message} `,
        legacyCode: 1092,
        severity: DiagnosticSeverity.Error,
        code: 'hash-error'
    }),
    __unused43: () => ({
        message: `Expected '=' after #const`,
        legacyCode: 1093,
        severity: DiagnosticSeverity.Error,
        code: 'expected-equal-after-hash-const'
    }),
    __unused17: (startingLine: number) => ({
        message: `Expected '#end if' to close '#if' conditional compilation statement starting on line ${startingLine} `,
        legacyCode: 1094,
        severity: DiagnosticSeverity.Error,
        code: 'expected-terminator-on-hash-if'
    }),
    __unused35: () => ({
        message: `#const name cannot be a reserved word`,
        legacyCode: 1095,
        severity: DiagnosticSeverity.Error,
        code: 'const-reservered-word'
    }),
    __unused22: () => ({
        message: `Expected identifier`,
        legacyCode: 1096,
        severity: DiagnosticSeverity.Error,
        code: 'expected-identifier'
    }),
    expectedAttributeNameAfterAtSymbol: () => ({
        message: `Expected xml attribute name after '@'`,
        legacyCode: 1097,
        severity: DiagnosticSeverity.Error,
        code: 'expected-attribute-name'
    }),
    childFieldTypeNotAssignableToBaseProperty: (childTypeName: string, baseTypeName: string, fieldName: string, childFieldType: string, parentFieldType: string) => ({
        message: `Field '${fieldName}' in class '${childTypeName}' is not assignable to the same field in base class '${baseTypeName}'.Type '${childFieldType}' is not assignable to type '${parentFieldType}'.`,
        legacyCode: 1098,
        severity: DiagnosticSeverity.Error,
        code: 'field-inheritance-mismatch'
    }),
    __unused36: (memberType: string, parentMemberType: string, parentClassName: string) => ({
        message: `Class member is a ${memberType} here but a ${parentMemberType} in ancestor class '${parentClassName}'`,
        legacyCode: 1099,
        severity: DiagnosticSeverity.Error,
        code: 'child-field-type-different'
    }),
    classConstructorMissingSuperCall: () => ({
        message: `Missing "super()" call in class constructor method.`,
        legacyCode: 1100,
        severity: DiagnosticSeverity.Error,
        code: 'expected-super-call'
    }),
    classConstructorIllegalUseOfMBeforeSuperCall: () => ({
        message: `Illegal use of "m" before calling "super()"`,
        legacyCode: 1101,
        severity: DiagnosticSeverity.Error,
        code: 'expected-super-before-statement'
    }),
    classFieldCannotBeOverridden: () => ({
        message: `Class field cannot be overridden`,
        legacyCode: 1102,
        severity: DiagnosticSeverity.Error,
        code: 'invalid-field-override'
    }),
    unusedAnnotation: () => ({
        message: `This annotation is not attached to any statement`,
        legacyCode: 1103,
        severity: DiagnosticSeverity.Error,
        code: 'unexpected-annotation'
    }),
    localVarShadowedByScopedFunction: () => ({
        message: `Declaring a local variable with same name as scoped function or class can result in unexpected behavior`,
        legacyCode: 1104,
        severity: DiagnosticSeverity.Error,
        code: 'var-shadows-function'
    }),
    scopeFunctionShadowedByBuiltInFunction: () => ({
        message: `Scope function will not be accessible because it has the same name as a built -in function`,
        legacyCode: 1105,
        severity: DiagnosticSeverity.Error,
        code: 'native-function-collision'
    }),
    __unused38: (className: string) => ({
        message: `Local variable has same name as class '${className}'`,
        legacyCode: 1106,
        severity: DiagnosticSeverity.Error,
        code: 'local-var-same-name-as-class'
    }),
    __unused47: () => ({
        message: `This import is unnecessary because compiler option 'autoImportComponentScript' is enabled`,
        legacyCode: 1107,
        severity: DiagnosticSeverity.Warning,
        code: 'unnecessary-codebehind-script-import'
    }),
    __unused37: () => ({
        message: `Expected '(' to follow callfunc identifier`,
        legacyCode: 1108,
        severity: DiagnosticSeverity.Error,
        code: 'expected-left-paren-after-callfunc'
    }),
    expectedToken: (...tokenKinds: string[]) => ({
        message: `Expected token '${tokenKinds.join(`' or '`)}'`,
        legacyCode: 1109,
        severity: DiagnosticSeverity.Error,
        code: 'expected-token'
    }),
    __unused10: (paramName: string) => ({
        message: `Parameter '${paramName}' may not have the same name as namespace`,
        legacyCode: 1110,
        severity: DiagnosticSeverity.Error,
        code: 'parameter-same-name-as-namespace'
    }),
    __unused11: (variableName: string) => ({
        message: `Variable '${variableName}' may not have the same name as namespace`,
        legacyCode: 1111,
        severity: DiagnosticSeverity.Error,
        code: 'variable-same-name-as-namespace'
    }),
    unterminatedTemplateString: () => ({
        message: `Unterminated template string`,
        legacyCode: 1113,
        severity: DiagnosticSeverity.Error,
        code: 'unterminated-template-string'
    }),
    unterminatedTemplateExpression: () => ({
        message: `Unterminated template string expression. '\${' must be followed by expression, then '}'`,
        legacyCode: 1114,
        severity: DiagnosticSeverity.Error,
        code: 'unterminated-template-string-expression'
    }),
    duplicateComponentName: (componentName: string) => ({
        message: `There are multiple components with the name '${componentName}'`,
        legacyCode: 1115,
        severity: DiagnosticSeverity.Error,
        code: 'duplicate-component-name'
    }),
    __unused6: (className: string) => ({
        message: `Function has same name as class '${className}'`,
        legacyCode: 1116,
        severity: DiagnosticSeverity.Error
    }),
    expectedExceptionVarToFollowCatch: () => ({
        message: `Expected exception variable after 'catch' keyword`,
        legacyCode: 1117,
        severity: DiagnosticSeverity.Error,
        code: 'expected-exception-variable'
    }),
    missingExceptionExpressionAfterThrowKeyword: () => ({
        message: `Missing exception expression after 'throw' keyword`,
        legacyCode: 1118,
        severity: DiagnosticSeverity.Error,
        code: 'expected-throw-expression'
    }),
    __unused42: () => ({
        message: `Missing left square bracket after 'dim' identifier`,
        legacyCode: 1119,
        severity: DiagnosticSeverity.Error,
        code: 'expected-left-brace-after-dim'
    }),
    __unused39: () => ({
        message: `Missing right square bracket after 'dim' identifier`,
        legacyCode: 1120,
        severity: DiagnosticSeverity.Error,
        code: 'missing-right-brace-after-dim'
    }),
    missingExpressionsInDimStatement: () => ({
        message: `Missing expression(s) in 'dim' statement`,
        legacyCode: 1121,
        severity: DiagnosticSeverity.Error,
        code: 'expected-dim-expression'
    }),
    mismatchedOverriddenMemberVisibility: (childClassName: string, memberName: string, childAccessModifier: string, ancestorAccessModifier: string, ancestorClassName: string) => ({
        message: `Access modifier mismatch: '${memberName}' is ${childAccessModifier} in type '${childClassName}' but is ${ancestorAccessModifier} in base type '${ancestorClassName}'.`,
        legacyCode: 1122,
        severity: DiagnosticSeverity.Error,
        code: 'access-modifier-mismatch'
    }),
    __unused3: (typeName: string) => ({
        message: `Cannot find type with name '${typeName}'`,
        legacyCode: 1123,
        severity: DiagnosticSeverity.Error
    }),
    enumValueMustBeType: (expectedType: string) => ({
        message: `Enum value must be type '${expectedType}'`,
        legacyCode: 1124,
        severity: DiagnosticSeverity.Error,
        code: 'enum-type-mismatch'
    }),
    enumValueIsRequired: (expectedType: string) => ({
        message: `Value is required for ${expectedType} enum`,
        legacyCode: 1125,
        severity: DiagnosticSeverity.Error,
        code: 'expected-enum-value'
    }),
    __unused40: (name: string, enumName: string) => ({
        message: `Property '${name}' does not exist on enum '${enumName}'`,
        legacyCode: 1126,
        severity: DiagnosticSeverity.Error,
        code: 'unknown-enum-value'
    }),
    __unused7: (scopeName: string, enumName: string) => ({
        message: `Scope '${scopeName}' already contains an enum with name '${enumName}'`,
        legacyCode: 1127,
        severity: DiagnosticSeverity.Error
    }),
    unknownRoSGNode: (nodeName: string) => ({
        message: `Unknown roSGNode '${nodeName}'`,
        legacyCode: 1128,
        severity: DiagnosticSeverity.Error,
        code: 'unknown-rosgnode'
    }),
    unknownBrightScriptComponent: (componentName: string) => ({
        message: `Unknown BrightScript component '${componentName}'`,
        legacyCode: 1129,
        severity: DiagnosticSeverity.Error,
        code: 'unknown-brightscript-component'
    }),
    mismatchCreateObjectArgumentCount: (componentName: string, allowedArgCounts: number[], actualCount: number) => {
        const argCountArray = (allowedArgCounts || [1]).sort().filter((value, index, self) => self.indexOf(value) === index);
        return {
            message: `For ${componentName}, expected ${argCountArray.map(c => c.toString()).join(' or ')} total arguments, but got ${actualCount}.`,
            legacyCode: 1130,
            severity: DiagnosticSeverity.Error,
            code: 'incorrect-createobject-argument-count'
        };
    },
    __unused41: (componentName: string, deprecatedDescription?: string) => ({
        message: `${componentName} has been deprecated${deprecatedDescription ? ': ' + deprecatedDescription : ''} `,
        legacyCode: 1131,
        severity: DiagnosticSeverity.Error,
        code: 'deprecated-brightscript-component'
    }),
    circularReferenceDetected: (items: string | string[] = []) => {
        let detail = '';
        if (Array.isArray(items)) {
            if (items.length > 1) {
                detail += ' between';
            }
            if (items.length > 0) {
                detail += ' ' + items.map(item => `'${item}'`).join(' -> ');
            }
        } else if (items) {
            detail = ` '${items}'`;
        }
        return {
            message: `Circular reference detected${detail}`,
            legacyCode: 1132,
            severity: DiagnosticSeverity.Error,
            code: 'circular-reference'
        };
    },
    unexpectedStatementOutsideFunction: () => ({
        message: `Unexpected statement found outside of function body`,
        legacyCode: 1133,
        severity: DiagnosticSeverity.Error,
        code: 'unexpected-statement'
    }),
    detectedTooDeepFileSource: (numberOfParentDirectories: number) => ({
        message: `Expected directory depth no larger than 7, but found ${numberOfParentDirectories} `,
        legacyCode: 1134,
        severity: DiagnosticSeverity.Error,
        code: 'directory-depth'
    }),
    illegalContinueStatement: () => ({
        message: `Continue statement must be contained within a loop statement`,
        legacyCode: 1135,
        severity: DiagnosticSeverity.Error,
        code: 'unexpected-continue'
    }),
    keywordMustBeDeclaredAtNamespaceLevel: (keyword: string) => ({
        message: `${keyword} must be declared at the root level or within a namespace`,
        legacyCode: 1136,
        severity: DiagnosticSeverity.Error,
        code: 'invalid-declaration-location'
    }),
    itemCannotBeUsedAsVariable: (itemType: string) => ({
        message: `${itemType} cannot be used as a variable`,
        legacyCode: 1137,
        severity: DiagnosticSeverity.Error,
        code: 'type-not-variable'
    }),
    callfuncHasToManyArgs: (numberOfArgs: number) => ({
        message: `You can not have more than 5 arguments in a callFunc.${numberOfArgs} found.`,
        legacyCode: 1138,
        severity: DiagnosticSeverity.Error,
        code: 'exceeds-max-callfunc-arg-count'
    }),
    noOptionalChainingInLeftHandSideOfAssignment: () => ({
        message: `Optional chaining may not be used in the left-hand side of an assignment`,
        legacyCode: 1139,
        severity: DiagnosticSeverity.Error,
        code: 'unexpected-optional-chain'
    }),
    /**
     * @param name for function calls where we can't find the name of the function
     * @param fullName if a namespaced name, this is the full name `alpha.beta.charlie`, otherwise it's the same as `name`
     * @param typeName if 'name' refers to a member, what is the the type it is a member of?
     * @param typeDescriptor defaults to 'type' ... could also be 'namespace', etc.
     */
    cannotFindFunction: (name: string, fullName?: string, typeName?: string, typeDescriptor = 'type') => ({
        message: `Cannot find function '${name}'${typeName ? ` for ${typeDescriptor} '${typeName}'` : ''} `,
        legacyCode: 1140,
        data: {
            name: name,
            fullName: fullName ?? name,
            typeName: typeName ? typeName : undefined
        },
        severity: DiagnosticSeverity.Error,
        code: 'cannot-find-function'
    }),
    voidFunctionMayNotReturnValue: (functionType = 'function') => ({
        message: `Void ${functionType} may not return a value`,
        legacyCode: 1141,
        severity: DiagnosticSeverity.Error,
        code: 'unexpected-return-value'
    }),
    nonVoidFunctionMustReturnValue: (functionType = 'function') => ({
        message: `Non-void ${functionType} must return a value`,
        legacyCode: 1142,
        severity: DiagnosticSeverity.Error,
        code: 'missing-return-value'
    }),
    assignmentTypeMismatch: (actualTypeString: string, expectedTypeString: string, data?: TypeCompatibilityData) => ({
        message: `Type '${actualTypeString}' is not compatible with type '${expectedTypeString}'${typeCompatibilityMessage(actualTypeString, expectedTypeString, data)}`,
        data: data,
        severity: DiagnosticSeverity.Error,
        code: 'assignment-type-mismatch'
    }),
    operatorTypeMismatch: (operatorString: string, firstType: string, secondType = '') => ({
        message: `Operator '${operatorString}' cannot be applied to type${secondType ? 's' : ''} '${firstType}'${secondType ? ` and '${secondType}'` : ''}`,
        severity: DiagnosticSeverity.Error,
        code: 'operator-type-mismatch'
    }),
    incompatibleSymbolDefinition: (symbol: string, options: { scopes?: string[]; isUnion?: boolean; types?: BscType[]; data?: TypeCompatibilityData } = {}) => ({
        message: `'${symbol}' is incompatible${incompatibleSymbolMessage(symbol, options)}`,
        severity: DiagnosticSeverity.Error,
        code: 'incompatible-definition'
    }),
    memberAccessibilityMismatch: (memberName: string, accessModifierFlag: SymbolTypeFlag, definingClassName: string) => {
        let accessModName: string = TokenKind.Public;
        // eslint-disable-next-line no-bitwise
        if (accessModifierFlag & SymbolTypeFlag.private) {
            accessModName = TokenKind.Private;
            // eslint-disable-next-line no-bitwise
        } else if (accessModifierFlag & SymbolTypeFlag.protected) {
            accessModName = TokenKind.Protected;
        }
        accessModName = accessModName.toLowerCase();
        let accessAdditionalInfo = '';

        // eslint-disable-next-line no-bitwise
        if (accessModifierFlag & SymbolTypeFlag.private) {
            accessAdditionalInfo = ` and only accessible from within class '${definingClassName}'`;
            // eslint-disable-next-line no-bitwise
        } else if (accessModifierFlag & SymbolTypeFlag.protected) {
            accessAdditionalInfo = ` and only accessible from within class '${definingClassName}' and its subclasses`;
        }

        return {
            message: `Member '${memberName}' is ${accessModName}${accessAdditionalInfo}`, // TODO: Add scopes where it was defined
            severity: DiagnosticSeverity.Error,
            code: 'member-access-violation'
        };
    },
    invalidTypecastStatementApplication: (foundApplication: string, isInFunctionBlock: boolean) => ({
        message: `'typecast' statement can only be applied to ${!isInFunctionBlock ? '\'m\' or \'m.top\'' : 'variables or \'m.top\''}, but was applied to '${foundApplication}'`,
        severity: DiagnosticSeverity.Error,
        code: 'invalid-typecast-target'
    }),
    itemCannotBeUsedAsType: (typeText: string) => ({
        message: `'${typeText}' cannot be used as a type`,
        severity: DiagnosticSeverity.Error,
        code: 'invalid-type-reference'
    }),
    unsafeUnmatchedTerminatorInConditionalCompileBlock: (terminator: string) => ({
        message: `Unsafe unmatched terminator '${terminator}' in conditional compilation block`,
        severity: DiagnosticSeverity.Error,
        code: 'inconsistent-conditional-compile-nesting'
    }),
    returnTypeCoercionMismatch: (returnType = 'string') => ({
        message: `Function has no return statement and will return 'invalid': '${returnType}' cannot be coerced into 'invalid'`,
        severity: DiagnosticSeverity.Error,
        code: 'return-type-coercion-mismatch'
    }),
    argumentTypeMismatch: (actualTypeString: string, expectedTypeString: string, data?: TypeCompatibilityData) => ({
        message: `Argument of type '${actualTypeString}' is not compatible with parameter of type '${expectedTypeString}'${typeCompatibilityMessage(actualTypeString, expectedTypeString, data)} `,
        data: data,
        severity: DiagnosticSeverity.Error,
        code: 'argument-type-mismatch'
    }),
    returnTypeMismatch: (actualTypeString: string, expectedTypeString: string, data?: TypeCompatibilityData) => ({
        message: `Type '${actualTypeString}' is not compatible with declared return type '${expectedTypeString}'${typeCompatibilityMessage(actualTypeString, expectedTypeString, data)} '`,
        data: data,
        severity: DiagnosticSeverity.Error,
        code: 'return-type-mismatch'
    }),
    cannotFindCallFuncFunction: (name: string, fullName: string, typeName: string) => ({
        message: `Cannot find callfunc function '${name}' for type '${typeName}'`,
        data: {
            name: name,
            fullName: fullName,
            typeName: typeName,
            isCallfunc: true
        },
        severity: DiagnosticSeverity.Error,
        code: 'cannot-find-callfunc'
    }),
    notCallable: (name: string) => ({
        message: `'${name}' is not callable`,
        severity: DiagnosticSeverity.Error,
        code: 'not-callable'
    }),
    notIterable: (typeName: string) => ({
        message: `Type '${typeName}' is not iterable`,
        severity: DiagnosticSeverity.Error,
        code: 'not-iterable'
    }),
    propAccessNotPermittedAfterFunctionCallInExpressionStatement: (accessDescription: string) => ({
        message: `${accessDescription} access not permitted after a function call when used in an expression statement`,
        legacyCode: 1143,
        severity: DiagnosticSeverity.Error,
        code: 'invalid-access'
    }),
    computedPropertyKeyMustBeConstantExpression: () => ({
        message: `Computed property keys must be a compile-time constant (enum member or const value)`,
        legacyCode: 1144,
        severity: DiagnosticSeverity.Error,
        code: 'computed-property-key-not-constant'
    }),
    computedAAKeyMustBeStringExpression: () => ({
        message: `Computed associative array keys must resolve to a string value`,
        legacyCode: 1145,
        severity: DiagnosticSeverity.Error,
        code: 'computed-property-key-not-string'
    }),
    featureRequiresMinFirmwareVersion: (featureName: string, minimumVersion: string, configuredVersion: string) => ({
        message: `'${featureName}' requires Roku firmware version ${minimumVersion} or higher (current target is ${configuredVersion})`,
        legacyCode: 1146,
        severity: DiagnosticSeverity.Error,
        code: 'requires-min-firmware-version'
    }),
    reservedBuiltinUsedAsValue: (name: string) => ({
        message: `'${name}' is a reserved builtin and can only be used as a function call (e.g. '${name}(...)')`,
        legacyCode: 1147,
        severity: DiagnosticSeverity.Error,
        code: 'reserved-builtin-used-as-value'
    }),
    /**
     * Emitted when a block recovers from a wrong terminator (e.g. `while ... next` or `for ... end while`).
     * `expected` lists the legal terminators in preferred-first order; `found` is the actual text.
     * Quick fixes consume the structured `data` to build "Convert '<found>' to '<expected[i]>'" actions.
     */
    mismatchedEndingToken: (expected: string[] = [], found = '') => {
        const expectedList = Array.isArray(expected) ? expected : [];
        return {
            message: `Expected ${expectedList.map(text => `'${text}'`).join(' or ')} but found '${found}'`,
            legacyCode: 1148,
            data: {
                expected: expectedList,
                found: found
            },
            severity: DiagnosticSeverity.Error,
            code: 'mismatched-ending-token'
        };
    },
    /**
     * Callable was marked removed in `availability.os` or `availability.rsg`, and the project's
     * effective firmware/rsg_version meets that threshold. The call is a hard error on device.
     */
    globalCallableRemoved: (name = '', axis: AvailabilityAxis = 'os', threshold = '', current = '') => ({
        message: `'${name}' is removed in ${formatAvailabilityAxis(axis, threshold)} or higher (current target is ${current})`,
        legacyCode: 1149,
        data: { name: name, axis: axis, threshold: threshold, current: current },
        severity: DiagnosticSeverity.Error,
        code: 'global-callable-removed'
    }),
    /**
     * Callable was marked deprecated in `availability.os` or `availability.rsg`, and the project's
     * effective firmware/rsg_version meets that threshold. The call still works but should
     * be migrated.
     */
    globalCallableDeprecated: (name = '', axis: AvailabilityAxis = 'os', threshold = '', current = '') => ({
        message: `'${name}' is deprecated as of ${formatAvailabilityAxis(axis, threshold)} (current target is ${current})`,
        legacyCode: 1150,
        data: { name: name, axis: axis, threshold: threshold, current: current },
        severity: DiagnosticSeverity.Warning,
        code: 'global-callable-deprecated'
    }),
    rsgVersionRequiresMinFirmware: (rsgVersion: string, requiredFirmware: string, configuredFirmware: string) => ({
        message: `rsg_version=${rsgVersion} requires Roku firmware version ${requiredFirmware} or higher (current target is ${configuredFirmware})`,
        legacyCode: 1151,
        severity: DiagnosticSeverity.Error,
        code: 'rsg-version-requires-min-firmware'
    }),
    invalidRsgVersionFormat: (value: string) => ({
        message: `'${value}' is not a valid rsg_version (expected value like '1.2' or '1.3')`,
        legacyCode: 1152,
        severity: DiagnosticSeverity.Warning,
        code: 'invalid-rsg-version-format'
    }),
    rsgVersionDeprecated: (rsgVersion: string, suggestedReplacement: string) => ({
        message: `rsg_version=${rsgVersion} is deprecated; consider upgrading to rsg_version=${suggestedReplacement}`,
        legacyCode: 1153,
        severity: DiagnosticSeverity.Warning,
        code: 'rsg-version-deprecated'
    }),
    rsgVersionRemoved: (rsgVersion: string, removedAt: string, replacement: string) => ({
        message: `rsg_version=${rsgVersion} was removed in firmware ${removedAt}; use rsg_version=${replacement}`,
        legacyCode: 1154,
        severity: DiagnosticSeverity.Error,
        code: 'rsg-version-removed'
    }),
    deprecatedBsConfigOption: (optionName: string) => ({
        message: `'${optionName}' is deprecated at the top level of bsconfig.json. Move it into 'compilerOptions.${optionName}' instead`,
        legacyCode: 1155,
        severity: DiagnosticSeverity.Warning,
        code: 'deprecated-bsconfig-option'
    }),
    diagnosticFilterLooksLikeFilePath: (value: string) => ({
        message: `Diagnostic filter "${value}" looks like a file path or glob, not a diagnostic code. To filter diagnostics by file, use the "files" property instead: { "files": ["${value}"] }`,
        severity: DiagnosticSeverity.Warning,
        code: 'diagnostic-filter-looks-like-file-path'
    }),
    xmlTagMismatch: (openingTag: string, closingTag: string) => ({
        message: `Mismatched closing tag: expected '</${openingTag}>' but found '</${closingTag}>'`,
        severity: DiagnosticSeverity.Error,
        code: 'xml-tag-mismatch'
    }),
    /**
     * @param name the full name of the function, including namespace
     * @param length the actual length of `name`
     * @param maxLength the maximum length a function name may be before it gets truncated by the device at runtime
     */
    functionNameTooLong: (name: string, length: number, maxLength: number) => ({
        message: `Function name '${name}' is ${length} characters long, which exceeds the maximum of ${maxLength}. It will be truncated when converted with ToStr()`,
        severity: DiagnosticSeverity.Warning,
        code: 'function-name-too-long'
    }),
    xmlTagWrongCase: (actualTag: string, expectedTag: string) => ({
        message: `Tag '${actualTag}' must be all lower case. Use '${expectedTag}' instead`,
        severity: DiagnosticSeverity.Error,
        code: 'xml-tag-wrong-case'
    }),
    classConstructorNotAllowedInConditionalCompile: () => ({
        message: `Class constructor 'new' cannot be declared inside a conditional compile ('#if') block`,
        severity: DiagnosticSeverity.Error,
        code: 'class-constructor-in-conditional-compile'
    }),
    spreadOperatorNotAllowedHere: () => ({
        message: `Spread operator is only supported in array and associative array literals assigned directly to a variable, property, or index`,
        severity: DiagnosticSeverity.Error,
        code: 'spread-operator-not-allowed-here'
    }),
    spreadValueTypeMismatch: (valueType: string, literalKind: 'array' | 'associative array') => ({
        message: `Cannot spread '${valueType}' into an ${literalKind} literal`,
        severity: DiagnosticSeverity.Error,
        code: 'spread-value-type-mismatch'
    }),
    selectCaseMissingCaseElse: () => ({
        message: `'select case' statement has no 'case else' branch, so values that match no case are silently ignored`,
        severity: DiagnosticSeverity.Warning,
        code: 'select-case-missing-case-else'
    }),
    expectedExpressionAfterSelectCase: () => ({
        message: `Expected expression after 'select case'`,
        severity: DiagnosticSeverity.Error,
        code: 'expected-select-case-expression'
    }),
    expectedCaseValue: (after: string) => ({
        message: `Expected a case value after '${after}'`,
        severity: DiagnosticSeverity.Error,
        code: 'expected-case-value'
    }),
    statementBeforeFirstCase: () => ({
        message: `Statements are not allowed between 'select case' and the first 'case'`,
        severity: DiagnosticSeverity.Error,
        code: 'statement-before-first-case'
    }),
    caseElseMustBeLast: () => ({
        message: `'case else' must be the last case in a 'select case' statement`,
        severity: DiagnosticSeverity.Error,
        code: 'case-else-must-be-last'
    }),
    duplicateCaseElse: () => ({
        message: `A 'select case' statement may only have one 'case else'`,
        severity: DiagnosticSeverity.Error,
        code: 'duplicate-case-else'
    }),
    caseOutsideSelectCase: () => ({
        message: `'case' can only be used inside a 'select case' statement`,
        severity: DiagnosticSeverity.Error,
        code: 'case-outside-select-case'
    }),
    endSelectWithoutSelectCase: () => ({
        message: `Found 'end select' without a matching 'select case'`,
        severity: DiagnosticSeverity.Error,
        code: 'end-select-without-select-case'
    }),
    duplicateCaseValue: (value: string, line: number) => ({
        message: `Duplicate case value '${value}'. The case on line ${line} always matches first, so this value is unreachable`,
        severity: DiagnosticSeverity.Warning,
        code: 'duplicate-case-value'
    }),
    caseValueTypeMismatch: (actualType: string, expectedType: string) => ({
        message: `Case value is a ${actualType} but this 'select case' compares against a ${expectedType}. Comparing mismatched types with '=' causes a 'Type Mismatch' crash at runtime`,
        severity: DiagnosticSeverity.Warning,
        code: 'case-value-type-mismatch'
    }),
    emptyCaseDoesNotFallThrough: () => ({
        message: `Empty case does nothing: cases do not fall through to the next case. To share one body, list the values together (i.e. 'case 1, 2'), or add 'exit select' if doing nothing is intended`,
        severity: DiagnosticSeverity.Warning,
        code: 'empty-case-does-not-fall-through'
    }),
    selectCaseHasNoCases: () => ({
        message: `'select case' statement has no cases`,
        severity: DiagnosticSeverity.Warning,
        code: 'select-case-has-no-cases'
    }),
    /**
     * @param enumName the name of the enum the `select case` subject belongs to
     * @param missingMembers the names of the enum members that no case handles
     */
    selectCaseMissingEnumMembers: (enumName: string, missingMembers: string[]) => ({
        message: `'select case' on '${enumName}' does not handle: ${[].concat(missingMembers ?? []).join(', ')}`,
        severity: DiagnosticSeverity.Warning,
        code: 'select-case-missing-enum-members'
    }),
    caseValueEnumMismatch: (actualEnumName: string, expectedEnumName: string) => ({
        message: `Case value is a member of enum '${actualEnumName}' but this 'select case' compares against enum '${expectedEnumName}'`,
        severity: DiagnosticSeverity.Warning,
        code: 'case-value-enum-mismatch'
    }),
    exitSelectOutsideSelectCase: () => ({
        message: `'exit select' can only be used inside a 'select case' statement`,
        severity: DiagnosticSeverity.Error,
        code: 'exit-select-outside-select-case'
    }),
    exitSelectInLoop: () => ({
        message: `'exit select' cannot be used inside a loop within a case. Use 'exit for' or 'exit while' to leave the loop first`,
        severity: DiagnosticSeverity.Error,
        code: 'exit-select-in-loop'
    }),
    tooManyPrintItems: (count: number, max: number) => ({
        message: `Print statement has ${count} expressions (commas count too), max is ${max}.`,
        severity: DiagnosticSeverity.Error,
        code: 'exceeds-max-print-items'
    }),
    /**
     * @param actual the number of variables found in the function
     * @param max the maximum number of variables Roku allows in a single function
     */
    tooManyFunctionVariables: (actual: number, max: number) => ({
        message: `Function has too many variables: ${actual} found, but Roku allows at most ${max} per function (parameters count toward this limit).`,
        severity: DiagnosticSeverity.Error,
        code: 'exceeds-max-variable-count'
    }),
    /**
     * @param count the number of distinct literals of this type found in the file
     * @param typeName the literal type, one of `integer`, `string`, `float`, `double`, or `longinteger`
     * @param max the maximum number of distinct literals of one type Roku allows in a single file
     */
    tooManyLiterals: (count: number, typeName: string, max: number) => ({
        message: `File has ${count} distinct ${typeName} literals, max is ${max}.`,
        severity: DiagnosticSeverity.Error,
        code: 'exceeds-max-literal-count'
    }),
    labelInTryBlock: (name = '') => ({
        message: `Label '${name}' cannot be declared inside a 'try' block`,
        severity: DiagnosticSeverity.Error,
        code: 'label-in-try'
    }),
    duplicateLabel: (name = '') => ({
        message: `Label '${name}' is already declared in this function`,
        severity: DiagnosticSeverity.Error,
        code: 'duplicate-label'
    }),
    labelNotFound: (name = '') => ({
        message: `Cannot find label '${name}' in this function`,
        severity: DiagnosticSeverity.Error,
        code: 'label-not-found'
    }),
    gotoIntoForLoop: (name = '') => ({
        message: `'goto ${name}' jumps into a 'for' loop from outside it, which skips the loop setup`,
        severity: DiagnosticSeverity.Warning,
        code: 'goto-into-for-loop'
    }),
    /**
     * The body of an `#if` / `#else if` / `#else` branch that is not compiled with the current constants.
     * Reported as a hint with the `Unnecessary` tag so editors fade it instead of underlining it.
     */
    inactiveConditionalCompileBranch: () => ({
        message: 'Inactive conditional compile branch: this code is not compiled with the current constants',
        severity: DiagnosticSeverity.Hint,
        tags: [DiagnosticTag.Unnecessary],
        code: 'inactive-conditional-compile-branch'
    }),
    /**
     * Code that control flow can never reach. Reported as a hint with the `Unnecessary` tag so editors fade it instead of underlining it.
     * @param message the complete message, which names why the code is unreachable
     */
    unreachableCode: (message = 'Unreachable code') => ({
        message: message,
        severity: DiagnosticSeverity.Hint,
        tags: [DiagnosticTag.Unnecessary],
        code: 'unreachable-code'
    }),
    /**
     * A regex literal pattern that PCRE (the engine behind `roRegex`) would fail to compile
     * @param reason why the pattern is invalid (i.e. `missing closing ')' for group`)
     */
    invalidRegexPattern: (reason: string) => ({
        message: `Invalid regular expression: ${reason}`,
        severity: DiagnosticSeverity.Error,
        code: 'invalid-regex-pattern'
    }),
    unknownRegexFlag: (flag: string) => ({
        message: `Unknown regular expression flag '${flag}'. roRegex only supports 'i', 'm', 's', and 'x'`,
        severity: DiagnosticSeverity.Warning,
        code: 'unknown-regex-flag'
    }),
    /**
     * The function name passed as the callback to `observeField`/`observeFieldScoped` doesn't exist in the component
     * @param callbackName the callback name as written in the string literal
     * @param componentName the name of the component whose scope was searched
     * @param suggestedName the name the function actually has at runtime, when the callback was written with its namespaced name (i.e. `alpha_onChange` for `alpha.onChange`)
     */
    observerCallbackNotFound: (callbackName: string, componentName: string, suggestedName?: string) => ({
        message: `Cannot find function '${callbackName}' to use as an observer callback in component '${componentName}'` +
            (suggestedName ? `. Namespaced functions must be referenced by their transpiled name: '${suggestedName}'` : ''),
        severity: DiagnosticSeverity.Warning,
        code: 'observer-callback-not-found'
    }),
    /**
     * A parameter has both a type designator (i.e. `name$`) and an `as` type that isn't the designator's type, which fails to compile on device
     * @param paramName the parameter name, including its designator (i.e. `name$`)
     * @param designatorType the type the designator implies (i.e. `string`)
     * @param declaredType the type written after `as`
     */
    typeDesignatorMismatch: (paramName: string, designatorType: string, declaredType: string) => ({
        message: `Parameter '${paramName}' is declared 'as ${declaredType}', but its type designator makes it '${designatorType}'. Use 'as ${designatorType}' or remove the type designator`,
        data: {
            designatorType: designatorType,
            declaredType: declaredType
        },
        severity: DiagnosticSeverity.Error,
        code: 'type-designator-mismatch'
    }),
    tooManyGotoLabels: (count: number, max: number) => ({
        message: `Function has ${count} labels used by goto, max is ${max}.`,
        severity: DiagnosticSeverity.Error,
        code: 'exceeds-max-goto-label-count'
    }),
    /**
     * A component field's custom type has no matching SceneGraph field type (i.e. a class, function or `double`), so the field can't be transpiled
     * @param typeName the type as written in the field's `type` attribute
     * @param notStorable a function or class found deeper inside the type (i.e. a member of a member), which can't be stored in a node field
     * @param replacement a built-in interface in the type (i.e. `ifAssociativeArray`) and what to use instead
     */
    xmlFieldTypeNotSupported: (typeName: string, notStorable?: TypeNotStorableInField, replacement?: FieldTypeReplacement) => {
        let reason = 'it has no matching SceneGraph field type';
        if (notStorable) {
            reason = `'${notStorable.path}' is a ${notStorable.kind}, and ${notStorable.kind === 'function' ? 'functions' : 'classes'} cannot be stored in a node field`;
        } else if (replacement) {
            reason = `'${replacement.interfaceName}' only describes methods, not a kind of value. Use ${replacement.replacement} instead`;
        }
        return {
            message: `Type '${typeName}' cannot be used as a field type because ${reason}`,
            severity: DiagnosticSeverity.Error,
            code: 'unsupported-field-type'
        };
    },
    /**
     * Assigning to a member of an associative array read from a node field. Reading the field returns a copy, so the assignment is discarded
     * @param fieldName the name of the node field (i.e. `metadata`)
     */
    nodeFieldAssociativeArrayMemberAssignmentHasNoEffect: (fieldName: string) => ({
        message: `Assignment has no effect: '${fieldName}' is an associative array field on a node, and reading it returns a copy. Read it into a local variable, modify it, then assign it back to the node`,
        severity: DiagnosticSeverity.Warning,
        code: 'node-field-aa-member-assignment-no-effect'
    }),
    /**
     * An index signature was declared without a value type (i.e. `[key as string]`)
     */
    indexSignatureMissingValueType: () => ({
        message: `Index signature requires a value type, i.e. '[key as string] as <type>'`,
        severity: DiagnosticSeverity.Error,
        code: 'index-signature-missing-value-type'
    }),
    /**
     * An index signature was prefixed with `optional`. Index signatures already match zero or more members
     */
    indexSignatureCannotBeOptional: () => ({
        message: `Index signatures cannot be optional`,
        severity: DiagnosticSeverity.Error,
        code: 'index-signature-optional-not-allowed'
    }),
    /**
     * More than one index signature was declared on the same interface or inline interface type
     */
    duplicateIndexSignature: () => ({
        message: `An interface can only have one index signature`,
        severity: DiagnosticSeverity.Error,
        code: 'duplicate-index-signature'
    }),
    /**
     * The key type of an index signature was not `string`
     */
    indexSignatureKeyTypeNotSupported: (keyTypeString: string) => ({
        message: `Index signature key type '${keyTypeString}' is not supported. Only 'string' keys are allowed`,
        severity: DiagnosticSeverity.Error,
        code: 'index-signature-key-type-not-supported'
    }),
    /**
     * A member's type does not fit the value type of the index signature that applies to its interface
     */
    memberIncompatibleWithIndexSignature: (memberName: string, memberTypeString: string, valueTypeString: string, declaringTypeName?: string) => ({
        message: `Member '${memberName}' of type '${memberTypeString}'${declaringTypeName ? ` inherited from '${declaringTypeName}'` : ''} is not compatible with index signature type '${valueTypeString}'`,
        severity: DiagnosticSeverity.Error,
        code: 'member-incompatible-with-index-signature'
    }),
    /**
     * The value type of an interface's index signature is not assignable to the value type of the signature it inherits
     * (declared by any ancestor, named by `declaringInterfaceName`)
     */
    indexSignatureIncompatibleWithParent: (valueTypeString: string, inheritedValueTypeString: string, declaringInterfaceName?: string) => ({
        message: `Index signature type '${valueTypeString}' is not compatible with the index signature type '${inheritedValueTypeString}'${declaringInterfaceName ? ` inherited from '${declaringInterfaceName}'` : ' of a parent interface'}`,
        severity: DiagnosticSeverity.Error,
        code: 'index-signature-incompatible-with-parent'
    }),
    /**
     * The parent of an interface is not an interface type (a primitive, enum, union, array, class, etc.)
     * @param parentTypeString the parent as written in the source (`IntAlias`, `Ns.Thing`, `integer[]`)
     * @param isDynamicAlias is the parent a type alias that resolves to `dynamic`? (only the `dynamic` keyword itself is allowed)
     */
    interfaceParentMustBeInterface: (parentTypeString: string, isDynamicAlias = false) => ({
        message: `An interface can only extend an interface type, but '${parentTypeString}' is not one` +
            (isDynamicAlias ? `. Use 'extends dynamic' or declare '[key as string] as dynamic' instead` : ''),
        severity: DiagnosticSeverity.Error,
        code: 'interface-parent-must-be-interface'
    }),
    /**
     * The parent of a class is not a class
     * @param parentTypeString the parent as written in the source (`IntAlias`, `Ns.Thing`, `integer[]`)
     */
    classParentMustBeClass: (parentTypeString: string) => ({
        message: `A class can only extend a class, but '${parentTypeString}' is not one`,
        severity: DiagnosticSeverity.Error,
        code: 'class-parent-must-be-class'
    }),
    /**
     * A top-level function uses a name the Roku OS reserves for system services implemented in BrightScript.
     * Without the required manifest entries and credentials, the device aborts compilation and exits with EXIT_APP_ERROR.
     */
    reservedFunctionName: (name: string) => ({
        message: `Function name '${name}' is reserved by Roku`,
        severity: DiagnosticSeverity.Error,
        code: 'reserved-function-name'
    }),
    /**
     * An annotation is used that has not been declared by any plugin
     */
    cannotFindAnnotation: (name: string) => ({
        message: `Cannot find annotation '${name}'`,
        data: {
            name: name
        },
        severity: DiagnosticSeverity.Error,
        code: 'cannot-find-annotation'
    }),
    /**
     * A non-literal value was found where only literals are allowed (i.e. annotation arguments)
     */
    expectedLiteralValue: (context: string, value: string) => ({
        message: `Expected literal value ${context}, but found '${value}'`,
        severity: DiagnosticSeverity.Error,
        code: 'expected-literal-value'
    })
};
export const defaultMaximumTruncationLength = 160;

export function typeCompatibilityMessage(actualTypeString: string, expectedTypeString: string, data: TypeCompatibilityData) {
    let message = '';
    if (!data) {
        return message;
    }
    actualTypeString = data?.actualType?.toString() ?? actualTypeString;
    expectedTypeString = data?.expectedType?.toString() ?? expectedTypeString;

    if (data?.missingFields?.length > 0) {
        message = `\n    Type '${actualTypeString}' is missing the following members of type '${expectedTypeString}': ` + util.truncate({
            leadingText: ``,
            trailingText: '',
            itemSeparator: ', ',
            items: data.missingFields,
            partBuilder: (x) => x.name,
            maxLength: defaultMaximumTruncationLength
        });
    } else if (data?.fieldMismatches?.length > 0) {
        message = '. ' + util.truncate({
            leadingText: `Type '${actualTypeString}' has incompatible members:`,
            items: data.fieldMismatches,
            itemSeparator: '',
            partBuilder: (x) => `\n    member "${x.name}" should be '${x.expectedType}' but is '${x.actualType}'`,
            maxLength: defaultMaximumTruncationLength
        });
    } else if (data?.indexSignatureMismatch) {
        message = `. Type '${actualTypeString}' has an incompatible index signature:`;
        message += `\n    index signature should be '${data.indexSignatureMismatch.expectedType}' but is '${data.indexSignatureMismatch.actualType}'`;
    } else if (data?.actualParamCount !== data?.expectedParamCount) {
        message = `. Type '${expectedTypeString}' requires ${data.expectedParamCount} parameter${data.expectedParamCount === 1 ? '' : 's'} but '${actualTypeString}' has ${data.actualParamCount}`;
    } else if (data?.parameterMismatches?.length > 0) {
        message = '. ' + util.truncate({
            leadingText: `Type '${actualTypeString}' has incompatible parameters:`,
            items: data.parameterMismatches,
            itemSeparator: '',
            partBuilder: (x) => {
                let pExpected = x.data?.expectedType?.toString() ?? 'dynamic';
                let pActual = x.data?.actualType?.toString() ?? 'dynamic';

                if (x.expectedOptional !== x.actualOptional) {
                    pExpected += x.expectedOptional ? '?' : '';
                    pActual += x.actualOptional ? '?' : '';
                }
                return `\n    parameter ${x.index + 1} should be '${pExpected}' but is '${pActual}'`;
            },
            maxLength: defaultMaximumTruncationLength
        });
    } else if (data?.returnTypeMismatch?.actualType && data.returnTypeMismatch?.expectedType) {
        message = `. Type '${actualTypeString}' has incompatible return type:`;
        message += `\n    return type should be '${data.returnTypeMismatch?.expectedType}' but is '${data?.returnTypeMismatch?.actualType}'`;
    } else if (data?.expectedVariadic !== data?.actualVariadic) {
        const shouldMsg = data.expectedVariadic ? 'should' : 'should not';
        message = `. Type '${actualTypeString}' ${shouldMsg} be variadic`;
    }
    if (data?.typesMissingIndexSignature?.length > 0) {
        const missingSignatureLine = `Index signature is missing in type ${data.typesMissingIndexSignature.map(type => `'${type}'`).join(', ')}`;
        message += message ? `\n    ${missingSignatureLine}` : `. ${missingSignatureLine}`;
    }
    return message;
}

function getPossibilitiesString(possibilities: string[] | string) {
    if (!Array.isArray(possibilities)) {
        return `'${possibilities}'`;
    }
    if (possibilities.length === 1) {
        return `'${possibilities}'`;

    }
    let result = '';
    for (let i = 0; i < possibilities.length; i++) {
        result += `'${possibilities[i]}'`;
        if (i < possibilities.length - 2) {
            result += ', ';
        } else if (i < possibilities.length - 1) {
            result += ' or ';
        }
    }
    return result;
}

export function incompatibleSymbolMessage(symbolName: string, options: { scopes?: string[]; isUnion?: boolean; data?: TypeCompatibilityData }) {
    let message = '';
    const data = options.data;
    if (options.scopes?.length > 0) {
        message += ` across these scopes: ${options.scopes.join(', ')}`;
    }
    if (options.isUnion) {
        message += ` in union`;
    }
    const actualTypeString = data?.actualType?.toString();
    const expectedTypeString = data?.expectedType?.toString();
    if (data && actualTypeString && expectedTypeString) {
        message += typeCompatibilityMessage(actualTypeString, expectedTypeString, data);
    }
    return message;
}

export type AvailabilityAxis = 'os' | 'rsg';

function formatAvailabilityAxis(axis: AvailabilityAxis, version: string): string {
    return axis === 'os' ? `Roku OS ${version}` : `rsg_version=${version}`;
}

export const DiagnosticCodeMap = {} as Record<keyof (typeof DiagnosticMessages), string>;
export const DiagnosticLegacyCodeMap = {} as Record<keyof (typeof DiagnosticMessages), number>;
export let diagnosticCodes = [] as DiagnosticCode[];
for (let key in DiagnosticMessages) {
    const typedKey = key as keyof typeof DiagnosticMessages;
    //every factory returns an object with `code`/`legacyCode` properties regardless of its specific (possibly required)
    //arguments, so it's safe to call each one with no arguments purely to read those codes off the result
    const getCodes = DiagnosticMessages[typedKey] as () => { code: string; legacyCode?: number };
    const codes = getCodes();
    diagnosticCodes.push(codes.code);
    diagnosticCodes.push(codes.legacyCode);
    DiagnosticCodeMap[typedKey] = codes.code;
    DiagnosticLegacyCodeMap[typedKey] = codes.legacyCode;
}

export interface DiagnosticInfo {
    message: string;
    legacyCode: number;
    severity: DiagnosticSeverity;
}

/**
 * Provides easy type support for the return value of any DiagnosticMessage function.
 * The second type parameter is optional, but allows plugins to pass in their own
 * DiagnosticMessages-like object in order to get the same type support
 */
export type DiagnosticMessageType<K extends keyof D, D extends Record<string, (...args: any) => any> = typeof DiagnosticMessages> =
    ReturnType<D[K]> &
    //include the missing properties from BsDiagnostic
    Pick<BsDiagnostic, 'code' | 'location' | 'relatedInformation' | 'tags'>;

/**
 * Refines a diagnostic to its concrete `DiagnosticMessageType<K>` shape (including the typed `data`
 * payload) when its code matches `DiagnosticCodeMap[key]`.
 */
export function isDiagnosticOfType<K extends keyof typeof DiagnosticMessages>(
    diagnostic: { code?: number | string },
    key: K
): diagnostic is DiagnosticMessageType<K> {
    return diagnostic.code === DiagnosticCodeMap[key];
}
