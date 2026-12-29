import { expect } from '../../chai-config.spec';
import { Program } from '../../Program';
import { standardizePath as s, util } from '../../util';
let rootDir = s`${process.cwd()}/rootDir`;
import { createSandbox } from 'sinon';
import type { BrsFile } from '../../files/BrsFile';
import { DefinitionProvider } from './DefinitionProvider';
import { URI } from 'vscode-uri';
import { tempDir } from '../../testHelpers.spec';
import * as fsExtra from 'fs-extra';
import * as path from 'path';
import type { Location, LocationLink, Range } from 'vscode-languageserver-protocol';
const sinon = createSandbox();

/**
 * Assert that `result` is a single LocationLink pointing at `srcPath`, whose `originSelectionRange`
 * covers exactly the given range. The origin range matters just as much as the target: VS Code uses
 * it to underline the whole path as one unit instead of splitting it into per-segment chunks.
 */
function expectLocationLink(result: Array<Location | LocationLink>, srcPath: string, originSelectionRange: Range) {
    expect(
        result.map(x => ({
            targetUri: (x as LocationLink).targetUri,
            originSelectionRange: (x as LocationLink).originSelectionRange
        }))
    ).to.eql([{
        targetUri: URI.file(srcPath).toString(),
        originSelectionRange: originSelectionRange
    }]);
}

