import { createHash } from 'node:crypto'

const SESSION_TTL_MS = 2 * 60 * 60 * 1000
const MAX_SESSIONS = 50
const MAX_REFS = 2000
const MIN_BYTES = 512

function normalizePositiveInt(value, fallback) {
  return Number.isSafeInteger(value) && value > 0 ? value : fallback
}

export function createSessionStore({ ttlMs = SESSION_TTL_MS, maxSessions = MAX_SESSIONS, maxRefs = MAX_REFS, brCache = null } = {}) {
  const resolvedMaxSessions = normalizePositiveInt(maxSessions, MAX_SESSIONS)
  const resolvedMaxRefs = normalizePositiveInt(maxRefs, MAX_REFS)
  const store = new Map()

  function prune() {
    const cutoff = Date.now() - ttlMs
    for (const [k, bucket] of store) {
      if (bucket.lastSeen < cutoff) store.delete(k)
    }
  }

  function getBucket(key) {
    if (!key) return null
    prune()
    let bucket = store.get(key)
    if (bucket) {
      bucket.lastSeen = Date.now()
      store.delete(key)
      store.set(key, bucket)
      return bucket
    }
    while (store.size >= resolvedMaxSessions) {
      const oldest = store.keys().next().value
      store.delete(oldest)
    }
    bucket = createSessionBucket({ brCache, maxRefs: resolvedMaxRefs })
    store.set(key, bucket)
    return bucket
  }

  return { getBucket, prune, _store: store }
}

// A bucket tracks per-session graph state. Optionally pipes large target
// bodies through a Brotli disk cache so the in-memory structure stays lean
// and content persists across proxy restarts for Phase 5 rehydration.
export function createSessionBucket({ brCache = null, maxRefs = MAX_REFS } = {}) {
  const resolvedMaxRefs = normalizePositiveInt(maxRefs, MAX_REFS)
  const refs = new Map()
  let brotliBytes = 0
  let offloaded = 0
  let hits = 0

  return {
    refs,
    nextId: 0,
    lastSeen: Date.now(),
    maxRefs: resolvedMaxRefs,
    brCache,
    // Counters incremented by graphDeduplicateTargets when brCache is attached.
    brStats() { return { brotliBytes, offloaded, hits } },
    _recordOffload(bytes) { brotliBytes += bytes; offloaded += 1 },
    _recordHit() { hits += 1 },
  }
}

const stripCacheControl = (k, v) => (k === 'cache_control' ? undefined : v)

// A conversation-stable fingerprint: the system prompt plus the first turn
// (and the first user turn when turns[0] is a shared system/developer message).
// Claude Code (and peers) resend an immutable opening every turn, so this is
// constant within a conversation but differs across conversations — even when
// they share one API token. Empty when no body is available (callers that omit
// it get the legacy token-only key).
export function conversationSeed(body) {
  if (!body || typeof body !== 'object') return ''
  const turns = body.messages || body.contents || body.input
  const list = Array.isArray(turns) ? turns : null
  const first = list && list.length ? list[0] : null
  const firstUser = list ? (list.find(t => t?.role === 'user') ?? null) : null
  if (first == null && body.system === undefined) return ''
  try {
    // Hash system, first turn, and first user turn INDEPENDENTLY. A single
    // slice over the combined JSON let a long system prompt (Claude Code ships
    // a multi-KB one) crowd the conversation-specific first turn past the
    // cutoff, collapsing distinct conversations onto one key — the exact
    // cross-conversation leak this seed exists to prevent. Stripping
    // cache_control keeps moving prompt-cache breakpoints from splitting one
    // conversation across keys.
    const sys = createHash('sha256').update(JSON.stringify(body.system ?? null, stripCacheControl)).digest('hex')
    const frst = createHash('sha256').update(JSON.stringify(first ?? null, stripCacheControl)).digest('hex')
    if (firstUser && firstUser !== first) {
      const usr = createHash('sha256').update(JSON.stringify(firstUser, stripCacheControl)).digest('hex')
      return `${sys}:${frst}:${usr}`
    }
    return `${sys}:${frst}`
  } catch {
    return ''
  }
}

// Session key scopes the read-diff / graph caches. It MUST be conversation-
// specific: keying on the token alone let content from one conversation be
// referenced (read-diff, graph) in another that shares the token, emitting a
// diff/marker against a base the second conversation's model never saw. A
// too-unique seed merely disables cross-request dedup (full content is
// forwarded) — the safe failure direction.
export function deriveSessionKey(headers, body) {
  if (!headers) return null
  const auth = headers.authorization || headers['x-api-key'] || ''
  if (!auth) return null
  const seed = conversationSeed(body)
  return createHash('sha256').update(`${auth} ${seed}`).digest('hex').slice(0, 16)
}

export function graphDeduplicateTargets(targets, bucket, { minBytes = MIN_BYTES } = {}) {
  if (!bucket) return
  const brCache = bucket.brCache
  for (const target of targets) {
    if (target.skip || target.dedup || target.diffed || target.compressed) continue
    if (typeof target.text !== 'string' || target.text.length < minBytes) continue

    const hash = createHash('sha256').update(target.text).digest('hex').slice(0, 12)
    const existing = bucket.refs.get(hash)
    if (existing) {
      bucket.refs.delete(hash)
      bucket.refs.set(hash, existing)
      target.compressed = `<tamp-file-ref id="${existing.id}" sha="${hash}" bytes="${target.text.length}"/>`
      target.graphed = true
      if (brCache && existing.brHash) bucket._recordHit()
      continue
    }
    bucket.nextId += 1
    const entry = { id: bucket.nextId, bytes: target.text.length }
    // Opportunistic offload to the disk store — Phase 3 collects the hash
    // for forward-compat with Phase 5 rehydration; no markers change yet.
    if (brCache && typeof brCache.put === 'function' && target.text.length >= brCache.minSize) {
      const stored = brCache.put(target.text)
      if (stored) {
        entry.brHash = stored.hash
        bucket._recordOffload(stored.brotliBytes)
      }
    }
    const cap = normalizePositiveInt(bucket.maxRefs, MAX_REFS)
    while (bucket.refs.size >= cap) {
      const oldestHash = bucket.refs.keys().next().value
      bucket.refs.delete(oldestHash)
    }
    bucket.refs.set(hash, entry)
  }
}
