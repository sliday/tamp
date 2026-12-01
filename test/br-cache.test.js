import { describe, it, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { brotliCompressSync } from 'node:zlib'
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  statSync,
  lstatSync,
  symlinkSync,
  utimesSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createBrCache } from '../lib/br-cache.js'

function freshDir(tag) {
  return mkdtempSync(join(tmpdir(), `tamp-br-${tag}-`))
}

function lorem(approxBytes) {
  const chunk = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. '
  return chunk.repeat(Math.ceil(approxBytes / chunk.length)).slice(0, approxBytes)
}

// Random ASCII-safe filler that brotli cannot meaningfully compress, so each
// entry actually contributes its own weight toward the eviction threshold.
function incompressible(bytes) {
  return randomBytes(bytes).toString('base64').slice(0, bytes)
}

describe('br-cache — round-trip fidelity', () => {
  const dir = freshDir('roundtrip')
  after(() => rmSync(dir, { recursive: true, force: true }))

  it('preserves 100 KB payload byte-for-byte', () => {
    const cache = createBrCache({ cacheDir: dir, minSize: 1024 })
    const text = lorem(100 * 1024)
    const put = cache.put(text)
    assert.ok(put, 'put should return a record')
    assert.match(put.hash, /^[a-f0-9]{64}$/)
    const got = cache.get(put.hash)
    assert.equal(got, text)
  })

  it('preserves 5 MB payload byte-for-byte', () => {
    const cache = createBrCache({ cacheDir: dir, minSize: 1024 })
    const text = lorem(5 * 1024 * 1024)
    const put = cache.put(text)
    assert.ok(put)
    const got = cache.get(put.hash)
    assert.equal(got.length, text.length)
    assert.equal(got, text)
  })
})

describe('br-cache — minSize gate', () => {
  const dir = freshDir('minsize')
  after(() => rmSync(dir, { recursive: true, force: true }))

  it('returns null and writes no file for bodies smaller than minSize', () => {
    const cache = createBrCache({ cacheDir: dir, minSize: 8 * 1024 })
    const small = 'x'.repeat(1024)
    const result = cache.put(small)
    assert.equal(result, null)
    assert.equal(cache.stats().entries, 0)
  })
})

describe('br-cache — has / stats', () => {
  const dir = freshDir('has')
  after(() => rmSync(dir, { recursive: true, force: true }))

  it('has() is true after put and false for unknown hashes', () => {
    const cache = createBrCache({ cacheDir: dir, minSize: 256 })
    const put = cache.put(lorem(2048))
    assert.ok(cache.has(put.hash))
    assert.equal(cache.has('0'.repeat(64)), false)
    assert.equal(cache.has('not-a-hash'), false)
  })

  it('stats().entries reflects put count', () => {
    const cache = createBrCache({ cacheDir: dir, minSize: 256 })
    const before = cache.stats().entries
    cache.put(lorem(2048) + 'A')
    cache.put(lorem(2048) + 'B')
    cache.put(lorem(2048) + 'C')
    const after = cache.stats().entries
    assert.equal(after - before, 3)
  })
})

describe('br-cache — atomic writes', () => {
  const dir = freshDir('atomic')
  after(() => rmSync(dir, { recursive: true, force: true }))

  it('no .tmp files appear in stats().entries', () => {
    const cache = createBrCache({ cacheDir: dir, minSize: 256 })
    cache.put(lorem(4096))
    cache.put(lorem(8192) + 'distinct')
    // Manually drop a stray .tmp file next to real entries — it must not be
    // counted as a cache entry.
    const shards = readdirSync(dir)
    const shard = shards.find(s => s.length === 2)
    if (shard) {
      writeFileSync(join(dir, shard, 'deadbeef.br.tmp'), 'corrupt')
    }
    const s = cache.stats()
    // Entries must only be the .br files, not .tmp files.
    assert.equal(s.entries, 2)
  })
})

describe('br-cache — eviction', () => {
  const dir = freshDir('evict')
  after(() => rmSync(dir, { recursive: true, force: true }))

  it('evicts older entries when totalBytes exceeds maxBytes', () => {
    const cache = createBrCache({ cacheDir: dir, minSize: 1024, maxBytes: 50 * 1024 })
    const hashes = []
    for (let i = 0; i < 20; i++) {
      // Incompressible filler means each file weighs ~its raw size, so the
      // 50 KB budget is exceeded quickly and eviction is forced.
      const put = cache.put(`seed-${i}-${incompressible(8 * 1024)}`)
      if (put) hashes.push(put.hash)
    }
    const s = cache.stats()
    assert.ok(s.totalBytes <= 50 * 1024, `totalBytes=${s.totalBytes} should be <= 50KB`)
    assert.ok(s.evictions > 0, 'at least one eviction must have occurred')
    assert.ok(s.entries < hashes.length, 'entry count must have shrunk')
  })
})

