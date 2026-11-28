/**
 * Upload checksum: POST bytes to /checksum to compute SHA-256 incrementally.
 * Chunk readers maintain request-local hash state and a byte count; the end
 * handler finalises the digest, including for an empty upload. The route awaits
 * req.body so all reader work finishes before it returns the checksum as JSON.
 */
import { createHash, type Hash } from 'node:crypto';
import { parseArgs } from 'node:util';
import {
  type ContextMeta,
  createApp,
  type FrameworkMeta,
} from '../src/index.js';

const { values } = parseArgs({
  options: {
    port: { type: 'string' },
    silent: { type: 'boolean' },
  },
});
const port = Number(values.port ?? 0);
const silent = values.silent ?? false;

interface ChecksumContext extends ContextMeta {
  bytes: number;
  checksum?: string;
  hash?: Hash;
}

const app = createApp<FrameworkMeta, ChecksumContext>({
  application: { maxRequestSize: '2MiB' },
}, { bytes: 0 });

app.onRequestBody(async (chunk, req) => {
  // Create mutable state per request, rather than in the default context.
  req.context.hash ??= createHash('sha256');
  req.context.hash.update(chunk);
  req.context.bytes += chunk.length;
});

app.onRequestBodyEnd(async req => {
  // Empty bodies never call readers, but still have a SHA-256 checksum.
  const hash = req.context.hash ?? createHash('sha256');
  req.context.checksum = hash.digest('hex');
});

app.post('/checksum', async (req, res) => {
  // Wait for chunk readers and end validation before sending success.
  await req.body;
  await res.json({
    algorithm: 'sha256',
    bytes: req.context.bytes,
    checksum: req.context.checksum,
  });
});

app.listen(port).then(actualPort => {
  if (!silent) {
    const url = `http://127.0.0.1:${actualPort}`;
    console.log(`\nUpload checksum running on ${url}`);
    console.log('\nEndpoints:');
    console.log('  POST /checksum - Return SHA-256 checksum and byte count');
    console.log('\nTry:');
    console.log(`  curl --data-binary @package.json ${url}/checksum`);
    console.log('');
  }
});
