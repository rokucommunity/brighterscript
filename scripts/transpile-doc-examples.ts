import * as fsExtra from 'fs-extra';
import * as fastGlob from 'fast-glob';
import * as path from 'path';
import { Program } from '../src/Program';
import type { BsConfig } from '../src/BsConfig';
import type { ParseError } from 'jsonc-parser';
import { parse as parseJsonc, printParseErrorCode } from 'jsonc-parser';

const enableDebugLogging = false;

class DocCompiler {

    public constructor(
        readonly docPath: string,
        readonly enableDebugLogging: boolean
    ) {

    }

    private lines: string[];
    private index: number;
    private bsconfig: BsConfig;

    //move to the next line, and return that next line
    private advance() {
        this.index++;
        this.printLine(this.index);
        this.checkForBsConfigChanges();
        return this.currentLine;
    }

    /**
     * Look for special bsconfig "comments" in the markdown, and update the current bsconfig.json accordingly.
     * These bsconfig comments change the compile options for the rest of the file, unless another comment is found
     */
    private checkForBsConfigChanges() {
        const match = /<!--\s*bsconfig\.json\s*:\s*(.*)\s*-->/.exec(this.currentLine);
        if (match) {
            let text = match[1];

            let parseErrors = [] as ParseError[];
            this.bsconfig = parseJsonc(text, parseErrors) as BsConfig;
            if (parseErrors.length > 0) {
                throw new Error(
                    'bsconfig.json parse error ' +
                    printParseErrorCode(parseErrors[0].error) +
                    ' at json offset ' + parseErrors[0].offset +
                    ` at location ${this.docPath}:${this.index + 1}`
                );
            }
        }
    }

    private get currentLine() {
        return this.lines[this.index];
    }

    private get nextLine() {
        return this.lines[this.index + 1];
    }

    /**
     * Transpile every brighterscript example in the doc, and update the brightscript block that follows it.
     * @param write if true, save the result to disk. if false, leave the file alone
     * @returns true if the doc's contents changed (i.e. its brightscript examples were out of date)
     */
    public async run(write: boolean) {
        //get the docs file contents
        let contents = fsExtra.readFileSync(this.docPath).toString();
        const [eol] = /\r?\n/.exec(contents);
        //split the doc by newline
        this.lines = contents.split(/\r?\n/g);
        this.index = -1;

        while (this.nextLine !== undefined) {
            this.advance();
            if (this.currentLine.includes('```')) {
                try {
                    await this.processCodeBlock();
                } catch { }
            }
        }

        let result = this.lines.join(eol);
        result = this.customProcessing(this.docPath, result);
        const changed = result !== contents;
        if (write && changed) {
            fsExtra.writeFileSync(this.docPath, result);
        }
        delete this.lines;
        this.index = -1;
        return changed;
    }