describe('br-cache — single payload larger than the whole budget', () => {
  const dir = freshDir('oversized')
  after(() => rmSync(dir, { recursive: true, force: true }))

  it('put() returns null when one entry alone exceeds maxBytes (no phantom record)', () => {
    const cache = createBrCache({ cacheDir: dir, minSize: 1024, maxBytes: 4 * 1024 })
    // ~64 KB of incompressible data: the brotli output far exceeds the 4 KB
    // budget, so pruneInternal() evicts it immediately after the write.
    const text = `seed-${incompressible(64 * 1024)}`
    const put = cache.put(text)
    // Contract: if put() returns a record, the content MUST be retrievable.
    // Claiming success for content it just evicted creates a phantom brHash
    // that get() can never resolve.
    assert.equal(put, null, 'put must not claim success for content it immediately evicts')
    assert.equal(cache.stats().entries, 0, 'no entry should remain on disk')
  })
})

describe('br-cache — cached content is owner-only on disk', () => {
  const parent = freshDir('perms')
  after(() => rmSync(parent, { recursive: true, force: true }))

  // Cached bodies are full tool_results (code, file contents, command output)
  // and may contain secrets. They must not be readable by group/other.
  it('creates cache files and dirs with no group/other access', { skip: process.platform === 'win32' }, () => {
    const cacheDir = join(parent, 'br') // non-existent — br-cache must create it
    const cache = createBrCache({ cacheDir, minSize: 10 })
    const put = cache.put('sensitive cached tool_result body '.repeat(40))
    assert.ok(put)
    const shard = put.hash.slice(0, 2)
    const filePath = join(cacheDir, shard, `${put.hash}.br`)

    assert.equal(statSync(filePath).mode & 0o077, 0, 'cached file must not be group/other-readable')
    assert.equal(statSync(join(cacheDir, shard)).mode & 0o077, 0, 'shard dir must not be group/other-accessible')
    assert.equal(statSync(cacheDir).mode & 0o077, 0, 'cache dir must not be group/other-accessible')
  })
})

describe('br-cache — decompression failure is a miss', () => {
  const dir = freshDir('corrupt')
  after(() => rmSync(dir, { recursive: true, force: true }))

  it('get() returns null and does not throw when file is corrupt', () => {
    const cache = createBrCache({ cacheDir: dir, minSize: 256 })
    const put = cache.put(lorem(4096))
    // Corrupt the on-disk file with non-brotli data.
    const shard = put.hash.slice(0, 2)
    const filePath = join(dir, shard, `${put.hash}.br`)
    writeFileSync(filePath, Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff]))
    assert.doesNotThrow(() => {
      const got = cache.get(put.hash)
      assert.equal(got, null)
    })
    assert.ok(cache.stats().misses >= 1)
  })

  it('get() for a random hash returns null without throwing', () => {
    const cache = createBrCache({ cacheDir: dir, minSize: 256 })
    const got = cache.get('0'.repeat(64))
    assert.equal(got, null)
  })
})

describe('br-cache — cross-instance persistence', () => {
  const dir = freshDir('persist')
  after(() => rmSync(dir, { recursive: true, force: true }))

  it('a second cache instance finds entries from the first', () => {
    const a = createBrCache({ cacheDir: dir, minSize: 256 })
    const put = a.put(lorem(4096) + 'persist-me')
    const b = createBrCache({ cacheDir: dir, minSize: 256 })
    assert.ok(b.has(put.hash))
    assert.equal(b.get(put.hash), lorem(4096) + 'persist-me')
  })
})

