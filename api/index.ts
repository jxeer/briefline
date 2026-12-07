import 'dotenv/config';
import { ready } from '../server/db.ts';
import { createAvatarStorage } from '../server/blob.ts';
import { createApp } from '../server.ts';

// Vercel serverless entry point. `createApp` returns the configured
// Express app; we adapt it to Vercel's `(req, res) => Promise<void>`
// signature. Cold-start cost: one migration pass + one Express app
// instance per cold start.

let appPromise: Promise<Awaited<ReturnType<typeof createApp>>> | null = null;

async function getApp() {
  if (!appPromise) {
    appPromise = (async () => {
      // Wait for any pending migrations on the singleton before serving.
      // This is the line that fixes the cold-start race where the first
      // request would otherwise hit the database before the schema exists.
      //
      // It also throws when the deployment is misconfigured — see
      // resolveDatabaseUrl() in server/db.ts. A serverless runtime has no
      // persistent disk, so without TURSO_DATABASE_URL every cold start
      // would begin with an empty database and silently discard whatever
      // the previous instance held.
      await ready();
      const storage = await createAvatarStorage();
      // Pre-set the storage so the very first request doesn't pay the
      // lazy-init cost inside server/blob.ts.
      const { setAvatarStorage } = await import('../server/blob.ts');
      setAvatarStorage(storage);
      // serveStatic: false — Vercel serves the built client from its own
      // CDN; the function bundle does not contain dist/.
      return createApp({ serveStatic: false });
    })();
  }
  return appPromise;
}

export default async function handler(req: unknown, res: unknown): Promise<void> {
  // A configuration error (most commonly a missing TURSO_DATABASE_URL)
  // must not surface as an opaque 500 with an empty body. Answer with a
  // 503 and the reason, so the misconfiguration is obvious from the
  // outside as well as from the function logs.
  let app: Awaited<ReturnType<typeof createApp>>;
  try {
    app = await getApp();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[briefline] failed to initialise the server:', message);
    const raw = res as {
      statusCode?: number;
      setHeader?: (name: string, value: string) => void;
      end?: (body: string) => void;
    };
    raw.statusCode = 503;
    raw.setHeader?.('content-type', 'application/json');
    raw.end?.(
      JSON.stringify({
        error: 'Briefline is not configured for production use.',
        detail: message,
      })
    );
    return;
  }
  // Express handlers accept (req, res) where req/res are Vercel's
  // Node-compatible request/response objects. Cast to Express types
  // since they're structurally compatible.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (app as unknown as (req: any, res: any) => Promise<void>)(req, res);
}
