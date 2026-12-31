import { expect } from '../../chai-config.spec';
import { Program } from '../../Program';
import { standardizePath as s, util } from '../../util';
let rootDir = s`${process.cwd()}/rootDir`;
import { createSandbox } from 'sinon';
import { ReferencesProvider } from './ReferencesProvider';
import type { Location, Position } from 'vscode-languageserver-protocol';
import type { ProvideReferencesEvent } from '../../interfaces';
import type { BscFile } from '../../files/BscFile';
import type { BrsFile } from '../../files/BrsFile';
import type { XmlFile } from '../../files/XmlFile';
import { URI } from 'vscode-uri';
const sinon = createSandbox();

describe('ReferencesProvider', () => {
    let program: Program;
    beforeEach(() => {
        program = new Program({
            rootDir: rootDir
        });
        sinon.restore();
    });

    afterEach(() => {
        program.dispose();
        sinon.restore();
    });

    it('handles unknown file type', () => {
        const result = new ReferencesProvider({
            program: program,
            file: undefined,
            position: util.createPosition(1, 2),
            references: []
        }).process();
        expect(result).to.eql([]);
    });

    it('finds references for variables in same function', () => {
        const file = program.setFile('source/main.brs', `
            sub main()
                name = "John"
                print name
                name = name + " Doe"
            end sub
        `);
        expect(
            util.sortByRange(
                program.getReferences('source/main.brs', util.createPosition(3, 25))
            ).map(locationToString)
        ).to.eql([
            s`${file.srcPath}:2:16-2:20`,
            s`${file.srcPath}:3:22-3:26`,
            s`${file.srcPath}:4:16-4:20`,
            s`${file.srcPath}:4:23-4:27`
        ]);
    });

    it('returns empty results when the file does not exist', () => {
        //master returned null here; v1's `getReferences` is typed `Location[]` and always returns
        //an array, so plugins still get their provideReferences events for an unknown file
        expect(
            program.getReferences('source/not-there.brs', util.createPosition(1, 1))
        ).to.eql([]);
    });

    it('returns empty results when there is no token at the given position', () => {
        program.setFile('source/main.brs', `
            sub main()
                name = "John"
            end sub
        `);
        //the cursor is way past the end of the line, so there's no token there
        expect(
            program.getReferences('source/main.brs', util.createPosition(2, 500))
        ).to.eql([]);
    });

    it('finds references across multiple files in the same scope', () => {
        const mainFile = program.setFile('source/main.brs', `
            sub main()
                alpha = 1
                print alpha
            end sub
        `);
        const utilFile = program.setFile('source/util.brs', `
            sub helper()
                alpha = 2
                print alpha
            end sub
        `);
        program.validate();
        expect(
            util.sortByRange(
                program.getReferences('source/main.brs', util.createPosition(2, 17))
            ).map(locationToString).sort()
        ).to.eql([
            s`${mainFile.srcPath}:2:16-2:21`,
            s`${mainFile.srcPath}:3:22-3:27`,
            s`${utilFile.srcPath}:2:16-2:21`,
            s`${utilFile.srcPath}:3:22-3:27`
        ].sort());
    });

    it('does not return duplicates when the file is included in multiple scopes', () => {
        const file = program.setFile('source/lib.brs', `
            sub sharedFunc()
                thing = 1
                print thing
            end sub
        `);
        //include the same file in two separate component scopes, plus the source scope
        program.setFile('components/A.xml', `
            <component name="A" extends="Group">
                <script uri="pkg:/source/lib.brs" />
            </component>
        `);
        program.setFile('components/B.xml', `
            <component name="B" extends="Group">
                <script uri="pkg:/source/lib.brs" />
            </component>
        `);
        program.validate();
        expect(
            util.sortByRange(
                program.getReferences('source/lib.brs', util.createPosition(2, 17))
            ).map(locationToString)
        ).to.eql([
            s`${file.srcPath}:2:16-2:21`,
            s`${file.srcPath}:3:22-3:27`
        ]);
    });

    it('finds references from files that are unique to each scope', () => {
        //this file lives in both component scopes, and is where the request is triggered
        const commonFile = program.setFile('source/common.brs', `
            sub common()
                alpha = 0
            end sub
        `);
        //this file is only present in the A scope
        const onlyAFile = program.setFile('components/onlyA.brs', `
            sub onlyA()
                print alpha
            end sub
        `);
        //this file is only present in the B scope
        const onlyBFile = program.setFile('components/onlyB.brs', `
            sub onlyB()
                print alpha
            end sub
        `);
        program.setFile('components/A.xml', `
            <component name="A" extends="Group">
                <script uri="pkg:/source/common.brs" />
                <script uri="pkg:/components/onlyA.brs" />
            </component>
        `);
        program.setFile('components/B.xml', `
            <component name="B" extends="Group">
                <script uri="pkg:/source/common.brs" />
                <script uri="pkg:/components/onlyB.brs" />
            </component>
        `);
        program.validate();
        //every scope-specific reference must be included exactly once. Deduplicating the
        //cross-scope file walk must not discard references only reachable through one scope
        expect(
            util.sortByRange(
                program.getReferences('source/common.brs', util.createPosition(2, 17))
            ).map(locationToString).sort()
        ).to.eql([
            s`${commonFile.srcPath}:2:16-2:21`,
            s`${onlyAFile.srcPath}:2:22-2:27`,
            s`${onlyBFile.srcPath}:2:22-2:27`
        ].sort());
    });

    it('matches references case insensitively', () => {
        const file = program.setFile('source/main.brs', `
            sub main()
                Name = "John"
                print NAME
                print name
            end sub
        `);
        expect(
            util.sortByRange(
                program.getReferences('source/main.brs', util.createPosition(2, 17))
            ).map(locationToString)
        ).to.eql([
            s`${file.srcPath}:2:16-2:20`,
            s`${file.srcPath}:3:22-3:26`,
            s`${file.srcPath}:4:22-4:26`
        ]);
    });

    it('finds references to a function parameter', () => {
        const file = program.setFile('source/main.brs', `
            sub main(greeting as string)
                print greeting
                greeting = "hi"
            end sub
        `);
        expect(
            util.sortByRange(
                program.getReferences('source/main.brs', util.createPosition(2, 24))
            ).map(locationToString)
        ).to.eql([
            s`${file.srcPath}:2:22-2:30`,
            s`${file.srcPath}:3:16-3:24`
        ]);
    });

    it('emits the before/provide/after plugin events in order', () => {
        program.setFile('source/main.brs', `
            sub main()
                name = "John"
                print name
            end sub
        `);
        const events: string[] = [];
        program.plugins.add({
            name: 'test-plugin',
            beforeProvideReferences: () => {
                events.push('before');
            },
            provideReferences: () => {
                events.push('provide');
            },
            afterProvideReferences: () => {
                events.push('after');
            }
        });
        program.getReferences('source/main.brs', util.createPosition(3, 25));
        expect(events).to.eql(['before', 'provide', 'after']);
    });

    it('allows a plugin to contribute additional references', () => {
        const file = program.setFile('source/main.brs', `
            sub main()
                name = "John"
            end sub
        `);
        program.plugins.add({
            name: 'test-plugin',
            provideReferences: (event) => {
                event.references.push(
                    util.createLocationFromRange(util.pathToUri(file.srcPath), util.createRange(9, 9, 9, 14))
                );
            }
        });
        expect(
            util.sortByRange(
                program.getReferences('source/main.brs', util.createPosition(2, 17))
            ).map(locationToString)
        ).to.eql([
            s`${file.srcPath}:2:16-2:20`,
            s`${file.srcPath}:9:9-9:14`
        ]);
    });

    it('allows a plugin to sanitize references in afterProvideReferences', () => {
        program.setFile('source/main.brs', `
            sub main()
                name = "John"
                print name
            end sub
        `);
        program.plugins.add({
            name: 'test-plugin',
            afterProvideReferences: (event) => {
                //drop everything
                event.references.splice(0, event.references.length);
            }
        });
        expect(
            program.getReferences('source/main.brs', util.createPosition(3, 25))
        ).to.eql([]);
    });

    it('returns empty results for an xml file', () => {
        program.setFile('components/A.xml', `
            <component name="A" extends="Group">
            </component>
        `);
        expect(
            program.getReferences('components/A.xml', util.createPosition(1, 30))
        ).to.eql([]);
    });

    describe('plugin events', () => {
        it('passes the program, file, and position to every hook', () => {
            const file = program.setFile('source/main.brs', `
                sub main()
                    name = "John"
                end sub
            `);
            const position = util.createPosition(2, 21);
            const seen: Array<{ hook: string; program: Program; file: any; position: any }> = [];
            const record = (hook: string) => (event: ProvideReferencesEvent) => {
                seen.push({ hook: hook, program: event.program, file: event.file, position: event.position });
            };
            program.plugins.add({
                name: 'test-plugin',
                beforeProvideReferences: record('before'),
                provideReferences: record('provide'),
                afterProvideReferences: record('after')
            });
            program.getReferences('source/main.brs', position);
            expect(seen).to.eql(['before', 'provide', 'after'].map(hook => ({
                hook: hook,
                program: program,
                file: file,
                position: position
            })));
        });

        it('passes the same event object to every hook', () => {
            program.setFile('source/main.brs', `
                sub main()
                end sub
            `);
            const events: ProvideReferencesEvent[] = [];
            program.plugins.add({
                name: 'test-plugin',
                beforeProvideReferences: (event) => {
                    events.push(event);
                },
                provideReferences: (event) => {
                    events.push(event);
                },
                afterProvideReferences: (event) => {
                    events.push(event);
                }
            });
            program.getReferences('source/main.brs', util.createPosition(1, 20));
            expect(events).to.be.lengthOf(3);
            expect(events[1]).to.equal(events[0]);
            expect(events[2]).to.equal(events[0]);
        });

        it('fires the hooks with an undefined file when the file is not in the program', () => {
            const files: any[] = [];
            program.plugins.add({
                name: 'test-plugin',
                provideReferences: (event) => {
                    files.push(event.file);
                    event.references.push(
                        util.createLocationFromRange('file:///virtual.brs', util.createRange(1, 2, 3, 4))
                    );
                }
            });
            expect(
                program.getReferences('source/not-there.brs', util.createPosition(1, 1))
            ).to.eql([
                util.createLocationFromRange('file:///virtual.brs', util.createRange(1, 2, 3, 4))
            ]);
            expect(files).to.eql([undefined]);
        });

        it('runs plugin provideReferences handlers before the built-in references are added', () => {
            const file = program.setFile('source/main.brs', `
                sub main()
                    name = "John"
                    print name
                end sub
            `);
            let countDuringProvide: number;
            let countDuringAfter: number;
            program.plugins.add({
                name: 'test-plugin',
                provideReferences: (event) => {
                    countDuringProvide = event.references.length;
                },
                afterProvideReferences: (event) => {
                    countDuringAfter = event.references.length;
                }
            });
            const result = program.getReferences('source/main.brs', util.createPosition(3, 27));
            //BscPlugin does its work in `afterProvideReferences`, and is registered first, so plugins see its results in their own `after` handler
            expect(countDuringProvide).to.eql(0);
            expect(countDuringAfter).to.eql(2);
            expect(result.map(locationToString)).to.eql([
                s`${file.srcPath}:2:20-2:24`,
                s`${file.srcPath}:3:26-3:30`
            ]);
        });

        it('collects references from multiple plugins in registration order', () => {
            program.setFile('source/main.brs', `
                sub main()
                end sub
            `);
            program.plugins.add({
                name: 'plugin-a',
                provideReferences: (event) => {
                    event.references.push(util.createLocationFromRange('file:///a.brs', util.createRange(0, 0, 0, 1)));
                }
            });
            program.plugins.add({
                name: 'plugin-b',
                provideReferences: (event) => {
                    event.references.push(util.createLocationFromRange('file:///b.brs', util.createRange(0, 0, 0, 1)));
                }
            });
            //on the `sub` keyword, so the built-in provider finds nothing
            expect(
                program.getReferences('source/main.brs', util.createPosition(1, 17)).map(x => x.uri)
            ).to.eql([
                'file:///a.brs',
                'file:///b.brs'
            ]);
        });

        it('allows a plugin to filter out specific built-in references in afterProvideReferences', () => {
            const mainFile = program.setFile('source/main.brs', `
                sub main()
                    alpha = 1
                end sub
            `);
            program.setFile('source/vendor.brs', `
                sub vendor()
                    alpha = 2
                end sub
            `);
            program.validate();
            program.plugins.add({
                name: 'test-plugin',
                afterProvideReferences: (event) => {
                    //hide references that live in vendor files
                    for (let i = event.references.length - 1; i >= 0; i--) {
                        if (event.references[i].uri.toLowerCase().includes('vendor')) {
                            event.references.splice(i, 1);
                        }
                    }
                }
            });
            expect(
                program.getReferences('source/main.brs', util.createPosition(2, 21)).map(locationToString)
            ).to.eql([
                s`${mainFile.srcPath}:2:20-2:25`
            ]);
        });
    });

    describe('location boundaries', () => {
        //NOTE: these tests intentionally only use public `Program` APIs (Position in, Location out) so they
        //can be run against any implementation of token/node locations. All expected values are hand-counted.

        /**
         * Join lines with the given line ending. No trailing newline is added
         */
        function lines(eol: string, ...items: string[]) {
            return items.join(eol);
        }

        /**
         * Get the references at the position, sorted by uri, then by position
         */
        function referencesAt(srcPath: string, line: number, character: number) {
            return program.getReferences(srcPath, util.createPosition(line, character)).sort((a, b) => {
                if (a.uri !== b.uri) {
                    return a.uri < b.uri ? -1 : 1;
                }
                return (a.range.start.line - b.range.start.line) || (a.range.start.character - b.range.start.character);
            });
        }

        function loc(srcPath: string, startLine: number, startCharacter: number, endLine: number, endCharacter: number) {
            return {
                uri: util.pathToUri(srcPath),
                range: util.createRange(startLine, startCharacter, endLine, endCharacter)
            };
        }

        it('finds the identifier at its first character, middle, and immediately after its last character', () => {
            const file = program.setFile('source/main.brs', lines('\n',
                'sub main()',
                '    alpha = 1',
                '    print alpha',
                '    alpha = alpha + 1',
                'end sub'
            ));
            program.validate();
            const expected = [
                loc(file.srcPath, 1, 4, 1, 9),
                loc(file.srcPath, 2, 10, 2, 15),
                loc(file.srcPath, 3, 4, 3, 9),
                loc(file.srcPath, 3, 12, 3, 17)
            ];
            //print |alpha
            expect(referencesAt(file.srcPath, 2, 10)).to.eql(expected);
            //print al|pha
            expect(referencesAt(file.srcPath, 2, 12)).to.eql(expected);
            //print alpha|  (the end of a range is inclusive)
            expect(referencesAt(file.srcPath, 2, 15)).to.eql(expected);
            //alpha| = 1
            expect(referencesAt(file.srcPath, 1, 9)).to.eql(expected);

            //print| alpha  (immediately after `print`, so we search for `print` instead)
            expect(referencesAt(file.srcPath, 2, 9)).to.eql([]);
        });

        it('finds identifiers at column 0 of a line and at the end of a line', () => {
            const file = program.setFile('source/main.brs', lines('\n',
                'sub main()',
                'beta = 1',
                'print beta',
                'end sub'
            ));
            program.validate();
            const expected = [
                loc(file.srcPath, 1, 0, 1, 4),
                loc(file.srcPath, 2, 6, 2, 10)
            ];
            //|beta = 1
            expect(referencesAt(file.srcPath, 1, 0)).to.eql(expected);
            //print beta|
            expect(referencesAt(file.srcPath, 2, 10)).to.eql(expected);
        });

        it('handles CRLF line endings and returns the uri of each file for cross-file references', () => {
            const mainFile = program.setFile('source/main.brs', lines('\r\n',
                'sub main()',
                '    gamma = 1',
                '    print gamma',
                'gamma = 2',
                'end sub'
            ));
            const otherFile = program.setFile('source/other.brs', lines('\r\n',
                'sub other()',
                '    print gamma',
                'end sub'
            ));
            program.validate();
            const expected = [
                loc(mainFile.srcPath, 1, 4, 1, 9),
                loc(mainFile.srcPath, 2, 10, 2, 15),
                loc(mainFile.srcPath, 3, 0, 3, 5),
                loc(otherFile.srcPath, 1, 10, 1, 15)
            ];
            //column 0 after a `\r\n`
            expect(referencesAt(mainFile.srcPath, 3, 0)).to.eql(expected);
            //end of the line, right before the `\r\n`
            expect(referencesAt(mainFile.srcPath, 2, 15)).to.eql(expected);
            //from the other file
            expect(referencesAt(otherFile.srcPath, 1, 12)).to.eql(expected);
        });

        it('uses utf-16 code units for characters after a surrogate pair emoji on the same line', () => {
            const file = program.setFile('source/main.brs', lines('\n',
                'sub main()',
                '    name = "😀"',
                '    print "😀😀" + name',
                '    x = "😀": name = name + "😀"',
                'end sub'
            ));
            program.validate();
            //each emoji is 2 utf-16 code units
            const expected = [
                loc(file.srcPath, 1, 4, 1, 8),
                loc(file.srcPath, 2, 19, 2, 23),
                loc(file.srcPath, 3, 14, 3, 18),
                loc(file.srcPath, 3, 21, 3, 25)
            ];
            expect(referencesAt(file.srcPath, 2, 19)).to.eql(expected);
            expect(referencesAt(file.srcPath, 2, 21)).to.eql(expected);
            expect(referencesAt(file.srcPath, 2, 23)).to.eql(expected);
            expect(referencesAt(file.srcPath, 3, 25)).to.eql(expected);
        });

        it('counts lines through multi-line template strings', () => {
            const file = program.setFile('source/main.bs', lines('\n',
                'sub main()',
                '    name = "bob"',
                /* eslint-disable no-template-curly-in-string */
                '    msg = `hello ${name}',
                'line two ${name}',
                'and ${name} three`',
                /* eslint-enable no-template-curly-in-string */
                '    print msg + name',
                'end sub'
            ));
            program.validate();
            const expected = [
                loc(file.srcPath, 1, 4, 1, 8),
                loc(file.srcPath, 2, 19, 2, 23),
                loc(file.srcPath, 3, 11, 3, 15),
                loc(file.srcPath, 4, 6, 4, 10),
                loc(file.srcPath, 5, 16, 5, 20)
            ];
            //inside `${}` on later lines of the template string
            expect(referencesAt(file.srcPath, 3, 13)).to.eql(expected);
            expect(referencesAt(file.srcPath, 4, 10)).to.eql(expected);
            //after the template string
            expect(referencesAt(file.srcPath, 5, 20)).to.eql(expected);

            //print msg|
            expect(referencesAt(file.srcPath, 5, 13)).to.eql([
                loc(file.srcPath, 2, 4, 2, 7),
                loc(file.srcPath, 5, 10, 5, 13)
            ]);
        });

        it('finds items on the last line of a file with no trailing newline', () => {
            const file = program.setFile('source/main.brs', lines('\n',
                'sub main()',
                'end sub',
                'sub last(): value = 1: print value: end sub'
            ));
            program.validate();
            const expected = [
                loc(file.srcPath, 2, 12, 2, 17),
                loc(file.srcPath, 2, 29, 2, 34)
            ];
            //print value|:
            expect(referencesAt(file.srcPath, 2, 34)).to.eql(expected);
            //|value = 1
            expect(referencesAt(file.srcPath, 2, 12)).to.eql(expected);
        });

        it('finds symbols in namespaces, classes, and empty function bodies', () => {
            const file = program.setFile('source/main.bs', lines('\n',
                'namespace alpha.beta',
                '    function noop()',
                '    end function',
                '    class Widget',
                '        sub render()',
                '            count = 1',
                '            print count',
                '        end sub',
                '    end class',
                '    sub caller()',
                '        noop()',
                '    end sub',
                'end namespace'
            ));
            program.validate();
            //variables in a class method inside a namespace
            const expected = [
                loc(file.srcPath, 5, 12, 5, 17),
                loc(file.srcPath, 6, 18, 6, 23)
            ];
            expect(referencesAt(file.srcPath, 6, 23)).to.eql(expected);
            expect(referencesAt(file.srcPath, 5, 12)).to.eql(expected);

            //call to an empty function from inside a namespace also finds its declaration
            expect(referencesAt(file.srcPath, 10, 12)).to.eql([
                loc(file.srcPath, 1, 13, 1, 17),
                loc(file.srcPath, 10, 8, 10, 12)
            ]);
        });
    });

    describe('declarations', () => {
        /**
         * Get the location of the nth whole-word occurrence of `word` on the given line of the file
         */
        function locOf(file: BscFile, line: number, word: string, nth = 0) {
            const text = util.splitIntoLines((file as BrsFile | XmlFile).fileContents)[line];
            const regex = new RegExp(`\\b${word}\\b`, 'gi');
            let match: RegExpExecArray;
            for (let i = 0; i <= nth; i++) {
                match = regex.exec(text);
            }
            if (!match) {
                throw new Error(`Could not find occurrence ${nth} of '${word}' on line ${line}: ${text}`);
            }
            return `${file.srcPath}:${line}:${match.index}-${line}:${match.index + word.length}`;
        }

        /**
         * Get the references at the start of the nth occurrence of `word` on the given line, as sorted strings
         */
        function refsAt(file: BscFile, line: number, word: string, nth = 0) {
            const character = parseInt(locOf(file, line, word, nth).split(':').slice(-2)[0]);
            return refs(file, util.createPosition(line, character + 1));
        }

        function refs(file: BscFile, position: Position) {
            return program.getReferences(file.srcPath, position).map(locationToString).sort();
        }

        it('finds a global function from its declaration, calls, and references', () => {
            const file = program.setFile('source/main.brs', `
                function getName()
                    return "John Doe"
                end function
                sub main()
                    print getName()
                    myFunc = getName
                    data = {
                        getName: getName
                    }
                end sub
                sub other()
                    'a local variable with the same name is not the function
                    getName = 1
                    print getName
                end sub
            `);
            program.validate();
            const expected = [
                locOf(file, 1, 'getName'),
                locOf(file, 5, 'getName'),
                locOf(file, 6, 'getName'),
                locOf(file, 8, 'getName', 1)
            ].sort();
            expect(refsAt(file, 1, 'getName')).to.eql(expected);
            expect(refsAt(file, 5, 'getName')).to.eql(expected);
            expect(refsAt(file, 8, 'getName', 1)).to.eql(expected);
        });

        it('finds a function across files and component scopes', () => {
            const lib = program.setFile('source/lib.brs', `
                function helper()
                end function
            `);
            const main = program.setFile('source/main.brs', `
                sub main()
                    helper()
                end sub
            `);
            const widget = program.setFile('components/Widget.brs', `
                sub init()
                    helper()
                end sub
            `);
            program.setFile('components/Widget.xml', `
                <component name="Widget" extends="Group">
                    <script uri="Widget.brs" />
                    <script uri="pkg:/source/lib.brs" />
                </component>
            `);
            //a different function with the same name, in a scope that doesn't include lib.brs
            const other = program.setFile('components/Other.brs', `
                function helper()
                end function
                sub init()
                    helper()
                end sub
            `);
            program.setFile('components/Other.xml', `
                <component name="Other" extends="Group">
                    <script uri="Other.brs" />
                </component>
            `);
            program.validate();
            const expected = [
                locOf(lib, 1, 'helper'),
                locOf(main, 2, 'helper'),
                locOf(widget, 2, 'helper')
            ].sort();
            expect(refsAt(lib, 1, 'helper')).to.eql(expected);
            expect(refsAt(widget, 2, 'helper')).to.eql(expected);
            expect(refsAt(other, 4, 'helper')).to.eql([
                locOf(other, 1, 'helper'),
                locOf(other, 4, 'helper')
            ].sort());
        });

        it('finds namespaced functions by relative and fully-qualified name', () => {
            const file = program.setFile('source/main.bs', `
                namespace alpha
                    function noop()
                    end function
                    sub inside()
                        noop()
                        alpha.noop()
                    end sub
                end namespace
                function noop()
                end function
                sub main()
                    alpha.noop()
                    noop()
                end sub
            `);
            program.validate();
            const namespaced = [
                locOf(file, 2, 'noop'),
                locOf(file, 5, 'noop'),
                locOf(file, 6, 'noop'),
                locOf(file, 12, 'noop')
            ].sort();
            expect(refsAt(file, 2, 'noop')).to.eql(namespaced);
            expect(refsAt(file, 12, 'noop')).to.eql(namespaced);
            expect(refsAt(file, 13, 'noop')).to.eql([
                locOf(file, 9, 'noop'),
                locOf(file, 13, 'noop')
            ].sort());
        });

        it('finds classes in new expressions, extends, and type annotations', () => {
            const file = program.setFile('source/main.bs', `
                namespace alpha
                    class Widget
                    end class
                    class Fancy extends Widget
                    end class
                    function make() as Widget
                        return new Widget()
                    end function
                end namespace
                sub main(w as alpha.Widget)
                    w = new alpha.Widget()
                end sub
            `);
            program.validate();
            const expected = [
                locOf(file, 2, 'Widget'),
                locOf(file, 4, 'Widget'),
                locOf(file, 6, 'Widget'),
                locOf(file, 7, 'Widget'),
                locOf(file, 10, 'Widget'),
                locOf(file, 11, 'Widget')
            ].sort();
            expect(refsAt(file, 2, 'Widget')).to.eql(expected);
            expect(refsAt(file, 11, 'Widget')).to.eql(expected);
        });

        it('finds interfaces in type annotations', () => {
            const file = program.setFile('source/main.bs', `
                interface Person
                    name as string
                end interface
                function greet(p as Person) as Person
                    return p
                end function
                interface Employee extends Person
                end interface
            `);
            program.validate();
            const expected = [
                locOf(file, 1, 'Person'),
                locOf(file, 4, 'Person'),
                locOf(file, 4, 'Person', 1),
                locOf(file, 7, 'Person')
            ].sort();
            expect(refsAt(file, 1, 'Person')).to.eql(expected);
            expect(refsAt(file, 4, 'Person', 1)).to.eql(expected);
        });

        it('finds enums and enum members separately', () => {
            const file = program.setFile('source/main.bs', `
                namespace alpha
                    enum Direction
                        up = "up"
                        down = "down"
                    end enum
                    sub inside()
                        print Direction.up
                    end sub
                end namespace
                sub main()
                    print alpha.Direction.up
                    print alpha.Direction.down
                end sub
            `);
            program.validate();
            expect(refsAt(file, 3, 'up')).to.eql([
                locOf(file, 3, 'up'),
                locOf(file, 7, 'up'),
                locOf(file, 11, 'up')
            ].sort());
            expect(refsAt(file, 11, 'up')).to.eql([
                locOf(file, 3, 'up'),
                locOf(file, 7, 'up'),
                locOf(file, 11, 'up')
            ].sort());
            const enumRefs = [
                locOf(file, 2, 'Direction'),
                locOf(file, 7, 'Direction'),
                locOf(file, 11, 'Direction'),
                locOf(file, 12, 'Direction')
            ].sort();
            expect(refsAt(file, 2, 'Direction')).to.eql(enumRefs);
            expect(refsAt(file, 12, 'Direction')).to.eql(enumRefs);
        });

        it('finds consts', () => {
            const file = program.setFile('source/main.bs', `
                namespace alpha
                    const PI = 3.14
                    const TAU = PI * 2
                end namespace
                sub main()
                    print alpha.PI
                end sub
            `);
            program.validate();
            const expected = [
                locOf(file, 2, 'PI'),
                locOf(file, 3, 'PI'),
                locOf(file, 6, 'PI')
            ].sort();
            expect(refsAt(file, 2, 'PI')).to.eql(expected);
            expect(refsAt(file, 6, 'PI')).to.eql(expected);
        });

        it('finds callfunc calls and component interface entries for an exported function', () => {
            const widget = program.setFile('components/Widget.brs', `
                sub doThing()
                end sub
                sub init()
                    doThing()
                end sub
            `);
            const xml = program.setFile('components/Widget.xml', `
                <component name="Widget" extends="Group">
                    <script uri="Widget.brs" />
                    <interface>
                        <function name="doThing" />
                    </interface>
                </component>
            `);
            const main = program.setFile('source/main.brs', `
                sub main(node)
                    node@.doThing()
                    node.callfunc("doThing")
                end sub
            `);
            program.validate();
            const expected = [
                locOf(widget, 1, 'doThing'),
                locOf(widget, 4, 'doThing'),
                locOf(xml, 4, 'doThing'),
                locOf(main, 2, 'doThing')
            ].sort();
            expect(refsAt(widget, 1, 'doThing')).to.eql(expected);
            expect(refsAt(main, 2, 'doThing')).to.eql(expected);
            expect(refsAt(xml, 4, 'doThing')).to.eql(expected);
        });

        it('finds class methods and fields through the type of the object', () => {
            const file = program.setFile('source/main.bs', `
                class Widget
                    count as integer
                    sub new()
                        m.count = 0
                    end sub
                    function render()
                        m.count = m.count + 1
                        return m.count
                    end function
                end class
                class Fancy extends Widget
                    sub draw()
                        m.render()
                    end sub
                end class
                sub main()
                    w = new Widget()
                    w.render()
                    f = new Fancy()
                    f.render()
                    'an untyped object with a member of the same name is not the method
                    other = {}
                    other.render()
                end sub
            `);
            program.validate();
            const renderRefs = [
                locOf(file, 6, 'render'),
                locOf(file, 13, 'render'),
                locOf(file, 18, 'render'),
                locOf(file, 20, 'render')
            ].sort();
            expect(refsAt(file, 6, 'render')).to.eql(renderRefs);
            expect(refsAt(file, 18, 'render')).to.eql(renderRefs);
            expect(refsAt(file, 13, 'render')).to.eql(renderRefs);

            const countRefs = [
                locOf(file, 2, 'count'),
                locOf(file, 4, 'count'),
                locOf(file, 7, 'count'),
                locOf(file, 7, 'count', 1),
                locOf(file, 8, 'count')
            ].sort();
            expect(refsAt(file, 2, 'count')).to.eql(countRefs);
            //from an assignment to the field
            expect(refsAt(file, 4, 'count')).to.eql(countRefs);
        });

        it('finds interface members through the type of the object', () => {
            const file = program.setFile('source/main.bs', `
                interface Person
                    name as string
                    function greet() as string
                end interface
                sub main(p as Person)
                    print p.name
                    p.greet()
                end sub
            `);
            program.validate();
            expect(refsAt(file, 6, 'name')).to.eql([
                locOf(file, 2, 'name'),
                locOf(file, 6, 'name')
            ].sort());
            expect(refsAt(file, 3, 'greet')).to.eql([
                locOf(file, 3, 'greet'),
                locOf(file, 7, 'greet')
            ].sort());
        });

        it('falls back to matching by name for local variables that share a name with a function', () => {
            const file = program.setFile('source/main.brs', `
                function value()
                end function
                sub main()
                    value = 1
                    print value
                end sub
            `);
            program.validate();
            expect(refsAt(file, 5, 'value')).to.eql([
                locOf(file, 4, 'value'),
                locOf(file, 5, 'value')
            ].sort());
        });
    });

    it('finds references from inside an inactive conditional compile branch', () => {
        const file = program.setFile('source/main.bs', `
            sub helper()
            end sub
            #if true
                sub inner()
                end sub
            #end if
            sub main()
                name = "bob"
                #if false
                    helper()
                    print name
                    other = 1
                    print other
                    inner()
                #end if
                helper()
                inner()
            end sub
            sub second()
                other = 2
            end sub
        `);
        program.validate();
        const lines = (line: number, character: number) => {
            return util.sortByRange(program.getReferences(file.srcPath, util.createPosition(line, character))).map(x => x.range.start.line);
        };
        //helper()
        expect(lines(10, 22)).to.eql([1, 16]);
        //print name
        expect(lines(11, 27)).to.eql([8]);
        //print other, which is only assigned by the inactive code, so it's matched by name
        expect(lines(13, 28)).to.eql([20]);
        //inner()
        expect(lines(14, 22)).to.eql([4, 17]);
    });

    function locationToString(loc: Location) {
        return `${URI.parse(loc.uri).fsPath}:${loc.range.start.line}:${loc.range.start.character}-${loc.range.end.line}:${loc.range.end.character}`;
    }
});
