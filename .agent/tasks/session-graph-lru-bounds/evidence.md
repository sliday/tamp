# Evidence Bundle: session-graph-lru-bounds

## Summary
- Overall status: PASS
- Last updated: 2026-12-01T11:34:00+00:00
- Branch: `fix/session-graph-lru-bounds`
- Changed files: `session-graph.js`, `test/session-graph.test.js`

## Acceptance criteria evidence

### AC1 — True LRU session eviction in `createSessionStore`
- Status: PASS
- Proof:
  - `session-graph.js` (`normalizePositiveInt` lines 8–10, `createSessionStore` lines 12–44) validates `maxSessions` and `maxRefs` via `Number.isSafeInteger(value) && value > 0` with fallbacks `MAX_SESSIONS = 50` and `MAX_REFS = 2000`.
  - On `getBucket(key)` hit (lines 28–33), updates `bucket.lastSeen = Date.now()` and refreshes `Map` insertion order via `store.delete(key); store.set(key, bucket)`.
  - On miss (lines 34–38), evicts least-recently-used entries via `while (store.size >= resolvedMaxSessions)` and passes `maxRefs: resolvedMaxRefs` to `createSessionBucket`.
  - Verified by `createSessionStore` tests in `test/session-graph.test.js` (`raw/test-unit.txt`).
- Gaps:
  - None.

### AC2 — Bounded LRU `refs` cap in `createSessionBucket` and `graphDeduplicateTargets`
- Status: PASS
- Proof:
  - `session-graph.js` defines `MAX_REFS = 2000` (line 5), validates `maxRefs` in `createSessionBucket` (line 50), and exposes `maxRefs: resolvedMaxRefs` on the returned bucket (line 60).
  - In `graphDeduplicateTargets` (lines 127–133), cache hits refresh `bucket.refs` recency order via `bucket.refs.delete(hash); bucket.refs.set(hash, existing)`.
  - On cache miss (lines 146–151), resolves `cap = normalizePositiveInt(bucket.maxRefs, MAX_REFS)` (supporting plain/mock buckets without `maxRefs`), evicts via `while (bucket.refs.size >= cap)` before `bucket.refs.set(hash, entry)`, and keeps `bucket.nextId` monotonically increasing (line 135).
  - Verified by `graphDeduplicateTargets` LRU & plain-bucket tests in `test/session-graph.test.js` (`raw/test-unit.txt`).
- Gaps:
  - None.

### AC3 — Backward compatibility and unchanged public contracts
- Status: PASS
- Proof:
  - `conversationSeed`, `deriveSessionKey`, `prune()`, `_store`, `minBytes`, skip flags, null-bucket no-op, `brCache` offload/hit counters, and `<tamp-file-ref id="..." sha="..." bytes="..."/>` format are untouched in `session-graph.js`.
  - All 23 pre-existing tests in `test/session-graph.test.js` remain unmodified and pass (`raw/test-unit.txt`).
- Gaps:
  - None.

### AC4 — Deterministic unit tests in `test/session-graph.test.js`
- Status: PASS
- Proof:
  - Added 5 deterministic unit tests in `test/session-graph.test.js` covering true LRU session eviction, `maxRefs` passthrough & default 2000, invalid `maxSessions`/`maxRefs` fallbacks (`0`, `-1`, `1.5`, `NaN`, `'bad'`, `null`), bounded `bucket.refs` LRU eviction with monotonic IDs, and plain-bucket fallback without `maxRefs` (`28/28` pass in `raw/test-unit.txt`).
- Gaps:
  - None.

### AC5 — Strict scope and full verification gate
- Status: PASS
- Proof:
  - Only `session-graph.js` and `test/session-graph.test.js` modified among production/test files (`raw/lint.txt`), plain Node.js ESM, zero new dependencies.
  - `node --check session-graph.js test/session-graph.test.js` exit 0 (`raw/build.txt`).
  - `node --test test/session-graph.test.js` exit 0 (`28/28` pass, `raw/test-unit.txt`).
  - `npm test` exit 0 (`1077/1077` pass + `bench/retrieval-eval.js` PASS, `raw/test-unit.txt`).
  - `node smoke.js` exit 0 (`All checks passed!`, `raw/test-integration.txt`).
- Gaps:
  - None.

## Commands run
- `node --version` -> `v22.17.0`
- `node --check session-graph.js test/session-graph.test.js` -> exit 0
- `node --test test/session-graph.test.js` -> exit 0 (28/28 pass)
- `npm test` -> exit 0 (1077/1077 pass + `bench/retrieval-eval.js` PASS)
- `node smoke.js` -> exit 0 (`All checks passed!`)
- `git diff --name-only` & `git diff --stat -- session-graph.js test/session-graph.test.js` -> exit 0

## Raw artifacts
- `.agent/tasks/session-graph-lru-bounds/raw/build.txt`
- `.agent/tasks/session-graph-lru-bounds/raw/lint.txt`
- `.agent/tasks/session-graph-lru-bounds/raw/test-unit.txt`
- `.agent/tasks/session-graph-lru-bounds/raw/test-integration.txt`

## Known gaps
- None.
