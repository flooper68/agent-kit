import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { newId, UserError } from '../common.ts';

// Hardened native provider session bundle packing & extraction.
// Used on both sides of `GET /session/:threadId` and `PUT /session/:threadId`.

export const MAX_SESSION_FILE_BYTES = 50_000_000;
export const MAX_SESSION_TOTAL_BYTES = 100_000_000;
export const MAX_SESSION_FILES = 500;
const BUNDLE_MAGIC = Buffer.from('AKSB01\0\0', 'ascii');

/** Claude Code's project folder slug: non-alphanumeric chars become `-`. */
export const claudeProjectSlug = (cwd: string) =>
  cwd.replace(/[^a-zA-Z0-9]/g, '-');

/** Location of Claude Code's project session folder for a given `cwd`. */
export const claudeProjectDir = (configDir: string, cwd: string) =>
  join(configDir, 'projects', claudeProjectSlug(cwd));

const SAFE_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertSafeSessionId(sessionId: string): string {
  if (!SAFE_UUID.test(sessionId))
    throw new UserError('Invalid provider session id.', 400);
  return sessionId;
}

/**
 * Strictly validates relative paths inside a Claude session bundle.
 * Allows only `<sessionId>.jsonl` and regular files under
 * `<sessionId>/subagents/...` or `<sessionId>/tool-results/...`.
 */
export function isAllowedSessionPath(
  relPath: string,
  sessionId: string
): boolean {
  if (
    !relPath ||
    relPath.includes('\0') ||
    relPath.includes('\\') ||
    relPath.startsWith('/') ||
    relPath.endsWith('/')
  )
    return false;
  const normalized = posix.normalize(relPath);
  if (
    normalized !== relPath ||
    normalized.startsWith('..') ||
    normalized.includes('/../')
  )
    return false;
  if (relPath === `${sessionId}.jsonl`) return true;
  if (
    relPath.startsWith(`${sessionId}/subagents/`) ||
    relPath.startsWith(`${sessionId}/tool-results/`)
  ) {
    const parts = relPath.split('/');
    return parts.every((p) => p.length > 0 && p !== '.' && p !== '..');
  }
  return false;
}

const MAX_SESSION_DEPTH = 8;

const readNoFollow = (filePath: string, maxBytes: number): Buffer => {
  const flags =
    constants.O_RDONLY |
    (constants.O_NOFOLLOW ?? 0) |
    (constants.O_NONBLOCK ?? 0);
  const fd = openSync(filePath, flags);
  try {
    const st = fstatSync(fd);
    if (!st.isFile())
      throw new UserError('Session entry is not a regular file.', 400);
    if (st.size > maxBytes)
      throw new UserError('Session file exceeds size limit.', 413);
    const chunks: Buffer[] = [];
    const buf = Buffer.allocUnsafe(64 * 1024);
    let total = 0;
    while (true) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      total += n;
      if (total > maxBytes)
        throw new UserError('Session file exceeds size limit.', 413);
      chunks.push(Buffer.from(buf.subarray(0, n)));
    }
    return Buffer.concat(chunks, total);
  } finally {
    closeSync(fd);
  }
};

const walkRegularFiles = (
  rootReal: string,
  current: string,
  sessionId: string,
  out: { rel: string; data: Buffer }[],
  totals: { bytes: number },
  depth = 0
) => {
  if (depth > MAX_SESSION_DEPTH) return;
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const full = join(current, entry.name);
    const lst = lstatSync(full);
    if (lst.isSymbolicLink()) continue;
    const real = realpathSync.native(full);
    if (real !== rootReal && !real.startsWith(`${rootReal}${sep}`)) continue;
    if (lst.isDirectory()) {
      walkRegularFiles(rootReal, real, sessionId, out, totals, depth + 1);
      continue;
    }
    if (!lst.isFile()) continue;
    const rel = relative(rootReal, real).split(sep).join('/');
    if (!isAllowedSessionPath(rel, sessionId)) continue;
    if (out.length >= MAX_SESSION_FILES)
      throw new UserError('Session bundle has too many files.', 413);
    const data = readNoFollow(real, MAX_SESSION_FILE_BYTES);
    totals.bytes += data.byteLength;
    if (totals.bytes > MAX_SESSION_TOTAL_BYTES)
      throw new UserError('Session bundle exceeds total size limit.', 413);
    out.push({ rel, data });
  }
};

/**
 * Packs a Claude Code session (`<id>.jsonl` + `<id>/subagents/` + `<id>/tool-results/`)
 * into a compact gzip-compressed binary bundle. Returns `null` when absent.
 */
export function packClaudeSession(
  projectDir: string,
  sessionId: string
): Buffer | null {
  assertSafeSessionId(sessionId);
  if (!existsSync(projectDir)) return null;
  const rootReal = realpathSync.native(projectDir);
  const mainFile = join(rootReal, `${sessionId}.jsonl`);
  if (!existsSync(mainFile)) return null;

  const files: { rel: string; data: Buffer }[] = [];
  const totals = { bytes: 0 };

  const mainLst = lstatSync(mainFile);
  if (mainLst.isSymbolicLink() || !mainLst.isFile()) return null;
  const mainData = readNoFollow(mainFile, MAX_SESSION_FILE_BYTES);
  totals.bytes += mainData.byteLength;
  files.push({ rel: `${sessionId}.jsonl`, data: mainData });

  const subDir = join(rootReal, sessionId);
  if (existsSync(subDir)) {
    const subLst = lstatSync(subDir);
    if (!subLst.isSymbolicLink() && subLst.isDirectory()) {
      walkRegularFiles(
        rootReal,
        realpathSync.native(subDir),
        sessionId,
        files,
        totals
      );
    }
  }

  const chunks: Buffer[] = [BUNDLE_MAGIC];
  const countBuf = Buffer.alloc(4);
  countBuf.writeUInt32BE(files.length, 0);
  chunks.push(countBuf);

  for (const file of files) {
    const header = Buffer.from(
      JSON.stringify({ path: file.rel, size: file.data.byteLength }),
      'utf8'
    );
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(header.byteLength, 0);
    chunks.push(lenBuf, header, file.data);
  }

  return gzipSync(Buffer.concat(chunks), { level: 6 });
}

