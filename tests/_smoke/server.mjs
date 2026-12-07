// Smoke test for the Vercel serverless entry point.
//
// Strategy: import the underlying Express app via the same path Vercel
// uses, but instead of going through the serverless handler wrapper, attach
// it as the request listener on a Node HTTP server. This exercises the
// real Express middleware stack (body parser, rate limiter, routes)
// against Node's native IncomingMessage / ServerResponse, which is what
// Vercel itself does internally.
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Resolve the project root from this script's location and import the
// Vercel entry module so we exercise the *same* code path that Vercel
// will. The default export is a `(req, res) => Promise<void>` handler
// that we delegate to.
const here = fileURLToPath(import.meta.url);
const projectRoot = path.resolve(path.dirname(here), '../..');

const entry = path.join(projectRoot, 'api/index.ts');
const mod = await import(entry);

// Vercel-shaped: extract the handler and wrap it as an http listener.
// The handler does `app(req, res)`; Express accepts Node's real req/res.
const handler = mod.default;

const server = http.createServer(async (req, res) => {
  try {
    await handler(req, res);
  } catch (err) {
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    } else {
      try { res.end(); } catch { /* ignore */ }
    }
  }
});

const port = Number(process.env.SMOKE_PORT || 4101);
server.listen(port, '127.0.0.1', () => {
  console.log(`serverless smoke listening on http://127.0.0.1:${port}`);
});
