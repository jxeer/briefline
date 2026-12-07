import fs from 'node:fs/promises';
import path from 'node:path';
import { getDb } from './db.ts';

// ---------------------------------------------------------------------------
// Avatar storage abstraction.
//
// Three backends, chosen automatically:
//
//   1. Database (default). The image bytes are stored in the
//      `user_avatars` table. This is the only backend that works
//      everywhere without extra configuration: on serverless runtimes
//      local disk is wiped on every cold start, and a separate blob
//      store needs its own credentials.
//
//   2. Vercel Blob (when BLOB_READ_WRITE_TOKEN is set). The blob URL is
//      public (avatars are inherently public, like a profile pic) and is
//      served straight from Vercel's CDN.
//
//   3. Local disk (when AVATAR_STORAGE=local). Writes to
//      data/avatars/<userid>.<ext> and is served via
//      /api/auth/avatar/:userId. Only sensible when ./data is a
//      persistent volume.
//
// Selection order (first match wins):
//   1. `AVATAR_STORAGE` — explicit override: `db` | `blob` | `local`.
//   2. `BLOB_READ_WRITE_TOKEN` present -> Vercel Blob.
//   3. Otherwise -> database.
//
// The database backend imports the db module directly. There is no
// import cycle: db.ts does not import this file.
// ---------------------------------------------------------------------------

export interface PutResult {
  pathname: string;
  url: string;
}

export interface AvatarBytes {
  bytes: Buffer;
  mime: string;
}

export interface AvatarStorage {
  put(userId: string, ext: string, bytes: Buffer): Promise<PutResult>;
  delete(pathname: string): Promise<void>;
  // True if the backend hands out a public CDN URL that can be redirected
  // to (Vercel Blob); false for backends we stream the bytes through
  // (database, local disk).
  isRemote(): boolean;
  // Absolute file path for the local-disk backend, so the server route
  // can stream the bytes back. Not meaningful for the other backends.
  resolveLocalPath?(pathname: string): string;
  // Read the bytes back. Implemented by every backend that does not
  // expose a public URL — the route uses this instead of sendFile().
  read?(pathname: string): Promise<AvatarBytes | null>;
}

class LocalDiskStorage implements AvatarStorage {
  private dir = path.resolve(process.cwd(), 'data', 'avatars');

  async put(userId: string, ext: string, bytes: Buffer): Promise<PutResult> {
    await fs.mkdir(this.dir, { recursive: true });
    const filename = `${userId}.${ext}`;
    await fs.writeFile(path.join(this.dir, filename), bytes);
    return { pathname: filename, url: `/api/auth/avatar/${userId}` };
  }

  async delete(pathname: string): Promise<void> {
    try {
      await fs.unlink(path.join(this.dir, pathname));
    } catch {
      // Missing file is fine.
    }
  }

  isRemote(): boolean {
    return false;
  }

  resolveLocalPath(pathname: string): string {
    return path.join(this.dir, pathname);
  }

  async read(pathname: string): Promise<AvatarBytes | null> {
    try {
      const bytes = await fs.readFile(path.join(this.dir, pathname));
      const ext = pathname.split('.').pop() ?? 'png';
      return { bytes, mime: `image/${ext === 'jpg' ? 'jpeg' : ext}` };
    } catch {
      return null;
    }
  }
}

/**
 * Database-backed avatar storage.
 *
 * `pathname` is the user id — there is exactly one avatar per user, so
 * no key naming scheme is needed. The mime type travels alongside the
 * bytes instead of being encoded in a file extension.
 */
class DatabaseStorage implements AvatarStorage {
  async put(userId: string, ext: string, bytes: Buffer): Promise<PutResult> {
    const mime = extToMime(ext);
    await getDb().execute({
      sql: `INSERT INTO user_avatars (user_id, mime_type, ext, bytes, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET
              mime_type  = excluded.mime_type,
              ext        = excluded.ext,
              bytes      = excluded.bytes,
              updated_at = excluded.updated_at`,
      args: [userId, mime, ext, bytes, new Date().toISOString()],
    });
    return { pathname: userId, url: `/api/auth/avatar/${userId}` };
  }

  async delete(pathname: string): Promise<void> {
    await getDb().execute({
      sql: 'DELETE FROM user_avatars WHERE user_id = ?',
      args: [pathname],
    });
  }

  isRemote(): boolean {
    return false;
  }

  async read(pathname: string): Promise<AvatarBytes | null> {
    const result = await getDb().execute({
      sql: 'SELECT mime_type, bytes FROM user_avatars WHERE user_id = ?',
      args: [pathname],
    });
    const row = result.rows[0];
    if (!row) return null;
    // libSQL hands BLOBs back as Uint8Array over the HTTP transport and
    // as Buffer over the local sqlite3 transport. Normalise both.
    const raw = row.bytes;
    const bytes =
      raw instanceof Buffer
        ? raw
        : Buffer.from(raw as unknown as Uint8Array);
    return { bytes, mime: String(row.mime_type) };
  }
}

class VercelBlobStorage implements AvatarStorage {
  // Lazy import so deployments that don't use Vercel Blob don't bundle it.
  private modPromise: Promise<typeof import('@vercel/blob')> | null = null;
  private load() {
    if (!this.modPromise) this.modPromise = import('@vercel/blob');
    return this.modPromise;
  }

  async put(userId: string, ext: string, bytes: Buffer): Promise<PutResult> {
    const { put } = await this.load();
    const pathname = `avatars/${userId}.${ext}`;
    const result = await put(pathname, bytes, {
      access: 'public',
    });
    return { pathname: result.pathname, url: result.url };
  }

  async delete(pathname: string): Promise<void> {
    const { del } = await this.load();
    try {
      await del(pathname);
    } catch {
      // Missing object is fine.
    }
  }

  isRemote(): boolean {
    return true;
  }
}

/** Map a file extension back to its mime type. */
function extToMime(ext: string): string {
  switch (ext.toLowerCase()) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'gif':
      return 'image/gif';
    default:
      return 'application/octet-stream';
  }
}

let _storage: AvatarStorage | null = null;

/**
 * Build the avatar storage backend. The choice is automatic — see the
 * module header for the selection order. Tests override via
 * setAvatarStorage().
 */
export async function createAvatarStorage(): Promise<AvatarStorage> {
  const explicit = process.env.AVATAR_STORAGE?.trim().toLowerCase();
  if (explicit === 'blob') return new VercelBlobStorage();
  if (explicit === 'local') return new LocalDiskStorage();
  if (explicit === 'db') return new DatabaseStorage();

  if (process.env.BLOB_READ_WRITE_TOKEN?.trim()) {
    return new VercelBlobStorage();
  }
  return new DatabaseStorage();
}

export function setAvatarStorage(storage: AvatarStorage | null): void {
  _storage = storage;
}

export function getAvatarStorage(): AvatarStorage {
  if (!_storage) _storage = new DatabaseStorage();
  return _storage;
}
