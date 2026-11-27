# Getting started

[Documentation](README.md)

Define endpoint rules, register middleware that reads them, then add routes.

## Installation

```bash
npm install filamentjs
```

## Quick Start

```typescript
import { createApp, type FrameworkMeta } from 'filamentjs';

// Define the rules every endpoint receives
interface AppMeta extends FrameworkMeta {
  requiresAuth: boolean;
  rateLimit: number;
  logLevel: 'debug' | 'info' | 'error';
  tags: string[];
}

// Supply complete defaults
const defaultMeta: AppMeta = {
  application: { maxRequestSize: '2MiB' },
  requiresAuth: false,
  rateLimit: 100,
  logLevel: 'info',
  tags: [],
};

// Create the application
const app = createApp<AppMeta>(defaultMeta, {});

// Define application-wide behavior
app.use(async (req, res) => {
  if (req.endpointMeta.requiresAuth) {
    const token = req.headers.get('Authorization');
    if (!token) {
      await res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    // validate token...
  }
});

// Declare exceptions beside the endpoints that need them
app.get('/public', async (_req, res) => {
  await res.json({ message: 'Public endpoint' });
});

app.get('/admin', 
  { requiresAuth: true, logLevel: 'debug' },
  async (req, res) => {
    await res.json({ message: 'Admin panel' });
  }
);

// Start server
const port = await app.listen(3000);
```

## Explore further

- [Runnable examples](../examples/README.md)
- [Routing and endpoint rules](routing.md)
- [Request lifecycle](request-lifecycle.md)
