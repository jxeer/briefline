import 'dotenv/config';
import { createAvatarStorage } from '../server/blob.ts';
import { createApp } from '../server.ts';

// Vercel serverless entry point. `createApp` returns the configured
// Express app; we adapt it to Vercel's `(req, res) => Promise<void>`
// signature. Cold-start cost: a single Express app instance per
// invocation, with the avatar-storage backend chosen at boot.

let appPromise: Promise<Awaited<ReturnType<typeof createApp>>> | null = null;

async function getApp() {
  if (!appPromise) {
    appPromise = (async () => {
      const storage = await createAvatarStorage();
      // createApp() picks up the storage on first request via
      // server/blob.ts getAvatarStorage(). We pre-set it here so the
      // very first request doesn't pay the storage initialization cost.
      const { setAvatarStorage } = await import('../server/blob.ts');
      setAvatarStorage(storage);
      return createApp();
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