    private customProcessing(docPath: string, contents: string) {
        const docName = docPath.split(/[\/\\]/).pop().toLowerCase();
        if (docName === 'plugins.md') {
            const regexp = /export interface Plugin(.|\r?\n)*?}/;
            //load the CompilerPlugin original source code
            const [latestInterface] = regexp.exec(
                fsExtra.readFileSync(`${__dirname}/../src/interfaces.ts`).toString()
            );
            contents = contents.replace(regexp, latestInterface);
        }
        return contents;
    }

    /**
     * Get the language of a code fence line (the first word, i.e. not options like `title="..."` or `{2,4}`)
     */
    private getLanguage(fenceLine: string) {
        return fenceLine.trimLeft().replace('```', '').trim().split(/\s+/)[0].toLowerCase();
    }

    private consumeCodeBlock() {
        if (this.currentLine.includes('```') === false) {
            return null;
        }
        const result = {
            language: '',
            startIndex: this.index,
            endIndex: -1,
            code: ''
        };

        //step past the opening ```
        let openingLine = this.currentLine;

        const lines = [] as string[];

        //get the language from this code block (the first word, i.e. not options like `title="..."` or `{2,4}`)
        result.language = this.getLanguage(openingLine);

        //find the rest of the source code block
        while (this.nextLine !== undefined && this.advance().includes('```') === false) {
            lines.push(this.currentLine);
        }

        result.endIndex = this.index;

        //step past the closing ```
        this.advance();

        result.code = lines.join('\n');
        this.logDebug(`Found "${result.language}" code block at lines ${result.startIndex + 1}-${result.endIndex + 1}`);
        return result;
    }

    private logDebug(...messages) {
        if (this.enableDebugLogging) {
            console.debug(...messages);
        }
    }

    public async processCodeBlock() {
        //get the source code block
        const sourceCodeBlock = this.consumeCodeBlock();

        //if the code block is not brighterscript, then exit here...no transpile necessary
        if (sourceCodeBlock.language !== 'brighterscript') {
            return;
        }

        //find the next code block. The transpiled output is the next brightscript block in the same section (no heading in between).
        //Otherwise this example has no transpiled output, so step back and let `run` process that next block as its own example
        let nextBlockIndex = this.index;
        let crossedHeading = false;
        while (this.lines[nextBlockIndex] !== undefined && this.lines[nextBlockIndex].includes('```') === false) {
            if (/^#+\s/.test(this.lines[nextBlockIndex])) {
                crossedHeading = true;
            }
            nextBlockIndex++;
        }
        if (crossedHeading || this.lines[nextBlockIndex] === undefined || this.getLanguage(this.lines[nextBlockIndex]) !== 'brightscript') {
            this.index = nextBlockIndex - 1;
            return;
        }
        while (this.index < nextBlockIndex) {
            this.advance();
        }

        const transpiledCodeBlock = this.consumeCodeBlock();

        //now that we have the range for the transpiled code, we need to transpile the source code
        console.log(`Transpiling ${sourceCodeBlock.language} block at lines ${sourceCodeBlock.startIndex}-${sourceCodeBlock.endIndex + 1}`);
        const transpiledCode = await this.transpile(sourceCodeBlock.code);
        let transpiledLines = transpiledCode.split(/\r?\n/g);

        //replace the old transpiled lines with the new ones
        const lineDiff = this.replaceLines(transpiledCodeBlock.startIndex + 1, transpiledCodeBlock.endIndex - 1, transpiledLines);

        //set the index to the location past the trailing ```
        this.index -= lineDiff;
    }

    /**
     * Replace lines.
     * @param startLineIndex - the index of the first line to begin replacing at. this line gets replaced.
     * @param endLineIndex - the index of the final line to be replaced. this line gets replaced
     * @returns the difference in line count from old to new (old - new)
     */
    private replaceLines(startLineIndex: number, endLineIndex: number, newLines: string[]) {
        const deletedItems = this.lines.splice(
            startLineIndex,
            (endLineIndex - startLineIndex) + 1,
            ...newLines
        );
        return deletedItems.length - newLines.length;
    }

    /**
     * Print the line at the specified index to the console,
     * but show the line number instead of index.
     * This is a debugging function
     */
    private printLine(index = this.index) {
        this.logDebug(
            (index + 1).toString().padStart(3, '0') + ':',
            this.lines[index]
        );
    }

    public async transpile(code: string) {
        const program = new Program({
            rootDir: `${__dirname}/rootDir`,
            files: [
                'source/main.bs'
            ],
            //use the current bsconfig
            ...(this.bsconfig ?? {})
        });
        const file = program.setFile({ src: `${__dirname}/rootDir/source/main.bs`, dest: 'source/main.bs' }, code);
        program.validate();
        const tranpileResult = (await program.getTranspiledFileContents(file.srcPath)).code;
        return tranpileResult.trim();
    }
}

/**
 * Transpiles every ```brighterscript example in docs/ and writes the output into the ```brightscript block that follows it,
 * so the docs always show what the current compiler actually produces.
 *
 * Usage:
 *   npm run transpile-doc-examples              update the docs in place
 *   npm run transpile-doc-examples -- --check   don't change anything, just fail if any doc is out of date (used in CI)
 */
(async function main() {
    const check = process.argv.includes('--check');
    const docsFolder = path.resolve(
        path.join(__dirname, '..', 'docs')
    );
    const docs = fastGlob.sync('**/*.md', {
        cwd: docsFolder,
        absolute: true
    });

    const outdated = [] as string[];
    for (let docPath of docs) {
        console.log('\n', docPath);
        const compiler = new DocCompiler(docPath, enableDebugLogging);
        if (await compiler.run(!check)) {
            outdated.push(path.relative(process.cwd(), docPath));
        }
    }

    if (check && outdated.length > 0) {
        console.error(`\nThe brightscript examples in these docs are out of date:\n${outdated.map(x => `  - ${x}`).join('\n')}\n\nRun \`npm run transpile-doc-examples\` and commit the changes.`);
        process.exitCode = 1;
    } else if (check) {
        console.log('\nAll doc examples are up to date');
    } else {
        console.log(`\nUpdated ${outdated.length} doc(s)`);
    }
}()).catch((e) => {
    console.error(e);
    process.exitCode = 1;
});
