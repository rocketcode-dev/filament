import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { createApp } from '../src/application.js';
test('invalid JSON responses produce logged 500 errors', async () => {
    const app = createApp({ application: { maxRequestSize: 1024 } }, {});
    const errors = [];
    const originalError = console.error;
    console.error = (...args) => { errors.push(args); };
    app.get('/undefined', async (_req, res) => { await res.json(undefined); });
    app.get('/to-json', async (_req, res) => {
        await res.json({ toJSON: () => undefined });
    });
    app.get('/middleware', async (_req, res) => { await res.send('unused'); });
    app.use(req => req.path === '/middleware'
        ? { statusCode: 200, json: undefined }
        : undefined);
    try {
        const port = await app.listen(0);
        for (const path of ['/undefined', '/to-json', '/middleware']) {
            const response = await fetch(`http://localhost:${port}${path}`);
            assert.equal(response.status, 500);
            assert.deepEqual(await response.json(), {
                error: 'Internal Server Error',
            });
        }
        assert.equal(errors.length, 3);
        for (const [message, error] of errors) {
            assert.equal(message, 'JSON response serialization failed:');
            assert.ok(error instanceof TypeError);
        }
    }
    finally {
        await app.close();
        console.error = originalError;
    }
});
test('duplicate startup logs a fault and exits with code 1', async () => {
    const moduleUrl = new URL('../src/application.js', import.meta.url).href;
    for (const pending of [true, false]) {
        const source = `
      import { createApp } from ${JSON.stringify(moduleUrl)};
      const app = createApp({application: {maxRequestSize: 1024}}, {});
      const first = app.listen(0);
      ${pending ? '' : 'await first;'}
      await app.listen(0);
      process.exit(99);
    `;
        const result = await new Promise((resolve, reject) => {
            const child = spawn(process.execPath, [
                '--input-type=module', '--eval', source,
            ], { stdio: ['ignore', 'ignore', 'pipe'] });
            let log = '';
            child.stderr.on('data', chunk => { log += chunk; });
            child.on('error', reject);
            child.on('close', code => resolve({ code, log }));
        });
        assert.equal(result.code, 1);
        assert.match(result.log, /Fault: Application.listen\(\)/);
    }
});
test('startup works after close or a failed bind', async () => {
    const owner = createApp({ application: { maxRequestSize: 1024 } }, {});
    const app = createApp({ application: { maxRequestSize: 1024 } }, {});
    try {
        const port = await owner.listen(0);
        await assert.rejects(app.listen(port), /already in use/);
        await app.listen(0);
        await app.close();
        await app.listen(0);
    }
    finally {
        await Promise.all([app.close(), owner.close()]);
    }
});
//# sourceMappingURL=failure-contracts.test.js.map