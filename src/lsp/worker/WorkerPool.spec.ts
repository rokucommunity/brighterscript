import { expect } from '../../chai-config.spec';
import { getDefaultMaxWorkerThreads, MEMORY_GB_PER_V8_INSTANCE, WorkerPool } from './WorkerPool';
import { Worker } from 'worker_threads';
import * as sinon from 'sinon';
import * as os from 'os';

describe('WorkerPool', () => {
    let pool: WorkerPool;
    let workers: Array<Worker & { postMessage: sinon.SinonStub; terminate: sinon.SinonStub; once: sinon.SinonStub }> = [];

    /**
     * Simulate a worker unexpectedly exiting by invoking the `'exit'` handler that `WorkerPool` registered on it
     * via `worker.once('exit', ...)`
     */
    function emitExit(worker: { once: sinon.SinonStub }) {
        const call = worker.once.getCalls().find(c => c.args[0] === 'exit');
        call?.args[1]?.();
    }

    beforeEach(() => {
        workers = [];
        //our factory creates fake workers so we don't have to spin up real threads for these tests
        pool = new WorkerPool(() => {
            const worker = {
                postMessage: sinon.stub(),
                terminate: sinon.stub().resolves(),
                once: sinon.stub(),
                on: sinon.stub()
            } as any;
            workers.push(worker);
            return worker;
        });
        //keep tests deterministic regardless of how many CPUs the test machine has
        pool.maxWorkers = 2;
    });

    afterEach(() => {
        sinon.restore();
    });

    describe('default max workers', () => {
        it('should be a positive number', () => {
            expect(getDefaultMaxWorkerThreads()).to.be.greaterThan(0);
        });

        it('should allow as many threads as CPUs if not memory bound', () => {
            const numFakeCpus = 16;
            const bytesInGB = 1024 * 1024 * 1024;
            sinon.stub(os, 'cpus').returns(new Array(numFakeCpus));
            // 2 times more memory than needed
            sinon.stub(os, 'totalmem').returns(numFakeCpus * MEMORY_GB_PER_V8_INSTANCE * 2 * bytesInGB);
            expect(getDefaultMaxWorkerThreads()).to.be.eq(numFakeCpus);
            sinon.restore();
        });

        it('should only allow as many threads as memory allows', () => {
            const numFakeCpus = 16;
            const bytesInGB = 1024 * 1024 * 1024;
            sinon.stub(os, 'cpus').returns(new Array(numFakeCpus));
            // 5 GB of memory - should only allow 2 threads, even though 16 cores available
            // That's 2 * 2GB + 1GB buffer
            sinon.stub(os, 'totalmem').returns(5 * bytesInGB);
            expect(getDefaultMaxWorkerThreads()).to.be.eq(2);
            sinon.restore();
        });

        it('should not use all the memory', () => {
            const numFakeCpus = 16;
            const bytesInGB = 1024 * 1024 * 1024;
            sinon.stub(os, 'cpus').returns(new Array(numFakeCpus));
            const memory = 12 * bytesInGB;
            sinon.stub(os, 'totalmem').returns(memory);
            const numThreads = getDefaultMaxWorkerThreads();
            expect(numThreads * MEMORY_GB_PER_V8_INSTANCE * bytesInGB).to.be.lessThan(memory);
            sinon.restore();
        });
    });

    describe('preload', () => {
        it('respects maxWorkers even if a larger count is requested', () => {
            expect(workers.length).to.eql(0);

            pool.preload(5);
            //maxWorkers is 2, so preload should never exceed that cap
            expect(workers.length).to.eql(2);

            pool.preload(7);
            expect(workers.length).to.eql(2);
        });

        it('does not create extra workers if enough already exist', () => {
            pool.maxWorkers = 3;
            pool.preload(3);
            expect(workers.length).to.eql(3);

            pool.preload(2);
            expect(workers.length).to.eql(3);
        });
    });

    describe('assignProject', () => {
        it('creates a new worker when below maxWorkers', () => {
            const { worker } = pool.assignProject();
            expect(worker).to.equal(workers[0]);
            expect(workers).to.be.lengthOf(1);
        });

        it('creates additional workers up to maxWorkers', () => {
            pool.assignProject();
            pool.assignProject();
            expect(workers).to.be.lengthOf(2);
        });

        it('reuses the least-loaded worker once maxWorkers is reached', () => {
            const first = pool.assignProject();
            const second = pool.assignProject();
            //maxWorkers is 2, so a third project must be attached to one of the existing workers
            const third = pool.assignProject();
            expect(workers).to.be.lengthOf(2);
            expect([first.worker, second.worker]).to.include(third.worker);
        });

        it('sends an attachProject message with a transferable port', () => {
            const { worker, port } = pool.assignProject();
            const stub = worker.postMessage as sinon.SinonStub;
            expect(stub.calledOnce).to.be.true;
            const [message, transferList] = stub.firstCall.args;
            expect(message.type).to.eql('attachProject');
            expect(transferList).to.include(message.port);
            expect(port).to.exist;
        });

        it('reuses an idle preloaded worker instead of creating a new one', () => {
            pool.preload(2);
            expect(workers.length).to.eql(2);

            const { worker } = pool.assignProject();
            //no new worker should have been created; the idle preloaded worker should have been reused
            expect(workers.length).to.eql(2);
            expect(workers).to.include(worker);
        });

        it('does not throw when maxWorkers is 0 and there are no workers yet', () => {
            pool.maxWorkers = 0;
            const { worker } = pool.assignProject();
            expect(worker).to.exist;
            expect(workers.length).to.eql(1);
        });
    });

    describe('releaseProject', () => {
        it('terminates and removes a worker once its last project is released', () => {
            const { worker } = pool.assignProject();
            pool.releaseProject(worker);
            expect((worker.terminate as sinon.SinonStub).called).to.be.true;
            expect(pool['workers']).to.be.lengthOf(0);
        });

        it('keeps a worker alive while it still has other attached projects', () => {
            pool.maxWorkers = 1;
            const { worker: workerA } = pool.assignProject();
            const { worker: workerB } = pool.assignProject();
            expect(workerA).to.equal(workerB);

            pool.releaseProject(workerA);
            expect((workerA.terminate as sinon.SinonStub).called).to.be.false;
            expect(pool['workers']).to.be.lengthOf(1);

            pool.releaseProject(workerA);
            expect((workerA.terminate as sinon.SinonStub).called).to.be.true;
            expect(pool['workers']).to.be.lengthOf(0);
        });

        it('does not crash when releasing an unknown worker', () => {
            const unknownWorker = {} as Worker;
            pool.releaseProject(unknownWorker);
        });
    });

    describe('worker crash handling', () => {
        it('does not select a crashed worker again', () => {
            const { worker } = pool.assignProject();
            expect(pool['workers']).to.be.lengthOf(1);

            //simulate the worker crashing/exiting unexpectedly. The entry stays tracked (its project hasn't
            //released its slot yet) but is marked dead so it can't be handed out or counted toward maxWorkers
            emitExit(worker as any);
            expect(pool['workers'].filter(x => !x.isDead)).to.be.lengthOf(0);

            //a subsequent assignment should create a brand new worker instead of reusing the dead one
            const { worker: newWorker } = pool.assignProject();
            expect(newWorker).to.not.equal(worker);
            expect(pool['workers'].filter(x => !x.isDead)).to.be.lengthOf(1);

            //once the crashed worker's project releases its slot, the dead entry is dropped entirely
            pool.releaseProject(worker);
            expect(pool['workers'].some(x => x.worker === worker)).to.be.false;
        });

        it('does not double-splice or re-terminate when releaseProject already removed the entry', () => {
            const { worker } = pool.assignProject();
            pool.releaseProject(worker);
            expect(pool['workers']).to.be.lengthOf(0);

            //simulate the real 'exit' event firing after terminate() - should be a safe no-op, entry's already gone
            expect(() => emitExit(worker as any)).to.not.throw();
            expect(pool['workers']).to.be.lengthOf(0);
        });

        it('leaves no orphaned bookkeeping when a sibling releases a project after the shared worker crashed', () => {
            pool.maxWorkers = 1;
            const { worker } = pool.assignProject();
            pool.assignProject();
            expect(pool['workers']).to.be.lengthOf(1);

            //the worker crashes while two projects are still attached to it. The entry stays tracked so the
            //surviving tenants can still release their slots, but is dead so it's never handed out again
            emitExit(worker as any);
            expect(pool['workers'].filter(x => !x.isDead)).to.be.lengthOf(0);
            expect(pool['workers'][0].projectCount).to.eql(2);

            //each sibling project disposing afterward calls releaseProject with the now-dead worker - neither should
            //throw, resurrect the entry, or re-terminate the worker
            expect(() => pool.releaseProject(worker)).to.not.throw();
            expect(pool['workers'][0].projectCount).to.eql(1);
            expect(() => pool.releaseProject(worker)).to.not.throw();
            //the last tenant releasing drops the dead entry entirely
            expect(pool['workers']).to.be.lengthOf(0);
            expect((worker.terminate as sinon.SinonStub).called).to.be.false;
        });

        it('frees a maxWorkers slot as soon as a worker crashes, even while tenants remain', () => {
            pool.maxWorkers = 1;
            const { worker } = pool.assignProject();
            expect(pool['workers']).to.be.lengthOf(1);

            //the worker crashes while its project is still attached
            emitExit(worker as any);

            //the dead worker must not consume the only maxWorkers slot, so a new project gets a live worker
            const { worker: newWorker } = pool.assignProject();
            expect(newWorker).to.not.equal(worker);
        });
    });

    describe('worker errors', () => {
        it('logs an uncaught exception from a real worker thread instead of crashing the host process', async () => {
            //a real thread: an uncaught exception in it emits 'error' on the Worker object in this thread, which crashes the process if nothing listens
            const realPool = new WorkerPool(() => new Worker(`setTimeout(() => { throw new Error('boom from worker'); }, 0);`, { eval: true }));
            const logged = sinon.stub(realPool.logger, 'error');
            const { worker } = realPool.assignProject();
            await new Promise<void>((resolve) => {
                worker.once('exit', () => resolve());
            });
            expect(logged.getCalls().some(c => String(c.args.join(' ')).includes('boom from worker'))).to.be.true;
            realPool.dispose();
        });
    });

    describe('dispose', () => {
        it('terminates all workers', () => {
            pool.assignProject();
            pool.assignProject();
            pool.dispose();
            for (const worker of workers) {
                expect((worker.terminate as sinon.SinonStub).called).to.be.true;
            }
            expect(pool['workers']).to.be.lengthOf(0);
        });

        it('does not crash when worker.terminate() throws', () => {
            const { worker } = pool.assignProject();
            (worker.terminate as sinon.SinonStub).throws(new Error('Test crash'));
            //should not throw error
            pool.dispose();
        });
    });
});
