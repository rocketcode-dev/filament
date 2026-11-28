/**
 * Upload validation: POST bytes to /validate-utf8 to check UTF-8 encoding.
 * A request-local fatal TextDecoder keeps partial characters across chunks;
 * the end handler flushes it to reject an incomplete trailing character.
 * Reader failures raise HttpError(400), while the route awaits req.body before
 * reporting a successful validation.
 */
import { parseArgs, TextDecoder } from 'node:util';
import { createApp, HttpError, } from '../src/index.js';
const { values } = parseArgs({
    options: {
        port: { type: 'string' },
        silent: { type: 'boolean' },
    },
});
const port = Number(values.port ?? 0);
const silent = values.silent ?? false;
const app = createApp({
    application: { maxRequestSize: '2MiB' },
}, {});
app.onRequestBody(async (chunk, req) => {
    req.context.decoder ??= new TextDecoder('utf-8', { fatal: true });
    try {
        // Keep incomplete characters for the next chunk; discard decoded text.
        req.context.decoder.decode(chunk, { stream: true });
    }
    catch {
        throw new HttpError(400, 'Body must be valid UTF-8');
    }
});
app.onRequestBodyEnd(async (req) => {
    try {
        // Flush at EOF to reject an incomplete final character.
        req.context.decoder?.decode();
    }
    catch {
        throw new HttpError(400, 'Body must be valid UTF-8');
    }
});
app.post('/validate-utf8', async (req, res) => {
    const body = await req.body;
    if (body === undefined) {
        throw new Error('Expected a buffered request body');
    }
    await res.json({ valid: true, bytes: body.length });
});
app.listen(port).then(actualPort => {
    if (!silent) {
        const url = `http://127.0.0.1:${actualPort}`;
        console.log(`\nUTF-8 validation running on ${url}`);
        console.log('\nEndpoints:');
        console.log('  POST /validate-utf8 - Validate a UTF-8 upload');
        console.log('\nTry:');
        console.log(`  curl --data-binary @README.md ${url}/validate-utf8`);
        console.log('');
    }
});
//# sourceMappingURL=13-utf8-validation.js.map