// Disk-backed, content-addressable Brotli store for large bodies.
// Hash = SHA-256(text).digest('hex'); file path = <cacheDir>/<hash[0:2]>/<hash>.br
//
// Intended as the storage substrate for Phase 5 progressive disclosure. In
// Phase 3 we just offload large referenced bodies out of RAM and surface
// counters in the banner — we do NOT emit new markers upstream yet.

import { createHash, randomBytes } from 'node:crypto'
import { brotliCompressSync, brotliDecompressSync, constants as zlibConstants } from 'node:zlib'
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  renameSync,
  unlinkSync,
  readdirSync,
  lstatSync,
  utimesSync,
} from 'node:fs'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'

const DEFAULT_MAX_BYTES = 512 * 1024 * 1024
const DEFAULT_MIN_SIZE = 8 * 1024
const DEFAULT_MAX_DECOMPRESS_BYTES = 32 * 1024 * 1024
const BROTLI_QUALITY = 4

function defaultCacheDir() {
  const home = homedir() || tmpdir()
  return join(home, '.cache', 'tamp', 'br')
}

function hashText(text) {
  return createHash('sha256').update(text).digest('hex')
}

function shardDirFor(cacheDir, hash) {
  return join(cacheDir, hash.slice(0, 2))
}

function filePathFor(cacheDir, hash) {
  return join(shardDirFor(cacheDir, hash), `${hash}.br`)
}

function isRealDir(p) {
  try {
    const st = lstatSync(p)
    return !st.isSymbolicLink() && st.isDirectory()
  } catch {
    return false
  }
}

function statRealFile(p) {
  try {
    const st = lstatSync(p)
    return !st.isSymbolicLink() && st.isFile() ? st : null
  } catch {
    return null
  }
}

