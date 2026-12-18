/* eslint no-template-curly-in-string: 0 */
import { expect } from '../chai-config.spec';
import { Parser, ParseMode } from './Parser';
import { isAssignmentStatement, isCallExpression, isFunctionStatement, isLiteralExpression } from '../astUtils/reflection';
import type { AssignmentStatement, Body, FunctionStatement } from './Statement';
import { PrintStatement } from './Statement';
import { util } from '../util';
import type { CallExpression, LiteralExpression } from './Expression';
import { bscFactory } from '../factory/BscFactory';
import { TranspileState } from './TranspileState';
import { TokenKind } from '../lexer/TokenKind';

const brs = bscFactory.ast.brs;
const createToken = brs.createToken.bind(brs) as typeof brs.createToken;
const createIntegerLiteral = brs.createIntegerLiteral.bind(brs) as typeof brs.createIntegerLiteral;
const createStringLiteral = brs.createStringLiteral.bind(brs) as typeof brs.createStringLiteral;

describe('AST toString', () => {
    /**
     * Parse the text, and verify that converting the AST back to a string produces the exact same text.
     * Also verifies the same for a clone of the AST
     */
    function testRoundTrip(text: string, mode: ParseMode = ParseMode.BrighterScript, allowDiagnostics = false) {
        const parser = Parser.parse(text, { mode: mode });
        if (!allowDiagnostics) {
            expect(parser.diagnostics.map(x => x.message)).to.eql([]);
        }
        expect(parser.ast.toString()).to.eql(text);
        expect(parser.ast.clone().toString()).to.eql(text);
    }

    it('handles empty files', () => {
        testRoundTrip(``);
        testRoundTrip(`\n\n  \n`);
        testRoundTrip(`'just a comment`);
    });

    it('handles windows line endings', () => {
        testRoundTrip(`sub main()\r\n    print "hello"\r\nend sub\r\n`);
    });

    it('handles tabs and irregular whitespace', () => {
        testRoundTrip(`sub   main (  a ,b )\n\tprint   a;b\n\t\tx  =  ( a  +b )\nend   sub`);
    });

    it('handles trailing trivia at the end of the file', () => {
        testRoundTrip(`
            sub main()
            end sub
            'trailing comment

        `);
    });

    it('handles code without a trailing newline', () => {
        testRoundTrip(`sub main()\nend sub`);
    });

    it('handles uppercase keywords', () => {
        testRoundTrip(`
            SUB MAIN()
                IF TRUE THEN
                    PRINT "HELLO"
                END IF
            END SUB
        `, ParseMode.BrightScript);
    });

    describe('UnaryExpression', () => {
        it('preserves spacing for unary minus', () => {
            testRoundTrip(`
                sub test()
                    x = -5
                    y = -foo
                    z = -  5
                    w = +5
                end sub
            `);
        });

        it('handles `not`', () => {
            testRoundTrip(`
                sub test()
                    result = not true
                    result = not  true
                    result = not(true)
                    x = not not true
                end sub
            `);
        });

        it('handles consecutive unary operators', () => {
            testRoundTrip(`
                sub test()
                    x = - - -5
                    x = -+-5
                end sub
            `);
        });

        it('handles unary within other expressions', () => {
            testRoundTrip(`
                sub test()
                    result = -x + 10
                    foo(-5, not bar)
                    x = -(5 + 3)
                    if not (result > 0)
                        result = 0
                    end if
                end sub
            `);
        });
    });

    describe('BinaryExpression', () => {
        it('preserves whitespace around operators', () => {
            testRoundTrip(`
                sub test()
                    x = 1+2
                    y = 3  +  4
                    result = 1 + 2 * 3 - 4 / 5 \\ 6 mod 7 ^ 8
                    z = a << 1 >> 2
                    b = a and b or c
                    c = a = b
                    d = a <> b
                    e = a < b or a <= b or a > b or a >= b
                end sub
            `);
        });

        it('handles multi-line expressions', () => {
            testRoundTrip(`
                sub test()
                    x = 1 +
                        2 +
                        3
                end sub
            `);
        });
    });

    describe('comments and trivia', () => {
        it('preserves comments in all the places', () => {
            testRoundTrip(`
                'comment 1
                rem comment 2
                REM comment 3
                sub test() 'after sub
                    'this is a comment
                    x = 5 'inline comment

                    'before if
                    if true then 'after then
                        'inside if
                    else 'after else
                        'inside else
                    end if 'after end if
                    'before end sub
                end sub 'after end sub
                'end of file
            `);
        });

        it('preserves blank lines', () => {
            testRoundTrip(`

                sub test()

                    x = 1


                    y = 2

                end sub


            `);
        });

        it('preserves colon statement separators', () => {
            testRoundTrip(`
                sub test()
                    x = 1: y = 2 : z = 3
                    print "a"::print "b"
                end sub
            `);
        });
    });

    describe('functions', () => {
        it('preserves function declarations', () => {
            testRoundTrip(`
                function add(a, b)
                    return a + b
                end function
                function add(a as integer, b as integer) as integer
                    return a + b
                end function
                function greet(name = "World", count = 1 as integer)
                    return "Hello, " + name
                end function
                sub test()
                end sub
                sub test2( )
                end sub
                function noParens() as void
                end function
            `);
        });

        it('preserves anonymous functions', () => {
            testRoundTrip(`
                sub test()
                    callback = function(a, b)
                        return a + b
                    end function
                    doSomething(sub()
                        print "done"
                    end sub)
                    result = (function(x)
                        return x
                    end function)(1)
                end sub
            `);
        });

        it('preserves return statements', () => {
            testRoundTrip(`
                function test()
                    return
                end function
                function test2()
                    return 1 + 2
                end function
            `);
        });
    });

    describe('literals', () => {
        it('preserves all literal types', () => {
            testRoundTrip(`
                sub test()
                    a = "hello world"
                    b = ""
                    c = "with ""escaped"" quotes"
                    d = 42
                    e = 3.14
                    f = &hFF
                    g = &HFF&
                    h = 1.5e10
                    i = 2.5#
                    j = 1!
                    k = 99999999999&
                    l = true
                    m = false
                    n = invalid
                end sub
            `);
        });

        it('preserves array literals', () => {
            testRoundTrip(`
                sub test()
                    a = [1, 2, 3]
                    b = []
                    c = [ ]
                    d = [1,2 ,  3]
                    e = [
                        1,
                        2
                        3
                    ]
                    f = [
                        'comment
                        1 'comment
                        'comment
                        2,
                    ]
                    g = [[1, 2], [3, [4]]]
                end sub
            `);
        });

        it('preserves AA literals', () => {
            testRoundTrip(`
                sub test()
                    a = {}
                    b = { }
                    c = { name: "test", value: 42 }
                    d = {name:"test",value : 42,}
                    e = {
                        'comment
                        name: "test" 'comment
                        "quoted key": 1,
                        nested: {
                            value: [1, 2, 3]
                        }
                        'comment
                    }
                    f = { a: 1 : b: 2 }
                end sub
            `);
        });

        it('preserves computed AA keys', () => {
            testRoundTrip(`
                sub test()
                    a = { [key]: 1, ["other" + "key"] : 2 }
                end sub
            `);
        });

        it('preserves source literals', () => {
            testRoundTrip(`
                sub test()
                    print LINE_NUM
                    print SOURCE_FILE_PATH
                    print SOURCE_LINE_NUM
                    print FUNCTION_NAME
                    print SOURCE_FUNCTION_NAME
                    print SOURCE_LOCATION
                    print PKG_PATH
                    print PKG_LOCATION
                end sub
            `);
        });

        it('preserves regex literals', () => {
            testRoundTrip(`
                sub test()
                    print /123/gi
                    print /a\\/b/
                end sub
            `);
        });
    });

    describe('template strings', () => {
        it('preserves template strings', () => {
            testRoundTrip(`
                sub test()
                    a = \`hello world\`
                    b = \`\`
                    c = \`hello \${name}\`
                    d = \`\${first} \${last}\`
                    e = \`\${ first + "x" }\${last}\`
                    f = \`multi
                        line \${value}
                        string\`
                    g = \`escaped \\\` backtick and \\n newline\`
                    h = \`nested \${\`inner \${value}\`}\`
                end sub
            `);
        });

        it('preserves tagged template strings', () => {
            testRoundTrip(`
                sub test()
                    a = tag\`hello \${name} and \${other}\`
                    b = tag\`\`
                end sub
            `);
        });
    });

    describe('control flow', () => {
        it('preserves if statements', () => {
            testRoundTrip(`
                sub test()
                    if true
                        print "yes"
                    end if
                    if true then
                        print "yes"
                    else
                        print "no"
                    end if
                    if x = 1
                        print "one"
                    else if x = 2 then
                        print "two"
                    elseif x = 3
                        print "three"
                    else
                        print "other"
                    endif
                end sub
            `);
        });

        it('preserves inline if statements', () => {
            testRoundTrip(`
                sub test()
                    if true then print "yes"
                    if true then print "yes" else print "no"
                    if true then x = 1 : y = 2 else x = 2
                    if true then print "a" else if false then print "b" else print "c"
                    if true print "no then"
                end sub
            `, ParseMode.BrightScript);
        });

        it('preserves for loops', () => {
            testRoundTrip(`
                sub test()
                    for i = 0 to 10 step 1
                        print i
                    end for
                    for i = 10 to 0 step -1
                        exit for
                    next
                    for i=0 to 10
                        continue for
                    endfor
                end sub
            `);
        });

        it('preserves for each loops', () => {
            testRoundTrip(`
                sub test()
                    for each item in items
                        print item
                    end for
                    for each item as string in items
                        print item
                    next
                end sub
            `);
        });

        it('preserves while loops', () => {
            testRoundTrip(`
                sub test()
                    while true
                        exit while
                        exitwhile
                        continue while
                    end while
                    while   x < 10
                    endwhile
                end sub
            `);
        });

        it('preserves try/catch/throw', () => {
            testRoundTrip(`
                sub test()
                    try
                        throw "crash"
                    catch e
                        print e
                    end try
                    try
                    catch
                    endtry
                end sub
            `);
        });

        it('preserves goto, labels, end, and stop', () => {
            testRoundTrip(`
                sub test()
                    label1:
                    goto label1
                    stop
                    end
                end sub
            `);
        });
    });

    describe('statements', () => {
        it('preserves print statements', () => {
            testRoundTrip(`
                sub test()
                    print
                    print "a"
                    print "a"; "b", "c"
                    print "a";"b";
                    print "a" "b"
                    ? "question"
                    ?
                    print tab(5) pos(0)
                end sub
            `);
        });

        it('preserves assignments', () => {
            testRoundTrip(`
                sub test()
                    a = 1
                    a += 1
                    a -= 1
                    a *= 2
                    a /= 2
                    a \\= 2
                    a <<= 1
                    a >>= 1
                    a++
                    a--
                    m.a = 1
                    m.a.b += 1
                    m["a"] = 1
                    m.["a"] = 1
                    m[1, 2] = 3
                    m[1] += 1
                    x as integer = 1
                end sub
            `);
        });

        it('preserves dim statements', () => {
            testRoundTrip(`
                sub test()
                    dim a[5]
                    dim b[1, 2 ,3]
                end sub
            `);
        });

        it('preserves library and import statements', () => {
            testRoundTrip(`
                library "v30/bslCore.brs"
                import "pkg:/source/lib.bs"
                import ""
            `);
        });

        it('preserves conditional compile statements', () => {
            testRoundTrip(`
                #const debug = true
                #const other = debug
                sub test()
                    #if debug
                        print "debug"
                    #else if other
                        print "other"
                    #elseif not debug
                        print "not debug"
                    #else
                        print "else"
                    #end if
                    #if false
                        print "inactive"
                    #endif
                    #error this is a message
                end sub
            `, ParseMode.BrighterScript, true);
        });

        it('preserves const statements', () => {
            testRoundTrip(`
                const A = 1
                const B="b"
                namespace alpha
                    const C = [1, 2]
                end namespace
            `);
        });

        it('preserves alias and type statements', () => {
            testRoundTrip(`
                alias l = lib.utils
                type MyType = string or integer
                type Other = { name as string }
            `);
        });

        it('preserves typecast statements', () => {
            testRoundTrip(`
                sub test()
                    typecast m as MyType
                end sub
            `);
        });
    });

    describe('expressions', () => {
        it('preserves call expressions', () => {
            testRoundTrip(`
                sub test()
                    doSomething()
                    add(1, 2, 3)
                    add( 1 ,2 )
                    obj.method1().method2()
                    obj?.method()
                    obj.method?()
                    multiLine(
                        1,
                        2
                    )
                end sub
            `);
        });

        it('preserves dotted and indexed access', () => {
            testRoundTrip(`
                sub test()
                    x = obj.prop.nested
                    x = arr[0]
                    x = arr[0][1]
                    x = arr[1, 2]
                    x = obj?.prop
                    x = arr?[0]
                    x = arr?.[0]
                    x = obj.[0]
                    x = xml@attr
                    x = xml?@attr
                end sub
            `);
        });

        it('preserves callfunc expressions', () => {
            testRoundTrip(`
                sub test()
                    m.node@.someCallfunc()
                    m.node@.someCallfunc(1, 2)
                    m.node@.someCallfunc( 1 ,2 )
                end sub
            `);
        });

        it('preserves new expressions', () => {
            testRoundTrip(`
                sub test()
                    a = new Person()
                    b = new alpha.beta.Person(1, "two")
                end sub
            `);
        });

        it('preserves ternary and null coalescing expressions', () => {
            testRoundTrip(`
                sub test()
                    a = true ? 1 : 2
                    b = true?1:2
                    c = true ? { a: 1 } : { b: 2 }
                    d = a ?? b
                    e = a??b ?? c
                    f = true ? (false ? 1 : 2) : 3
                end sub
            `);
        });

        it('preserves grouping expressions', () => {
            testRoundTrip(`
                sub test()
                    a = (1 + 2) * 3
                    b = ( ( 1 ) )
                end sub
            `);
        });

        it('preserves typecast expressions', () => {
            testRoundTrip(`
                sub test()
                    a = b as string
                    c = (d as integer) + 1
                    e = f as dynamic as string
                end sub
            `);
        });
    });

    describe('types', () => {
        it('preserves complex type expressions', () => {
            testRoundTrip(`
                function test(a as string or integer, b as Person and Employee, c as integer[], d as string[][], e as (string or integer)[]) as void
                end function
                function inline(a as { name as string, age as integer }, b as {
                    optional name as string
                    "quoted key" as integer
                }) as { result as boolean }
                end function
                function typedFunctions(callback as function(string, integer) as boolean, other as sub(a as string)) as function() as void
                end function
            `);
        });
    });

    describe('classes', () => {
        it('preserves classes', () => {
            testRoundTrip(`
                class Movie
                end class
                class Video extends Movie
                    title as string
                    duration = 5
                    public name = "x" as string
                    private secret as integer
                    protected thing
                    optional maybe as string
                    public optional other as string

                    sub new()
                        super()
                    end sub

                    public override function play() as boolean
                        return true
                    end function

                    override sub stop()
                    end sub

                    private function hidden()
                    end function
                end class
                class Namespaced extends alpha.beta.Movie
                end class
            `);
        });

        it('preserves conditional compile blocks in classes', () => {
            testRoundTrip(`
                #const debug = true
                class Movie
                    #if debug
                        name as string
                    #else
                        sub test()
                        end sub
                    #end if
                end class
            `);
        });
    });

    describe('interfaces', () => {
        it('preserves interfaces', () => {
            testRoundTrip(`
                interface IMovie
                end interface
                interface IVideo extends IMovie
                    title as string
                    optional duration as integer
                    function getDuration() as integer
                    optional sub play(speed as float, reverse = false as boolean)
                    function noReturnType()
                end interface
            `);
        });

        it('preserves index signatures', () => {
            testRoundTrip(`
                interface IMap
                    [key as string] as integer
                    count as integer
                end interface
                sub test(a as { name as string, [key as string] as integer, age as integer }, b as {[ k as string ]  as string})
                end sub
            `);
        });

        it('writes inline interface members and index signatures in source order after a clone', () => {
            const text = `sub test(a as {  [key as string] as integer ,name as string,[other as string] as float  })\nend sub`;
            const parser = Parser.parse(text, { mode: ParseMode.BrighterScript });
            expect(parser.ast.toString()).to.eql(text);
            expect(parser.ast.clone().toString()).to.eql(text);
        });
    });

    describe('select case', () => {
        it('preserves select case statements', () => {
            testRoundTrip(`
                sub test(value)
                    select case value  ' the subject
                        case 1, 2 ,3
                            print "small"
                        case 4,
                            5
                            print "medium"
                            exit select
                        case
                            6
                            print "six"
                        case else  'everything else
                            print "big"
                    end select
                    select value
                    case "a" : print "a"
                    end select
                end sub
            `);
        });

        it('preserves select case statements with syntax errors', () => {
            testRoundTrip(`
                sub test(value)
                    select case
                        print "before"
                        case 1,
                    end select
                    select case value
                        case 1
                end sub
            `, ParseMode.BrighterScript, true);
        });
    });

    describe('spread', () => {
        it('preserves spread expressions', () => {
            testRoundTrip(`
                sub test(a, b)
                    c = [... a, ...b]
                    d = { ...a, key: 1, ... b }
                    e = { ...a , ...b,
                        key: 1
                    }
                end sub
            `);
        });

        it('writes AA spread commas after a clone', () => {
            const text = `sub test(a)\n    d = { ...a ,  key: 1 }\nend sub`;
            const parser = Parser.parse(text, { mode: ParseMode.BrighterScript });
            expect(parser.ast.clone().toString()).to.eql(text);
        });
    });

    describe('large files', () => {
        it('does not overflow the call stack for very large functions', function() {
            this.timeout(20_000);
            //spreading more than ~120k items into function arguments overflows the call stack
            const lines = [] as string[];
            for (let i = 0; i < 150_000; i++) {
                lines.push(`    v = ${i}`);
            }
            const text = `sub test()\n${lines.join('\n')}\nend sub\n`;
            const parser = Parser.parse(text, { mode: ParseMode.BrighterScript });
            expect(parser.ast.toString()).to.eql(text);
        });
    });

    describe('enums', () => {
        it('preserves enums', () => {
            testRoundTrip(`
                enum Direction
                    up
                    down = "down"
                    left="left"
                end enum
                enum Numbers
                    one = 1
                    two = -2
                end enum
            `);
        });
    });

    describe('namespaces', () => {
        it('preserves namespaces', () => {
            testRoundTrip(`
                namespace alpha
                end namespace
                namespace alpha.beta.charlie
                    sub test()
                        alpha.beta.charlie.test()
                    end sub
                    class Movie
                    end class
                end namespace
            `);
        });
    });

    describe('annotations', () => {
        it('preserves annotations', () => {
            testRoundTrip(`
                @annotation
                @annotationWithArgs(1, "two", { three: 3 })
                sub test()
                end sub
                @classAnnotation()
                class Movie
                    @fieldAnnotation
                    name as string
                    @methodAnnotation(true)
                    public sub test()
                    end sub
                end class
                namespace alpha
                    @inNamespace
                    function test()
                    end function
                end namespace
            `);
        });
    });

    describe('brightscript mode', () => {
        it('preserves a typical brightscript file', () => {
            testRoundTrip(`
                Library "v30/bslDefender.brs"

                Function Main() as Void
                    screen = CreateObject("roSGScreen")
                    port = CreateObject("roMessagePort")
                    screen.setMessagePort(port)
                    scene = screen.CreateScene("MainScene")
                    screen.show()
                    while(true)
                        msg = wait(0, port)
                        msgType = type(msg)
                        if msgType = "roSGScreenEvent"
                            if msg.isScreenClosed() then return
                        end if
                    end while
                End Function
            `, ParseMode.BrightScript);
        });
    });

    describe('modified ASTs', () => {
        it('reflects changes to tokens', () => {
            const parser = Parser.parse(`
                sub main()
                    name = "bob"
                end sub
            `);
            const assignment = parser.ast.findChild<AssignmentStatement>(isAssignmentStatement);
            (assignment.tokens.name as any).text = 'firstName';
            (assignment.value as LiteralExpression).tokens.value.text = '"alice"';
            expect(parser.ast.toString()).to.eql(`
                sub main()
                    firstName = "alice"
                end sub
            `);
        });

        it('can stringify individual nodes', () => {
            const parser = Parser.parse(`
                sub main()
                    'comment
                    name = "bob"
                end sub
            `);
            const assignment = parser.ast.findChild<AssignmentStatement>(isAssignmentStatement);
            expect(assignment.toString()).to.eql(`\n                    'comment\n                    name = "bob"`);
            expect(assignment.value.toString()).to.eql(` "bob"`);
            expect(parser.ast.findChild(isLiteralExpression).toString()).to.eql(` "bob"`);
        });

        it('includes the eof trivia only for the root body', () => {
            const parser = Parser.parse(`sub main()\nend sub\n'eof comment`);
            expect((parser.ast as Body).tokens.eof).to.exist;
            expect(parser.ast.toString()).to.eql(`sub main()\nend sub\n'eof comment`);
            expect(parser.ast.statements[0].toString()).to.eql(`sub main()\nend sub`);
        });
    });

    describe('plugin-created nodes', () => {
        it('adds default spacing for statements and expressions added by plugins', () => {
            const parser = Parser.parse(`
                sub main()
                    name = "bob"
                end sub
            `);
            const func = parser.ast.findChild<FunctionStatement>(isFunctionStatement);
            const assignment = func.func.body.statements[0] as AssignmentStatement;
            (assignment as any).value = createStringLiteral('alice');
            func.func.body.statements.push(
                new PrintStatement({
                    print: createToken(TokenKind.Print),
                    expressions: [createStringLiteral('added')]
                })
            );
            expect(parser.ast.toString()).to.eql(`
                sub main()
                    name = "alice"
print "added"
                end sub
            `);
        });
    });

    describe('TranspileState', () => {
        const state = new TranspileState('', {});

        it('writes the leading trivia of tokens', () => {
            const token = createToken(TokenKind.Identifier, 'name');
            token.leadingTrivia = [createToken(TokenKind.Newline, '\n'), createToken(TokenKind.Comment, `'comment`), createToken(TokenKind.Whitespace, '  ')];
            expect(state.tokenToSourceNodeWithTrivia(token).toString()).to.eql(`\n'comment  name`);
        });

        it('handles missing and incomplete tokens', () => {
            expect(state.tokenToSourceNodeWithTrivia(undefined)).to.be.undefined;
            expect(state.tokenToSourceNodeWithTrivia({ text: 'name' }).toString()).to.eql('name');
            expect(state.tokenToSourceNodeWithTrivia({ text: 'name', leadingTrivia: null }).toString()).to.eql('name');
            expect(state.tokenToSourceNodeWithTrivia({ text: undefined }).toString()).to.eql('');
        });

        it('skips empty and missing trivia', () => {
            const token = createToken(TokenKind.Identifier, 'name');
            token.leadingTrivia = [undefined, createToken(TokenKind.Whitespace, ''), createToken(TokenKind.Whitespace, ' ')];
            expect(state.tokenToSourceNodeWithTrivia(token).toString()).to.eql(' name');
        });

        it('writes the separator after each node', () => {
            const parsed = Parser.parse('doSomething(1,2)').ast.findChild<CallExpression>(isCallExpression);
            expect(state.nodesToSourceNode(parsed.args, parsed.tokens.commas).toString()).to.eql('1,2');
            expect(state.nodesToSourceNode([createIntegerLiteral('1'), createIntegerLiteral('2')]).toString()).to.eql('12');
        });

        it('only writes default trivia for tokens with no location and no leading trivia', () => {
            expect(state.tokenToSourceNodeWithTrivia(createToken(TokenKind.Equal), ' ').toString()).to.eql(' =');
            expect(state.tokenToSourceNodeWithTrivia(createToken(TokenKind.Equal, '=', util.createLocation(0, 0, 0, 1)), ' ').toString()).to.eql('=');
            expect(state.tokenToSourceNodeWithTrivia(createToken(TokenKind.Equal, ''), ' ').toString()).to.eql('');
            expect(state.tokenToSourceNodeWithTrivia(undefined, ' ')).to.be.undefined;
            expect(state.tokenToSourceNodeWithTrivia({ text: 'name', leadingTrivia: null }, ' ').toString()).to.eql(' name');
        });

        it('writes default separators only between nodes added by plugins', () => {
            const parsed = Parser.parse('doSomething(1,2)').ast.findChild<CallExpression>(isCallExpression);
            expect(state.nodesToSourceNode(parsed.args, parsed.tokens.commas, ', ').toString()).to.eql('1,2');
            expect(state.nodesToSourceNode([createIntegerLiteral('1'), createIntegerLiteral('2')], [], ', ').toString()).to.eql('1, 2');
        });

        it('handles missing lists and undefined nodes in lists', () => {
            expect(state.statementsToSourceNode(undefined).toString()).to.eql('');
            expect(state.nodesToSourceNode(undefined).toString()).to.eql('');
            expect(state.nodesToSourceNode([createIntegerLiteral('1'), undefined, createIntegerLiteral('2')]).toString()).to.eql('12');
        });

        it('includes annotations when writing nodes', () => {
            const func = Parser.parse('@one\n@two()\nsub main()\nend sub', { mode: ParseMode.BrighterScript }).ast.statements[0];
            expect(func.annotations).to.be.lengthOf(2);
            expect(state.nodeToSourceNode(func).toString()).to.eql('@one\n@two()\nsub main()\nend sub');
            expect(func.toString()).to.eql('@one\n@two()\nsub main()\nend sub');
        });
    });
});

