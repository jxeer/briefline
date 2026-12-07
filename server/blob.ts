import fs from 'node:fs/promises';
import path from 'node:path';

// ---------------------------------------------------------------------------
// Avatar storage abstraction.
//
// Production / Vercel: uses @vercel/blob when BLOB_READ_WRITE_TOKEN is set.
// The blob URL is public (avatars are inherently public, like a profile pic).
//
// Local / tests / Docker / Fly.io: falls back to writing under
// data/avatars/<userid>.<ext> and serving via /api/auth/avatar/:userId.
// ---------------------------------------------------------------------------

export interface PutResult {
  pathname: string;
  url: string;
}

export interface AvatarStorage {
  put(userId: string, ext: string, bytes: Buffer): Promise<PutResult>;
  delete(pathname: string): Promise<void>;
  // True if this is the Vercel Blob backend (avatars are public URLs);
  // false if this is the local-disk backend (avatars are served by the
  // /api/auth/avatar/:userId route).
  isRemote(): boolean;
  // For the local-disk backend, return the absolute file path so the
  // server route can stream the bytes back. Not meaningful for remote.
  resolveLocalPath?(pathname: string): string;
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

let _storage: AvatarStorage | null = null;

/**
 * Build the avatar storage backend. The choice is automatic:
 *   BLOB_READ_WRITE_TOKEN set  -> Vercel Blob
 *   anything else             -> local disk
 * Tests override via setAvatarStorage().
 */
export async function createAvatarStorage(): Promise<AvatarStorage> {
  if (process.env.BLOB_READ_WRITE_TOKEN?.trim()) {
    return new VercelBlobStorage();
  }
  return new LocalDiskStorage();
}

export function setAvatarStorage(storage: AvatarStorage | null): void {
  _storage = storage;
}

export function getAvatarStorage(): AvatarStorage {
  if (!_storage) _storage = new LocalDiskStorage();
  return _storage;
}
