// File storage for the app (photos, trip CSVs, small JSON records). The rules per bucket are
// the ones the Supabase buckets had; the bytes live behind FileStore so the disk can later be
// swapped for S3/R2 without touching the routes.
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import { link, mkdir, open, readdir, realpath, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** Who may use a bucket from a browser. `server` buckets are only reachable by the server itself. */
export type BucketAccess = 'owner' | 'admin-write-public-read' | 'server';
export interface BucketRule { access: BucketAccess; maxBytes: number; mimes: readonly string[] | null }

const IMAGES = ['image/jpeg', 'image/png', 'image/webp'] as const;
const MB = 1024 * 1024;

export const BUCKETS: Readonly<Record<string, BucketRule>> = {
  // First path segment is the owner's account id in the three buckets below.
  'session-csv': { access: 'owner', maxBytes: 50 * MB, mimes: ['text/csv', 'application/vnd.ms-excel'] },
  'session-photos': { access: 'owner', maxBytes: 25 * MB, mimes: [...IMAGES, 'image/heic', 'video/mp4', 'video/webm'] },
  'car-photos': { access: 'owner', maxBytes: 5 * MB, mimes: IMAGES },
  'app-icons': { access: 'admin-write-public-read', maxBytes: 2 * MB, mimes: [...IMAGES, 'image/svg+xml'] },
  'brand-assets': { access: 'admin-write-public-read', maxBytes: 2 * MB, mimes: [...IMAGES, 'image/svg+xml'] },
  // Written and read by the server only (api/*), never by the browser.
  'trip-checkpoints': { access: 'server', maxBytes: 256 * 1024, mimes: ['application/json'] },
  'vehicle-fuel-records': { access: 'server', maxBytes: 16 * 1024, mimes: ['application/json'] },
  'shared-trip-media': { access: 'server', maxBytes: 64 * 1024, mimes: ['application/json'] },
  // Lap files sent by Xpeed Companion (api/sim/laps).
  'sim-laps': { access: 'server', maxBytes: 16 * MB, mimes: ['application/gzip'] },
  // Track layouts sent by Xpeed Companion (api/sim/tracks).
  'sim-tracks': { access: 'server', maxBytes: 32 * MB, mimes: ['application/gzip'] },
};

const TYPES: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', svg: 'image/svg+xml',
  csv: 'text/csv', json: 'application/json', mp4: 'video/mp4', webm: 'video/webm',
};
export const contentTypeOf = (path: string) => TYPES[path.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';
/** Types a browser would run if it were served inline from our origin. */
export const isActiveContent = (type: string) => /html|javascript|xml(?!.*svg)|xhtml/i.test(type);

export class FileError extends Error {
  constructor(readonly status: number, readonly code: string, message = code) { super(message); }
}

/** A storage path is `a/b/c.ext`: no empty parts, no dots-only parts, no separators or control characters. */
export function checkPath(path: unknown): string {
  if (typeof path !== 'string' || path.length === 0 || path.length > 512) throw new FileError(400, 'invalid_path');
  const parts = path.split('/');
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..' || [...part].some((c) => c === '\\' || c.charCodeAt(0) < 32) || part.length > 200) throw new FileError(400, 'invalid_path');
  }
  return parts.join('/');
}
export function checkBucket(bucket: unknown): string {
  if (typeof bucket !== 'string' || !Object.prototype.hasOwnProperty.call(BUCKETS, bucket)) throw new FileError(404, 'bucket_not_found');
  return bucket;
}

export interface ListedFile { name: string; size: number; updatedAt: string; folder: boolean }
/**
 * Where the bytes live. Two implementations: DiskStore (a folder, the default) and S3Store (server/s3.ts: Cloudflare R2,
 * Backblaze B2, Hetzner Object Storage, anything that speaks the S3 API). `createStore()` in server/storage-driver.ts
 * picks one from the environment. Both must behave the same: that is what scripts/verify-storage.mjs checks.
 */
