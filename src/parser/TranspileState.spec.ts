import { expect } from '../chai-config.spec';
import { Lexer } from '../lexer/Lexer';
import { standardizePath as s, util } from '../util';
import { createSandbox } from 'sinon';
const sinon = createSandbox();
import { rootDir } from '../testHelpers.spec';
import { TranspileState } from './TranspileState';

describe('TranspileState', () => {
    const srcPath = s`${rootDir}/source/main.brs`;

    it('maps code from a file to its position', () => {
        const state = new TranspileState(srcPath, {});
        const token = Lexer.scan('\n    print', { srcPath: srcPath }).tokens[1];
        const node = state.tokenToSourceNode(token);
        expect([node.line, node.column]).to.eql([2, 4]);
        expect(state.sourceNode(token, 'print').line).to.eql(2);
    });

    it('does not map code parsed from a snippet, since its position is not in any file', () => {
        const state = new TranspileState(srcPath, {});
        const token = Lexer.scan('\n    print').tokens[1];
        expect(token.sourceInfo).to.exist;
        expect(state.tokenToSourceNode(token).line).to.be.null;
        expect(state.sourceNode(token, 'print').line).to.be.null;
    });

    it('converts each uri to a source path only once', () => {
        const state = new TranspileState(srcPath, { rootDir: rootDir, sourceRoot: s`${rootDir}/../sourceRoot` });
        const tokens = Lexer.scan('print a, b', { srcPath: srcPath }).tokens.slice(0, 4);
        const uriToPath = sinon.spy(util, 'uriToPath');
        try {
            const sources = tokens.map(x => state.tokenToSourceNode(x).source);
            expect(uriToPath.callCount).to.eql(1);
            //every token still gets the sourceRoot path
            expect(new Set(sources)).to.eql(new Set([s`${rootDir}/../sourceRoot/source/main.brs`]));
        } finally {
            uriToPath.restore();
        }
    });
});