describe('br-cache — incremental byte tracking (no full scan on every put)', () => {
  const dir = freshDir('tracked-bytes')
  after(() => rmSync(dir, { recursive: true, force: true }))

  it('skips full directory scan while trackedBytes stays under maxBytes, then evicts once crossed', () => {
    const maxBytes = 40 * 1024
    const cache = createBrCache({ cacheDir: dir, minSize: 512, maxBytes })

    // First put initializes trackedBytes via scan() and stays well under maxBytes.
    const first = cache.put(`first-${incompressible(4 * 1024)}`)
    assert.ok(first)

    // Drop an external .br file into a shard dir AFTER initialization. If put()
    // ran a full scan() on every write, this 80 KB file would push disk usage
    // over maxBytes and get evicted immediately on the next small put().
    const shard = first.hash.slice(0, 2)
    const externalPath = join(dir, shard, `${'f'.repeat(64)}.br`)
    writeFileSync(externalPath, Buffer.alloc(80 * 1024, 0x41))

    const second = cache.put(`second-${incompressible(4 * 1024)}`)
    assert.ok(second)
    // Because trackedBytes (~8 KB) <= maxBytes (40 KB), no prune scan occurred.
    assert.equal(statSync(externalPath).size, 80 * 1024, 'put() under maxBytes should not trigger a full directory scan')

    // Now push trackedBytes past maxBytes — eviction must run and bring disk
    // total back under maxBytes.
    for (let i = 0; i < 8; i++) {
      cache.put(`push-${i}-${incompressible(8 * 1024)}`)
    }
    const s = cache.stats()
    assert.ok(s.totalBytes <= maxBytes, `totalBytes=${s.totalBytes} should be <= ${maxBytes}`)
    assert.ok(s.evictions > 0, 'eviction must trigger once trackedBytes crosses maxBytes')
  })

  it('accounts for pre-existing disk entries on first put of a new instance', () => {
    const preDir = freshDir('tracked-preexisting')
    try {
      const maxBytes = 20 * 1024
      const first = createBrCache({ cacheDir: preDir, minSize: 512, maxBytes: 100 * 1024 })
      for (let i = 0; i < 4; i++) {
        first.put(`pre-${i}-${incompressible(8 * 1024)}`)
      }
      // Second instance starts with a tighter maxBytes; its first put must
      // lazily seed trackedBytes from disk and evict down to maxBytes.
      const second = createBrCache({ cacheDir: preDir, minSize: 512, maxBytes })
      second.put(`new-${incompressible(4 * 1024)}`)
      const s = second.stats()
      assert.ok(s.totalBytes <= maxBytes, `totalBytes=${s.totalBytes} should be <= ${maxBytes}`)
      assert.ok(s.evictions > 0)
    } finally {
      rmSync(preDir, { recursive: true, force: true })
    }
  })
})

describe('br-cache — unique per-write temp filenames', () => {
  const dir = freshDir('unique-tmp')
  after(() => rmSync(dir, { recursive: true, force: true }))

  it('does not collide with, overwrite, or delete a pre-existing stray ${finalPath}.tmp file', () => {
    const cache = createBrCache({ cacheDir: dir, minSize: 64 })
    const text = lorem(4096) + '-unique-tmp'
    const hash = createHash('sha256').update(text).digest('hex')
    const shardDir = join(dir, hash.slice(0, 2))
    const finalPath = join(shardDir, `${hash}.br`)
    const strayTmpPath = `${finalPath}.tmp`

    mkdirSync(shardDir, { recursive: true, mode: 0o700 })
    writeFileSync(strayTmpPath, 'pre-existing-stray-sentinel')

    const put = cache.put(text)
    assert.ok(put, 'put should succeed despite pre-existing deterministic .tmp file')
    assert.equal(put.hash, hash)
    assert.equal(cache.get(hash), text)

    // Pre-existing deterministic .tmp file must be completely untouched.
    assert.equal(readFileSync(strayTmpPath, 'utf8'), 'pre-existing-stray-sentinel')

    // No new .tmp files should remain in the shard directory.
    const shardEntries = readdirSync(shardDir).sort()
    assert.deepEqual(shardEntries, [`${hash}.br`, `${hash}.br.tmp`])

    // stats() excludes .tmp files.
    assert.equal(cache.stats().entries, 1)
  })
})

