import assert from 'node:assert/strict';
import { suite, test } from 'node:test';
import { createApp, defaultObservationFilters, defaultObservability, } from '../src/index.js';
import { RequestIdFactory } from '../src/observability.js';
import { requestOrigin } from '../src/request-origin.js';
suite('Observability', () => {
    test('attributes origins only through trusted proxy chains', () => {
        const request = (headers, peer = '::ffff:127.0.0.1') => ({
            headers, socket: { remoteAddress: peer },
        });
        const peer = {
            origin: '127.0.0.1', peerAddress: '127.0.0.1', originSource: 'socket',
        };
        assert.deepEqual(requestOrigin(request({})), peer);
        assert.deepEqual(requestOrigin(request({
            'x-forwarded-for': '203.0.113.1',
        })), { ...peer, originSource: 'untrusted' });
        const proxies = ['127.0.0.0/8', '10.0.0.0/8'];
        assert.deepEqual(requestOrigin(request({
            'x-forwarded-for': '192.0.2.99, 203.0.113.1, 10.0.0.2',
        }), proxies), {
            ...peer, origin: '203.0.113.1', originSource: 'trusted',
        });
        for (const forwarded of ['', 'for=unknown', 'for=192.0.2.1, for=bad']) {
            assert.deepEqual(requestOrigin(request({
                forwarded, 'x-forwarded-for': '203.0.113.1',
            }), proxies), { ...peer, originSource: 'invalid' });
        }
        assert.deepEqual(requestOrigin(request({
            forwarded: 'for="[2001:db8::1]:443";proto=https',
            'x-forwarded-for': '203.0.113.1',
        }), proxies), {
            ...peer, origin: '2001:db8::1', originSource: 'trusted',
        });
        assert.deepEqual(requestOrigin(request({
            'x-real-ip': '192.0.2.1',
        }, '2001:db8::2'), ['2001:db8::/32']), {
            origin: '192.0.2.1', peerAddress: '2001:db8::2',
            originSource: 'trusted',
        });
        for (const proxy of ['bad', '127.0.0.1/33', '::1/129', '::1/']) {
            assert.throws(() => defaultObservability({
                trustedProxies: [proxy],
            }), /Invalid trusted proxy/);
        }
        assert.deepEqual(defaultObservability().trustedProxies, []);
    });
    test('creates sortable request IDs with pod suffixes and ten slots per millisecond', () => {
        const factory = new RequestIdFactory('filament-abcdefghij-rv5k7');
        const timestamp = Date.UTC(2026, 7, 20, 17, 35, 52, 966);
        const ids = Array.from({ length: 12 }, () => factory.create(timestamp));
        assert.equal(factory.serviceId, 'rv5k7');
        assert.equal(ids[0], '20260820-173552-9660-rv5k7');
        assert.equal(ids[9], '20260820-173552-9669-rv5k7');
        assert.equal(ids[10], '20260820-173552-9670-rv5k7');
        assert.equal(ids[11], '20260820-173552-9671-rv5k7');
        assert.equal(new Set(ids).size, ids.length);
        assert.deepEqual([...ids].sort(), ids);
    });
    test('falls back to a five-character base-36 service ID', () => {
        const factory = new RequestIdFactory('filament-invalid-pod-name');
        assert.match(factory.serviceId, /^[0-9a-z]{5}$/);
    });
    test('provides independent secure defaults and named overrides', () => {
        const baseline = defaultObservability();
        assert.equal(baseline.enabled, false);
        for (const field of [
            'origin', 'method', 'path', 'search', 'statusCode',
            'requestHeaders', 'responseHeaders',
        ]) {
            assert.equal(baseline.success?.[field], true);
        }
        assert.equal(baseline.success?.requestBody, false);
        assert.equal(baseline.success?.responseBody, false);
        assert.equal(baseline.request?.headers?.default, 'deny');
        assert.equal(baseline.request?.cookies?.default, 'deny');
        assert.equal(baseline.request?.headers?.permissions?.['x-amzn-oidc-data'], 'deny');
        assert.equal(baseline.request?.cookies?.permissions?.['connect.sid'], 'deny');
        const custom = defaultObservability({
            enabled: true,
            trustedProxies: ['127.0.0.1', '::1'],
            success: { method: true },
            request: {
                headers: {
                    default: 'allow',
                    permissions: { Authorization: 'allow', 'Content-Type': 'deny' },
                },
                cookies: { permissions: { theme: 'allow' } },
            },
        });
        assert.equal(custom.request?.headers?.permissions?.authorization, 'allow');
        assert.equal(custom.request?.headers?.permissions?.['content-type'], 'deny');
        assert.equal(custom.request?.headers?.permissions?.['x-api-key'], 'deny');
        assert.equal(custom.request?.cookies?.permissions?.theme, 'allow');
        assert.equal(custom.success?.search, true);
        assert.equal(baseline.request?.headers?.permissions?.authorization, 'deny');
        assert.equal(defaultObservationFilters.headers?.permissions?.authorization, 'deny');
        assert.equal(custom.response?.headers?.permissions?.authorization, 'deny');
    });
    test('uses the secure baseline when metadata omits settings', async () => {
        const snapshots = [];
        const app = createApp({
            application: {
                maxRequestSize: '2MiB',
                observability: { enabled: true },
            },
        }, {});
        app.get('/minimal', async (req, res) => {
            assert.equal(req.endpointMeta.application.observability?.request?.headers
                ?.permissions?.['x-api-key'], 'deny');
            await res.send('ok');
        });
        app.get('/headers', {
            application: {
                maxRequestSize: '2MiB',
                observability: {
                    success: { requestHeaders: true },
                    request: { headers: { default: 'allow' } },
                },
            },
        }, async (_req, res) => { await res.send('ok'); });
        app.onFinalize(req => {
            snapshots.push(structuredClone(req.context.application.observed));
        });
        const port = await app.listen(0);
        try {
            for (const path of ['/minimal', '/headers']) {
                const response = await fetch(`http://127.0.0.1:${port}${path}?token=secret`, {
                    headers: {
                        'X-Api-Key': 'secret',
                        'X-Amzn-Oidc-Data': 'secret',
                        'Content-Type': 'text/plain',
                        'X-Custom': 'allowed',
                        Cookie: 'connect.sid=secret; unknown=secret',
                    },
                });
                await response.text();
                await new Promise(resolve => setImmediate(resolve));
            }
            assert.equal(snapshots[0].requestInfo?.method, 'GET');
            assert.equal(snapshots[0].requestInfo?.path, '/minimal');
            assert.equal(snapshots[0].responseInfo?.statusCode, 200);
            assert.equal(snapshots[0].requestInfo?.headers?.['X-Custom'], undefined);
            const headers = snapshots[1].requestInfo?.headers;
            assert.equal(headers?.['X-Api-Key'], undefined);
            assert.equal(headers?.['X-Amzn-Oidc-Data'], undefined);
            assert.equal(headers?.Cookie, undefined);
            assert.equal(headers?.['Content-Type'], 'text/plain');
            assert.deepEqual(headers?.['X-Custom'], ['allowed']);
            assert.equal(snapshots[1].requestInfo?.search, '');
        }
        finally {
            await app.close();
        }
    });
    test('filters decoded query names before capture and after context changes', async () => {
        const snapshots = [];
        const app = createApp({
            application: {
                maxRequestSize: '2MiB',
                observability: defaultObservability({
                    enabled: true, trustedProxies: ['127.0.0.1', '::1'],
                }),
            },
        }, {});
        app.get('/query', async (req, res) => {
            assert.equal(req.context.application?.observed?.requestInfo?.search, '?q=one&q=two&empty=&flag&Token=case-sensitive');
            req.context.application.observability = {
                request: { search: { permissions: { q: 'deny' } } },
            };
            assert.equal(req.query.token, 'secret');
            await res.send('ok');
        });
        app.get('/override', {
            application: {
                maxRequestSize: '2MiB',
                observability: {
                    request: {
                        search: {
                            default: 'deny',
                            permissions: { token: 'allow', 'a b': 'allow' },
                        },
                    },
                },
            },
        }, async (_req, res) => { await res.send('ok'); });
        app.onFinalize(req => {
            snapshots.push(structuredClone(req.context.application.observed));
        });
        const port = await app.listen(0);
        try {
            const query = '?q=one&%74oken=secret&q=two&empty=&flag' +
                '&Token=case-sensitive&password=secret';
            await fetch(`http://127.0.0.1:${port}/query${query}`, {
                headers: {
                    'X-Global-Transaction-ID': 'gtid',
                    'X-GTID': 'custom-gtid',
                    Forwarded: 'for=192.0.2.1',
                    'Cache-Control': 'no-cache',
                    ETag: 'version',
                },
            }).then(response => response.text());
            await fetch(`http://127.0.0.1:${port}/override?token=yes&q=no&a+b=raw%20value`).then(response => response.text());
            await new Promise(resolve => setImmediate(resolve));
            assert.equal(snapshots[0].requestInfo?.search, '?empty=&flag&Token=case-sensitive');
            const headers = snapshots[0].requestInfo?.headers;
            assert.deepEqual(headers?.['X-Global-Transaction-ID'], ['gtid']);
            assert.deepEqual(headers?.['X-Gtid'], ['custom-gtid']);
            assert.deepEqual(headers?.Forwarded, ['for=192.0.2.1']);
            assert.deepEqual(headers?.['Cache-Control'], ['no-cache']);
            assert.deepEqual(headers?.ETag, ['version']);
            assert.equal(snapshots[0].requestInfo?.origin, '192.0.2.1');
            assert.equal(snapshots[1].requestInfo?.search, '?token=yes&a+b=raw%20value');
        }
        finally {
            await app.close();
        }
    });
    test('filters credentials, cookies, and context restrictions', async () => {
        const snapshots = [];
        const app = createApp({
            application: {
                maxRequestSize: '2MiB',
                observability: {
                    enabled: true,
                    trustedProxies: ['127.0.0.1', '::1'],
                    success: { requestHeaders: true, responseHeaders: true },
                    request: {
                        headers: {
                            default: 'allow',
                            permissions: { Authorization: 'deny' },
                        },
                        cookies: { permissions: { theme: 'allow' } },
                    },
                    response: {
                        cookies: { permissions: { theme: 'allow' } },
                    },
                },
            },
        }, {});
        app.get('/default', async (req, res) => {
            const captured = req.context.application?.observed?.requestInfo;
            assert.equal(captured?.headers?.Authorization, undefined);
            assert.equal(captured?.headers?.Cookie, 'theme=dark');
            req.context.application.observability = {
                request: { headers: { permissions: { 'X-Private': 'deny' } } },
                response: { cookies: { default: 'deny' } },
            };
            res.headers.set('Set-Cookie', [
                'theme=light; Path=/; HttpOnly',
                'session=secret; Path=/',
            ]);
            res.headers.set('X-Unknown', 'private');
            await res.send('ok');
        });
        app.get('/override', {
            application: {
                maxRequestSize: '2MiB',
                observability: {
                    request: {
                        headers: {
                            default: 'deny',
                            permissions: { authorization: 'allow' },
                        },
                    },
                    response: {
                        cookies: { permissions: { theme: 'allow' } },
                    },
                },
            },
        }, async (_req, res) => {
            res.headers.set('Set-Cookie', [
                'theme=light; Expires=Wed, 01 Jan 2030 00:00:00 GMT',
                'Theme=secret',
            ]);
            await res.send('ok');
        });
        app.onFinalize(req => {
            snapshots.push(structuredClone(req.context.application.observed));
        });
        const port = await app.listen(0);
        try {
            for (const path of ['/default', '/override']) {
                const response = await fetch(`http://127.0.0.1:${port}${path}`, {
                    headers: {
                        Authorization: 'secret',
                        'Content-Type': 'text/plain',
                        'X-Private': 'private',
                        Cookie: 'session=secret; theme=dark; Theme=private',
                    },
                });
                await response.text();
                await new Promise(resolve => setImmediate(resolve));
            }
            const first = snapshots[0];
            assert.equal(first.requestInfo?.headers?.['X-Private'], undefined);
            assert.equal(first.requestInfo?.headers?.['Content-Type'], 'text/plain');
            assert.equal(first.responseInfo?.headers?.['Set-Cookie'], undefined);
            assert.equal(first.responseInfo?.headers?.['X-Unknown'], undefined);
            const second = snapshots[1];
            assert.equal(second.requestInfo?.headers?.Authorization, 'secret');
            assert.equal(second.requestInfo?.headers?.['X-Private'], undefined);
            assert.equal(second.requestInfo?.headers?.['Content-Type'], 'text/plain');
            assert.equal(second.requestInfo?.headers?.Cookie, 'theme=dark');
            assert.deepEqual(second.responseInfo?.headers?.['Set-Cookie'], [
                'theme=light; Expires=Wed, 01 Jan 2030 00:00:00 GMT',
            ]);
        }
        finally {
            await app.close();
        }
    });
    test('omits streaming bodies while preserving delivery and traces', async () => {
        const snapshots = [];
        const app = createApp({
            application: {
                maxRequestSize: '2MiB',
                observability: {
                    enabled: true,
                    trustedProxies: ['127.0.0.1', '::1'],
                    success: { responseBody: true, trace: true },
                },
            },
        }, {});
        app.get('/stream', async function streamRoute(_req, res) {
            await res.sendChunk('one');
            await res.sendChunk('two');
            await res.end();
        });
        app.onFinalize(req => {
            snapshots.push(JSON.parse(JSON.stringify(req.context.application?.observed)));
        });
        const port = await app.listen(0);
        try {
            const response = await fetch(`http://127.0.0.1:${port}/stream`);
            assert.equal(await response.text(), 'onetwo');
            await new Promise(resolve => setImmediate(resolve));
            assert.equal(snapshots[0].responseInfo?.body, undefined);
            assert.deepEqual(snapshots[0].trace?.map(entry => [entry.type, entry.endStatus]), [
                ['system', 'open'],
                ['route', 'committed'],
            ]);
        }
        finally {
            await app.close();
        }
    });
    test('collects the maximum, narrows by fixed status, and traces policies', async () => {
        const snapshots = [];
        const committedAtFinalize = [];
        const app = createApp({
            application: {
                maxRequestSize: '2MiB',
                observability: {
                    enabled: true,
                    trustedProxies: ['127.0.0.1', '::1'],
                    request: {
                        headers: { permissions: { 'X-Captured': 'allow' } },
                    },
                    response: {
                        headers: { permissions: { 'X-Transformed': 'allow' } },
                    },
                    success: {
                        origin: true,
                        method: true,
                        path: true,
                        search: true,
                        statusCode: true,
                        trace: true,
                        requestHeaders: false,
                        requestBody: false,
                        responseHeaders: false,
                        responseBody: false,
                    },
                    failure: {
                        statusText: true,
                        requestHeaders: true,
                        requestBody: true,
                        responseHeaders: true,
                        responseBody: true,
                    },
                    200: {
                        responseHeaders: false,
                        responseBody: false,
                    },
                    201: {
                        requestBody: true,
                        responseHeaders: true,
                        responseBody: true,
                    },
                },
            },
            label: 'default',
        }, {});
        app.use(async function observePolicyBoundary() { });
        app.post('/created', { label: 'created' }, async function createWidget(req, res) {
            await res.status(201).json({ received: (await req.body).toString() });
        });
        app.get('/failure', { label: 'failure' }, async function failRequest() {
            throw new Error('private failure');
        });
        app.get('/pruned', { label: 'pruned' }, async function prunedSuccess(_req, res) {
            res.headers.set('X-Unwanted', 'private');
            await res.json({ private: 'response' });
        });
        app.get('/disabled', {
            application: {
                maxRequestSize: '2MiB',
                observability: { enabled: false },
            },
            label: 'disabled',
        }, async function disabledRoute(_req, res) {
            await res.send('not observed');
        });
        app.get('/dynamic-opt-out', { label: 'opt-out' }, async function optOut(req, res) {
            req.context.application ??= {};
            req.context.application.observability = { enabled: false };
            await res.send('not observed');
        });
        app.onTransform(async function replaceCreatedBody(req, res) {
            if (req.path !== '/created')
                return;
            res.body = 'transformed';
            res.headers.set('X-Transformed', 'yes');
        });
        app.onFinalize((req, res) => {
            const observed = req.context.application?.observed;
            if (observed) {
                snapshots.push(JSON.parse(JSON.stringify(observed)));
                committedAtFinalize.push(res.committed);
            }
        });
        const port = await app.listen(0);
        try {
            const createdResponse = await fetch(`http://127.0.0.1:${port}/created?source=test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'text/plain',
                    Forwarded: 'for=192.0.2.60;proto=https',
                    'X-Forwarded-For': '198.51.100.20, 10.0.0.1',
                    'X-Should-Be-Pruned': 'yes',
                },
                body: 'original',
            });
            assert.equal(await createdResponse.text(), 'transformed');
            await new Promise(resolve => setImmediate(resolve));
            const created = snapshots.at(-1);
            assert.match(created.requestId, /^\d{8}-\d{6}-\d{4}-[0-9a-z]{5}$/);
            assert.ok(Number.isSafeInteger(created.startTime));
            assert.deepEqual(created.requestInfo, {
                origin: '192.0.2.60',
                peerAddress: '127.0.0.1',
                originSource: 'trusted',
                method: 'POST',
                path: '/created',
                search: '?source=test',
                body: 'original',
            });
            assert.equal(created.responseInfo?.statusCode, 201);
            assert.equal(created.responseInfo?.statusText, undefined);
            assert.equal(created.responseInfo?.body, 'transformed');
            assert.deepEqual(created.responseInfo?.headers?.['X-Transformed'], ['yes']);
            assert.deepEqual(created.trace?.map(entry => [entry.type, entry.name, entry.endStatus]), [
                ['system', 'request', 'open'],
                ['middleware', 'observePolicyBoundary', 'open'],
                ['route', 'createWidget', 'closed'],
                ['transformer', 'replaceCreatedBody', 'closed'],
            ]);
            assert.deepEqual(created.trace?.map(entry => entry.endTime), [...created.trace].map(entry => entry.endTime).sort((a, b) => a - b));
            const failureResponse = await fetch(`http://127.0.0.1:${port}/failure`, {
                headers: {
                    'X-Captured': 'yes',
                    'X-Forwarded-For': '198.51.100.20, 10.0.0.1',
                },
            });
            assert.equal(failureResponse.status, 500);
            await failureResponse.text();
            await new Promise(resolve => setImmediate(resolve));
            const failure = snapshots.at(-1);
            assert.equal(failure.responseInfo?.statusCode, 500);
            assert.equal(failure.responseInfo?.statusText, 'Internal Server Error');
            assert.equal(failure.responseInfo?.body, JSON.stringify({ error: 'Internal Server Error' }));
            assert.equal(failure.requestInfo?.headers?.['X-Captured']?.[0], 'yes');
            // The private hop is not trusted, so client attribution stops there.
            assert.equal(failure.requestInfo?.origin, '10.0.0.1');
            assert.deepEqual(failure.trace?.map(entry => entry.type), ['system', 'middleware', 'route', 'error']);
            const prunedResponse = await fetch(`http://127.0.0.1:${port}/pruned`);
            assert.deepEqual(await prunedResponse.json(), { private: 'response' });
            await new Promise(resolve => setImmediate(resolve));
            const pruned = snapshots.at(-1);
            assert.deepEqual(pruned.responseInfo, { statusCode: 200 });
            assert.equal(committedAtFinalize.at(-1), true);
            await fetch(`http://127.0.0.1:${port}/disabled`).then(res => res.text());
            await new Promise(resolve => setImmediate(resolve));
            const disabled = snapshots.at(-1);
            assert.deepEqual(Object.keys(disabled).sort(), ['requestId', 'startTime']);
            await fetch(`http://127.0.0.1:${port}/dynamic-opt-out`)
                .then(res => res.text());
            await new Promise(resolve => setImmediate(resolve));
            const optedOut = snapshots.at(-1);
            assert.deepEqual(Object.keys(optedOut).sort(), ['requestId', 'startTime']);
        }
        finally {
            await app.close();
        }
    });
});
//# sourceMappingURL=observability.test.js.map