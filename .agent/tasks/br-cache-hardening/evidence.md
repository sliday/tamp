# Evidence Bundle: br-cache-hardening

## Summary
- Overall status: PASS
- Last updated: 2026-12-01T07:42:00+00:00

## Acceptance criteria evidence

### AC1 — Strict scope & zero new dependencies
- Status: PASS
- Proof:
  - Code edits made by this task are confined strictly to `lib/br-cache.js` and `test/br-cache.test.js` (plain Node.js ESM JavaScript); `package.json` and `package-lock.json` are unmodified (see `.agent/tasks/br-cache-hardening/raw/lint.txt`).
  - `lib/br-cache.js:8-21` imports only Node.js built-ins (`node:crypto`, `node:zlib`, `node:fs`, `node:path`, `node:os`).
  - All 14 pre-existing tests in `test/br-cache.test.js:36-267` remain intact and pass without weakening any assertion (see `.agent/tasks/br-cache-hardening/raw/test-unit.txt`).
  - `node --check lib/br-cache.js test/br-cache.test.js` exits `0` under Node `v22.17.0` (see `.agent/tasks/br-cache-hardening/raw/build.txt`).
- Gaps:
  - None.

### AC2 — Per-write unique temp filenames & cleanup
- Status: PASS
- Proof:
  - `lib/br-cache.js:8` imports `randomBytes` from `node:crypto`.
  - `lib/br-cache.js:181-189` constructs `tmpPath = `${finalPath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp``, writes with `{ mode: 0o600, flag: 'wx' }`, and atomically renames `tmpPath` to `finalPath` via `renameSync(tmpPath, finalPath)`.
  - On `writeFileSync`/`renameSync` failure (`lib/br-cache.js:186-189`), `put()` performs best-effort `unlinkSync(tmpPath)` and returns `null` before `trackedBytes += compressed.length` (`lib/br-cache.js:191`), leaving `trackedBytes` unchanged.
  - `scan()` (`lib/br-cache.js:94`) filters `if (!name.endsWith('.br')) continue`, ensuring `.tmp` files are never counted or pruned.
  - Verified by `test/br-cache.test.js:269-299` (`br-cache — unique per-write temp filenames`): pre-existing stray `${finalPath}.tmp` retains its sentinel contents untouched while `put()` writes `${hash}.br`, leaves no new `.tmp` files, and `stats().entries === 1`.
- Gaps:
  - None.

### AC3 — Configurable `maxDecompressBytes` & brotli bomb fail-closed handling
- Status: PASS
- Proof:
  - `lib/br-cache.js:25` defines `DEFAULT_MAX_DECOMPRESS_BYTES = 32 * 1024 * 1024`.
  - `lib/br-cache.js:63-72` accepts `maxDecompressBytes` on `createBrCache`, validates `Number.isSafeInteger(maxDecompressBytes) && maxDecompressBytes > 0`, falls back to `DEFAULT_MAX_DECOMPRESS_BYTES` for invalid values, and exposes `maxDecompressBytes: resolvedMaxDecompressBytes` (`lib/br-cache.js:239`).
  - `lib/br-cache.js:211-220` calls `brotliDecompressSync(buf, { maxOutputLength: resolvedMaxDecompressBytes })` in `get(hash)`. When decompression throws (e.g. `ERR_BUFFER_TOO_LARGE`), `get()` increments `misses`, returns `null`, does not throw, does not increment `hits`, and does not call `utimesSync`.
  - Verified by `test/br-cache.test.js:301-346,362-378` (bomb rejection with `mtimeMs` preserved, exact-cap 4096-byte round-trip, invalid option fallbacks for `0`, `-1`, `1.5`, `NaN`, `Infinity`, `'bad'`, `null`, `undefined`) plus pre-existing 5 MB round-trip (`test/br-cache.test.js:50-58`).
- Gaps:
  - None.

### AC4 — `put()` enforces `maxDecompressBytes` (non-phantom contract)
- Status: PASS
- Proof:
  - `lib/br-cache.js:124-125` checks `if (byteLen < minSize || byteLen > resolvedMaxDecompressBytes) return null` immediately before hashing, shard-dir creation, compression, disk writes, or `trackedBytes` mutation.
  - Verified by `test/br-cache.test.js:348-360` testing both ASCII (`4097` bytes) and multi-byte UTF-8 (`'é'.repeat(2049)` = `4098` UTF-8 bytes) against `maxDecompressBytes: 4096`, confirming `put()` returns `null`, `stats().entries === 0`, and zero files/dirs created in `cacheDir`.
- Gaps:
  - None.

### AC5 — `lstatSync` symlink safety across `has()`, `get()`, `put()`, and `scan()`
- Status: PASS
- Proof:
  - `lib/br-cache.js:10-19` removes `existsSync` and `statSync` entirely and uses `lstatSync` exclusively via `isRealDir()` (`lib/br-cache.js:45-52`), `statRealFile()` (`lib/br-cache.js:54-61`), and direct `lstatSync` checks in `put()` (`lib/br-cache.js:131-168`) on `shardDir` and `finalPath` only (preserving macOS `/var -> /private/var` `tmpdir()` ancestors).
  - `has(hash)` (`lib/br-cache.js:223-227`) checks `isRealDir(shardDirFor(cacheDir, hash))` and `statRealFile(filePathFor(cacheDir, hash)) !== null`.
  - `get(hash)` (`lib/br-cache.js:203-207`) rejects non-real `shardDir` or non-regular/symlink `finalPath` before reading or calling `utimesSync`, incrementing `misses` and returning `null`.
  - `put(text)` (`lib/br-cache.js:131-168,199`) rejects symlink/non-directory `shardDir` and symlink/non-regular `finalPath` before compression or temp-file creation, confirms newly `mkdirSync`-created `shardDir` via `isRealDir`, preserves hit-on-put for regular files (`lib/br-cache.js:149-156`), and performs post-prune existence check with `statRealFile(finalPath)` (`lib/br-cache.js:199`).
  - `scan()` (`lib/br-cache.js:83-103`) checks each shard with `isRealDir(shardPath)` and each `.br` file with `statRealFile(p)`, preventing `stats()` and `prune()`/`pruneInternal()` from traversing, counting, or unlinking symlinks or their targets.
  - Verified by `test/br-cache.test.js:380-492` (`br-cache — symlink safety`) for both symlinked `.br` files and symlinked shard directories across `has()`, `get()`, `put()`, `stats()`, and `prune()`.
- Gaps:
  - None.

### AC6 — Preservation of existing invariants
- Status: PASS
- Proof:
  - Owner-only permissions (`0o700` on `cacheDir`/`shardDir`, `0o600` on `.br` files), incremental `trackedBytes` accounting, non-phantom oversized-entry eviction, `minSize` gate, cross-instance persistence, corrupt `.br` miss handling, and all existing returned properties (`put`, `get`, `has`, `stats`, `prune`, `minSize`, `cacheDir`, plus `maxDecompressBytes`) are preserved in `lib/br-cache.js:63-240`.
  - Verified by all 14 pre-existing tests in `test/br-cache.test.js:36-267` passing unchanged.
- Gaps:
  - None.

### AC7 — Deterministic new test coverage in `test/br-cache.test.js`
- Status: PASS
- Proof:
  - Added 7 deterministic tests across 3 new suites in `test/br-cache.test.js:269-492`:
    1. `br-cache — unique per-write temp filenames` (`test/br-cache.test.js:269-299`)
    2. `br-cache — maxDecompressBytes & brotli bomb rejection` (`test/br-cache.test.js:301-378`, 4 tests)
    3. `br-cache — symlink safety` (`test/br-cache.test.js:380-492`, 2 tests guarded with `{ skip: process.platform === 'win32' }`)
  - All 21 tests in `test/br-cache.test.js` pass (`0` failed, `0` skipped on macOS).
- Gaps:
  - None.

### AC8 — Full regression suite passes
- Status: PASS
- Proof:
  - `node --test test/br-cache.test.js`: exit `0` (21/21 pass, 13 suites).
  - `npm test` (`node --test test/*.test.js && node bench/retrieval-eval.js`): exit `0` (1032/1032 pass, 238 suites; retrieval-eval `PASS`).
  - `node smoke.js`: exit `0` (6/6 checks passed, `All checks passed!`).
- Gaps:
  - None.

## Commands run
- `node -v` -> `v22.17.0` (exit `0`)
- `node --check lib/br-cache.js test/br-cache.test.js` -> exit `0`
- `node --test test/br-cache.test.js` -> exit `0` (21/21 pass)
- `git status --short` / `git diff --name-only` / `git diff --stat` -> exit `0`
- `npm test` -> exit `0` (1032/1032 pass + `bench/retrieval-eval.js` PASS)
- `node smoke.js` -> exit `0` (6/6 checks passed)

## Raw artifacts
- `.agent/tasks/br-cache-hardening/raw/build.txt`
- `.agent/tasks/br-cache-hardening/raw/lint.txt`
- `.agent/tasks/br-cache-hardening/raw/test-unit.txt`
- `.agent/tasks/br-cache-hardening/raw/test-integration.txt`

## Known gaps
- None.
