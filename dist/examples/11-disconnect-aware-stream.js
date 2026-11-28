/**
 * Disconnect-aware streaming: emit periodic lines from GET /ticks.
 * Register onDisconnect to abort the timer when the client leaves, await chunks
 * for backpressure, and distinguish cancellation from other failures.
 * Use --interval and --count to control the stream, then disconnect a client
 * early to observe cleanup.
 */
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { createApp } from '../src/index.js';
const { values } = parseArgs({
    options: {
        port: { type: 'string' },
        interval: { type: 'string' },
        count: { type: 'string' },
        silent: { type: 'boolean' },
    },
});
const port = Number(values.port ?? 0);
const interval = Number(values.interval ?? 500);
const count = Number(values.count ?? 20);
const silent = values.silent ?? false;
const app = createApp({
    application: { maxRequestSize: '2MiB' },
}, {});
app.get('/ticks', async (_req, res) => {
    res.streaming = true;
    res.headers.set('Content-Type', 'text/plain; charset=utf-8');
    res.headers.set('Cache-Control', 'no-store');
    // Use the disconnect callback to cancel work that is not owned by the
    // response itself. Filament automatically suppresses later native writes.
    const cancellation = new AbortController();
    res.onDisconnect(() => {
        silent || console.log('disconnected');
        cancellation.abort();
    });
    try {
        for (let tick = 1; tick <= count; tick += 1) {
            if (tick > 1) {
                await delay(interval, undefined, { signal: cancellation.signal });
            }
            silent || console.log('Sending tick', tick);
            await res.sendChunk(`tick ${tick}\n`);
        }
        await res.end();
    }
    catch (error) {
        if (!res.disconnected)
            throw error;
    }
});
app.listen(port).then(actualPort => {
    if (!silent) {
        console.log(`\n🔌 Disconnect-aware stream running on http://127.0.0.1:${actualPort}`);
        console.log('\nEndpoints:');
        console.log('  GET /ticks   - Stream numbered ticks and cancel work on disconnect');
        console.log('\nTry:');
        console.log(`  curl --no-buffer http://127.0.0.1:${actualPort}/ticks`);
        console.log('\nPress Ctrl-C while curl is running to trigger cancellation.\n');
    }
});
//# sourceMappingURL=11-disconnect-aware-stream.js.map