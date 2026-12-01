# Task Spec: session-graph-lru-bounds

## Metadata
- Task ID: session-graph-lru-bounds
- Created: 2026-12-01T10:34:03+00:00
- Status: FROZEN
- Repo root: /Users/stas/Playground/tamp
- Working directory at init: /Users/stas/Playground/tamp

## Guidance sources
- `AGENTS.md`
- `LEARNED.md`
- `session-graph.js`
- `test/session-graph.test.js`

## Original task statement
Fix T-20 (RICE #1, score 9.5): Fix true LRU eviction in `createSessionStore` and add bounded LRU `maxRefs` cap to session buckets in `session-graph.js`.

1. In `createSessionStore({ ttlMs, maxSessions, maxRefs, brCache })`: on `getBucket(key)` hit, refresh `Map` insertion order (`store.delete(key); store.set(key, bucket)`) alongside updating `bucket.lastSeen = Date.now()`, so `maxSessions` eviction removes the truly least-recently-used session rather than the oldest-inserted active session. Also guard `maxSessions` (positive safe integer, else default `50`) and pass `maxRefs` through to `createSessionBucket`.
2. In `createSessionBucket({ brCache, maxRefs })` and `graphDeduplicateTargets(targets, bucket, { minBytes })`: add a bounded `maxRefs` cap (default `2000`, positive safe integer validation with fallback to `2000`) exposed on `bucket.maxRefs`; on ref hit in `graphDeduplicateTargets`, refresh `bucket.refs` LRU insertion order (`delete` + `set`) so hot files survive eviction; on new ref insert when `bucket.refs.size >= maxRefs`, evict the least-recently-used ref before inserting while keeping `bucket.nextId` monotonically increasing.
3. Preserve 100% of existing behavior, `conversationSeed`/`deriveSessionKey`, `brCache` offload/hit counters, and all pre-existing tests in `test/session-graph.test.js`; add deterministic unit tests covering true LRU session eviction (active old session survives, idle newer session evicted), bounded `bucket.refs` LRU eviction (hot ref survives, stale ref evicted, monotonically increasing id, `maxRefs` passthrough from `createSessionStore`), and invalid `maxSessions`/`maxRefs` fallback.

## Acceptance criteria

- **AC1 — True LRU session eviction in `createSessionStore`**:
  - `createSessionStore({ ttlMs = SESSION_TTL_MS, maxSessions = MAX_SESSIONS, maxRefs = MAX_REFS, brCache = null } = {})` validates `maxSessions` as a positive safe integer (`Number.isSafeInteger(v) && v > 0`), falling back to `MAX_SESSIONS = 50` when invalid.
  - On `getBucket(key)` cache hit, `store.delete(key)` followed by `store.set(key, bucket)` refreshes `Map` recency order AND `bucket.lastSeen = Date.now()` is updated.
  - On `getBucket(key)` cache miss when `store.size >= resolvedMaxSessions`, evicting `store.keys().next().value` drops the truly least-recently-used session (repeating if needed so `store.size < resolvedMaxSessions` prior to insertion), so an older active session survives while a newer idle session is evicted.
  - `createSessionStore` passes the resolved `maxRefs` through to `createSessionBucket({ brCache, maxRefs: resolvedMaxRefs })`.

- **AC2 — Bounded LRU `refs` cap in `createSessionBucket` and `graphDeduplicateTargets`**:
  - Module defines default `MAX_REFS = 2000`.
  - `createSessionBucket({ brCache = null, maxRefs = MAX_REFS } = {})` validates `maxRefs` as a positive safe integer (`Number.isSafeInteger(v) && v > 0`), falling back to `MAX_REFS = 2000` when invalid, and exposes the resolved integer on the returned bucket as `bucket.maxRefs`.
  - In `graphDeduplicateTargets(targets, bucket, { minBytes = MIN_BYTES } = {})`, on a ref cache hit (`bucket.refs.get(hash)`), `bucket.refs` recency order is refreshed via `bucket.refs.delete(hash)` followed by `bucket.refs.set(hash, existing)` so hot refs survive subsequent evictions.
  - On a ref cache miss (new ref insertion), the effective cap is resolved from `bucket.maxRefs` using the same positive safe integer check (falling back to `MAX_REFS = 2000` if `bucket.maxRefs` is absent or invalid, preserving compatibility with custom/mock plain bucket objects).
  - Before inserting the new ref, while `bucket.refs.size >= cap`, `bucket.refs.delete(bucket.refs.keys().next().value)` evicts the least-recently-used ref(s), then `bucket.refs.set(hash, entry)` inserts the new entry.
  - `bucket.nextId` remains strictly monotonically increasing across evictions and re-insertions (evicted IDs are never reused).

- **AC3 — Backward compatibility and unchanged public contracts**:
  - `conversationSeed`, `deriveSessionKey`, `prune()`, `_store`, `minBytes` (`512`), skip flags (`skip`, `dedup`, `diffed`, `compressed`), null-bucket no-op, `brCache` offload (`put`, `_recordOffload`), `brCache` hit tracking (`_recordHit`, `brStats()`), and exact `<tamp-file-ref id="..." sha="..." bytes="..."/>` marker format remain 100% preserved.
  - All pre-existing tests in `test/session-graph.test.js` remain unmodified and continue to pass.

- **AC4 — Deterministic unit tests in `test/session-graph.test.js`**:
  - True LRU session eviction test: with `{ maxSessions: 2 }`, create `'a'` and `'b'`, touch `'a'` via `getBucket('a')`, create `'c'` → `'b'` is evicted, while `'a'` and `'c'` remain in `store._store`.
  - Bounded `bucket.refs` LRU eviction test: with `{ maxRefs: 2 }`, insert distinct payloads 1 and 2, re-read payload 1 (asserting dedup hit with `id="1"` and refreshing its recency), insert distinct payload 3 → `bucket.refs.size === 2`, payload 2 is evicted, payload 1 survives and still dedups with `id="1"`, and re-reading payload 2 does not dedup on re-insert and receives monotonic `id="4"` (verified when repeated immediately after).
  - `maxRefs` passthrough test: `createSessionStore({ maxRefs })` propagates `maxRefs` to created buckets (`bucket.maxRefs`) and enforces the configured cap in `graphDeduplicateTargets`; default `createSessionStore()` yields `bucket.maxRefs === 2000`.
  - Invalid `maxSessions` and `maxRefs` fallback tests: `0`, `-1`, `1.5`, `NaN`, `'bad'`, and `null` fall back cleanly to `50` (for `maxSessions`) and `2000` (for `maxRefs`, via both `createSessionBucket` and `createSessionStore`).

- **AC5 — Strict scope and full verification gate**:
  - Production and test code edits are strictly scoped to `session-graph.js` and `test/session-graph.test.js`, using plain Node.js ESM JavaScript with zero new external dependencies and minimal diff (no unrelated reformatting or comment churn).
  - `node --test test/session-graph.test.js`, `npm test`, and `node smoke.js` all exit with status `0`.

## Constraints
- Plain Node.js ESM JavaScript only (no TypeScript, no build step).
- Zero new external dependencies.
- Edit only `session-graph.js` and `test/session-graph.test.js` for implementation/tests (keep task artifacts under `.agent/tasks/session-graph-lru-bounds/`).
- Minimal diff — do not reformat unrelated functions or modify pre-existing test cases in `test/session-graph.test.js`.
- Follow `AGENTS.md`: never push directly to `main`.

## Ambiguity resolutions
- **Positive integer validation rule**: Both `maxSessions` and `maxRefs` share the exact predicate `Number.isSafeInteger(val) && val > 0`. Any other value (`undefined`, `null`, `0`, negative numbers, floats like `1.5`, `NaN`, `Infinity`, strings like `'bad'`, booleans, objects) falls back to `MAX_SESSIONS` (`50`) or `MAX_REFS` (`2000`).
- **Custom/mock plain bucket objects passed to `graphDeduplicateTargets`**: If a caller passes a plain object `{ refs: new Map(), nextId: 0 }` without `maxRefs` (or with an invalid `maxRefs`), `graphDeduplicateTargets` resolves the cap using the same positive-safe-integer check with fallback to `MAX_REFS = 2000`, so existing callers and mocks keep working without throwing.
- **Eviction loop vs. single delete**: Using `while (store.size >= cap)` and `while (bucket.refs.size >= cap)` guarantees the size invariant even if `_store` or `bucket.refs` was externally populated above the cap, while behaving identically to `if` during normal operation.
- **Recency refresh on hit**: `Map` iteration order is insertion order in JavaScript; deleting and re-setting an existing key moves it to the most-recently-used tail in O(1), so `map.keys().next().value` is always the least-recently-used key.
- **`brCache` interaction on ref eviction**: Evicting an entry from `bucket.refs` removes only the in-memory `Map` reference; it does not mutate `brStats()` counters or delete disk cache files, and re-reading an evicted payload treats it as a new ref with a new monotonic `nextId`.

## Non-goals
- Changing `index.js`, `compress.js`, `config.js`, `bin/tamp.js`, or exposing new CLI flags / environment variables for `maxSessions` or `maxRefs`.
- Changing `conversationSeed`, `deriveSessionKey`, TTL pruning semantics, or `<tamp-file-ref .../>` marker syntax.
- Adding disk-level eviction or rehydration changes to `brCache`.
- Modifying any existing test assertions in `test/session-graph.test.js`.

## Verification plan
- **Build**: N/A (plain Node.js ESM, no build step).
- **Unit tests**: `node --test test/session-graph.test.js` (must pass 100%, including all existing and new LRU/bounds/validation tests).
- **Integration / full test suite**: `npm test` (must exit 0 with zero failures).
- **Smoke test**: `node smoke.js` (must exit 0).
- **Lint / scope check**: `git diff --stat` confirms only `session-graph.js` and `test/session-graph.test.js` were modified among tracked repo files, with minimal diff and no external dependencies added.