export interface FileStore {
  /** `upsert: false` refuses to replace an existing object (FileError 409 already_exists). */
  put(bucket: string, path: string, data: Uint8Array, options: { upsert: boolean }): Promise<void>;
  get(bucket: string, path: string): Promise<Uint8Array | null>;
  /** The size of an object without reading it, or null when it does not exist. */
  head(bucket: string, path: string): Promise<{ size: number } | null>;
  /** Renames a file inside a bucket, replacing whatever is at `to`. Fails with 404 when `from` does not exist. */
  move(bucket: string, from: string, to: string): Promise<void>;
  /** Missing objects are ignored. */
  remove(bucket: string, paths: string[]): Promise<void>;
  /** Direct children of `prefix`, files and folders, like Supabase's list(). */
  list(bucket: string, prefix: string, options?: { limit?: number; offset?: number; search?: string }): Promise<ListedFile[]>;
  /** Every object of the bucket under `prefix`, at any depth (`path` is relative to the bucket), in name order. Hidden names (starting with a dot) are skipped by default. */
  listAll(bucket: string, prefix?: string, options?: { includeHidden?: boolean }): AsyncIterable<{ path: string; size: number }>;
  /** Writes and deletes a tiny object: proves the storage is reachable and writable with the credentials in use. */
  probe(): Promise<boolean>;
}

/** The content type an object is stored with: from the extension, else the bucket's only allowed type (lap files are `.xlap.gz`). */
export function storedContentType(bucket: string, path: string): string {
  const byName = contentTypeOf(path);
  if (byName !== 'application/octet-stream') return byName;
  const only = BUCKETS[bucket]?.mimes;
  return only && only.length === 1 ? only[0] : byName;
}

export class DiskStore implements FileStore {
  private readonly root: string;
  constructor(root: string) { this.root = resolve(root); }

  private locate(bucket: string, path: string) {
    const folder = resolve(this.root, checkBucket(bucket));
    const file = resolve(folder, ...checkPath(path).split('/'));
    // Belt and braces: whatever checkPath allowed, the result must stay inside the bucket folder.
    const inside = relative(folder, file);
    if (!inside || inside.startsWith('..') || isAbsolute(inside)) throw new FileError(400, 'invalid_path');
    return file;
  }

  async put(bucket: string, path: string, data: Uint8Array, { upsert }: { upsert: boolean }) {
    const file = this.locate(bucket, path);
    await mkdir(dirname(file), { recursive: true });
    const temp = join(dirname(file), `.upload-${randomUUID()}`);
    await writeFile(temp, data, { mode: 0o600 });
    try {
      // link() refuses to replace an existing file, which is exactly "upsert: false", and is atomic.
      if (upsert) await rename(temp, file);
      else await link(temp, file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new FileError(409, 'already_exists', 'The resource already exists');
      throw error;
    } finally {
      await rm(temp, { force: true });
    }
  }

  async get(bucket: string, path: string) {
    const file = this.locate(bucket, path);
    try {
      const handle = await open(file, constants.O_RDONLY);
      try { return new Uint8Array(await handle.readFile()); } finally { await handle.close(); }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'EISDIR') return null;
      throw error;
    }
  }

