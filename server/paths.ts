import path from 'node:path';

export const DATA_DIR = path.resolve(process.cwd(), 'data');
export const AVATAR_DIR = path.resolve(DATA_DIR, 'avatars');

// Maximum decoded avatar size: 2 MB.
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
