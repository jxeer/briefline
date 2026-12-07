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
  const app = await getApp();
  // Express handlers accept (req, res) where req/res are Vercel's
  // Node-compatible request/response objects. Cast to Express types
  // since they're structurally compatible.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (app as unknown as (req: any, res: any) => Promise<void>)(req, res);
}
