# Task Spec: br-cache-hardening

## Metadata
- Task ID: br-cache-hardening
- Created: 2026-12-01T07:34:39+00:00
- Frozen: 2026-12-01T07:36:00+00:00
- Status: FROZEN
- Repo root: /Users/stas/Playground/tamp
- Working directory at init: /Users/stas/Playground/tamp

## Guidance sources
- `AGENTS.md`
- `CLAUDE.md`
- `LEARNED.md`
- `lib/br-cache.js`
- `test/br-cache.test.js`

## Original task statement
Fix T-14 (RICE #1, score 6.8): Harden lib/br-cache.js against temp-file collisions, brotli decompression bombs, and symlink redirection. 1) Replace deterministic ${finalPath}.tmp writes in lib/br-cache.js with per-write unique temp filenames (using process.pid + crypto.randomBytes) created with mode 0o600 and cleaned up on failure, eliminating concurrent writer clobbering. 2) Add a bounded maxOutputLength cap to brotliDecompressSync in get() (configurable via createBrCache({ maxDecompressBytes }), defaulting to 32 MiB) so corrupted or crafted brotli bombs fail closed as cache misses (returning null, incrementing misses, never throwing or OOMing). 3) Guard shard dirs and cache files with lstatSync so symlinks are never followed, counted, read, touched, or overwritten (has() -> false, get() -> null + miss, put() -> null without mutating symlink target, scan() skips symlinks). 4) Preserve all existing behavior, owner-only 0o700/0o600 permissions, incremental trackedBytes accounting, non-phantom oversized-entry contract, and all existing tests in test/br-cache.test.js; add deterministic tests covering unique temp writes, brotli bomb rejection under maxDecompressBytes, symlink rejection on get/has/put/scan, and normal round-trip under the cap.

## Acceptance criteria

- **AC1 — Strict scope & zero new dependencies:**
  Code edits are strictly limited to `lib/br-cache.js` and `test/br-cache.test.js` (plain Node.js ESM JavaScript, zero new external dependencies, minimal diff, no unrelated reformatting or edits to other source files). All existing tests in `test/br-cache.test.js` remain intact and pass without weakening assertions.

- **AC2 — Per-write unique temp filenames & cleanup:**
  In `lib/br-cache.js`, `put()` no longer writes to the deterministic `${finalPath}.tmp` path. Each write uses a per-write unique temp filename `${finalPath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp` (using `randomBytes` from `node:crypto`), writes with `{ mode: 0o600, flag: 'wx' }` (or `{ mode: 0o600 }` with unique path), and atomically renames `tmpPath` to `finalPath` via `renameSync`. If `writeFileSync` or `renameSync` throws, `put()` attempts best-effort `unlinkSync(tmpPath)`, leaves `trackedBytes` unchanged, and returns `null`. Temp files (`.tmp`) are never counted or pruned by `scan()`/`stats()`. A pre-existing stray `${finalPath}.tmp` file does not collide with, block, or get overwritten/deleted by `put()`.

- **AC3 — Configurable `maxDecompressBytes` & brotli bomb fail-closed handling:**
  `createBrCache` accepts `maxDecompressBytes` defaulting to `32 * 1024 * 1024` (32 MiB). Positive safe integers (`Number.isSafeInteger(maxDecompressBytes) && maxDecompressBytes > 0`) are honored; any invalid value (`undefined`, `null`, `0`, negative, float, `NaN`, `Infinity`, non-number) falls back to `32 * 1024 * 1024`. In `get(hash)`, `brotliDecompressSync` is called with `{ maxOutputLength: resolvedMaxDecompressBytes }`. When a cached `.br` payload expands past `resolvedMaxDecompressBytes` (e.g., a crafted/oversized brotli bomb), `get(hash)` fails closed as a cache miss: returns `null`, increments `misses` by 1, does not increment `hits`, does not throw, and does not call `utimesSync`. Normal payloads at or below `resolvedMaxDecompressBytes` (including exact-cap payloads and the existing 5 MB round-trip test under the 32 MiB default) decompress byte-for-byte cleanly.

- **AC4 — `put()` enforces `maxDecompressBytes` (non-phantom contract):**
  In `put(text)`, if `Buffer.byteLength(text, 'utf8') > resolvedMaxDecompressBytes` (just like `< minSize`), `put()` returns `null` immediately without compressing, creating shard dirs or `.tmp`/`.br` files, or modifying `trackedBytes`. This preserves the non-phantom contract so `put()` never claims persistence for a payload `get()` would be unable to decompress.

- **AC5 — `lstatSync` symlink safety across `has()`, `get()`, `put()`, and `scan()`:**
  All filesystem existence/type checks on `shardDir` and `finalPath` use `lstatSync` (never following symlinks on the final path component):
  - `has(hash)`: returns `false` if `shardDir` is missing, a symlink, or not a real directory, OR if `finalPath` is missing, a symlink, or not a regular file.
  - `get(hash)`: rejects symlinked or non-directory `shardDir` and symlinked or non-regular `finalPath` as a cache miss (`misses += 1`, returns `null`, does not read the file, does not call `utimesSync` on the symlink or its target).
  - `put(text)`:
    - If `shardDir` exists and `lstatSync(shardDir)` shows it is a symlink or not a directory, returns `null` immediately without creating/leaving `.tmp` files or touching the symlink target. If `shardDir` is newly created via `mkdirSync(..., { recursive: true, mode: 0o700 })`, confirms via `lstatSync` that it is a real directory before writing.
    - If `finalPath` exists and `lstatSync(finalPath)` shows it is a symlink or not a regular file, returns `null` immediately without overwriting, touching (`utimesSync`), or mutating the symlink or its target, and without creating/leaving `.tmp` files behind.
    - If `finalPath` exists and is a regular non-symlink file, preserves the existing hit-on-put behavior (refreshes timestamps and returns `{ hash, storedBytes, brotliBytes }`).
    - Post-prune existence check in `put()` verifies `finalPath` is a regular non-symlink file via `lstatSync` (not `existsSync`).
  - `scan()`: checks each shard entry via `lstatSync` (`isDirectory()`, never descending into symlinked shard directories) and checks each `.br` entry via `lstatSync` (`isFile()`, skipping symlinks and non-regular files). Neither `stats()` nor `prune()`/`pruneInternal()` ever traverses, counts, or unlinks symlinked shard dirs, symlinked `.br` files, or files inside symlinked shard dirs.

- **AC6 — Preservation of existing invariants:**
  All pre-existing `lib/br-cache.js` behaviors remain intact: owner-only permissions (`0o700` on `cacheDir`/`shardDir`, `0o600` on `.br` files), incremental `trackedBytes` accounting (no full scan on `put()` while under `maxBytes`), non-phantom eviction when a single entry exceeds `maxBytes`, `minSize` gate, cross-instance persistence, corrupt `.br` miss handling, and all existing exported properties (`put`, `get`, `has`, `stats`, `prune`, `minSize`, `cacheDir`).

- **AC7 — Deterministic new test coverage in `test/br-cache.test.js`:**
  Add deterministic unit tests in `test/br-cache.test.js` covering:
  1. Unique temp writes: pre-existing stray `${finalPath}.tmp` file is untouched (neither clobbered nor deleted) while `put()` succeeds and stores the real `.br` file; no new `.tmp` files are left behind and `stats().entries` excludes `.tmp` files.
  2. Brotli bomb rejection & `maxDecompressBytes` option: a small compressed `.br` file expanding beyond a tight `maxDecompressBytes` cap fails closed on `get()` (returns `null`, increments `misses`, does not increment `hits`, does not throw, does not update the `.br` file's timestamps); normal payload at/below `maxDecompressBytes` round-trips byte-for-byte; invalid `maxDecompressBytes` values (`0`, `-1`, `NaN`, `'bad'`) safely fall back to the 32 MiB default.
  3. `put()` rejection above `maxDecompressBytes`: payload whose UTF-8 byte length exceeds `maxDecompressBytes` causes `put()` to return `null` with zero entries/files written.
  4. Symlink safety (guarded with `{ skip: process.platform === 'win32' }` matching the existing permissions test):
     - Symlinked `.br` file pointing to an external valid compressed `.br` target: `has()` returns `false`, `get()` returns `null` + increments `misses` without touching target timestamps, `put()` returns `null` without mutating target or leaving `.tmp` files, `stats()` excludes it, and `prune()` leaves both symlink and target intact.
     - Symlinked shard directory pointing to an external directory containing a `.br` file: `has()` returns `false`, `get()` returns `null` + increments `misses` without touching target, `put()` returns `null` without writing into the target directory, and `stats()` does not traverse or count files inside it.

- **AC8 — Full regression suite passes:**
  `node --test test/br-cache.test.js`, `npm test`, and `node smoke.js` all exit `0` with zero failures.

## Constraints
- Plain Node.js ESM JavaScript only (no TypeScript, no build step).
- Zero new external dependencies — use only Node built-ins (`node:crypto`, `node:zlib`, `node:fs`, `node:path`, `node:os`).
- Do not modify files outside `lib/br-cache.js` and `test/br-cache.test.js` (aside from workflow artifacts under `.agent/tasks/br-cache-hardening/`).
- Keep diffs minimal — no unrelated reformatting or comment churn.
- `lstatSync` checks apply to `shardDir` and `finalPath` (NOT ancestor components above `cacheDir`), so macOS `tmpdir()` (`/var/folders/...` where `/var -> /private/var`) continues working cleanly.
- Never push to `main` (per `AGENTS.md`).

## Non-goals
- Changing CLI flags, environment variables (`config.js`), or proxy wiring (`index.js`) to expose `maxDecompressBytes` externally (keep `createBrCache({ maxDecompressBytes })` programmatic and backward compatible with `createBrCache()`).
- Rewriting `lib/br-cache.js` to asynchronous `fs/promises` APIs or introducing cross-process file locks (`flock`).
- Eliminating kernel-level TOCTOU windows between `lstatSync` and `readFileSync`/`renameSync` with native C addons (`O_NOFOLLOW` via C++ bindings); Node.js built-in `fs` primitives (`lstatSync`, `flag: 'wx'` on unique temp files) are the scoped mechanism.
- Auditing or changing `cacheDir` itself when its ancestor path contains OS symlinks (e.g. `/var` on macOS).

## Ambiguity resolutions & assumptions
1. **Invalid `maxDecompressBytes` handling:** Rather than throwing at `createBrCache()` construction time, invalid values (`<= 0`, non-integer, `NaN`, `Infinity`, non-number) silently fall back to `DEFAULT_MAX_DECOMPRESS_BYTES` (`32 * 1024 * 1024`).
2. **`put()` vs `maxDecompressBytes`:** Checked before compression (`byteLen > resolvedMaxDecompressBytes -> return null`) to uphold the existing non-phantom persistence contract in `lib/br-cache.js` (also documented in `test/br-cache.test.js`).
3. **Symlink at `finalPath` during `put()`:** Because POSIX `renameSync(tmp, symlink)` would overwrite the symlink itself rather than refuse, `put()` explicitly checks `lstatSync(finalPath)` before creating any temp file and returns `null` whenever an existing entry at `finalPath` is a symlink or non-regular file.
4. **Temp file write flags:** Using `{ mode: 0o600, flag: 'wx' }` with `${finalPath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp` ensures owner-only permissions and exclusive creation without following symlinks, and works across macOS, Linux, and Windows.
5. **Returned object shape:** `createBrCache` keeps all existing returned properties (`{ put, get, has, stats, prune, minSize, cacheDir }`) and may additionally expose `maxDecompressBytes: resolvedMaxDecompressBytes` for observability/testing.
6. **Platform portability for symlink tests:** Symlink creation on Windows can require elevated privileges; symlink tests use `{ skip: process.platform === 'win32' }` matching the existing permissions test in `test/br-cache.test.js`.

## Verification plan
- **Build:** N/A (plain Node.js ESM, no build step).
- **Unit tests:** `node --test test/br-cache.test.js`
- **Integration / full test suite:** `npm test` (`node --test test/*.test.js && node bench/retrieval-eval.js`)
- **Smoke check:** `node smoke.js`
- **Lint / diff hygiene:** `git status --short` and `git diff --stat` to confirm changes are strictly confined to `lib/br-cache.js`, `test/br-cache.test.js`, and `.agent/tasks/br-cache-hardening/`.
- **Manual checks:** Verify in `lib/br-cache.js` that no `existsSync` or `statSync` remains on `shardDir`/`finalPath` paths, `brotliDecompressSync` passes `{ maxOutputLength }`, and `tmpPath` uses `process.pid` + `randomBytes`.
