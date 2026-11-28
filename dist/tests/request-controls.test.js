import assert from 'node:assert/strict';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createApp } from '../src/application.js';
function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}
test('context can raise upload limits before a declared upload', async () => {
    const app = createApp({
        application: { maxRequestSize: 3 },
    }, {});
    app.use(req => { req.context.application.maxRequestSize = '10B'; });
    app.post('/', async (req, res) => { await res.send((await req.body)); });
    try {
        const port = await app.listen(0);
        const response = await fetch(`http://localhost:${port}/`, {
            method: 'POST', body: 'larger',
        });
        assert.equal(response.status, 200);
        assert.equal(await response.text(), 'larger');
    }
    finally {
        await app.close();
    }
});
test('context upload timeout overrides the endpoint timeout', async () => {
    const app = createApp({ application: {
            maxRequestSize: 1024, requestBodyTimeout: 1000,
        } }, {});
    app.use(req => { req.context.application.requestBodyTimeout = 20; });
    app.post('/', async (req) => { await req.body; });
    let request;
    try {
        const port = await app.listen(0);
        const status = await new Promise((resolve, reject) => {
            request = http.request({ port, method: 'POST', path: '/' }, response => {
                response.resume();
                response.on('end', () => resolve(response.statusCode));
            });
            request.on('error', reject);
            request.flushHeaders();
        });
        assert.equal(status, 408);
    }
    finally {
        request?.destroy();
        await app.close();
    }
});
test('execution deadline interrupts stalled policies', async (t) => {
    const errors = [];
    t.mock.method(console, 'error', (...args) => errors.push(args));
    for (const policy of ['middleware', 'route', 'transformer', 'error']) {
        const app = createApp({ application: {
                maxRequestSize: 1024, requestExecutionTimeout: 20,
            } }, {});
        const stall = () => new Promise(() => { });
        if (policy === 'middleware')
            app.use(stall);
        if (policy === 'transformer')
            app.onTransform(stall);
        if (policy === 'error')
            app.onError(stall);
        app.get('/', async (_req, res) => {
            if (policy === 'route')
                await stall();
            else if (policy === 'error')
                throw new Error('Trigger error policy');
            else
                await res.send('buffered');
        });
        try {
            const port = await app.listen(0);
            const response = await fetch(`http://localhost:${port}/`);
            assert.equal(response.status, 503, policy);
            assert.deepEqual(await response.json(), { error: 'Service Unavailable' });
        }
        finally {
            await app.close();
        }
    }
    assert.equal(errors.length, 4);
});
test('context execution timeout stops at headers', async () => {
    const app = createApp({ application: {
            maxRequestSize: 1024, requestExecutionTimeout: 20,
        } }, {});
    app.use(req => { req.context.application.requestExecutionTimeout = 200; });
    app.get('/buffered', async (_req, res) => {
        await delay(40);
        await res.send('ok');
    });
    app.get('/stream', async (req, res) => {
        await res.sendChunk('one');
        req.context.application.requestExecutionTimeout = 1;
        await delay(40);
        await res.sendChunk('two');
    });
    try {
        const port = await app.listen(0);
        for (const [path, text] of [['buffered', 'ok'], ['stream', 'onetwo']]) {
            const response = await fetch(`http://localhost:${port}/${path}`);
            assert.equal(response.status, 200);
            assert.equal(await response.text(), text);
        }
    }
    finally {
        await app.close();
    }
});
test('execution clock starts after upload completion', async () => {
    const app = createApp({ application: {
            maxRequestSize: 1024, requestBodyTimeout: 1000, requestExecutionTimeout: 20,
        } }, {});
    app.post('/', async (req, res) => { await res.send((await req.body)); });
    try {
        const port = await app.listen(0);
        const response = await new Promise((resolve, reject) => {
            const request = http.request({ port, method: 'POST' }, response => {
                let body = '';
                response.on('data', chunk => { body += chunk; });
                response.on('end', () => resolve({
                    status: response.statusCode, body,
                }));
            });
            request.on('error', reject);
            request.flushHeaders();
            void delay(60).then(() => request.end('slow upload'));
        });
        assert.deepEqual(response, { status: 200, body: 'slow upload' });
    }
    finally {
        await app.close();
    }
});
test('shutdown deadline aborts active streams and logs the default sum', async (t) => {
    const logs = [];
    t.mock.method(console, 'info', (...args) => logs.push(args));
    const app = createApp({ application: {
            maxRequestSize: 1024, requestBodyTimeout: 20,
            requestExecutionTimeout: 40,
        } }, {});
    let signal;
    app.get('/', async (req, res) => {
        signal = req.signal;
        await res.sendChunk('partial');
        await new Promise(resolve => {
            req.signal.addEventListener('abort', () => resolve(), { once: true });
        });
    });
    const port = await app.listen(0);
    const response = await fetch(`http://localhost:${port}/`);
    const content = response.text();
    void content.catch(() => { });
    const started = Date.now();
    const closing = app.close();
    assert.equal(app.close(), closing);
    await closing;
    assert.ok(signal?.aborted);
    await assert.rejects(content);
    assert.equal(logs.length, 1);
    assert.equal(logs[0][0], 'Closing server; shutdown deadline:');
    const deadline = Date.parse(String(logs[0][1]));
    assert.ok(deadline - started >= 60 && deadline - started < 100);
    await assert.rejects(fetch(`http://localhost:${port}/`));
});
test('explicit shutdown deadline bounds a stalled finalizer', async (t) => {
    t.mock.method(console, 'info', () => { });
    const app = createApp({ application: {
            maxRequestSize: 1024, gracefulShutdownTimeout: 20,
        } }, {});
    const entered = deferred();
    let signal;
    app.get('/', async (_req, res) => { await res.send('complete'); });
    app.onFinalize(req => {
        signal = req.signal;
        entered.resolve();
        return new Promise(() => { });
    });
    const port = await app.listen(0);
    const response = await fetch(`http://localhost:${port}/`);
    assert.equal(await response.text(), 'complete');
    await entered.promise;
    await app.close();
    assert.ok(signal?.aborted);
});
test('shutdown can be requested while startup is pending', async () => {
    const app = createApp({ application: { maxRequestSize: 1024 } }, {});
    const started = app.listen(0);
    const closing = app.close();
    const port = await started;
    await closing;
    await assert.rejects(fetch(`http://localhost:${port}/`));
});
test('telemetry includes outcomes beyond overridden representative statuses', async () => {
    const app = createApp({ application: {
            maxRequestSize: 1024,
            observability: {
                enabled: true,
                success: { requestBody: true },
                failure: { requestBody: false },
                200: { requestBody: false },
            },
        } }, {});
    let observed;
    app.onFinalize(req => { observed = req.context.application?.observed; });
    app.post('/', async (req, res) => {
        await req.body;
        await res.status(201).send('created');
    });
    try {
        const port = await app.listen(0);
        const response = await fetch(`http://localhost:${port}/`, {
            method: 'POST', body: 'capture',
        });
        await response.text();
        await app.close();
        assert.equal(observed?.requestInfo?.body, 'capture');
    }
    finally {
        await app.close();
    }
});
test('execution timeout updates retain the original phase start', async (t) => {
    t.mock.method(console, 'error', () => { });
    const app = createApp({ application: {
            maxRequestSize: 1024, requestExecutionTimeout: 200,
        } }, {});
    app.get('/', async (req, res) => {
        await req.body;
        await delay(40);
        req.context.application.requestExecutionTimeout = 30;
        await delay(15);
        if (!req.signal.aborted)
            await res.send('incorrectly restarted clock');
    });
    try {
        const port = await app.listen(0);
        const response = await fetch(`http://localhost:${port}/`);
        assert.equal(response.status, 503);
        await response.text();
    }
    finally {
        await app.close();
    }
});
test('routing rejects ambiguous targets and preserves absolute-form paths', async () => {
    const app = createApp({ application: { maxRequestSize: 1024 } }, {});
    let calls = 0;
    app.get('/private', async (_req, res) => {
        calls++;
        await res.send('must not run');
    });
    app.get('/', async (_req, res) => {
        calls++;
        await res.send('must not run');
    });
    app.get('/items/:id', async (req, res) => {
        await res.json({ id: req.params.id, tag: req.query.tag });
    });
    try {
        const port = await app.listen(0);
        const request = (path) => new Promise((resolve, reject) => {
            const req = http.get({ port, path }, res => {
                let body = '';
                res.on('data', chunk => { body += chunk; });
                res.on('end', () => resolve({ status: res.statusCode, body }));
            });
            req.on('error', reject);
        });
        for (const target of [
            '//other-host/', '/public/../private', '/public/%2e%2e/private',
            '/public\\..\\private', '/#fragment',
        ]) {
            assert.equal((await request(target)).status, 400, target);
        }
        assert.equal(calls, 0);
        const valid = await request('http://example.test/items/42?tag=x');
        assert.equal(valid.status, 200);
        assert.deepEqual(JSON.parse(valid.body), { id: '42', tag: 'x' });
    }
    finally {
        await app.close();
    }
});
//# sourceMappingURL=request-controls.test.js.map