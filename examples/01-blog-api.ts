/**
 * Blog API: typed endpoint metadata drives authentication and role checks.
 * Read the public and protected CRUD routes to see partial route metadata merged
 * with defaults, path parameters, JSON responses, and early middleware rejection.
 * Users and posts live in memory so the policy flow stays easy to follow.
 */
import { createApp, FrameworkMeta, HttpError } from '../src/index.js';
import { parseArgs } from 'node:util';

const { port: portOption, silent = false } = parseArgs({
  options: { port: { type: 'string' }, silent: { type: 'boolean' } },
}).values;
const port = Number(portOption ?? 0);

interface BlogMeta extends FrameworkMeta {
  requiresAuth: boolean;
  role?: 'admin' | 'editor' | 'viewer';
  rateLimit: number;
}

const app = createApp<BlogMeta>({
  application: { maxRequestSize: '2MiB' },
  requiresAuth: false,
  rateLimit: 100,
}, {});

// Mock user database
const users = new Map([
  ['token-admin', { id: 1, role: 'admin' }],
  ['token-editor', { id: 2, role: 'editor' }],
  ['token-viewer', { id: 3, role: 'viewer' }],
]);

// Mock posts database
const posts = new Map([
  [1, { id: 1, title: 'Getting Started with Filament', content: 'Learn the basics...', authorId: 1 }],
  [2, { id: 2, title: 'Advanced Metadata Patterns', content: 'Deep dive...', authorId: 2 }],
]);

// Authentication middleware
app.use(async (req) => {
  if (req.endpointMeta.requiresAuth) {
    let token = req.headers.get('authorization');

    if (Array.isArray(token)) {
      token = token[0];
    }

    if (!token) {
      return { statusCode: 401, json: { error: 'Authentication required' } };
    }
    
    const user = users.get(token);
    if (!user) {
      return { statusCode: 401, json: { error: 'Invalid token' } };
    }
    
    // Attach user to request (in real app, extend Request type)
    (req as any).user = user;
  }
  
});

// Role-based authorization middleware
app.use(async (req) => {
  const requiredRole = req.endpointMeta.role;
  
  if (requiredRole) {
    const user = (req as any).user;
    
    if (!user) {
      return { statusCode: 401, json: { error: 'Authentication required' } };
    }
    
    const roleHierarchy = { viewer: 1, editor: 2, admin: 3 };
    
    if (roleHierarchy[user.role as keyof typeof roleHierarchy] < roleHierarchy[requiredRole]) {
      return { statusCode: 403, json: { error: 'Insufficient permissions' } };
    }
  }
  
});

// Public endpoints
app.get('/posts', {}, async (req, res) => {
  const postList = Array.from(posts.values());
  res.json({ posts: postList });
});

app.get('/posts/:id', {}, async (req, res) => {
  const post = posts.get(parseInt(req.params.id));
  
  if (!post) {
    res.status(404).json({ error: 'Post not found' });
    return;
  }
  
  res.json({ post });
});

// Editor endpoints
app.post('/posts',
  { requiresAuth: true, role: 'editor', rateLimit: 10 },
  async (req, res) => {
    const requestBody = await req.body;
    if (requestBody === undefined) {
      throw new Error('Expected a buffered request body');
    }
    const { title, content } = JSON.parse(requestBody.toString() || '{}');
    const user = (req as any).user;
    
    const newPost = {
      id: posts.size + 1,
      title,
      content,
      authorId: user.id,
    };
    
    posts.set(newPost.id, newPost);
    res.status(201).json({ post: newPost });
  }
);

app.patch('/posts/:id',
  { requiresAuth: true, role: 'editor' },
  async (req, res) => {
    const postId = parseInt(req.params.id);
    const post = posts.get(postId);
    
    if (!post) {
      res.status(404).json({ error: 'Post not found' });
      return;
    }
    
    const user = (req as any).user;

    // Editors can only edit their own posts
    if (user.role === 'editor' && post.authorId !== user.id) {
      res.status(403).json({ error: 'Can only edit your own posts' });
      return;
    }
    
    const requestBody = await req.body;
    if (requestBody === undefined) {
      throw new Error('Expected a buffered request body');
    }
    const { title, content } = JSON.parse(requestBody.toString() || '{}');
    const updated = { ...post, title, content };
    posts.set(postId, updated);

    res.json({ post: updated });
  }
);

// Admin endpoints
app.delete('/posts/:id',
  { requiresAuth: true, role: 'admin' },
  async (req, res) => {
    const postId = parseInt(req.params.id);
    
    if (!posts.has(postId)) {
      res.status(404).json({ error: 'Post not found' });
      return;
    }
    
    posts.delete(postId);
    res.status(204).end();
  }
);

// Error handling
app.onError(async (err, req, res) => {
  if (err instanceof HttpError) {
    return;
  }
  console.error('Error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

// Request logging
if (!silent) {
  app.onFinalize(async (req, res) => {
    const user = (req as any).user;
    console.log(`[${new Date().toISOString()}] ${req.method} ${req.path} - ${res.statusCode} ${user ? `(user: ${user.id})` : '(anonymous)'}`);
  });
}

app.listen(port).then(port => {
  if (!silent) {
    console.log(`\n📝 Blog API running on http://localhost:${port}`);
    console.log('\nEndpoints:');
    console.log('  GET    /posts          - List all posts (public)');
    console.log('  GET    /posts/:id      - Get post by ID (public)');
    console.log('  POST   /posts          - Create post (editor+)');
    console.log('  PATCH  /posts/:id      - Update post (editor+, own posts only)');
    console.log('  DELETE /posts/:id      - Delete post (admin only)');
    console.log('\nAuth tokens:');
    console.log('  token-admin   - Admin user');
    console.log('  token-editor  - Editor user');
    console.log('  token-viewer  - Viewer user\n');
  }
});
