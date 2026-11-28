/**
 * Getting started: typed metadata connects route declarations to middleware.
 * Follow authentication, rate-limit inspection, and logging, then compare public
 * routes with protected routes and route-specific overrides. The checks use
 * demonstration data; the finalizer shows where request logging belongs.
 */
import { createApp, FrameworkMeta, HttpError } from './index.js';

// Define your application's metadata interface
interface AppMeta extends FrameworkMeta {
  requiresAuth: boolean;
  rateLimit: number;
  logLevel: 'debug' | 'info' | 'error';
  tags: string[];
}

// Create default metadata (must fully implement AppMeta)
const defaultMeta: AppMeta = {
  application: { maxRequestSize: '2MiB' },
  requiresAuth: false,
  rateLimit: 100,
  logLevel: 'info',
  tags: [],
};

// Create application with typed metadata
const app = createApp<AppMeta>(defaultMeta, {});

// Authentication middleware - inspects endpointMeta
app.use(async (req) => {
  if (req.endpointMeta.requiresAuth) {
    const token = req.headers.get('authorization');
    
    if (!token) {
      return { statusCode: 401, json: { error: 'Unauthorized - No token provided' } };
    }
    
    // In real app, validate token here
    console.log(`[Auth] Validating token for ${req.path}`);
  }
  
});

// Rate limiting middleware - uses rateLimit from meta
app.use(async (req) => {
  const limit = req.endpointMeta.rateLimit;
  console.log(`[RateLimit] Endpoint ${req.path} has limit: ${limit} req/min`);
  
  // In real app, implement actual rate limiting here
  
});

// Logging middleware - uses logLevel from meta
app.use(async (req) => {
  const level = req.endpointMeta.logLevel;
  
  if (level === 'debug' || level === 'info') {
    console.log(`[${level.toUpperCase()}] ${req.method} ${req.path}`);
  }
  
});

// Public endpoint - uses default meta
app.get('/public', {}, async (req, res) => {
  res.json({
    message: 'This is a public endpoint',
    meta: req.endpointMeta,
  });
});

// Protected endpoint - overrides requiresAuth
app.get('/admin', 
  { requiresAuth: true, logLevel: 'debug', tags: ['admin', 'sensitive'] },
  async (req, res) => {
    res.json({
      message: 'Admin panel',
      meta: req.endpointMeta,
    });
  }
);

// API endpoint with custom rate limit
app.post('/api/data',
  { rateLimit: 10, tags: ['api', 'data'] },
  async (req, res) => {
    res.json({
      message: 'Data received',
      data: (await req.body).toString(),
      meta: req.endpointMeta,
    });
  }
);

// User detail endpoint with path parameter
app.get('/users/:id',
  { logLevel: 'debug' },
  async (req, res) => {
    const userId = req.params.id;
    res.json({
      message: `User details for ID: ${userId}`,
      userId,
      meta: req.endpointMeta,
    });
  }
);

// Response transformer - adds headers based on tags
app.onTransform(async (req, res) => {
  if (req.endpointMeta.tags.includes('api')) {
    res.headers.set('X-API-Version', '1.0');
  }
  
  if (req.endpointMeta.tags.includes('sensitive')) {
    res.headers.set('X-Content-Type-Options', 'nosniff');
    res.headers.set('X-Frame-Options', 'DENY');
  }
});

// Error handler
app.onError(async (err, req, res) => {
  if (err instanceof HttpError) {
    return;
  }
  const level = req.endpointMeta.logLevel;
  
  if (level === 'debug' || level === 'error') {
    console.error(`[ERROR] ${req.method} ${req.path}:`, err.message);
  }
  
  res.status(500).json({
    error: err.message,
    path: req.path,
  });
});

// Finalizer - always runs
app.onFinalize(async (req, res) => {
  const duration = Date.now() - (req._startTime || Date.now());
  const level = req.endpointMeta.logLevel;
  
  if (level === 'debug' || level === 'info') {
    console.log(`[Finalizer] ${req.method} ${req.path} - ${res.statusCode} - ${duration}ms`);
  }
});

// Start server
const PORT = 3000;
app.listen(PORT).then(port => {
  console.log(`\n🔥 Filament server running on http://localhost:${port}\n`);
  console.log('Try these endpoints:');
  console.log(`  GET  http://localhost:${port}/public`);
  console.log(`  GET  http://localhost:${port}/admin (requires auth)`);
  console.log(`  POST http://localhost:${port}/api/data`);
  console.log(`  GET  http://localhost:${port}/users/123`);
  console.log('');
});
