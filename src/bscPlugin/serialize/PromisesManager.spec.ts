import * as fsExtra from 'fs-extra';
import { expect } from '../../chai-config.spec';
import { Program } from '../../Program';
import { standardizePath as s } from '../../util';
import { tempDir, rootDir, outDir, trim, expectDiagnostics, expectZeroDiagnostics } from '../../testHelpers.spec';
import { DiagnosticMessages } from '../../DiagnosticMessages';
import { PromisesManager } from './PromisesManager';
import type { BrsFile } from '../../files/BrsFile';
import { createSandbox } from 'sinon';
const sinon = createSandbox();

const promisesPackageDir = s`${__dirname}/../../../node_modules/@rokucommunity/promises`;

describe('PromisesManager', () => {
    let program: Program;

    beforeEach(() => {
        fsExtra.ensureDirSync(tempDir);
        fsExtra.emptyDirSync(tempDir);
        program = new Program({
            rootDir: rootDir,
            outDir: outDir
        });
    });
    afterEach(() => {
        sinon.restore();
        program.dispose();
        fsExtra.emptyDirSync(tempDir);
    });

    describe('applyPrefix', () => {
        it('prefixes function declarations and references to them', () => {
            expect(PromisesManager.applyPrefix(trim`
                function create()
                    return createObject("roSGNode", "Promise")
                end function
                function chain(promise)
                    callback = internal_defaultCallback
                    return onThen(create(), callback)
                end function
                function onThen(promise, callback)
                end function
                function internal_defaultCallback()
                end function
            `, 'promises')).to.eql(trim`
                function promises_create()
                    return createObject("roSGNode", "promises_Promise")
                end function
                function promises_chain(promise)
                    callback = promises_internal_defaultCallback
                    return promises_onThen(promises_create(), callback)
                end function
                function promises_onThen(promise, callback)
                end function
                function promises_internal_defaultCallback()
                end function
            `);
        });

        it('does not prefix anything that is already prefixed', () => {
            const source = trim`
                function promises_create()
                    return createObject("roSGNode", "promises_Promise")
                end function
                function promises_chain()
                    return promises_create()
                end function
            `;
            expect(PromisesManager.applyPrefix(source, 'promises')).to.eql(source);
        });

        it('does not prefix member names, AA keys, or locals that share a function name', () => {
            const source = trim`
                function chain(create)
                    print create
                    result = {
                        chain: function()
                            return m.chain
                        end function
                    }
                    for each chain in [1, 2]
                        print chain
                    end for
                    return result.create()
                end function
                function create()
                end function
            `;
            expect(PromisesManager.applyPrefix(source, 'promises')).to.eql(trim`
                function promises_chain(create)
                    print create
                    result = {
                        chain: function()
                            return m.chain
                        end function
                    }
                    for each chain in [1, 2]
                        print chain
                    end for
                    return result.create()
                end function
                function promises_create()
                end function
            `);
        });

        it('only renames the Promise component in createObject calls', () => {
            expect(PromisesManager.applyPrefix(trim`
                function isPromise(value)
                    print "Promise"
                    return createObject("roSGNode", "Promise")
                end function
            `, 'promises')).to.eql(trim`
                function promises_isPromise(value)
                    print "Promise"
                    return createObject("roSGNode", "promises_Promise")
                end function
            `);
        });

        it('produces a library whose every function reference resolves', () => {
            program.setFile('source/promises.brs', PromisesManager.applyPrefix(
                fsExtra.readFileSync(s`${promisesPackageDir}/dist/source/promises.brs`).toString(),
                'promises'
            ));
            program.setFile('components/promises/Promise.xml', PromisesManager.applyComponentPrefix(
                fsExtra.readFileSync(s`${promisesPackageDir}/dist/components/Promise.xml`).toString(),
                'promises'
            ));
            program.validate();
            //the library itself has a few unreachable sections, which are not relevant here
            expectZeroDiagnostics(program.getDiagnostics().filter(x => x.code !== 'unreachable-code'));
        });
    });

    describe('applyComponentPrefix', () => {
        it('renames the component and drops the source map comment', () => {
            expect(PromisesManager.applyComponentPrefix(trim`
                <component name="Promise" extends="Node">
                </component>
                <!--//# sourceMappingURL=./Promise.xml.map -->
            `, 'rokucommunity_promises')).to.eql(trim`
                <component name="rokucommunity_promises_Promise" extends="Node">
                </component>
            ` + '\n');
        });
    });

    describe('program', () => {
        it('uses the embedded library by default', () => {
            expect(program.promisesPkgPath).to.eql(s`source/promises.brs`);
        });

        function getPrefix(manifest: string) {
            fsExtra.outputFileSync(s`${rootDir}/manifest`, manifest);
            const otherProgram = new Program({ rootDir: rootDir });
            const prefix = otherProgram.promisesPrefix;
            otherProgram.dispose();
            return prefix;
        }

        it('builds the prefix from an ID that is derived from the manifest', () => {
            const prefix = getPrefix('title=My App\nmajor_version=1\n');
            expect(prefix).to.match(/^bsc_[0-9a-f]{8}_promises$/);

            //the same manifest always produces the same prefix
            expect(getPrefix('title=My App\nmajor_version=1\n')).to.eql(prefix);

            //a different app produces a different prefix
            expect(getPrefix('title=Other App\nmajor_version=1\n')).not.to.eql(prefix);
        });

        it('keeps the same ID when the version numbers change', () => {
            const prefix = getPrefix('title=My App\nmajor_version=1\nminor_version=0\nbuild_version=1\n');
            expect(getPrefix('title=My App\nmajor_version=2\nminor_version=5\nbuild_version=00042\n')).to.eql(prefix);
            expect(getPrefix('title=My App\n')).to.eql(prefix);
            expect(getPrefix('title=My App\nBUILD_VERSION=7\n')).to.eql(prefix);
        });

        it('keeps the same ID when only the formatting of the manifest changes', () => {
            const prefix = getPrefix('title=My App\nsplash_color=#000000\n');
            //line endings
            expect(getPrefix('title=My App\r\nsplash_color=#000000\r\n')).to.eql(prefix);
            //order
            expect(getPrefix('splash_color=#000000\ntitle=My App\n')).to.eql(prefix);
            //comments and blank lines
            expect(getPrefix('# the app\ntitle=My App\n\n# colors\nsplash_color=#000000\n')).to.eql(prefix);
            //trailing whitespace
            expect(getPrefix('title=My App  \nsplash_color=#000000\n')).to.eql(prefix);
        });

        it('changes the ID when any other manifest value changes', () => {
            const prefix = getPrefix('title=My App\nsplash_color=#000000\n');
            expect(getPrefix('title=My App\nsplash_color=#ffffff\n')).not.to.eql(prefix);
            expect(getPrefix('title=My App\nsplash_color=#000000\nui_resolutions=fhd\n')).not.to.eql(prefix);
        });

        it('uses the hash of an empty manifest when there is no manifest', () => {
            expect(program.promisesPrefix).to.eql('bsc_d41d8cd9_promises');
        });

        it('uses promisesSourceDestinationDir for the embedded library', () => {
            program.options.promisesSourceDestinationDir = 'source/opt';
            expect(program.promisesPkgPath).to.eql(s`source/opt/promises.brs`);
        });

        it('reads promisesSourceDestinationDir from compilerOptions', () => {
            const otherProgram = new Program({ rootDir: rootDir, compilerOptions: { promisesSourceDestinationDir: '/source/lib/' } });
            expect(otherProgram.promisesPkgPath).to.eql(s`source/lib/promises.brs`);
            otherProgram.dispose();
        });

        it('puts the embedded component in components/promises by default', () => {
            expect(program.promisesComponentPkgPath).to.eql(s`components/promises/Promise.xml`);
        });

        it('uses promisesComponentDestinationDir for the embedded component', () => {
            const otherProgram = new Program({ rootDir: rootDir, compilerOptions: { promisesComponentDestinationDir: '/components/lib/' } });
            expect(otherProgram.promisesComponentPkgPath).to.eql(s`components/lib/Promise.xml`);
            //the script is not affected
            expect(otherProgram.promisesPkgPath).to.eql(s`source/promises.brs`);
            otherProgram.dispose();
        });

        it('is not affected by bslibDestinationDir', () => {
            program.options.bslibDestinationDir = 'source/opt';
            expect(program.promisesPkgPath).to.eql(s`source/promises.brs`);
        });
    });

    /**
     * Add a file with an async function, which is what makes the program need the promises library
     */
    function addAsyncFunction() {
        program.setFile('source/async.bs', `
            async function getUser()
            end function
        `);
    }

    describe('hasAsyncFunctions', () => {
        it('is false when no file has an async function', () => {
            program.setFile('source/main.bs', `
                function main()
                    async = 1
                    return async
                end function
            `);
            expect(program.hasAsyncFunctions).to.be.false;
        });

        it('is true for an async function, an async method, or an async anonymous function', () => {
            for (const source of [
                'async function main()\nend function',
                'class Person\n async function load()\n end function\nend class',
                'sub main()\n x = async sub()\n end sub\nend sub'
            ]) {
                program.setFile('source/main.bs', source);
                expect(program.hasAsyncFunctions, source).to.be.true;
            }
        });

        it('ignores async functions that are only declared in a typedef', () => {
            program.setFile('source/lib.brs', 'function getUser()\nend function');
            program.setFile('source/lib.d.bs', 'async function getUser()\nend function');
            expect(program.hasAsyncFunctions).to.be.false;
        });

        it('caches the result until a file is added, removed, or parsed again', () => {
            const file = program.setFile<BrsFile>('source/main.bs', 'function main()\nend function');
            let scans = 0;
            sinon.stub(file, 'hasAsyncFunctions').get(() => {
                scans++;
                return false;
            });
            expect(program.hasAsyncFunctions).to.be.false;
            expect(program.hasAsyncFunctions).to.be.false;
            expect(scans).to.equal(1);

            //adding a file
            program.setFile('source/other.bs', '');
            expect(program.hasAsyncFunctions).to.be.false;
            expect(scans).to.equal(2);

            //removing a file
            program.removeFile('source/other.bs');
            expect(program.hasAsyncFunctions).to.be.false;
            expect(scans).to.equal(3);

            //parsing a file again
            file.parse('function main()\nend function');
            expect(program.hasAsyncFunctions).to.be.false;
            expect(scans).to.equal(4);
        });

        it('updates when files change', () => {
            addAsyncFunction();
            expect(program.hasAsyncFunctions).to.be.true;
            program.setFile('source/async.bs', 'function getUser()\nend function');
            expect(program.hasAsyncFunctions).to.be.false;
            addAsyncFunction();
            program.removeFile('source/async.bs');
            expect(program.hasAsyncFunctions).to.be.false;
        });
    });

    describe('build without async functions', () => {
        it('does not add the library, its component, or the import', async () => {
            program.setFile('components/Comp.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="Comp" extends="Group">
                </component>
            `);
            await program.build({ outDir: outDir });
            expect(fsExtra.pathExistsSync(s`${outDir}/source/promises.brs`)).to.be.false;
            expect(fsExtra.pathExistsSync(s`${outDir}/components/promises/Promise.xml`)).to.be.false;
            const component = fsExtra.readFileSync(s`${outDir}/components/Comp.xml`).toString();
            expect(component).not.to.include('promises.brs');
            //bslib is still always imported
            expect(component).to.include('<script type="text/brightscript" uri="pkg:/source/bslib.brs" />');
        });

        it('adds the library once an async function is added, and drops it once the last one is removed', async () => {
            await program.build({ outDir: outDir });
            expect(fsExtra.pathExistsSync(s`${outDir}/source/promises.brs`)).to.be.false;

            addAsyncFunction();
            fsExtra.emptyDirSync(outDir);
            await program.build({ outDir: outDir });
            expect(fsExtra.pathExistsSync(s`${outDir}/source/promises.brs`)).to.be.true;

            program.removeFile('source/async.bs');
            fsExtra.emptyDirSync(outDir);
            await program.build({ outDir: outDir });
            expect(fsExtra.pathExistsSync(s`${outDir}/source/promises.brs`)).to.be.false;
        });
    });

    describe('build', () => {
        beforeEach(() => {
            addAsyncFunction();
        });

        it('copies the embedded library and its component, with prefixes', async () => {
            await program.build({ outDir: outDir });

            const library = fsExtra.readFileSync(s`${outDir}/source/promises.brs`).toString();
            const prefix = program.promisesPrefix;
            expect(library).to.include(`function ${prefix}_chain(`);
            expect(library).to.include(`createObject("roSGNode", "${prefix}_Promise")`);
            expect(library).not.to.match(/^function chain\(/m);

            expect(
                fsExtra.readFileSync(s`${outDir}/components/promises/Promise.xml`).toString()
            ).to.include(`<component name="${prefix}_Promise" extends="Node">`);
        });

        it('uses the same manifest-based prefix for the library, its component, and the transpiled calls', async () => {
            fsExtra.outputFileSync(s`${rootDir}/manifest`, 'title=My App\n');
            program.dispose();
            program = new Program({ rootDir: rootDir, outDir: outDir });
            const prefix = program.promisesPrefix;
            expect(prefix).not.to.eql('bsc_d41d8cd9_promises');
            program.setFile('source/main.bs', `
                async function main()
                    return 1
                end function
            `);
            await program.build({ outDir: outDir });
            expect(fsExtra.readFileSync(s`${outDir}/source/main.brs`).toString()).to.include(`return ${prefix}_try(`);
            expect(fsExtra.readFileSync(s`${outDir}/source/promises.brs`).toString()).to.include(`function ${prefix}_try(`);
            expect(fsExtra.readFileSync(s`${outDir}/components/promises/Promise.xml`).toString()).to.include(`name="${prefix}_Promise"`);
        });

        it('copies the embedded library to promisesSourceDestinationDir, and imports it from there', async () => {
            program.options.promisesSourceDestinationDir = 'source/opt';
            program.setFile('components/Comp.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="Comp" extends="Group">
                </component>
            `);
            await program.build({ outDir: outDir });
            expect(fsExtra.pathExistsSync(s`${outDir}/source/opt/promises.brs`)).to.be.true;
            expect(fsExtra.pathExistsSync(s`${outDir}/source/promises.brs`)).to.be.false;
            //bslib stays where it was
            expect(fsExtra.pathExistsSync(s`${outDir}/source/bslib.brs`)).to.be.true;
            const component = fsExtra.readFileSync(s`${outDir}/components/Comp.xml`).toString();
            expect(component).to.include('<script type="text/brightscript" uri="pkg:/source/opt/promises.brs" />');
            expect(component).to.include('<script type="text/brightscript" uri="pkg:/source/bslib.brs" />');
        });

        it('copies the embedded component to promisesComponentDestinationDir', async () => {
            program.options.promisesComponentDestinationDir = 'components/lib/async';
            await program.build({ outDir: outDir });
            expect(
                fsExtra.readFileSync(s`${outDir}/components/lib/async/Promise.xml`).toString()
            ).to.include(`<component name="${program.promisesPrefix}_Promise" extends="Node">`);
            expect(fsExtra.pathExistsSync(s`${outDir}/components/promises/Promise.xml`)).to.be.false;
            //the script stays where it was
            expect(fsExtra.pathExistsSync(s`${outDir}/source/promises.brs`)).to.be.true;
        });

        it('follows a change to promisesComponentDestinationDir between builds', async () => {
            await program.build({ outDir: outDir });
            expect(fsExtra.pathExistsSync(s`${outDir}/components/promises/Promise.xml`)).to.be.true;

            program.options.promisesComponentDestinationDir = 'components/lib';
            fsExtra.emptyDirSync(outDir);
            await program.build({ outDir: outDir });
            expect(fsExtra.pathExistsSync(s`${outDir}/components/lib/Promise.xml`)).to.be.true;
            expect(fsExtra.pathExistsSync(s`${outDir}/components/promises/Promise.xml`)).to.be.false;
        });

        it('keeps the embedded library in source when only bslibDestinationDir is set', async () => {
            program.options.bslibDestinationDir = 'source/opt';
            await program.build({ outDir: outDir });
            expect(fsExtra.pathExistsSync(s`${outDir}/source/opt/bslib.brs`)).to.be.true;
            expect(fsExtra.pathExistsSync(s`${outDir}/source/promises.brs`)).to.be.true;
            expect(fsExtra.pathExistsSync(s`${outDir}/source/opt/promises.brs`)).to.be.false;
        });

        it('copies the embedded library on every build', async () => {
            await program.build({ outDir: outDir });
            fsExtra.emptyDirSync(outDir);
            await program.build({ outDir: outDir });
            expect(fsExtra.pathExistsSync(s`${outDir}/source/promises.brs`)).to.be.true;
            expect(fsExtra.pathExistsSync(s`${outDir}/components/promises/Promise.xml`)).to.be.true;
        });

        it('adds its own copy even when the project has a ropm copy of the library', async () => {
            program.setFile('source/roku_modules/promises/promises.brs', 'function promises_chain()\nend function');
            program.setFile('components/Comp.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="Comp" extends="Group">
                </component>
            `);
            await program.build({ outDir: outDir });
            expect(fsExtra.pathExistsSync(s`${outDir}/source/promises.brs`)).to.be.true;
            expect(fsExtra.pathExistsSync(s`${outDir}/components/promises/Promise.xml`)).to.be.true;
            const component = fsExtra.readFileSync(s`${outDir}/components/Comp.xml`).toString();
            expect(component).to.include('<script type="text/brightscript" uri="pkg:/source/promises.brs" />');
            expect(component).not.to.include('roku_modules');
            //the embedded copy's names can't collide with the ropm copy's `promises_` names
            const library = fsExtra.readFileSync(s`${outDir}/source/promises.brs`).toString();
            expect(library).not.to.match(/^(function|sub) promises_/m);
            expect(fsExtra.readFileSync(s`${outDir}/components/promises/Promise.xml`).toString()).not.to.include('name="promises_Promise"');
        });

        it('does not copy the embedded library when the project has its own at the same path', async () => {
            program.setFile('source/promises.brs', 'function promises_chain()\nend function');
            await program.build({ outDir: outDir });
            expect(
                fsExtra.readFileSync(s`${outDir}/source/promises.brs`).toString()
            ).to.eql('function promises_chain()\nend function');
            expect(fsExtra.pathExistsSync(s`${outDir}/components/promises/Promise.xml`)).to.be.false;
        });
    });

    describe('validation', () => {
        it('does not flag an explicit script import of the embedded library', () => {
            addAsyncFunction();
            program.setFile('components/Comp.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="Comp" extends="Group">
                    <script type="text/brightscript" uri="pkg:/source/promises.brs" />
                </component>
            `);
            program.validate();
            expectZeroDiagnostics(program);
        });

        it('flags an explicit script import of the embedded library when nothing uses async, since it will not exist', () => {
            program.setFile('components/Comp.xml', trim`
                <?xml version="1.0" encoding="utf-8" ?>
                <component name="Comp" extends="Group">
                    <script type="text/brightscript" uri="pkg:/source/promises.brs" />
                </component>
            `);
            program.validate();
            expectDiagnostics(program, [
                DiagnosticMessages.referencedFileDoesNotExist()
            ]);
        });
    });
});