  async head(bucket: string, path: string) {
    try {
      const info = await stat(this.locate(bucket, path));
      return info.isFile() ? { size: info.size } : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'ENOTDIR') return null;
      throw error;
    }
  }

  async move(bucket: string, from: string, to: string) {
    const source = this.locate(bucket, from);
    const target = this.locate(bucket, to);
    await mkdir(dirname(target), { recursive: true });
    // Windows refuses a rename onto a file another rename is replacing at that very moment (EPERM/EACCES/EBUSY), which two uploads of
    // the same lap can do; it clears in milliseconds. Linux never sees it. So a few short retries, then the real error.
    for (let attempt = 1; ; attempt++) {
      try {
        await rename(source, target);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') throw new FileError(404, 'not_found', 'Object not found');
        if ((code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') && attempt < 6) {
          await new Promise((wait) => setTimeout(wait, 15 * attempt));
          continue;
        }
        throw error;
      }
    }
  }

  async *listAll(bucket: string, prefix = '', { includeHidden = false } = {}): AsyncGenerator<{ path: string; size: number }> {
    const folder = resolve(this.root, checkBucket(bucket));
    const start = prefix ? this.locate(bucket, prefix) : folder;
    // Reject symlinked folders, including a symlink planted at the account prefix.
    // A symlink of any type inside that prefix needs operator review.
    if (includeHidden) {
      let resolved: string;
      try { resolved = await realpath(start); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw error;
      }
      if (resolve(resolved) !== start) throw new FileError(400, 'linked_storage_directory');
    }
    const walk = async function* (directory: string, relativePath: string): AsyncGenerator<{ path: string; size: number }> {
      let entries: import('node:fs').Dirent[];
      try { entries = await readdir(directory, { withFileTypes: true }); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'ENOTDIR') return;
        throw error;
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const entry of entries) {
        if (!includeHidden && entry.name.startsWith('.')) continue;
        if (includeHidden && entry.isSymbolicLink()) throw new FileError(400, 'linked_storage_entry');
        const next = relativePath ? `${relativePath}/${entry.name}` : entry.name;
        if (entry.isDirectory()) yield* walk(join(directory, entry.name), next);
        else if (entry.isFile()) yield { path: next, size: (await stat(join(directory, entry.name))).size };
      }
    };
    yield* walk(start, prefix);
  }

  /** Writes and deletes a tiny file in the root: proves the volume is mounted and writable by this user. */
  async probe(): Promise<boolean> {
    try {
      await mkdir(this.root, { recursive: true });
      const file = join(this.root, `.probe-${randomUUID()}`);
      await writeFile(file, 'ok', { mode: 0o600 });
      await rm(file, { force: true });
      return true;
    } catch { return false; }
  }

  async remove(bucket: string, paths: string[]) {
    const folder = resolve(this.root, checkBucket(bucket));
    for (const path of paths) {
      const file = this.locate(bucket, path);
      await rm(file, { force: true });
      // Folders only exist while they hold something, as in object storage.
      for (let parent = dirname(file); parent !== folder && parent.startsWith(folder + sep); parent = dirname(parent)) {
        try { await rmdir(parent); } catch { break; }
      }
    }
  }

  async list(bucket: string, prefix: string, { limit = 100, offset = 0, search }: { limit?: number; offset?: number; search?: string } = {}) {
    const directory = prefix ? this.locate(bucket, prefix) : resolve(this.root, checkBucket(bucket));
    let entries: import('node:fs').Dirent[];
    try { entries = await readdir(directory, { withFileTypes: true }); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const wanted = entries
      .filter((e) => (e.isFile() || e.isDirectory()) && !e.name.startsWith('.') && (!search || e.name.includes(search)))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const page = wanted.slice(offset, offset + Math.min(Math.max(limit, 0), 1000));
    return Promise.all(page.map(async (entry) => {
      const info = await stat(join(directory, entry.name));
      return { name: entry.name, size: entry.isFile() ? info.size : 0, updatedAt: info.mtime.toISOString(), folder: entry.isDirectory() };
    }));
  }
}

// ---------------------------------------------------------------- signed links

export interface SignedClaim { bucket: string; path: string; expires: number }
const b64 = (value: Buffer | string) => Buffer.from(value).toString('base64url');

/** `<payload>.<hmac>`: a link anyone holding it can open until it expires. Needs STORAGE_SECRET. */
export function signLink(secret: string, claim: SignedClaim): string {
  const payload = b64(JSON.stringify(claim));
  return `${payload}.${createHmac('sha256', secret).update(payload).digest('base64url')}`;
}
export function openLink(secret: string, token: string, now = Date.now()): SignedClaim | null {
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra !== undefined) return null;
  const expected = createHmac('sha256', secret).update(payload).digest();
  const given = Buffer.from(signature, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const claim = JSON.parse(Buffer.from(payload, 'base64url').toString()) as SignedClaim;
    return typeof claim.expires === 'number' && claim.expires > now && typeof claim.bucket === 'string' && typeof claim.path === 'string' ? claim : null;
  } catch { return null; }
}