/**
 * Unpacks and validates a session bundle into `targetDir` using an atomic
 * staging directory swap so failed/hostile bundles never corrupt existing data
 * or escape `targetDir`.
 */
export function unpackClaudeSession(
  compressed: Buffer,
  targetDir: string,
  sessionId: string
): { files: string[]; bytes: number } {
  assertSafeSessionId(sessionId);
  let raw: Buffer;
  try {
    raw = gunzipSync(compressed, {
      maxOutputLength: MAX_SESSION_TOTAL_BYTES + 2_000_000,
    });
  } catch {
    throw new UserError('Invalid or oversized session bundle.', 400);
  }

  if (
    raw.byteLength < BUNDLE_MAGIC.byteLength + 4 ||
    !raw.subarray(0, BUNDLE_MAGIC.byteLength).equals(BUNDLE_MAGIC)
  )
    throw new UserError('Corrupt session bundle header.', 400);

  let offset = BUNDLE_MAGIC.byteLength;
  const count = raw.readUInt32BE(offset);
  offset += 4;
  if (count === 0 || count > MAX_SESSION_FILES)
    throw new UserError('Invalid session bundle file count.', 400);

  const entries: { path: string; data: Buffer }[] = [];
  const seenPaths = new Set<string>();
  let totalBytes = 0;

  for (let i = 0; i < count; i++) {
    if (offset + 4 > raw.byteLength)
      throw new UserError('Truncated session bundle.', 400);
    const headerLen = raw.readUInt32BE(offset);
    offset += 4;
    if (
      headerLen === 0 ||
      headerLen > 4096 ||
      offset + headerLen > raw.byteLength
    )
      throw new UserError('Corrupt session bundle entry header.', 400);
    let meta: { path?: unknown; size?: unknown };
    try {
      meta = JSON.parse(
        raw.subarray(offset, offset + headerLen).toString('utf8')
      );
    } catch {
      throw new UserError('Invalid session bundle metadata.', 400);
    }
    offset += headerLen;
    if (
      typeof meta.path !== 'string' ||
      typeof meta.size !== 'number' ||
      !Number.isSafeInteger(meta.size) ||
      meta.size < 0 ||
      meta.size > MAX_SESSION_FILE_BYTES ||
      !isAllowedSessionPath(meta.path, sessionId) ||
      seenPaths.has(meta.path)
    )
      throw new UserError('Disallowed path or size in session bundle.', 400);
    seenPaths.add(meta.path);
    if (offset + meta.size > raw.byteLength)
      throw new UserError('Truncated session bundle entry data.', 400);
    totalBytes += meta.size;
    if (totalBytes > MAX_SESSION_TOTAL_BYTES)
      throw new UserError('Session bundle exceeds maximum unpacked size.', 413);
    entries.push({
      path: meta.path,
      data: raw.subarray(offset, offset + meta.size),
    });
    offset += meta.size;
  }

  if (offset !== raw.byteLength)
    throw new UserError('Unexpected trailing data in session bundle.', 400);

  mkdirSync(targetDir, { recursive: true });
  const targetReal = realpathSync.native(targetDir);
  const stageDir = join(targetReal, `.stage-${newId('s')}`);
  mkdirSync(stageDir, { recursive: true });

  try {
    const stageReal = realpathSync.native(stageDir);
    for (const entry of entries) {
      const dest = resolve(stageReal, entry.path);
      if (!dest.startsWith(`${stageReal}${sep}`))
        throw new UserError('Session path escapes target directory.', 400);
      mkdirSync(dirname(dest), { recursive: true });
      const parentReal = realpathSync.native(dirname(dest));
      if (
        parentReal !== stageReal &&
        !parentReal.startsWith(`${stageReal}${sep}`)
      )
        throw new UserError('Session parent escapes target directory.', 400);
      writeFileSync(dest, entry.data, { mode: 0o600 });
    }

    // Atomically replace `<sessionId>.jsonl` and `<sessionId>/` inside `targetReal`.
    const stagedMain = join(stageReal, `${sessionId}.jsonl`);
    if (existsSync(stagedMain)) {
      renameSync(stagedMain, join(targetReal, `${sessionId}.jsonl`));
    }
    const stagedSub = join(stageReal, sessionId);
    const finalSub = join(targetReal, sessionId);
    if (existsSync(stagedSub)) {
      const backup = existsSync(finalSub)
        ? join(targetReal, `.old-${newId('s')}`)
        : null;
      if (backup) renameSync(finalSub, backup);
      try {
        renameSync(stagedSub, finalSub);
      } catch (err) {
        if (backup && existsSync(backup)) renameSync(backup, finalSub);
        throw err;
      }
      if (backup) rmSync(backup, { recursive: true, force: true });
    }
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
  }

  return { files: entries.map((e) => e.path), bytes: totalBytes };
}
