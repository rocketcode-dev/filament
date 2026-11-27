import http from 'node:http';
import { suite } from 'node:test';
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
            const error = new HttpError(422, 'Rejected');
            const finalized = deferred();
            let sameError = false;
            app.onRequestBody(async (_chunk, _req, res) => {
                res.headers.set('X-Reader', 'yes');
                await res.status(422).send('reader response');
                throw error;
            });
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
            app.use(async (_req, res) => { await res.status(401).send('auth'); });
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
            app.use(async (_req, res) => {
                void res.send('terminal');
                events.push(String(res.closed));
                sending.resolve();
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
            .value(result).value([200, 'terminal', ['true']]).deepEqual;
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
            app.post('/', async (req, res) => { await res.send(await req.body); });
            app.delete('/', async (req, res) => { await res.send(await req.body); });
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
//# sourceMappingURL=request-body.test.js.map