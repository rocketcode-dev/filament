import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../src/application.js';
test('HEAD falls back to GET with headers and no content', async () => {
    const app = createApp({
        application: { maxRequestSize: 1024 },
    }, {});
    const methods = [];
    app.use(req => { methods.push(req.method); });
    app.get('/items/:id', async (req, res) => {
        assert.equal(req.params.id, '42');
        await res.status(201).json({ id: req.params.id });
    });
    try {
        const port = await app.listen(0);
        const url = `http://localhost:${port}/items/42`;
        const get = await fetch(url);
        const content = await get.text();
        const head = await fetch(url, { method: 'HEAD' });
        assert.equal(head.status, get.status);
        assert.equal(head.headers.get('content-type'), 'application/json');
        assert.equal(head.headers.get('content-length'), String(Buffer.byteLength(content)));
        assert.equal(await head.text(), '');
        assert.deepEqual(methods, ['GET', 'HEAD']);
    }
    finally {
        await app.close();
    }
});
test('explicit HEAD wins regardless of registration order', async () => {
    const app = createApp({ application: { maxRequestSize: 1024 } }, {});
    app.get('/same', async () => { assert.fail('GET must not run'); });
    app.route('HEAD', '/same', async (_req, res) => {
        res.headers.set('X-Explicit', 'yes');
        await res.send('discarded');
    });
    try {
        const port = await app.listen(0);
        const head = await fetch(`http://localhost:${port}/same`, {
            method: 'HEAD',
        });
        assert.equal(head.status, 200);
        assert.equal(head.headers.get('x-explicit'), 'yes');
        assert.equal(await head.text(), '');
    }
    finally {
        await app.close();
    }
});
test('HEAD preserves buffered transformations and discards streamed content', async () => {
    const app = createApp({ application: { maxRequestSize: 1024 } }, {});
    app.onTransform((_req, res) => {
        const value = JSON.parse(res.body.toString());
        res.body = JSON.stringify({ ...value, transformed: true });
        res.headers.set('X-Transformed', 'yes');
    });
    app.get('/buffered', async (_req, res) => {
        await res.json({ ok: true });
    });
    app.get('/streaming', async (_req, res) => {
        res.streaming = true;
        await res.sendChunk('one');
        await res.sendChunk('two');
    });
    try {
        const port = await app.listen(0);
        for (const path of ['/buffered', '/streaming', '/missing']) {
            const head = await fetch(`http://localhost:${port}${path}`, {
                method: 'HEAD',
            });
            assert.equal(head.status, path === '/missing' ? 404 : 200);
            assert.equal(await head.text(), '');
            if (path === '/buffered') {
                assert.equal(head.headers.get('x-transformed'), 'yes');
                assert.equal(head.headers.get('content-length'), String(Buffer.byteLength('{"ok":true,"transformed":true}')));
            }
        }
    }
    finally {
        await app.close();
    }
});
//# sourceMappingURL=head.test.js.map