describe('br-cache — maxDecompressBytes & brotli bomb rejection', () => {
  const dir = freshDir('bomb')
  after(() => rmSync(dir, { recursive: true, force: true }))

  it('fails closed as a miss when a cached .br expands past maxDecompressBytes', () => {
    const bombPayload = 'A'.repeat(256 * 1024)
    const hash = createHash('sha256').update(bombPayload).digest('hex')
    const compressed = brotliCompressSync(Buffer.from(bombPayload, 'utf8'))
    assert.ok(compressed.length < 1024, 'bomb payload should compress to a tiny .br file')

    const shardDir = join(dir, hash.slice(0, 2))
    const filePath = join(shardDir, `${hash}.br`)
    mkdirSync(shardDir, { recursive: true, mode: 0o700 })
    writeFileSync(filePath, compressed, { mode: 0o600 })
    const past = new Date(1_600_000_000_000)
    utimesSync(filePath, past, past)
    const beforeStat = lstatSync(filePath)

    const cache = createBrCache({ cacheDir: dir, minSize: 64, maxDecompressBytes: 4096 })
    assert.equal(cache.maxDecompressBytes, 4096)

    const beforeStats = cache.stats()
    assert.doesNotThrow(() => {
      const got = cache.get(hash)
      assert.equal(got, null, 'brotli bomb must fail closed and return null')
    })

    const afterStats = cache.stats()
    assert.equal(afterStats.misses, beforeStats.misses + 1, 'bomb rejection must increment misses')
    assert.equal(afterStats.hits, beforeStats.hits, 'bomb rejection must not increment hits')
    assert.equal(lstatSync(filePath).mtimeMs, beforeStat.mtimeMs, 'bomb rejection must not call utimesSync')
  })

  it('round-trips normal payloads at or below maxDecompressBytes', () => {
    const roundDir = freshDir('bomb-ok')
    try {
      const cache = createBrCache({ cacheDir: roundDir, minSize: 64, maxDecompressBytes: 4096 })
      const exactCap = 'B'.repeat(4096)
      const put = cache.put(exactCap)
      assert.ok(put, 'payload exactly at maxDecompressBytes should be stored')
      assert.equal(cache.get(put.hash), exactCap)
      assert.equal(cache.stats().hits, 1)
    } finally {
      rmSync(roundDir, { recursive: true, force: true })
    }
  })

  it('put() rejects payloads whose UTF-8 byte length exceeds maxDecompressBytes without writing', () => {
    const overDir = freshDir('bomb-put')
    try {
      const cache = createBrCache({ cacheDir: overDir, minSize: 64, maxDecompressBytes: 4096 })
      assert.equal(cache.put('C'.repeat(4097)), null)
      // Multi-byte UTF-8: 2049 chars * 2 bytes = 4098 bytes > 4096.
      assert.equal(cache.put('é'.repeat(2049)), null)
      assert.equal(cache.stats().entries, 0)
      assert.deepEqual(readdirSync(overDir), [])
    } finally {
      rmSync(overDir, { recursive: true, force: true })
    }
  })

  it('falls back to 32 MiB default for invalid maxDecompressBytes values', () => {
    const expectedDefault = 32 * 1024 * 1024
    for (const invalid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 'bad', null, undefined]) {
      const fallbackDir = freshDir('bomb-default')
      try {
        const cache = createBrCache({ cacheDir: fallbackDir, minSize: 64, maxDecompressBytes: invalid })
        assert.equal(cache.maxDecompressBytes, expectedDefault, `invalid value ${String(invalid)} should fall back to 32 MiB`)
        const payload = lorem(8192)
        const put = cache.put(payload)
        assert.ok(put)
        assert.equal(cache.get(put.hash), payload)
      } finally {
        rmSync(fallbackDir, { recursive: true, force: true })
      }
    }
  })
})

