import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  assertJsonLike,
  contextGet,
  deepMerge,
  normalizeByteSize,
  normalizeHeaderName,
} from '../src/tools.js';
import type {
  ContextMeta,
  FrameworkMeta,
  Request,
} from '../src/types.js';

describe('tools', () => {
  test('assertJsonLike accepts plain JSON-like data and shared references', () => {
    const shared = { enabled: true };
    assert.doesNotThrow(() => assertJsonLike({
      string: 'value',
      number: 1.5,
      boolean: false,
      nullable: null,
      array: [shared, shared],
      dictionary: Object.assign(Object.create(null), { key: 'value' }),
    }));
  });

  test('assertJsonLike rejects values that cannot be made immutable', () => {
    const circular: { self?: unknown } = {};
    circular.self = circular;
    const accessor = Object.defineProperty({}, 'value', {
      enumerable: true,
      get: () => 'value',
    });
    const sparse = Array(1);

    for (const value of [
      undefined,
      1n,
      Symbol('value'),
      () => undefined,
      NaN,
      Infinity,
      new Date(),
      /value/,
      new Map(),
      new Set(),
      circular,
      accessor,
      sparse,
    ]) {
      assert.throws(() => assertJsonLike(value), TypeError);
    }
  });

  test('contextGet reads context as an overlay on endpoint metadata', () => {
    interface LookupMeta extends FrameworkMeta {
      trace: {
        enabled: boolean;
        sampleRate: number;
        label: string;
      };
    }
    interface LookupContext extends ContextMeta {
      trace: {
        enabled?: boolean;
        label?: string | undefined;
      };
    }

    const req: Pick<
      Request<LookupMeta, LookupContext>,
      'context' | 'endpointMeta'
    > = {
      context: {
        trace: {
          enabled: false,
          label: undefined,
        },
      },
      endpointMeta: {
        application: { maxRequestSize: 1024 },
        trace: {
          enabled: true,
          sampleRate: 0.25,
          label: 'endpoint',
        },
      },
    };

    assert.equal(contextGet(req, 'trace.enabled'), false);
    assert.equal(contextGet(req, 'trace.sampleRate'), 0.25);
    assert.equal(contextGet(req, 'trace.label'), undefined);
    assert.equal(contextGet(req, 'trace.missing'), undefined);
  });

  test('contextGet only traverses own properties and validates paths', () => {
    interface LookupMeta extends FrameworkMeta {
      inherited?: string;
    }
    interface LookupContext extends ContextMeta {
      nested?: { value: string };
    }

    const context = Object.create({ inherited: 'context prototype' }) as
      LookupContext;
    const endpointMeta = Object.create({ inherited: 'meta prototype' }) as
      LookupMeta;
    endpointMeta.application = { maxRequestSize: 1024 };
    const req: Pick<
      Request<LookupMeta, LookupContext>,
      'context' | 'endpointMeta'
    > = { context, endpointMeta };

    assert.equal(contextGet(req, 'inherited'), undefined);
    assert.throws(() => contextGet(req, ''), /non-empty/);
    assert.throws(() => contextGet(req, 'nested..value'), /non-empty/);
  });

  test('deepMerge recursively merges objects without mutating its inputs', () => {
    interface Config {
      auth: {
        required: boolean;
        roles: string[];
        limits: { daily?: number; hourly?: number };
      };
      label: string | undefined;
    }
    const defaultMeta: Config = {
      auth: { required: false, roles: ['reader'], limits: { daily: 10 } },
      label: 'default',
    };
    const source = {
      auth: { roles: ['editor'], limits: { hourly: 2 } },
      label: undefined,
    } as unknown as Partial<Config>;

    const result = deepMerge(
      defaultMeta,
      source,
      { auth: { limits: { daily: 20 } } } as Partial<Config>,
    );

    assert.deepEqual(result, {
      auth: {
        required: false,
        roles: ['editor'],
        limits: { daily: 20, hourly: 2 },
      },
      label: undefined,
    });
    assert.deepEqual(defaultMeta, {
      auth: { required: false, roles: ['reader'], limits: { daily: 10 } },
      label: 'default',
    });
    assert.notEqual(result, defaultMeta);
    assert.notEqual(result.auth, defaultMeta.auth);
    assert.notEqual(result.auth.roles, defaultMeta.auth.roles);
  });

  test('deepMerge handles missing objects, nulls, and arrays', () => {
    const result = deepMerge<{
      nested?: { enabled: boolean };
      nullable: string | null;
      values: number[];
    }>(
      { nullable: 'present', values: [1, 2] },
      { nested: { enabled: true }, nullable: null, values: [3] },
    );

    assert.deepEqual(result, {
      nested: { enabled: true },
      nullable: null,
      values: [3],
    });
  });

  test('deepMerge can deeply freeze its cloned result', () => {
    const defaultMeta = {
      nested: { enabled: true },
      values: ['default'],
    };
    const result = deepMerge(defaultMeta, { values: ['route'] }, true);

    assert.equal(Object.isFrozen(result), true);
    assert.equal(Object.isFrozen(result.nested), true);
    assert.equal(Object.isFrozen(result.values), true);
    assert.throws(() => result.values.push('mutated'), TypeError);
    assert.deepEqual(defaultMeta.values, ['default']);
  });

  test('deepMerge clones special values and circular references', () => {
    const sharedValue = { count: 1 };
    const mapKey = { name: 'key' };
    const defaultMeta: {
      createdAt: Date;
      matcher: RegExp;
      lookup: Map<typeof mapKey, typeof sharedValue>;
      values: Set<typeof sharedValue>;
      self?: unknown;
    } = {
      createdAt: new Date('2025-01-02T03:04:05.000Z'),
      matcher: /filament\s+framework/gi,
      lookup: new Map([[mapKey, sharedValue]]),
      values: new Set([sharedValue]),
    };
    defaultMeta.self = defaultMeta;

    const result = deepMerge(defaultMeta, true);
    const [[clonedKey, clonedValue]] = [...result.lookup.entries()];
    const [clonedSetValue] = [...result.values];

    assert.notEqual(result.createdAt, defaultMeta.createdAt);
    assert.equal(result.createdAt.getTime(), defaultMeta.createdAt.getTime());
    assert.notEqual(result.matcher, defaultMeta.matcher);
    assert.equal(result.matcher.source, defaultMeta.matcher.source);
    assert.equal(result.matcher.flags, defaultMeta.matcher.flags);
    assert.equal(result.self, result);
    assert.notEqual(result.lookup, defaultMeta.lookup);
    assert.notEqual(result.values, defaultMeta.values);
    assert.notEqual(clonedKey, mapKey);
    assert.notEqual(clonedValue, sharedValue);
    assert.equal(clonedSetValue, clonedValue);
    assert.equal(Object.isFrozen(result), true);
  });

  test('normalizeByteSize accepts binary and familiar byte suffixes', () => {
    for (const value of ['2Mi', '2MiB', '2Mb', '2 MB']) {
      assert.equal(normalizeByteSize(value), 2097152);
    }
    assert.equal(normalizeByteSize(512), 512);
    assert.equal(normalizeByteSize('1.5KiB'), 1536);
    assert.throws(() => normalizeByteSize('two megabytes'), /Invalid/);
    assert.throws(() => normalizeByteSize(-1), /non-negative/);
  });

  test('normalizeHeaderName applies conventional casing and special tokens', () => {
    const cases = {
      'content-type': 'Content-Type',
      ETAG: 'ETag',
      te: 'TE',
      'x-api-key': 'X-API-Key',
      'content-md5': 'Content-MD5',
      'www-authenticate': 'WWW-Authenticate',
      'x-xss-protection': 'X-XSS-Protection',
      'x-ratelimit-remaining': 'X-RateLimit-Remaining',
      'sec-websocket-key': 'Sec-WebSocket-Key',
      'sec-ch-ua': 'Sec-CH-UA',
      'mime-version': 'MIME-Version',
      'cdn-dnt-dns-nel': 'CDN-DNT-DNS-NEL',
      'x-etag': 'X-ETag',
    };
    for (const [input, expected] of Object.entries(cases)) {
      assert.equal(normalizeHeaderName(input), expected);
      assert.equal(normalizeHeaderName(input.toUpperCase()), expected);
      assert.equal(normalizeHeaderName(expected), expected);
    }
  });

  test('normalizeHeaderName covers registered casing exceptions', () => {
    const names = [
      'ALPN',
      'AMP-Cache-Transform',
      'CalDAV-Timezones',
      'CMCD-Object',
      'CMSD-Dynamic',
      'Expect-CT',
      'CTA-Common-Access-Token',
      'DASL',
      'DAV',
      'EDIINT-Features',
      'OData-EntityId',
      'GetProfile',
      'Sec-GPC',
      'HTTP2-Settings',
      'A-IM',
      'Detached-JWS',
      'OData-MaxVersion',
      'OData-Version',
      'OSCORE',
      'OSLC-Core-Version',
      'P3P',
      'PEP-Info',
      'PICS-Label',
      'ProfileObject',
      'SetProfile',
      'SLUG',
      'SoapAction',
      'TCN',
      'TTL',
      'Connect-UDP-Bind',
      'Status-URI',
      'Last-Event-ID',
      'DPoP-Nonce',
    ];
    for (const name of names) {
      assert.equal(normalizeHeaderName(name.toLowerCase()), name);
      assert.equal(normalizeHeaderName(name.toUpperCase()), name);
      assert.equal(normalizeHeaderName(name), name);
    }
  });

  test('normalizeHeaderName preserves all non-casing distinctions', () => {
    const cases = {
      contentType: 'Contenttype',
      contentMD5: 'Contentmd5',
      ' content  type ': ' content  type ',
      mime_version: 'Mime_version',
      'x-rate-limit-remaining': 'X-Rate-Limit-Remaining',
      'sec-web-socket-key': 'Sec-Web-Socket-Key',
      'e-tag': 'E-Tag',
      '-x--api-key-': '-X--API-Key-',
      'x.foo!bar': 'X.foo!bar',
      constructor: 'Constructor',
      ['__proto__']: '__proto__',
      '': '',
    };
    for (const [input, expected] of Object.entries(cases)) {
      assert.equal(normalizeHeaderName(input), expected);
      assert.equal(expected.toLowerCase(), input.toLowerCase());
    }
  });
});