describe('DefinitionProvider', () => {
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
        const result = new DefinitionProvider({
            program: program,
            file: undefined,
            position: util.createPosition(1, 2),
            definitions: []
        }).process();
        expect(result).to.eql([]);
    });

    it('handles callfuncs', () => {
        const customButtonXml = program.setFile('components/CustomButton.xml', `
            <component name="CustomButton" extends="Group">
                <script uri="CustomButton.brs" />
                <interface>
                    <function name="clickCustomButton" />
                </interface>
            </component>
        `);
        const customButtonBrs = program.setFile('components/CustomButton.brs', `
            function clickCustomButton()
            end function
        `);
        const brsFile = program.setFile('source/main.brs', `
            sub main()
                m.customButton@.clickCustomButton()
            end sub
        `);
        expect(
            //   m.customButton@.click|CustomButon()
            program.getDefinition(brsFile.srcPath, util.createPosition(2, 37))
        ).to.eql([{
            uri: util.pathToUri(customButtonXml.srcPath),
            range: util.createRange(4, 36, 4, 53)
        }, {
            uri: util.pathToUri(customButtonBrs.srcPath),
            range: util.createRange(1, 21, 1, 38)
        }]);
    });

    it('handles callfuncs for xml file having no interface', () => {
        program.setFile('components/CustomButton.xml', `
            <component name="CustomButton" extends="Group">
            </component>
        `);
        const main = program.setFile('source/main.brs', `
            sub main()
                m.customButton@.clickCustomButton()
            end sub
        `);
        //   m.customButton@.click|CustomButon()
        expect(
            program.getDefinition(main.srcPath, util.createPosition(2, 37))
        ).to.eql([]);
    });

    it('handles goto', () => {
        const main = program.setFile('source/main.brs', `
            sub main()
                label1:
                print "label1"
                goto label1
            end sub
        `);
        // goto lab|el1
        expect(
            program.getDefinition(main.srcPath, util.createPosition(4, 24))
        ).to.eql([{
            uri: util.pathToUri(main.srcPath),
            range: util.createRange(2, 16, 2, 22)
        }]);
    });

    it('handles import statements with src;dest remapped paths', () => {
        //map all of these files from arbitrary locations into the pkg
        program.setFile({
            src: s`${tempDir}/flavor1/flavorSource/utils.brs`,
            dest: 'source/utils.brs'
        }, `
            function helper()
            end function
        `);
        const utils2 = program.setFile({
            src: s`${tempDir}/flavor2/flavorSource/sub/utils2.brs`,
            dest: 'source/subfolder/utils2.brs'
        }, `
            import "../utils.brs"
            function helper2()
                helper()
            end function
        `);
        const main = program.setFile({
            src: s`${tempDir}/mainApp/src/source1/main.brs`,
            dest: 'source/main.brs'
        }, `
            import "utils.brs"
            import "pkg:/source/subfolder/utils2.brs"
            sub main()
                helper()
                helper2()
            end sub
        `);

        //main.brs
        // import "u|tils.brs"
        expect(
            program.getDefinition(main.srcPath, util.createPosition(1, 21))
        ).to.eql([{
            uri: URI.file(s`${tempDir}/flavor1/flavorSource/utils.brs`).toString(),
            range: util.createRange(1, 0, 1, 0)
        }]);

        //main.brs
        // import "pkg:/subfolder/ut|ils2.brs"
        expect(
            program.getDefinition(main.srcPath, util.createPosition(2, 44))
        ).to.eql([{
            uri: URI.file(s`${tempDir}/flavor2/flavorSource/sub/utils2.brs`).toString(),
            range: util.createRange(1, 0, 1, 0)
        }]);

        //utils2.brs
        // import "../u|tils.brs"
        expect(
            program.getDefinition(utils2.srcPath, util.createPosition(1, 21))
        ).to.eql([{
            uri: URI.file(s`${tempDir}/flavor1/flavorSource/utils.brs`).toString(),
            range: util.createRange(1, 0, 1, 0)
        }]);
    });

    it('handles import statements', () => {
        const utils = program.setFile('source/utils.brs', `
            function helper()
            end function
        `);
        const utils2 = program.setFile('source/subfolder/utils2.brs', `
            import "../utils.brs"
            function helper2()
                helper()
            end function
        `);
        const main = program.setFile('source/main.brs', `
            import "utils.brs"
            import "pkg:/source/subfolder/utils2.brs"
            sub main()
                helper()
                helper2()
            end sub
        `);
        // import "u|tils.brs"
        expect(
            program.getDefinition(main.srcPath, util.createPosition(1, 21))
        ).to.eql([{
            uri: URI.file(utils.srcPath).toString(),
            range: util.createRange(1, 0, 1, 0)
        }]);
        // import "pkg:/subfolder/ut|ils2.brs"
        expect(
            program.getDefinition(main.srcPath, util.createPosition(2, 44))
        ).to.eql([{
            uri: URI.file(utils2.srcPath).toString(),
            range: util.createRange(1, 0, 1, 0)
        }]);
        // import "../u|tils.brs"
        expect(
            program.getDefinition(utils2.srcPath, util.createPosition(1, 21))
        ).to.eql([{
            uri: URI.file(utils.srcPath).toString(),
            range: util.createRange(1, 0, 1, 0)
        }]);
    });

    it('handles script tag uri go-to-definition', () => {
        const brsFile = program.setFile('components/MainScene.brs', `
            sub main()
            end sub
        `);
        const xmlFile = program.setFile('components/MainScene.xml', `
            <component name="MainScene" extends="Scene">
                <script type="text/brightscript" uri="pkg:/components/MainScene.brs" />
            </component>
        `);
        // Line 2 (0-indexed): `                <script type="text/brightscript" uri="pkg:/components/MainScene.brs" />`
        // The uri value range starts at the opening `"` for `pkg:/components/MainScene.brs`
        const result = program.getDefinition(xmlFile.srcPath, util.createPosition(2, 60));
        //the origin range covers the whole `pkg:/components/MainScene.brs` value, so vscode
        //underlines it as a single link instead of one chunk per path segment
        expectLocationLink(result, brsFile.srcPath, util.createRange(2, 54, 2, 83));
    });

    it('handles script tag uri go-to-definition with relative path', () => {
        const brsFile = program.setFile('components/MainScene.brs', `
            sub main()
            end sub
        `);
        const xmlFile = program.setFile('components/MainScene.xml', `
            <component name="MainScene" extends="Scene">
                <script type="text/brightscript" uri="MainScene.brs" />
            </component>
        `);
        // Line 2 (0-indexed): `                <script type="text/brightscript" uri="MainScene.brs" />`
        // The uri value range starts at the opening `"` for `MainScene.brs`
        const result = program.getDefinition(xmlFile.srcPath, util.createPosition(2, 54));
        expectLocationLink(result, brsFile.srcPath, util.createRange(2, 54, 2, 67));
    });

    it('returns empty array when script tag uri file is not found', () => {
        const xmlFile = program.setFile('components/MainScene.xml', `
            <component name="MainScene" extends="Scene">
                <script type="text/brightscript" uri="pkg:/components/NotFound.brs" />
            </component>
        `);
        // click within "pkg:/components/NotFound.brs" uri value
        expect(
            program.getDefinition(xmlFile.srcPath, util.createPosition(2, 60))
        ).to.eql([]);
    });

    it('handles pkg:/ string literal in brs assignment (e.g. poster.uri)', () => {
        const targetFile = program.setFile('source/assets.brs', `
            function getAsset()
            end function
        `);
        const main = program.setFile('source/main.brs', `
            sub main()
                poster = CreateObject("roSGNode", "Poster")
                poster.uri = "pkg:/source/assets.brs"
            end sub
        `);
        // Line 3 (0-indexed): `                poster.uri = "pkg:/source/assets.brs"`
        // "pkg:/source/assets.brs" starts at col 29 (opening ") + content at col 30
        const result = program.getDefinition(main.srcPath, util.createPosition(3, 35));
        //the origin range excludes the surrounding quotes
        expectLocationLink(result, targetFile.srcPath, util.createRange(3, 30, 3, 52));
    });

    it('handles relative (./) string literal in brs assignment', () => {
        const targetFile = program.setFile('source/utils.brs', `
            function helper()
            end function
        `);
        const main = program.setFile('source/main.brs', `
            sub main()
                m.uri = "./utils.brs"
            end sub
        `);
        // Line 2 (0-indexed): `                m.uri = "./utils.brs"`
        // "./utils.brs" starts at col 24 (opening ") + content at col 25
        const result = program.getDefinition(main.srcPath, util.createPosition(2, 27));
        expectLocationLink(result, targetFile.srcPath, util.createRange(2, 25, 2, 36));
    });

    it('handles relative (../) string literal in brs assignment', () => {
        const targetFile = program.setFile('source/shared.brs', `
            function shared()
            end function
        `);
        const main = program.setFile('source/sub/main.brs', `
            sub main()
                m.uri = "../shared.brs"
            end sub
        `);
        // Line 2 (0-indexed): `                m.uri = "../shared.brs"`
        // "../shared.brs" starts at col 24 (opening ") + content at col 25
        const result = program.getDefinition(main.srcPath, util.createPosition(2, 27));
        expectLocationLink(result, targetFile.srcPath, util.createRange(2, 25, 2, 38));
    });

    it('does not navigate to non-existent files for arbitrary brs string literals', () => {
        const main = program.setFile('source/main.brs', `
            sub main()
                print "hello world"
            end sub
        `);
        // "hello world" does not match any file in the program
        // Line 2: `                print "hello world"`
        // "hello world" starts at col 22 (opening ") + content at col 23
        const result = program.getDefinition(main.srcPath, util.createPosition(2, 25));
        expect(result).to.eql([]);
    });

    it('handles xml child node uri attribute go-to-definition', () => {
        const targetFile = program.setFile('components/utils.brs', `
            function helper()
            end function
        `);
        const xmlFile = program.setFile('components/MainScene.xml', `
            <component name="MainScene" extends="Scene">
                <children>
                    <Poster uri="pkg:/components/utils.brs" />
                </children>
            </component>
        `);
        // Line 3 (0-indexed): `                    <Poster uri="pkg:/components/utils.brs" />`
        // Attribute value "pkg:/components/utils.brs" starts (after opening ") at col 33
        const result = program.getDefinition(xmlFile.srcPath, util.createPosition(3, 36));
        expectLocationLink(result, targetFile.srcPath, util.createRange(3, 33, 3, 58));
    });

    it('handles xml child node backgroundURI attribute go-to-definition', () => {
        const targetFile = program.setFile('components/bg.brs', `
            function getBg()
            end function
        `);
        const xmlFile = program.setFile('components/MainScene.xml', `
            <component name="MainScene" extends="Scene">
                <children>
                    <Scene backgroundURI="pkg:/components/bg.brs" />
                </children>
            </component>
        `);
        // Line 3 (0-indexed): `                    <Scene backgroundURI="pkg:/components/bg.brs" />`
        // backgroundURI value starts (after opening ") at col 42
        const result = program.getDefinition(xmlFile.srcPath, util.createPosition(3, 45));
        expectLocationLink(result, targetFile.srcPath, util.createRange(3, 42, 3, 64));
    });

    it('handles xml child node relative uri attribute go-to-definition', () => {
        const targetFile = program.setFile('components/utils.brs', `
            function helper()
            end function
        `);
        const xmlFile = program.setFile('components/MainScene.xml', `
            <component name="MainScene" extends="Scene">
                <children>
                    <Poster uri="./utils.brs" />
                </children>
            </component>
        `);
        // Line 3 (0-indexed): `                    <Poster uri="./utils.brs" />`
        // Attribute value "./utils.brs" starts (after opening ") at col 33
        const result = program.getDefinition(xmlFile.srcPath, util.createPosition(3, 35));
        expectLocationLink(result, targetFile.srcPath, util.createRange(3, 33, 3, 44));
    });

    it('handles bare filename (no prefix) string literal in brs assignment', () => {
        const targetFile = program.setFile('source/utils.brs', `
            function helper()
            end function
        `);
        const main = program.setFile('source/main.brs', `
            sub main()
                m.uri = "utils.brs"
            end sub
        `);
        // "utils.brs" is a bare name that resolves relative to current file's directory
        // Line 2 (0-indexed): `                m.uri = "utils.brs"`
        // "utils.brs" starts at col 24 (opening ") + content at col 25
        const result = program.getDefinition(main.srcPath, util.createPosition(2, 27));
        expectLocationLink(result, targetFile.srcPath, util.createRange(2, 25, 2, 34));
    });

    it('handles bare filename with extension in brs assignment', () => {
        const targetFile = program.setFile('source/myAsset.brs', `
            function helper()
            end function
        `);
        const main = program.setFile('source/main.brs', `
            sub main()
                m.uri = "myAsset.brs"
            end sub
        `);
        // "myAsset.brs" is a bare name that resolves relative to current file's directory
        // Line 2 (0-indexed): `                m.uri = "myAsset.brs"`
        // "myAsset.brs" starts at col 24 (opening ") + content at col 25
        const result = program.getDefinition(main.srcPath, util.createPosition(2, 27));
        expectLocationLink(result, targetFile.srcPath, util.createRange(2, 25, 2, 36));
    });

    it('handles mangled AST without throwing', () => {
        // Set up a file and corrupt its parser's AST to simulate a mangled parse result
        const main = program.setFile('source/main.brs', `
            sub main()
                print "hello"
            end sub
        `);
        const parserRef = (main as any)._parser;
        const originalAst = parserRef?.ast;
        // Corrupt the parser's AST so AST walks throw
        if (parserRef) {
            parserRef.ast = null;
        }
        let result: any[];
        expect(() => {
            result = program.getDefinition(main.srcPath, util.createPosition(2, 25));
        }).not.to.throw();
        expect(result).to.eql([]);
        // Restore
        if (parserRef) {
            parserRef.ast = originalAst;
        }
    });

    it('handles mangled XML AST without throwing', () => {
        const xmlFile = program.setFile('components/MainScene.xml', `
            <component name="MainScene" extends="Scene">
                <script type="text/brightscript" uri="pkg:/components/MainScene.brs" />
            </component>
        `);
        // Corrupt the XML parser's AST to simulate a mangled parse result
        const parserRef = (xmlFile as any).parser;
        const originalAst = parserRef?.ast;
        if (parserRef) {
            parserRef.ast = null;
        }
        let result: any[];
        expect(() => {
            result = program.getDefinition(xmlFile.srcPath, util.createPosition(2, 60));
        }).not.to.throw();
        expect(result).to.eql([]);
        // Restore
        if (parserRef) {
            parserRef.ast = originalAst;
        }
    });

    it('does not resolve a namespaced const to itself when its initializer references an outer symbol with the same name', () => {
        const file = program.setFile('source/main.bs', `
            function chain()
            end function
            namespace promises
                const chain = chain
            end namespace
        `);
        program.validate();
        //go to definition on the right-hand `chain`, which is the global function on line 1
        const locations = program.getDefinition(file.srcPath, util.createPosition(4, 32));
        expect(locations.map(x => (x as Location).range?.start.line)).to.eql([1]);
    });

    it('does not resolve inline interface member or signature key names to a local variable', () => {
        const file = program.setFile<BrsFile>('source/main.bs', `
            sub main(data as { [key as string] as integer, other as string })
                key = 1
                other = 2
                print key
            end sub
        `);
        program.validate();
        // { [ke|y as string]
        expect(program.getDefinition(file.srcPath, util.createPosition(1, 34))).to.eql([]);
        // , oth|er as string
        expect(program.getDefinition(file.srcPath, util.createPosition(1, 59))).to.eql([]);
        //print ke|y still finds the local variable
        expect(program.getDefinition(file.srcPath, util.createPosition(4, 22)).map(x => (x as Location).range?.start.line)).to.eql([2]);
    });

    describe('disk-based file lookup for non-program files', () => {
        let diskProgram: Program;
        const diskRootDir = s`${tempDir}/definitionProviderDiskTest`;

        beforeEach(() => {
            fsExtra.emptyDirSync(diskRootDir);
            diskProgram = new Program({
                rootDir: diskRootDir,
                // Use default files array so images match
                files: ['**/*']
            });
        });

        afterEach(() => {
            diskProgram.dispose();
            fsExtra.removeSync(diskRootDir);
        });

        it('navigates to an image asset that exists on disk and matches the files array', () => {
            // Create a real image file on disk
            const imgRelPath = path.join('images', 'hero.png');
            const imgSrcPath = s`${diskRootDir}/${imgRelPath}`;
            fsExtra.outputFileSync(imgSrcPath, 'PNG_DUMMY');

            const main = diskProgram.setFile('source/main.brs', `
                sub main()
                    m.uri = "pkg:/images/hero.png"
                end sub
            `);
            // Line 2 (0-indexed): `                    m.uri = "pkg:/images/hero.png"`
            const result = diskProgram.getDefinition(main.srcPath, util.createPosition(2, 32));
            expectLocationLink(result, imgSrcPath, util.createRange(2, 29, 2, 49));
        });

        it('does not navigate to an image asset that does not exist on disk', () => {
            const main = diskProgram.setFile('source/main.brs', `
                sub main()
                    m.uri = "pkg:/images/missing.png"
                end sub
            `);
            const result = diskProgram.getDefinition(main.srcPath, util.createPosition(2, 32));
            expect(result).to.eql([]);
        });

        it('navigates to an image asset via XML attribute that exists on disk', () => {
            // Create a real image file on disk
            const imgRelPath = path.join('images', 'poster.png');
            const imgSrcPath = s`${diskRootDir}/${imgRelPath}`;
            fsExtra.outputFileSync(imgSrcPath, 'PNG_DUMMY');

            const xmlFile = diskProgram.setFile('components/MainScene.xml', `
                <component name="MainScene" extends="Scene">
                    <children>
                        <Poster uri="pkg:/images/poster.png" />
                    </children>
                </component>
            `);
            // Line 3 (0-indexed): `                        <Poster uri="pkg:/images/poster.png" />`
            // uri value starts after opening " at col ~37
            const result = diskProgram.getDefinition(xmlFile.srcPath, util.createPosition(3, 40));
            expectLocationLink(result, imgSrcPath, util.createRange(3, 37, 3, 59));
        });

        it('does not navigate to an image asset via XML attribute when file is not on disk', () => {
            const xmlFile = diskProgram.setFile('components/MainScene.xml', `
                <component name="MainScene" extends="Scene">
                    <children>
                        <Poster uri="pkg:/images/nonexistent.png" />
                    </children>
                </component>
            `);
            const result = diskProgram.getDefinition(xmlFile.srcPath, util.createPosition(3, 40));
            expect(result).to.eql([]);
        });

        it('navigates to a dest-remapped image asset using src→dest pattern', () => {
            // Create the file at the SOURCE location (assets/), not at the dest location (images/)
            const imgSrcPath = s`${diskRootDir}/assets/hero.png`;
            fsExtra.outputFileSync(imgSrcPath, 'PNG_DUMMY');

            // The program is configured to map assets/** → images in the package
            const remapProgram = new Program({
                rootDir: diskRootDir,
                files: [{ src: 'assets/**', dest: 'images' }]
            });

            const main = remapProgram.setFile('source/main.brs', `
                sub main()
                    m.uri = "pkg:/images/hero.png"
                end sub
            `);
            // Line 2 (0-indexed): `                    m.uri = "pkg:/images/hero.png"`
            const result = remapProgram.getDefinition(main.srcPath, util.createPosition(2, 32));
            remapProgram.dispose();
            expectLocationLink(result, imgSrcPath, util.createRange(2, 29, 2, 49));
        });

        it('navigates to an asset matched by a non-globstar glob', () => {
            const imgSrcPath = s`${diskRootDir}/assets/hero.png`;
            fsExtra.outputFileSync(imgSrcPath, 'PNG_DUMMY');

            //`assets/*.png` flattens every match into `images/<filename>`
            const globProgram = new Program({
                rootDir: diskRootDir,
                files: [{ src: 'assets/*.png', dest: 'images' }]
            });
            const main = globProgram.setFile('source/main.brs', `
                sub main()
                    m.uri = "pkg:/images/hero.png"
                end sub
            `);
            const result = globProgram.getDefinition(main.srcPath, util.createPosition(2, 32));
            globProgram.dispose();
            expectLocationLink(result, imgSrcPath, util.createRange(2, 29, 2, 49));
        });

        it('navigates to an asset matched by an explicit non-glob file entry', () => {
            const imgSrcPath = s`${diskRootDir}/weird/logo.png`;
            fsExtra.outputFileSync(imgSrcPath, 'PNG_DUMMY');

            //a single file remapped to an entirely different name in the package
            const explicitProgram = new Program({
                rootDir: diskRootDir,
                files: [{ src: 'weird/logo.png', dest: 'images/brand.png' }]
            });
            const main = explicitProgram.setFile('source/main.brs', `
                sub main()
                    m.uri = "pkg:/images/brand.png"
                end sub
            `);
            const result = explicitProgram.getDefinition(main.srcPath, util.createPosition(2, 32));
            explicitProgram.dispose();
            expectLocationLink(result, imgSrcPath, util.createRange(2, 29, 2, 50));
        });

        it('navigates to an asset whose src lives outside of rootDir', () => {
            const externalDir = s`${tempDir}/definitionProviderExternal`;
            fsExtra.emptyDirSync(externalDir);
            const imgSrcPath = s`${externalDir}/foo.png`;
            fsExtra.outputFileSync(imgSrcPath, 'PNG_DUMMY');

            const externalProgram = new Program({
                rootDir: diskRootDir,
                files: [{ src: `${externalDir.replace(/\\/g, '/')}/**/*`, dest: 'ext' }]
            });
            const main = externalProgram.setFile('source/main.brs', `
                sub main()
                    m.uri = "pkg:/ext/foo.png"
                end sub
            `);
            const result = externalProgram.getDefinition(main.srcPath, util.createPosition(2, 32));
            externalProgram.dispose();
            fsExtra.removeSync(externalDir);
            expectLocationLink(result, imgSrcPath, util.createRange(2, 29, 2, 45));
        });

        it('does not navigate to an asset excluded by a negated files pattern', () => {
            fsExtra.outputFileSync(s`${diskRootDir}/images/hero.png`, 'PNG_DUMMY');

            const excludeProgram = new Program({
                rootDir: diskRootDir,
                files: ['**/*', '!images/**/*']
            });
            const main = excludeProgram.setFile('source/main.brs', `
                sub main()
                    m.uri = "pkg:/images/hero.png"
                end sub
            `);
            const result = excludeProgram.getDefinition(main.srcPath, util.createPosition(2, 32));
            excludeProgram.dispose();
            expect(result).to.eql([]);
        });

        it('does not navigate to a directory', () => {
            fsExtra.ensureDirSync(s`${diskRootDir}/images`);
            const main = diskProgram.setFile('source/main.brs', `
                sub main()
                    m.uri = "pkg:/images"
                end sub
            `);
            expect(
                diskProgram.getDefinition(main.srcPath, util.createPosition(2, 32))
            ).to.eql([]);
        });

        it('does not treat an arbitrary string as a path just because a file shares its name', () => {
            //a file with no extension and no slashes is not plausibly a path, so `print "hello world"`
            //must not become a link even though this file exists
            fsExtra.outputFileSync(s`${diskRootDir}/source/hello world`, 'x');
            const main = diskProgram.setFile('source/main.brs', `
                sub main()
                    print "hello world"
                end sub
            `);
            expect(
                diskProgram.getDefinition(main.srcPath, util.createPosition(2, 30))
            ).to.eql([]);
        });

        it('does not treat a url as a file path', () => {
            const main = diskProgram.setFile('source/main.brs', `
                sub main()
                    m.uri = "http://example.com/images/hero.png"
                end sub
            `);
            expect(
                diskProgram.getDefinition(main.srcPath, util.createPosition(2, 40))
            ).to.eql([]);
        });

        it('navigates to an extensionless asset referenced by an absolute path', () => {
            const assetSrcPath = s`${diskRootDir}/images/MyImageWithoutExt`;
            fsExtra.outputFileSync(assetSrcPath, 'PNG_DUMMY');
            const main = diskProgram.setFile('source/main.brs', `
                sub main()
                    m.uri = "pkg:/images/MyImageWithoutExt"
                end sub
            `);
            expectLocationLink(
                diskProgram.getDefinition(main.srcPath, util.createPosition(2, 40)),
                assetSrcPath,
                util.createRange(2, 29, 2, 58)
            );
        });

        it('navigates to an extensionless asset referenced by a bare name', () => {
            //a bare name resolves relative to the containing file, so this sits beside main.brs
            const assetSrcPath = s`${diskRootDir}/source/MyImageWithoutExt`;
            fsExtra.outputFileSync(assetSrcPath, 'PNG_DUMMY');
            const main = diskProgram.setFile('source/main.brs', `
                sub main()
                    m.uri = "MyImageWithoutExt"
                end sub
            `);
            expectLocationLink(
                diskProgram.getDefinition(main.srcPath, util.createPosition(2, 35)),
                assetSrcPath,
                util.createRange(2, 29, 2, 46)
            );
        });

        it('navigates to an extensionless asset referenced from an xml attribute', () => {
            const assetSrcPath = s`${diskRootDir}/images/MyImageWithoutExt`;
            fsExtra.outputFileSync(assetSrcPath, 'PNG_DUMMY');
            const xmlFile = diskProgram.setFile('components/MainScene.xml', `
                <component name="MainScene" extends="Scene">
                    <children>
                        <Poster uri="pkg:/images/MyImageWithoutExt" />
                    </children>
                </component>
            `);
            expectLocationLink(
                diskProgram.getDefinition(xmlFile.srcPath, util.createPosition(3, 45)),
                assetSrcPath,
                util.createRange(3, 37, 3, 66)
            );
        });

        it('navigates to a font asset referenced by a <Font uri> attribute', () => {
            const fontSrcPath = s`${diskRootDir}/fonts/MyFont.ttf`;
            fsExtra.outputFileSync(fontSrcPath, 'TTF_DUMMY');
            const xmlFile = diskProgram.setFile('components/MainScene.xml', `
                <component name="MainScene" extends="Scene">
                    <children>
                        <Font uri="pkg:/fonts/MyFont.ttf" />
                    </children>
                </component>
            `);
            expectLocationLink(
                diskProgram.getDefinition(xmlFile.srcPath, util.createPosition(3, 40)),
                fontSrcPath,
                util.createRange(3, 35, 3, 56)
            );
        });

        it('navigates to an image referenced by a <Scene backgroundURI> attribute', () => {
            const imgSrcPath = s`${diskRootDir}/images/bg.jpg`;
            fsExtra.outputFileSync(imgSrcPath, 'JPG_DUMMY');
            const xmlFile = diskProgram.setFile('components/MainScene.xml', `
                <component name="MainScene" extends="Scene">
                    <children>
                        <Scene backgroundURI="pkg:/images/bg.jpg" />
                    </children>
                </component>
            `);
            expectLocationLink(
                diskProgram.getDefinition(xmlFile.srcPath, util.createPosition(3, 50)),
                imgSrcPath,
                util.createRange(3, 46, 3, 64)
            );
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

        function definitionAt(srcPath: string, line: number, character: number) {
            return program.getDefinition(srcPath, util.createPosition(line, character));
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
                'end sub'
            ));
            program.validate();
            const expected = [loc(file.srcPath, 1, 4, 1, 9)];
            //print |alpha
            expect(definitionAt(file.srcPath, 2, 10)).to.eql(expected);
            //print al|pha
            expect(definitionAt(file.srcPath, 2, 12)).to.eql(expected);
            //print alpha|  (the end of a range is inclusive)
            expect(definitionAt(file.srcPath, 2, 15)).to.eql(expected);

            //print| alpha  (immediately after `print`, which has no definition)
            expect(definitionAt(file.srcPath, 2, 9)).to.eql([]);
            //leading whitespace
            expect(definitionAt(file.srcPath, 2, 2)).to.eql([]);
        });

        it('finds identifiers at column 0 of a line and at the end of a line', () => {
            const file = program.setFile('source/main.brs', lines('\n',
                'sub main()',
                'beta = 1',
                'print beta',
                'end sub'
            ));
            program.validate();
            const expected = [loc(file.srcPath, 1, 0, 1, 4)];
            //|beta = 1
            expect(definitionAt(file.srcPath, 1, 0)).to.eql(expected);
            //print beta|
            expect(definitionAt(file.srcPath, 2, 10)).to.eql(expected);
            //print |beta
            expect(definitionAt(file.srcPath, 2, 6)).to.eql(expected);
        });

        it('handles CRLF line endings and returns the uri of the other file for cross-file definitions', () => {
            const libFile = program.setFile('source/lib.brs', lines('\r\n',
                `' helpers`,
                'function helper()',
                '    return 1',
                'end function'
            ));
            const mainFile = program.setFile('source/main.brs', lines('\r\n',
                'sub main()',
                '    helper()',
                'helper()',
                '    x = helper()',
                'end sub'
            ));
            program.validate();
            const expected = [loc(libFile.srcPath, 1, 0, 3, 12)];
            //|helper()
            expect(definitionAt(mainFile.srcPath, 1, 4)).to.eql(expected);
            //hel|per()
            expect(definitionAt(mainFile.srcPath, 1, 7)).to.eql(expected);
            //helper|()
            expect(definitionAt(mainFile.srcPath, 1, 10)).to.eql(expected);
            //column 0 after a `\r\n`
            expect(definitionAt(mainFile.srcPath, 2, 0)).to.eql(expected);
            //x = helper|()
            expect(definitionAt(mainFile.srcPath, 3, 14)).to.eql(expected);
        });

        it('uses utf-16 code units for characters after a surrogate pair emoji on the same line', () => {
            const file = program.setFile('source/main.brs', lines('\n',
                'sub main()',
                '    name = "x"',
                '    print "😀😀" + name',
                '    x = "😀": y = 1',
                '    print y',
                'end sub'
            ));
            program.validate();
            //each emoji is 2 utf-16 code units, so `name` starts at 19 (not 17)
            const expected = [loc(file.srcPath, 1, 4, 1, 8)];
            expect(definitionAt(file.srcPath, 2, 19)).to.eql(expected);
            expect(definitionAt(file.srcPath, 2, 21)).to.eql(expected);
            expect(definitionAt(file.srcPath, 2, 23)).to.eql(expected);

            //the declaration of `y` comes after an emoji on its line
            expect(definitionAt(file.srcPath, 4, 10)).to.eql([loc(file.srcPath, 3, 14, 3, 15)]);
            //y| = 1
            expect(definitionAt(file.srcPath, 3, 15)).to.eql([loc(file.srcPath, 3, 14, 3, 15)]);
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
                '    after = msg',
                '    print after + name',
                'end sub'
            ));
            program.validate();
            const nameDeclaration = [loc(file.srcPath, 1, 4, 1, 8)];
            //inside `${}` on later lines of the template string
            expect(definitionAt(file.srcPath, 3, 13)).to.eql(nameDeclaration);
            expect(definitionAt(file.srcPath, 3, 15)).to.eql(nameDeclaration);
            expect(definitionAt(file.srcPath, 4, 8)).to.eql(nameDeclaration);
            expect(definitionAt(file.srcPath, 4, 10)).to.eql(nameDeclaration);

            //after the template string (both the declaration and the usage come after it)
            expect(definitionAt(file.srcPath, 6, 10)).to.eql([loc(file.srcPath, 5, 4, 5, 9)]);
            expect(definitionAt(file.srcPath, 6, 15)).to.eql([loc(file.srcPath, 5, 4, 5, 9)]);
            //after = msg|
            expect(definitionAt(file.srcPath, 5, 15)).to.eql([loc(file.srcPath, 2, 4, 2, 7)]);
            //print after + name|
            expect(definitionAt(file.srcPath, 6, 22)).to.eql(nameDeclaration);
        });

        it('finds items on the last line of a file with no trailing newline', () => {
            const file = program.setFile('source/main.brs', lines('\n',
                'sub main()',
                '    last()',
                'end sub',
                'sub last(): value = 1: print value: end sub'
            ));
            program.validate();
            //print value|:
            expect(definitionAt(file.srcPath, 3, 34)).to.eql([loc(file.srcPath, 3, 12, 3, 17)]);
            //print |value
            expect(definitionAt(file.srcPath, 3, 29)).to.eql([loc(file.srcPath, 3, 12, 3, 17)]);
            //the function statement ends at the very end of the file
            expect(definitionAt(file.srcPath, 1, 4)).to.eql([loc(file.srcPath, 3, 0, 3, 43)]);
        });

        it('finds symbols in namespaces, classes, and empty function bodies across files', () => {
            const libFile = program.setFile('source/lib.bs', lines('\n',
                'namespace alpha.beta',
                '    function noop()',
                '    end function',
                '    class Widget',
                '        sub render()',
                '        end sub',
                '    end class',
                'end namespace',
                'sub empty()',
                'end sub'
            ));
            const mainFile = program.setFile('source/main.bs', lines('\n',
                'sub main()',
                '    alpha.beta.noop()',
                '    w = new alpha.beta.Widget()',
                '    empty()',
                'end sub'
            ));
            program.validate();
            //new alpha.beta.|Widget()
            expect(definitionAt(mainFile.srcPath, 2, 24)).to.eql([loc(libFile.srcPath, 3, 10, 3, 16)]);
            //new alpha.beta.Widget|()
            expect(definitionAt(mainFile.srcPath, 2, 29)).to.eql([loc(libFile.srcPath, 3, 10, 3, 16)]);
            //alpha.beta.noop|()  (an empty function inside a namespace)
            expect(definitionAt(mainFile.srcPath, 1, 19)).to.eql([loc(libFile.srcPath, 1, 4, 2, 16)]);
            //empty|()  (an empty function)
            expect(definitionAt(mainFile.srcPath, 3, 9)).to.eql([loc(libFile.srcPath, 8, 0, 9, 7)]);
        });

        it('finds namespaced consts and enum members in another file', () => {
            const libFile = program.setFile('source/lib.bs', lines('\n',
                'namespace alpha',
                '    const PI = 3.14',
                '    enum Direction',
                '        up = "up"',
                '    end enum',
                'end namespace'
            ));
            const mainFile = program.setFile('source/main.bs', lines('\n',
                'sub main()',
                '    print alpha.PI',
                '    print alpha.Direction.up',
                'end sub'
            ));
            program.validate();
            //print alpha.PI|
            expect(definitionAt(mainFile.srcPath, 1, 18)).to.eql([loc(libFile.srcPath, 1, 10, 1, 12)]);
            //print alpha.Direction.up|
            expect(definitionAt(mainFile.srcPath, 2, 28)).to.eql([loc(libFile.srcPath, 3, 8, 3, 10)]);
            //print alpha.Direc|tion.up
            expect(definitionAt(mainFile.srcPath, 2, 21)).to.eql([loc(libFile.srcPath, 2, 9, 2, 18)]);
        });
    });

    describe('inactive conditional compile branches', () => {
        function definitionLines(file: BrsFile, line: number, character: number) {
            return program.getDefinition(file.srcPath, util.createPosition(line, character)).map(x => (x as Location).range.start.line);
        }

        it('finds active declarations from another file, but not inactive ones', () => {
            program.setFile('source/lib.bs', `
                const MAX = 3
                enum Direction
                    up = 1
                end enum
                interface Thing
                end interface
                class Person
                end class
                #if false
                    const OFF = 1
                #end if
                #if true
                    const INNER = 1
                #end if
            `);
            const brsFile = program.setFile<BrsFile>('source/legacy.brs', `
                sub legacy()
                    #if false
                        helper()
                    #end if
                end sub
                sub helper()
                end sub
            `);
            const file = program.setFile<BrsFile>('source/main.bs', `
                sub main()
                    #if false
                        print MAX
                        print Direction.up
                        value as Thing = invalid
                        person = new Person()
                        print OFF
                        print INNER
                    #end if
                end sub
            `);
            program.validate();
            expect(definitionLines(file, 3, 32)).to.eql([1]);
            expect(definitionLines(file, 4, 33)).to.eql([2]);
            expect(definitionLines(file, 4, 41)).to.eql([3]);
            expect(definitionLines(file, 6, 39)).to.eql([7]);
            expect(definitionLines(file, 7, 31)).to.eql([]);
            expect(definitionLines(file, 8, 32)).to.eql([]);
            expect(definitionLines(brsFile, 3, 27)).to.eql([6]);
        });
    });
});