describe('br-cache — symlink safety', () => {
  it('rejects symlinked .br files across has, get, put, stats, and prune', { skip: process.platform === 'win32' }, () => {
    const cacheDir = freshDir('sym-file-cache')
    const externalDir = freshDir('sym-file-ext')
    try {
      const text = lorem(2048) + '-symlink-file'
      const hash = createHash('sha256').update(text).digest('hex')
      const compressed = brotliCompressSync(Buffer.from(text, 'utf8'))

      const targetPath = join(externalDir, 'target.br')
      writeFileSync(targetPath, compressed, { mode: 0o600 })
      const past = new Date(1_600_000_000_000)
      utimesSync(targetPath, past, past)
      const targetStatBefore = statSync(targetPath)
      const targetBytesBefore = readFileSync(targetPath)

      const shardDir = join(cacheDir, hash.slice(0, 2))
      mkdirSync(shardDir, { recursive: true, mode: 0o700 })
      const linkPath = join(shardDir, `${hash}.br`)
      symlinkSync(targetPath, linkPath)

      const cache = createBrCache({ cacheDir, minSize: 64, maxBytes: 1 })

      assert.equal(cache.has(hash), false, 'has() must reject symlinked .br file')

      const beforeStats = cache.stats()
      assert.equal(beforeStats.entries, 0, 'stats() must exclude symlinked .br file')
      assert.equal(beforeStats.totalBytes, 0)

      assert.equal(cache.get(hash), null, 'get() must reject symlinked .br file')
      const afterGet = cache.stats()
      assert.equal(afterGet.misses, beforeStats.misses + 1)
      assert.equal(afterGet.hits, 0)
      assert.equal(statSync(targetPath).mtimeMs, targetStatBefore.mtimeMs, 'get() must not touch symlink target timestamps')

      assert.equal(cache.put(text), null, 'put() must refuse to overwrite symlinked .br file')
      assert.ok(lstatSync(linkPath).isSymbolicLink(), 'symlink must remain untouched')
      assert.deepEqual(readFileSync(targetPath), targetBytesBefore, 'target content must remain untouched')
      assert.equal(statSync(targetPath).mtimeMs, targetStatBefore.mtimeMs, 'put() must not touch symlink target timestamps')
      assert.deepEqual(readdirSync(shardDir), [`${hash}.br`], 'put() must not leave .tmp files behind')

      const pruned = cache.prune()
      assert.equal(pruned.evicted, 0, 'prune() must not evict symlinked .br file')
      assert.ok(lstatSync(linkPath).isSymbolicLink(), 'prune() must leave symlink intact')
      assert.deepEqual(readFileSync(targetPath), targetBytesBefore, 'prune() must leave target intact')
    } finally {
      rmSync(cacheDir, { recursive: true, force: true })
      rmSync(externalDir, { recursive: true, force: true })
    }
  })

  it('rejects symlinked shard directories across has, get, put, stats, and prune', { skip: process.platform === 'win32' }, () => {
    const cacheDir = freshDir('sym-shard-cache')
    const externalShardDir = freshDir('sym-shard-ext')
    try {
      const text = lorem(2048) + '-symlink-shard'
      const hash = createHash('sha256').update(text).digest('hex')
      const shard = hash.slice(0, 2)
      const compressed = brotliCompressSync(Buffer.from(text, 'utf8'))

      const targetFile = join(externalShardDir, `${hash}.br`)
      writeFileSync(targetFile, compressed, { mode: 0o600 })
      const past = new Date(1_600_000_000_000)
      utimesSync(targetFile, past, past)
      const targetStatBefore = statSync(targetFile)
      const targetBytesBefore = readFileSync(targetFile)

      const shardLinkPath = join(cacheDir, shard)
      symlinkSync(externalShardDir, shardLinkPath)

      // Also find a second distinct payload whose hash falls in the same shard,
      // verifying put() refuses even when finalPath does not exist in externalShardDir.
      let sameShardOther = null
      for (let i = 0; i < 10_000; i++) {
        const candidate = `${lorem(2048)}-same-shard-${i}`
        const candidateHash = createHash('sha256').update(candidate).digest('hex')
        if (candidateHash !== hash && candidateHash.slice(0, 2) === shard) {
          sameShardOther = candidate
          break
        }
      }
      assert.ok(sameShardOther, 'should deterministically find a second payload in the same shard')

      const cache = createBrCache({ cacheDir, minSize: 64, maxBytes: 1 })

      assert.equal(cache.has(hash), false, 'has() must reject symlinked shard dir')

      const beforeStats = cache.stats()
      assert.equal(beforeStats.entries, 0, 'stats() must not traverse symlinked shard dir')
      assert.equal(beforeStats.totalBytes, 0)

      assert.equal(cache.get(hash), null, 'get() must reject symlinked shard dir')
      const afterGet = cache.stats()
      assert.equal(afterGet.misses, beforeStats.misses + 1)
      assert.equal(afterGet.hits, 0)
      assert.equal(statSync(targetFile).mtimeMs, targetStatBefore.mtimeMs, 'get() must not touch target inside symlinked shard dir')

      assert.equal(cache.put(text), null, 'put() must reject existing entry in symlinked shard dir')
      assert.equal(cache.put(sameShardOther), null, 'put() must reject new entry targeting symlinked shard dir')
      assert.deepEqual(readdirSync(externalShardDir), [`${hash}.br`], 'put() must not write into external symlinked shard dir')
      assert.deepEqual(readFileSync(targetFile), targetBytesBefore)
      assert.equal(statSync(targetFile).mtimeMs, targetStatBefore.mtimeMs)

      const pruned = cache.prune()
      assert.equal(pruned.evicted, 0, 'prune() must not unlink inside symlinked shard dir')
      assert.ok(lstatSync(shardLinkPath).isSymbolicLink(), 'prune() must leave shard symlink intact')
      assert.deepEqual(readFileSync(targetFile), targetBytesBefore)
    } finally {
      rmSync(cacheDir, { recursive: true, force: true })
      rmSync(externalShardDir, { recursive: true, force: true })
    }
  })
})