export function createBrCache({
  cacheDir = defaultCacheDir(),
  maxBytes = DEFAULT_MAX_BYTES,
  minSize = DEFAULT_MIN_SIZE,
  maxDecompressBytes = DEFAULT_MAX_DECOMPRESS_BYTES,
} = {}) {
  const resolvedMaxDecompressBytes =
    Number.isSafeInteger(maxDecompressBytes) && maxDecompressBytes > 0
      ? maxDecompressBytes
      : DEFAULT_MAX_DECOMPRESS_BYTES

  // 0o700: cached bodies are full tool_results (code, file contents, command
  // output) that may contain secrets — keep them owner-only on shared machines.
  try { mkdirSync(cacheDir, { recursive: true, mode: 0o700 }) } catch { /* ignore */ }

  let hits = 0
  let misses = 0
  let evictions = 0
  let trackedBytes = null

  function scan() {
    const files = []
    let totalBytes = 0
    let shards
    try { shards = readdirSync(cacheDir) } catch { return { files, totalBytes } }
    for (const shard of shards) {
      const shardPath = join(cacheDir, shard)
      if (!isRealDir(shardPath)) continue
      let entries
      try { entries = readdirSync(shardPath) } catch { continue }
      for (const name of entries) {
        if (!name.endsWith('.br')) continue
        const p = join(shardPath, name)
        const st = statRealFile(p)
        if (!st) continue
        files.push({ path: p, size: st.size, atimeMs: st.atimeMs })
        totalBytes += st.size
      }
    }
    return { files, totalBytes }
  }

  function pruneInternal() {
    const { files, totalBytes } = scan()
    if (totalBytes <= maxBytes) {
      trackedBytes = totalBytes
      return { totalBytes, evicted: 0 }
    }
    files.sort((a, b) => a.atimeMs - b.atimeMs) // oldest access first
    let current = totalBytes
    let evicted = 0
    for (const f of files) {
      if (current <= maxBytes) break
      try { unlinkSync(f.path); current -= f.size; evicted += 1; evictions += 1 } catch { /* ignore */ }
    }
    trackedBytes = current
    return { totalBytes: current, evicted }
  }

  function put(text) {
    if (typeof text !== 'string') return null
    const byteLen = Buffer.byteLength(text, 'utf8')
    if (byteLen < minSize || byteLen > resolvedMaxDecompressBytes) return null

    const hash = hashText(text)
    const shardDir = shardDirFor(cacheDir, hash)
    const finalPath = filePathFor(cacheDir, hash)

    let shardStat
    try {
      shardStat = lstatSync(shardDir)
    } catch (err) {
      if (err && err.code !== 'ENOENT') return null
      shardStat = null
    }
    if (shardStat && (shardStat.isSymbolicLink() || !shardStat.isDirectory())) return null

    let brotliBytes
    if (shardStat) {
      let fileStat
      try {
        fileStat = lstatSync(finalPath)
      } catch (err) {
        if (err && err.code !== 'ENOENT') return null
        fileStat = null
      }
      if (fileStat) {
        if (fileStat.isSymbolicLink() || !fileStat.isFile()) return null
        brotliBytes = fileStat.size
        // Refresh access time for LRU.
        const now = new Date()
        try { utimesSync(finalPath, now, now) } catch { /* ignore */ }
        return { hash, storedBytes: byteLen, brotliBytes }
      }
    } else {
      try { mkdirSync(shardDir, { recursive: true, mode: 0o700 }) } catch { /* ignore */ }
      if (!isRealDir(shardDir)) return null
      let fileStat
      try {
        fileStat = lstatSync(finalPath)
      } catch (err) {
        if (err && err.code !== 'ENOENT') return null
        fileStat = null
      }
      if (fileStat && (fileStat.isSymbolicLink() || !fileStat.isFile())) return null
    }

    let compressed
    try {
      compressed = brotliCompressSync(Buffer.from(text, 'utf8'), {
        params: { [zlibConstants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY },
      })
    } catch {
      return null
    }

    if (trackedBytes === null) trackedBytes = scan().totalBytes

    const tmpPath = `${finalPath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
    try {
      writeFileSync(tmpPath, compressed, { mode: 0o600, flag: 'wx' })
      renameSync(tmpPath, finalPath)
      brotliBytes = compressed.length
    } catch {
      try { unlinkSync(tmpPath) } catch { /* ignore */ }
      return null
    }

    trackedBytes += compressed.length
    if (trackedBytes > maxBytes) {
      const result = pruneInternal()
      trackedBytes = result.totalBytes
    }
    // If this entry alone exceeds maxBytes, pruneInternal() just evicted it.
    // Don't claim persistence we can't honour — a phantom record would leave
    // the caller with a brHash that get() can never resolve.
    if (!statRealFile(finalPath)) return null
    return { hash, storedBytes: byteLen, brotliBytes }
  }

  function get(hash) {
    if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) { misses += 1; return null }
    const shardDir = shardDirFor(cacheDir, hash)
    const p = filePathFor(cacheDir, hash)
    if (!isRealDir(shardDir) || !statRealFile(p)) { misses += 1; return null }
    let buf
    try { buf = readFileSync(p) } catch { misses += 1; return null }
    let decoded
    try {
      decoded = brotliDecompressSync(buf, { maxOutputLength: resolvedMaxDecompressBytes })
    } catch {
      misses += 1
      return null
    }
    const now = new Date()
    try { utimesSync(p, now, now) } catch { /* ignore */ }
    hits += 1
    return decoded.toString('utf8')
  }

  function has(hash) {
    if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) return false
    if (!isRealDir(shardDirFor(cacheDir, hash))) return false
    return statRealFile(filePathFor(cacheDir, hash)) !== null
  }

  function stats() {
    const { files, totalBytes } = scan()
    trackedBytes = totalBytes
    return { entries: files.length, totalBytes, hits, misses, evictions }
  }

  function prune() {
    return pruneInternal()
  }

  return { put, get, has, stats, prune, minSize, cacheDir, maxDecompressBytes: resolvedMaxDecompressBytes }
}
