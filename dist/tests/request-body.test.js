import assert from 'node:assert/strict';
import http from 'node:http';
import { suite, test } from 'node:test';
import TestBattery from 'test-battery';
import { createApp, HttpError, } from '../src/index.js';
function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}
function createTestApp(limit = 1024, timeout = 2000) {
    return createApp({
        application: { maxRequestSize: limit, requestBodyTimeout: timeout },
    }, {});
}
async function upload(app, send, headers = {}) {
    const port = await app.listen(0);
    let request;
    let deadline;
    try {
        const response = new Promise((resolve, reject) => {
            deadline = setTimeout(() => reject(new Error('Upload timed out')), 3000);
            request = http.request({
                hostname: '127.0.0.1', port, path: '/', method: 'POST', headers,
            }, response => {
                const chunks = [];
                response.on('data', chunk => chunks.push(chunk));
                response.on('error', reject);
                response.on('end', () => resolve({
                    status: response.statusCode,
                    text: Buffer.concat(chunks).toString(),
                    headers: response.headers,
                }));
            });
            request.on('error', error => {
                if (error.code !== 'EPIPE')
                    reject(error);
            });
            request.setTimeout(3000, () => {
                request.destroy(new Error('Upload test timed out'));
            });
        });
        // Observe failures even while the sender waits for a server-side event.
        void response.catch(() => { });
        await send(request);
        return await response;
    }
    finally {
        clearTimeout(deadline);
        request?.destroy();
        await app.close();
    }
}
suite('Request body readers', () => {
    TestBattery.test('runs eager middleware and ordered readers', battery => {
        const result = (async () => {
            const app = createTestApp();
            const middleware = deferred();
            const firstChunk = deferred();
            const releaseReader = deferred();
            const events = [];
            app.onRequestBody(async (chunk) => {
                events.push(`first:${chunk}`);
                firstChunk.resolve();
                await releaseReader.promise;
            });
            app.onRequestBody(async (chunk) => { events.push(`second:${chunk}`); });
            app.use(async (req) => {
                events.push('middleware');
                middleware.resolve();
                const first = req.body;
                const body = await req.body;
                events.push(`body:${body}:${first === req.body}`);
            });
            app.post('/', async (_req, res) => { await res.send('ok'); });
            const response = await upload(app, async (request) => {
                request.flushHeaders();
                await middleware.promise;
                request.write('one');
                await firstChunk.promise;
                releaseReader.resolve();
                request.end('two');
            });
            return { status: response.status, events };
        })();
        battery.test('shares one body and awaits every reader')
            .value(result).value({ status: 200, events: [
                'middleware', 'first:one', 'second:one',
                'first:two', 'second:two', 'body:onetwo:true',
            ] }).deepEqual;
    });
    TestBattery.test('cancels pending middleware before EOF', battery => {
        const result = (async () => {
            const app = createTestApp();
            const entered = deferred();
            const error = new HttpError(429, 'Slow down', { 'Retry-After': '10' });
            const events = [];
            app.onRequestBody(async () => { throw error; });
            app.onRequestBody(async () => { events.push('later reader'); });
            app.use(async (req) => {
                entered.resolve();
                void req.body;
                await new Promise(resolve => {
                    req.signal.addEventListener('abort', () => {
                        events.push('aborted');
                        resolve();
                    }, { once: true });
                });
            });
            app.use(async () => { events.push('later middleware'); });
            app.post('/', async () => { events.push('route'); });
            app.onFinalize(async (req) => {
                try {
                    await req.body;
                }
                catch (caught) {
                    events.push(caught === error ? 'same error' : 'wrong error');
                }
            });
            const response = await upload(app, async (request) => {
                request.flushHeaders();
                await entered.promise;
                request.write('bad');
            });
            return {
                status: response.status,
                retry: response.headers['retry-after'],
                connection: response.headers.connection,
                events,
            };
        })();
        battery.test('preserves headers, rejection, and finalization')
            .value(result).value({
            status: 429, retry: '10', connection: 'close',
            events: ['aborted', 'same error'],
        }).deepEqual;
    });
    TestBattery.test('preserves a reader-provided response', battery => {
        const result = (async () => {
            const app = createTestApp();
            const error = new HttpError({
                statusCode: 422, body: 'reader response',
                headers: { set: { 'X-Reader': 'yes' } },
            });
            const finalized = deferred();
            let sameError = false;
            app.onRequestBody(async () => { throw error; });
            app.post('/', async (_req, res) => { await res.send('success'); });
            app.onFinalize(async (req) => {
                try {
                    await req.body;
                }
                catch (caught) {
                    sameError = caught === error;
                }
                finalized.resolve();
            });
            const response = await upload(app, request => { request.write('bad'); });
            await finalized.promise;
            return [response.status, response.text, sameError];
        })();
        battery.test('does not replace the selected response or error')
            .value(result).value([422, 'reader response', true]).deepEqual;
    });
    TestBattery.test('blocks successful sends until body validation', battery => {
        const result = (async () => {
            const app = createTestApp();
            const sending = deferred();
            app.onRequestBody(async () => { throw new HttpError(400, 'Bad body'); });
            app.post('/', async (_req, res) => {
                sending.resolve();
                await res.send('must not escape');
            });
            const response = await upload(app, async (request) => {
                request.flushHeaders();
                await sending.promise;
                request.write('bad');
            });
            return [response.status, response.text];
        })();
        battery.test('sends only the failure')
            .value(result).value([400, '{"error":"Bad body"}']).deepEqual;
    });
    TestBattery.test('rejects large declarations and actual chunks', battery => {
        const result = (async () => {
            const statuses = [];
            for (const declared of [true, false]) {
                const app = createTestApp(4);
                let readers = 0;
                app.onRequestBody(async () => { readers++; });
                app.post('/', async (req) => { await req.body; });
                const response = await upload(app, request => {
                    if (declared)
                        request.flushHeaders();
                    else
                        request.write(Buffer.alloc(16 * 1024));
                }, declared ? { 'Content-Length': 1_000_000 } : {});
                statuses.push(response.status, readers);
            }
            return statuses;
        })();
        battery.test('enforces limits before readers without waiting for EOF')
            .value(result).value([413, 0, 413, 0]).deepEqual;
    });
    TestBattery.test('auth rejects an unfinished upload immediately', battery => {
        const result = (async () => {
            const app = createTestApp();
            let route = false;
            app.use(async () => ({ statusCode: 401, body: 'auth' }));
            app.post('/', async () => { route = true; });
            const response = await upload(app, request => {
                request.flushHeaders();
            });
            return [response.status, response.text, route];
        })();
        battery.test('does not await the upload')
            .value(result).value([401, 'auth', false]).deepEqual;
    });
    TestBattery.test('keeps deferred middleware responses terminal', battery => {
        const result = (async () => {
            const app = createTestApp();
            const sending = deferred();
            const events = [];
            app.use(async () => {
                events.push('returned');
                sending.resolve();
                return { statusCode: 200, body: 'terminal' };
            });
            app.use(async () => { events.push('later middleware'); });
            app.post('/', async () => { events.push('route'); });
            const response = await upload(app, async (request) => {
                request.flushHeaders();
                await sending.promise;
                request.end('body');
            });
            return [response.status, response.text, events];
        })();
        battery.test('closes logically before sending bytes')
            .value(result).value([200, 'terminal', ['returned']]).deepEqual;
    });
    TestBattery.test('counts bytes across separate chunks', battery => {
        const result = (async () => {
            const app = createTestApp(4);
            const accepted = deferred();
            const chunks = [];
            app.onRequestBody(async (chunk) => {
                chunks.push(chunk.toString());
                accepted.resolve();
            });
            app.post('/', async (req) => { await req.body; });
            const response = await upload(app, async (request) => {
                request.write('123');
                await accepted.promise;
                request.write('45');
            });
            return [response.status, chunks];
        })();
        battery.test('rejects the crossing chunk before invoking readers')
            .value(result).value([413, ['123']]).deepEqual;
    });
    TestBattery.test('resolves empty and DELETE bodies', battery => {
        const result = (async () => {
            const app = createTestApp();
            let readerCalls = 0;
            app.onRequestBody(async () => { readerCalls++; });
            app.post('/', async (req, res) => { await res.send((await req.body)); });
            app.delete('/', async (req, res) => {
                await res.send((await req.body));
            });
            const empty = await upload(app, request => { request.end(); });
            const port = await app.listen(0);
            try {
                const response = await fetch(`http://127.0.0.1:${port}/`, {
                    method: 'DELETE', body: 'delete body',
                });
                return [empty.status, empty.text, await response.text(), readerCalls];
            }
            finally {
                await app.close();
            }
        })();
        battery.test('uses the promise for every method without fake chunks')
            .value(result).value([200, '', 'delete body', 1]).deepEqual;
    });
    TestBattery.test('bounds stalled uploads and readers', battery => {
        const result = (async () => {
            const statuses = [];
            for (const stalledReader of [false, true]) {
                const app = createTestApp(1024, 40);
                app.onRequestBody(async () => {
                    if (stalledReader)
                        await new Promise(() => { });
                });
                app.post('/', async (req) => { await req.body; });
                const response = await upload(app, request => {
                    if (stalledReader)
                        request.end('body');
                    else
                        request.flushHeaders();
                });
                statuses.push(response.status);
            }
            return statuses;
        })();
        battery.test('returns 408 even if a reader never settles')
            .value(result).value([408, 408]).deepEqual;
    });
});
suite('Request body end handlers', () => {
    test('awaits ordered end handlers, including empty bodies', async () => {
        for (const body of ['', 'hello']) {
            const app = createTestApp();
            const events = [];
            const entered = deferred();
            const release = deferred();
            app.onRequestBody(async () => { events.push('chunk'); });
            app.onRequestBodyEnd(async () => {
                events.push('first');
                entered.resolve();
                await release.promise;
            });
            app.onRequestBodyEnd(async () => { events.push('second'); });
            app.use(async (req) => {
                await req.body;
                events.push('body');
            });
            app.post('/', async (_req, res) => { await res.send('ok'); });
            const result = await upload(app, async (request) => {
                request.end(body);
                await entered.promise;
                assert.deepEqual(events, body ? ['chunk', 'first'] : ['first']);
                release.resolve();
            });
            assert.equal(result.status, 200);
            assert.deepEqual(events, [
                ...(body ? ['chunk'] : []), 'first', 'second', 'body',
            ]);
        }
    });
    test('rejects after body access and skips later work', async () => {
        const app = createTestApp();
        const events = [];
        app.onRequestBodyEnd(async () => {
            throw new HttpError(400, 'Incomplete JSON', { 'X-Invalid': 'json' });
        });
        app.onRequestBodyEnd(async () => { events.push('later'); });
        app.use(async (req) => {
            void req.body;
            await new Promise(resolve => {
                req.signal.addEventListener('abort', () => resolve(), { once: true });
            });
        });
        app.post('/', async (_req, res) => {
            events.push('route');
            await res.send('ok');
        });
        const result = await upload(app, request => { request.end('{'); });
        assert.equal(result.status, 400);
        assert.equal(result.headers['x-invalid'], 'json');
        assert.deepEqual(events, []);
    });
    test('includes end handlers in the upload deadline', async () => {
        const app = createTestApp(1024, 40);
        app.onRequestBodyEnd(async () => { await new Promise(() => { }); });
        app.post('/', async (_req, res) => { await res.send('ok'); });
        const result = await upload(app, request => { request.end(); });
        assert.equal(result.status, 408);
    });
    test('preserves an end handler error response', async () => {
        const app = createTestApp();
        app.onRequestBodyEnd(async () => {
            throw new HttpError({ statusCode: 422, body: 'Incomplete document' });
        });
        app.post('/', async (_req, res) => { await res.send('ok'); });
        const result = await upload(app, request => { request.end(); });
        assert.equal(result.status, 422);
        assert.equal(result.text, 'Incomplete document');
    });
    test('skips end handlers after a body reader fails', async () => {
        const app = createTestApp();
        let ended = false;
        app.onRequestBody(async () => { throw new HttpError(400, 'Invalid'); });
        app.onRequestBodyEnd(async () => { ended = true; });
        app.post('/', async (_req, res) => { await res.send('ok'); });
        const result = await upload(app, request => { request.end('bad'); });
        assert.equal(result.status, 400);
        assert.equal(ended, false);
    });
});
suite('Middleware response priority', () => {
    for (const outcome of ['return', 'throw', 'continue', 'body']) {
        test(`retains reader failure until middleware ${outcome}`, async () => {
            const app = createTestApp();
            const failed = deferred();
            const entered = deferred();
            let later = false;
            let errors = 0;
            let signalAborted = false;
            app.onRequestBody(async () => {
                failed.resolve();
                throw new HttpError(422, 'Invalid upload');
            });
            app.use(async (req) => {
                entered.resolve();
                await failed.promise;
                await new Promise(resolve => setImmediate(resolve));
                signalAborted = req.signal.aborted;
                if (outcome === 'throw')
                    throw new HttpError(401, 'Authentication');
                if (outcome === 'return') {
                    return { statusCode: 401, body: 'Authentication' };
                }
                if (outcome === 'body') {
                    // Access alone establishes priority, even if the error is caught.
                    try {
                        await req.body;
                    }
                    catch { }
                    return { statusCode: 401, body: 'Too late' };
                }
            });
            app.use(async () => {
                later = true;
                return { headers: { set: { 'X-Later': 'yes' } } };
            });
            app.onError(async () => { errors++; });
            app.post('/', async (_req, res) => { await res.send('route'); });
            const result = await upload(app, async (request) => {
                request.flushHeaders();
                await entered.promise;
                request.write('bad');
            });
            const auth = outcome === 'return' || outcome === 'throw';
            assert.equal(signalAborted, false);
            assert.equal(result.status, auth ? 401 : 422);
            assert.equal(errors, outcome === 'return' ? 0 : 1);
            assert.equal(later, outcome === 'continue');
        });
    }
    test('ignores a late result after first body access', async () => {
        const app = createTestApp();
        const entered = deferred();
        const release = deferred();
        const finished = deferred();
        let calls = 0;
        app.onRequestBody(async () => { throw new HttpError(422, 'Invalid'); });
        app.use(async (req) => {
            void req.body;
            entered.resolve();
            await release.promise;
            finished.resolve();
            return { statusCode: 401, body: 'Late',
                headers: { set: { 'X-Late': 'yes' } } };
        });
        app.onError(async () => { calls++; });
        app.post('/', async (_req, res) => { await res.send('route'); });
        const result = await upload(app, async (request) => {
            request.flushHeaders();
            await entered.promise;
            request.write('bad');
        });
        release.resolve();
        await finished.promise;
        assert.equal(result.status, 422);
        assert.equal(result.headers['x-late'], undefined);
        assert.equal(calls, 1);
    });
    test('applies header operations and warns about ambiguous results', async (t) => {
        const warnings = [];
        t.mock.method(console, 'warn', (...args) => warnings.push(args));
        const app = createTestApp();
        app.use(() => ({ headers: { set: { 'X-Order': 'initial' } } }));
        app.use(() => ({ body: 'ignored' }));
        app.use(() => ({ statusCode: 200, json: { ok: true }, headers: {
                remove: ['X-Order'], set: { 'X-Order': ['set'] },
                add: { 'X-Order': ['add'] },
            } }));
        app.post('/', async () => { assert.fail('route must be skipped'); });
        const result = await upload(app, request => request.flushHeaders());
        assert.equal(result.headers['x-order'], 'set, add');
        assert.deepEqual(JSON.parse(result.text), { ok: true });
        assert.equal(warnings.length, 1);
    });
    test('renders HttpError descriptions through the error chain', async (t) => {
        const warnings = [];
        t.mock.method(console, 'warn', (...args) => warnings.push(args));
        const app = createTestApp();
        let calls = 0;
        app.use(() => { throw new HttpError({ statusCode: 201, json: null }); });
        app.onError(async () => { calls++; });
        app.post('/', async () => { assert.fail('route must be skipped'); });
        const result = await upload(app, request => request.flushHeaders());
        assert.equal(result.status, 201);
        assert.equal(result.text, 'null');
        assert.equal(calls, 1);
        assert.equal(warnings.length, 1);
    });
});
suite('Middleware upload cancellation', () => {
    test('a successful terminal result cancels in-flight readers', async () => {
        const app = createTestApp();
        const entered = deferred();
        const release = deferred();
        const finished = deferred();
        let later = false;
        let aborted = false;
        app.onRequestBody(async (_chunk, req, ...extra) => {
            assert.equal(extra.length, 0);
            entered.resolve();
            await release.promise;
            aborted = req.signal.aborted;
            finished.resolve();
        });
        app.onRequestBody(async () => { later = true; });
        app.use(async () => {
            await entered.promise;
            return { statusCode: 200, body: 'Cached' };
        });
        app.post('/', async () => { assert.fail('route must be skipped'); });
        const result = await upload(app, request => { request.write('chunk'); });
        release.resolve();
        await finished.promise;
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(result.status, 200);
        assert.equal(result.text, 'Cached');
        assert.equal(result.headers.connection, 'close');
        assert.equal(aborted, true);
        assert.equal(later, false);
    });
    test('late access from completed middleware cannot move the boundary', async () => {
        const app = createTestApp();
        const failed = deferred();
        let lateAccess;
        app.onRequestBody(async () => {
            failed.resolve();
            throw new HttpError(422, 'Invalid');
        });
        app.use(req => { lateAccess = () => { void req.body; }; });
        app.use(async (req) => {
            await failed.promise;
            await new Promise(resolve => setImmediate(resolve));
            lateAccess();
            assert.equal(req.signal.aborted, false);
            return { statusCode: 401, body: 'Authentication' };
        });
        app.post('/', async () => { assert.fail('route must be skipped'); });
        const result = await upload(app, request => { request.end('bad'); });
        assert.equal(result.status, 401);
    });
    test('warns about HttpError content without an explicit status', async (t) => {
        const warnings = [];
        t.mock.method(console, 'warn', (...args) => warnings.push(args));
        const app = createTestApp();
        app.use(() => { throw new HttpError({ body: 'Explicit error' }); });
        app.post('/', async () => { assert.fail('route must be skipped'); });
        const result = await upload(app, request => request.flushHeaders());
        assert.equal(result.status, 500);
        assert.equal(result.text, 'Explicit error');
        assert.equal(warnings.length, 1);
    });
});
suite('Request body modes', () => {
    test('route streaming consumes readers without retaining body telemetry', async () => {
        const app = createApp({ application: {
                maxRequestSize: 1024,
                requestBodyMode: 'streaming',
                observability: { enabled: true, success: { requestBody: true } },
            } }, {});
        const events = [];
        let observedBody = 'not finalised';
        app.onRequestBody(async (chunk) => { events.push(chunk.toString()); });
        app.onRequestBodyEnd(async () => { events.push('EOF'); });
        app.post('/', async (req, res) => {
            assert.equal(await req.body, undefined);
            await res.send('ok');
        });
        app.onFinalize(req => {
            observedBody = req.context.application?.observed?.requestInfo?.body;
        });
        const result = await upload(app, request => { request.end('upload'); });
        assert.equal(result.status, 200);
        assert.deepEqual(events, ['upload', 'EOF']);
        assert.equal(observedBody, undefined);
    });
    test('switching during an upload discards buffered chunks', async () => {
        const app = createTestApp();
        const first = deferred();
        const events = [];
        app.onRequestBody(async (chunk, req) => {
            events.push(chunk.toString());
            if (events.length === 1)
                first.resolve();
            else
                req.context.application.requestBodyMode = 'streaming';
        });
        app.post('/', async (req, res) => {
            assert.equal(await req.body, undefined);
            await res.send('ok');
        });
        const result = await upload(app, async (request) => {
            request.write('one');
            await first.promise;
            await new Promise(resolve => setImmediate(resolve));
            request.end('two');
        });
        assert.equal(result.status, 200);
        assert.deepEqual(events, ['one', 'two']);
    });
    test('streaming body waits for end handlers', async () => {
        const app = createTestApp();
        const ended = deferred();
        const release = deferred();
        let resolved = false;
        app.use(req => {
            req.context.application.requestBodyMode = 'streaming';
            void req.body.then(() => { resolved = true; });
        });
        app.onRequestBodyEnd(async () => {
            ended.resolve();
            await release.promise;
        });
        app.post('/', async (req, res) => {
            assert.equal(await req.body, undefined);
            await res.send('ok');
        });
        const result = await upload(app, async (request) => {
            request.end();
            await ended.promise;
            assert.equal(resolved, false);
            release.resolve();
        });
        assert.equal(result.status, 200);
        assert.equal(resolved, true);
    });
    test('reversing mode logs a fault and produces 500', async (t) => {
        const errors = [];
        t.mock.method(console, 'error', (...args) => errors.push(args));
        for (const replace of ['property', 'application', 'context', 'delete']) {
            const app = createTestApp();
            app.use(req => {
                req.context.application.requestBodyMode = 'streaming';
                if (replace === 'property') {
                    req.context.application.requestBodyMode = 'buffered';
                }
                else if (replace === 'application') {
                    req.context.application = { requestBodyMode: 'buffered' };
                }
                else if (replace === 'context') {
                    req.context = { application: { requestBodyMode: 'buffered' } };
                }
                else {
                    delete req.context.application.requestBodyMode;
                }
            });
            app.post('/', async () => { assert.fail('route must be skipped'); });
            const result = await upload(app, request => request.flushHeaders());
            assert.equal(result.status, 500);
        }
        assert.equal(errors.length, 4);
        assert.ok(errors.every(([message]) => message === 'Request body mode error:'));
    });
    test('streaming still enforces byte limits and deadlines', async () => {
        for (const timed of [false, true]) {
            const app = createTestApp(3, timed ? 30 : 2000);
            app.use(req => {
                req.context.application.requestBodyMode = 'streaming';
            });
            app.post('/', async (req, res) => {
                await req.body;
                await res.send('must not escape');
            });
            const result = await upload(app, request => {
                if (timed)
                    request.flushHeaders();
                else
                    request.end('four');
            });
            assert.equal(result.status, timed ? 408 : 413);
        }
    });
    test('changing mode after buffering completes discards future body reads', async (t) => {
        const errors = [];
        t.mock.method(console, 'error', (...args) => errors.push(args));
        const app = createTestApp();
        app.post('/', async (req, res) => {
            const saved = req.body;
            assert.equal((await saved)?.toString(), 'body');
            req.context.application.requestBodyMode = 'streaming';
            assert.equal(await req.body, undefined);
            assert.equal((await saved)?.toString(), 'body');
            await res.send('ok');
        });
        const result = await upload(app, request => { request.end('body'); });
        assert.equal(result.status, 200);
        assert.equal(errors.length, 0);
    });
});
//# sourceMappingURL=request-body.test.js.map