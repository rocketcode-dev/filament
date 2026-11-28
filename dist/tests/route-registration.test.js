import { spawnSync } from 'node:child_process';
import { suite } from 'node:test';
import TestBattery from 'test-battery';
import { matchPath, pathToRegex } from '../src/router.js';
const ambiguousPaths = [
    '/:a:b:c:d:e/end',
    '/:first-:second',
    '/files/:name.:extension',
    '/:first:rest*',
];
const reservedNames = [
    ...Object.getOwnPropertyNames(Object.prototype),
    'prototype',
];
suite('Route registration safety', () => {
    TestBattery.test('rejects ambiguous and reserved patterns', battery => {
        const paths = [
            ...ambiguousPaths,
            ...reservedNames.flatMap(name => [`/:${name}`, `/:${name}*`]),
        ];
        for (const path of paths) {
            let error;
            try {
                pathToRegex(path);
            }
            catch (caught) {
                error = caught;
            }
            battery.test(`${path} raises a configuration error`)
                .value(error instanceof TypeError).is.true;
        }
    });
    TestBattery.test('preserves unambiguous supported patterns', battery => {
        for (const [path, target, params] of [
            ['/files/:name.json', '/files/readme.json', { name: 'readme' }],
            ['/:first/:second', '/one/two', { first: 'one', second: 'two' }],
            ['/:dir/:rest*', '/one/two/three', { dir: 'one', rest: 'two/three' }],
            ['/:constructorId', '/safe', { constructorId: 'safe' }],
        ]) {
            const { pattern, paramNames } = pathToRegex(path);
            battery.test(`${path} extracts the expected values`)
                .value(matchPath(target, pattern, paramNames)?.params)
                .value(params).deepEqual;
        }
        const { pattern } = pathToRegex('/files/:name.json');
        battery.test('literal suffix rejects a long non-matching segment')
            .value(pattern.test('/files/' + 'x'.repeat(16_000))).is.false;
    });
    TestBattery.test('invalid registration logs a fault and exits', battery => {
        const moduleUrl = new URL('../src/application.js', import.meta.url).href;
        for (const path of [...ambiguousPaths, '/:constructor', '/:__proto__']) {
            for (const context of [false, true]) {
                const router = context ? "createRouteContext(app, '/base')" : 'app';
                const source = `
          import { createApp, createRouteContext } from
            ${JSON.stringify(moduleUrl)};
          const app = createApp({application: {maxRequestSize: 1024}}, {});
          const router = ${router};
          try { router.get(${JSON.stringify(path)}, async () => {}); }
          catch { process.exit(99); }
          process.exit(98);
        `;
                const result = spawnSync(process.execPath, [
                    '--input-type=module', '--eval', source,
                ], { encoding: 'utf8', timeout: 5000 });
                battery.test(`${path} exits with code 1 (context: ${context})`)
                    .value(result.status).value(1).equal;
                battery.test(`${path} logs a fault (context: ${context})`)
                    .value(result.stderr.includes('Fault: Invalid route path:')).is.true;
            }
        }
    });
});
//# sourceMappingURL=route-registration.test.js.map