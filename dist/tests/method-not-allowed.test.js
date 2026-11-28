import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../src/application.js';
import { HttpError } from '../src/errors.js';
test('405 defaults on, lists matching methods and bypasses middleware', async () => {
    const app = createApp({
        application: { maxRequestSize: 1024 },
    }, {});
    let middlewareCalls = 0;
    let errorCalls = 0;
    let finalized = 0;
    app.use(() => { middlewareCalls++; });
    app.onRequestBody(async () => { assert.fail('body must not be loaded'); });
    app.onError(error => {
        errorCalls++;
        assert.ok(error instanceof HttpError);
        assert.equal(error.statusCode, 405);
        assert.equal(error.headers.get('Allow')?.toString(), 'GET, HEAD, OPTIONS, POST');
    });
    app.onFinalize(() => { finalized++; });
    const handler = async () => { assert.fail('route must not run'); };
    app.get('/items/:id', handler);
    app.get('/items/42', handler);
    app.post('/items/:id', handler);
    app.route('OPTIONS', '/items/:id', handler);
    app.delete('/elsewhere', handler);
    try {
        const port = await app.listen(0);
        const response = await fetch(`http://localhost:${port}/items/42`, {
            method: 'PUT', body: 'unused upload',
        });
        assert.equal(response.status, 405);
        assert.equal(response.headers.get('allow'), 'GET, HEAD, OPTIONS, POST');
        assert.deepEqual(await response.json(), { error: 'Method Not Allowed' });
        await app.close();
        assert.equal(middlewareCalls, 0);
        assert.equal(errorCalls, 1);
        assert.equal(finalized, 1);
    }
    finally {
        await app.close();
    }
});
test('disabling automatic 405 preserves method-mismatch 404 responses', async () => {
    const app = createApp({ application: {
            maxRequestSize: 1024, automaticMethodNotAllowed: false,
        } }, {});
    app.get('/items', async (_req, res) => { await res.send('GET'); });
    try {
        const port = await app.listen(0);
        const response = await fetch(`http://localhost:${port}/items`, {
            method: 'DELETE',
        });
        assert.equal(response.status, 404);
        assert.equal(response.headers.get('allow'), null);
        await response.text();
        const head = await fetch(`http://localhost:${port}/items`, {
            method: 'HEAD',
        });
        assert.equal(head.status, 200);
        assert.equal(await head.text(), '');
    }
    finally {
        await app.close();
    }
});
test('HEAD-only routes do not imply GET, and unknown paths remain 404', async () => {
    const app = createApp({ application: { maxRequestSize: 1024 } }, {});
    app.route('HEAD', '/head-only', async (_req, res) => { await res.end(); });
    try {
        const port = await app.listen(0);
        for (const [path, status, allow] of [
            ['/head-only', 405, 'HEAD'], ['/missing', 404, null],
        ]) {
            const response = await fetch(`http://localhost:${port}${path}`);
            assert.equal(response.status, status);
            assert.equal(response.headers.get('allow'), allow);
            await response.text();
        }
    }
    finally {
        await app.close();
    }
});
test('405 setting is application-wide and OPTIONS stays explicit', async () => {
    const app = createApp({
        application: { maxRequestSize: 1024 },
    }, {});
    app.get('/items', { application: {
            maxRequestSize: 1024, automaticMethodNotAllowed: false,
        } }, async (_req, res) => { await res.send('GET'); });
    try {
        const port = await app.listen(0);
        const response = await fetch(`http://localhost:${port}/items`, {
            method: 'OPTIONS',
        });
        assert.equal(response.status, 405);
        assert.equal(response.headers.get('allow'), 'GET, HEAD');
        await response.text();
    }
    finally {
        await app.close();
    }
});
test('Allow includes every matching supported method in stable order', async () => {
    const app = createApp({ application: { maxRequestSize: 1024 } }, {});
    for (const method of ['PUT', 'DELETE', 'PATCH', 'POST']) {
        app.route(method, '/literal.+', async (_req, res) => {
            await res.send('ok');
        });
    }
    try {
        const port = await app.listen(0);
        const response = await fetch(`http://localhost:${port}/literal.+`, {
            method: 'HEAD',
        });
        assert.equal(response.status, 405);
        assert.equal(response.headers.get('allow'), 'DELETE, PATCH, POST, PUT');
        assert.equal(await response.text(), '');
    }
    finally {
        await app.close();
    }
});
test('automatic 405 configuration must be boolean', () => {
    assert.throws(() => createApp({ application: {
            maxRequestSize: 1024, automaticMethodNotAllowed: 'yes',
        } }, {}), /must be a boolean/);
});
//# sourceMappingURL=method-not-allowed.test.js.map