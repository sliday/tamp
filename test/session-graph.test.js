import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  conversationSeed,
  createSessionBucket,
  createSessionStore,
  deriveSessionKey,
  graphDeduplicateTargets,
} from '../session-graph.js'

const big = (marker, size = 1024) => marker.repeat(Math.ceil(size / marker.length)).slice(0, size)

describe('deriveSessionKey', () => {
  it('returns stable 16-char hex for same authorization header', () => {
    const a = deriveSessionKey({ authorization: 'Bearer sk-abc' })
    const b = deriveSessionKey({ authorization: 'Bearer sk-abc' })
    assert.equal(a, b)
    assert.match(a, /^[a-f0-9]{16}$/)
  })

  it('returns distinct keys for distinct auth headers', () => {
    const a = deriveSessionKey({ authorization: 'Bearer sk-one' })
    const b = deriveSessionKey({ authorization: 'Bearer sk-two' })
    assert.notEqual(a, b)
  })

  it('falls back to x-api-key when authorization is missing', () => {
    const key = deriveSessionKey({ 'x-api-key': 'claude-key-xyz' })
    assert.match(key, /^[a-f0-9]{16}$/)
  })

  it('returns null when no auth header present', () => {
    assert.equal(deriveSessionKey({}), null)
    assert.equal(deriveSessionKey(null), null)
  })

  describe('conversation scoping (prevents cross-conversation cache leakage)', () => {
    const headers = { authorization: 'Bearer sk-SAME-TOKEN' }
    const convA = { messages: [{ role: 'user', content: 'build a todo app' }] }
    const convB = { messages: [{ role: 'user', content: 'debug my auth flow' }] }

    it('same token but different conversation => different keys', () => {
      assert.notEqual(deriveSessionKey(headers, convA), deriveSessionKey(headers, convB))
    })

    it('distinguishes conversations even behind a long shared system prompt', () => {
      // Claude Code ships a multi-thousand-char system prompt that is identical
      // across a user's conversations. The conversation-specific first turn must
      // still scope the key, or read-diff/graph would reference one conversation's
      // content in another (the leak this seed exists to prevent).
      const longSystem = 'You are Claude Code. '.repeat(300) // ~6 KB
      const a = { system: longSystem, messages: [{ role: 'user', content: 'refactor the auth module' }] }
      const b = { system: longSystem, messages: [{ role: 'user', content: 'debug the payment crash' }] }
      assert.notEqual(deriveSessionKey(headers, a), deriveSessionKey(headers, b))
    })

    it('same conversation stays stable across turns (first turn is immutable)', () => {
      const turn1 = { messages: [{ role: 'user', content: 'build a todo app' }] }
      const turn3 = {
        messages: [
          { role: 'user', content: 'build a todo app' },
          { role: 'assistant', content: 'ok' },
          { role: 'user', content: 'now add tests' },
        ],
      }
      assert.equal(deriveSessionKey(headers, turn1), deriveSessionKey(headers, turn3))
    })

    it('distinguishes conversations that differ only in system prompt', () => {
      const a = { system: 'You are agent A', messages: [{ role: 'user', content: 'hi' }] }
      const b = { system: 'You are agent B', messages: [{ role: 'user', content: 'hi' }] }
      assert.notEqual(deriveSessionKey(headers, a), deriveSessionKey(headers, b))
    })

    it('no body => stable token-only key (backward compatible)', () => {
      const k1 = deriveSessionKey(headers)
      const k2 = deriveSessionKey(headers)
      assert.equal(k1, k2)
      assert.match(k1, /^[a-f0-9]{16}$/)
    })

    it('is invariant to moving cache_control breakpoints on system and first turn', () => {
      const turn1 = {
        system: [{ type: 'text', text: 'You are Claude.', cache_control: { type: 'ephemeral' } }],
        messages: [
          {
            role: 'user',
            content: [{ type: 'text', text: 'build a todo app', cache_control: { type: 'ephemeral' } }],
          },
        ],
      }
      const turn2 = {
        system: [{ type: 'text', text: 'You are Claude.' }],
        messages: [
          {
            role: 'user',
            content: [{ type: 'text', text: 'build a todo app' }],
          },
          { role: 'assistant', content: 'working on it' },
          {
            role: 'user',
            content: [{ type: 'text', text: 'add tests', cache_control: { type: 'ephemeral' } }],
          },
        ],
      }
      assert.equal(conversationSeed(turn1), conversationSeed(turn2))
      assert.equal(deriveSessionKey(headers, turn1), deriveSessionKey(headers, turn2))
    })

    it('isolates OpenAI Chat / Kimi conversations sharing messages[0] system prompt', () => {
      const sharedSys = { role: 'system', content: 'You are a helpful coding assistant.' }
      const conv1Turn1 = {
        messages: [sharedSys, { role: 'user', content: 'fix the parser bug' }],
      }
      const conv1Turn2 = {
        messages: [
          sharedSys,
          { role: 'user', content: 'fix the parser bug' },
          { role: 'assistant', content: 'looking' },
          { role: 'user', content: 'also check edge cases' },
        ],
      }
      const conv2Turn1 = {
        messages: [sharedSys, { role: 'user', content: 'write deployment docs' }],
      }
      assert.notEqual(conversationSeed(conv1Turn1), conversationSeed(conv2Turn1))
      assert.notEqual(deriveSessionKey(headers, conv1Turn1), deriveSessionKey(headers, conv2Turn1))
      assert.equal(conversationSeed(conv1Turn1), conversationSeed(conv1Turn2))
      assert.equal(deriveSessionKey(headers, conv1Turn1), deriveSessionKey(headers, conv1Turn2))
    })

    it('conversationSeed returns empty string for null or empty body', () => {
      assert.equal(conversationSeed(null), '')
      assert.equal(conversationSeed(undefined), '')
      assert.equal(conversationSeed({}), '')
      assert.equal(conversationSeed({ messages: [] }), '')
    })
  })
})

describe('createSessionStore', () => {
  it('returns same bucket for same key within TTL', () => {
    const store = createSessionStore()
    const a = store.getBucket('k1')
    const b = store.getBucket('k1')
    assert.equal(a, b)
  })

  it('returns distinct buckets for distinct keys', () => {
    const store = createSessionStore()
    const a = store.getBucket('k1')
    const b = store.getBucket('k2')
    assert.notEqual(a, b)
  })

  it('returns null for null/empty key', () => {
    const store = createSessionStore()
    assert.equal(store.getBucket(null), null)
    assert.equal(store.getBucket(''), null)
  })

  it('prune drops buckets older than TTL', async () => {
    const store = createSessionStore({ ttlMs: 10 })
    store.getBucket('k1')
    await new Promise(r => setTimeout(r, 20))
    store.prune()
    assert.equal(store._store.has('k1'), false)
  })

  it('evicts oldest when maxSessions exceeded', () => {
    const store = createSessionStore({ maxSessions: 2 })
    store.getBucket('a')
    store.getBucket('b')
    store.getBucket('c') // triggers eviction of 'a'
    assert.equal(store._store.has('a'), false)
    assert.equal(store._store.has('b'), true)
    assert.equal(store._store.has('c'), true)
  })

  it('evicts truly least-recently-used session when older session is refreshed', () => {
    const store = createSessionStore({ maxSessions: 2 })
    store.getBucket('a')
    store.getBucket('b')
    store.getBucket('a') // refresh 'a' recency; 'b' is now LRU
    store.getBucket('c') // triggers eviction of 'b'
    assert.equal(store._store.size, 2)
    assert.equal(store._store.has('b'), false)
    assert.equal(store._store.has('a'), true)
    assert.equal(store._store.has('c'), true)
  })

  it('passes maxRefs through to created buckets and defaults to 2000', () => {
    const defaultStore = createSessionStore()
    assert.equal(defaultStore.getBucket('default').maxRefs, 2000)

    const boundedStore = createSessionStore({ maxRefs: 2 })
    const bucket = boundedStore.getBucket('bounded')
    assert.equal(bucket.maxRefs, 2)

    graphDeduplicateTargets([{ text: big('p1', 1024), index: 0 }], bucket)
    graphDeduplicateTargets([{ text: big('p2', 1024), index: 0 }], bucket)
    graphDeduplicateTargets([{ text: big('p3', 1024), index: 0 }], bucket)
    assert.equal(bucket.refs.size, 2)
  })

  it('falls back to default maxSessions (50) and maxRefs (2000) for invalid values', () => {
    const invalidValues = [0, -1, 1.5, NaN, 'bad', null]
    for (const bad of invalidValues) {
      const store = createSessionStore({ maxSessions: bad, maxRefs: bad })
      for (let i = 0; i < 50; i++) {
        store.getBucket(`s-${i}`)
      }
      assert.equal(store._store.size, 50)
      assert.equal(store._store.has('s-0'), true)
      assert.equal(store.getBucket('s-0').maxRefs, 2000)

      // 's-0' was just touched above, so 's-1' is now LRU when inserting the 51st session
      store.getBucket('s-50')
      assert.equal(store._store.size, 50)
      assert.equal(store._store.has('s-1'), false)
      assert.equal(store._store.has('s-0'), true)
      assert.equal(store._store.has('s-50'), true)

      const directBucket = createSessionBucket({ maxRefs: bad })
      assert.equal(directBucket.maxRefs, 2000)
    }
  })
})

describe('graphDeduplicateTargets', () => {
  it('leaves first occurrence alone, replaces second with ref marker', () => {
    const store = createSessionStore()
    const bucket = store.getBucket('session-1')
    const content = big('a', 1024)

    const req1 = [{ text: content, index: 0 }]
    graphDeduplicateTargets(req1, bucket)
    assert.equal(req1[0].compressed, undefined)
    assert.equal(req1[0].graphed, undefined)

    const req2 = [{ text: content, index: 0 }]
    graphDeduplicateTargets(req2, bucket)
    assert.equal(req2[0].graphed, true)
    assert.match(req2[0].compressed, /^<tamp-file-ref id="1" sha="[a-f0-9]{12}" bytes="1024"\/>$/)
  })

  it('skips targets smaller than minBytes threshold', () => {
    const store = createSessionStore()
    const bucket = store.getBucket('s')
    const small = 'tiny output'

    graphDeduplicateTargets([{ text: small, index: 0 }], bucket)
    const r = [{ text: small, index: 0 }]
    graphDeduplicateTargets(r, bucket)
    assert.equal(r[0].graphed, undefined)
    assert.equal(r[0].compressed, undefined)
  })

  it('skips already-compressed, dedup, diffed, or skip targets', () => {
    const store = createSessionStore()
    const bucket = store.getBucket('s')
    const content = big('b', 1024)
    bucket.refs.set('precomputed', { id: 99, bytes: 1024 })

    const targets = [
      { text: content, index: 0, skip: 'error' },
      { text: content, index: 1, dedup: true, compressed: 'already' },
      { text: content, index: 2, diffed: true, compressed: 'already' },
      { text: content, index: 3, compressed: 'already' },
    ]
    graphDeduplicateTargets(targets, bucket)
    assert.equal(targets[0].graphed, undefined)
    assert.equal(targets[1].graphed, undefined)
    assert.equal(targets[2].graphed, undefined)
    assert.equal(targets[3].graphed, undefined)
  })

  it('isolates refs between distinct session buckets', () => {
    const store = createSessionStore()
    const b1 = store.getBucket('user-1')
    const b2 = store.getBucket('user-2')
    const content = big('c', 1024)

    graphDeduplicateTargets([{ text: content, index: 0 }], b1)
    const crossSession = [{ text: content, index: 0 }]
    graphDeduplicateTargets(crossSession, b2)
    assert.equal(crossSession[0].graphed, undefined, 'user-2 must not see user-1 content')
  })

  it('no-ops when bucket is null', () => {
    const targets = [{ text: big('d', 1024), index: 0 }]
    graphDeduplicateTargets(targets, null)
    assert.equal(targets[0].graphed, undefined)
    assert.equal(targets[0].compressed, undefined)
  })

  it('assigns sequential ref ids across distinct payloads', () => {
    const store = createSessionStore()
    const bucket = store.getBucket('s')
    const first = big('x', 1024)
    const second = big('y', 1024)

    graphDeduplicateTargets([{ text: first, index: 0 }], bucket)
    graphDeduplicateTargets([{ text: second, index: 0 }], bucket)

    const repeatFirst = [{ text: first, index: 0 }]
    graphDeduplicateTargets(repeatFirst, bucket)
    const repeatSecond = [{ text: second, index: 0 }]
    graphDeduplicateTargets(repeatSecond, bucket)

    assert.match(repeatFirst[0].compressed, /id="1"/)
    assert.match(repeatSecond[0].compressed, /id="2"/)
  })

  it('evicts least-recently-used ref when maxRefs is exceeded and preserves monotonic ids', () => {
    const bucket = createSessionBucket({ maxRefs: 2 })
    const p1 = big('1', 1024)
    const p2 = big('2', 1024)
    const p3 = big('3', 1024)

    graphDeduplicateTargets([{ text: p1, index: 0 }], bucket)
    graphDeduplicateTargets([{ text: p2, index: 0 }], bucket)

    // Re-read p1: dedup hit with id="1", refreshes p1 recency over p2
    const hit1 = [{ text: p1, index: 0 }]
    graphDeduplicateTargets(hit1, bucket)
    assert.equal(hit1[0].graphed, true)
    assert.match(hit1[0].compressed, /id="1"/)

    // Insert p3: evicts p2, keeping p1 and p3
    const ins3 = [{ text: p3, index: 0 }]
    graphDeduplicateTargets(ins3, bucket)
    assert.equal(ins3[0].graphed, undefined)
    assert.equal(bucket.refs.size, 2)

    // p1 survives and still dedups with id="1"
    const hit1Again = [{ text: p1, index: 0 }]
    graphDeduplicateTargets(hit1Again, bucket)
    assert.equal(hit1Again[0].graphed, true)
    assert.match(hit1Again[0].compressed, /id="1"/)

    // Re-reading evicted p2 does not dedup on re-insert and gets monotonic id="4"
    const reinsert2 = [{ text: p2, index: 0 }]
    graphDeduplicateTargets(reinsert2, bucket)
    assert.equal(reinsert2[0].graphed, undefined)
    assert.equal(reinsert2[0].compressed, undefined)
    assert.equal(bucket.refs.size, 2)

    const hit2New = [{ text: p2, index: 0 }]
    graphDeduplicateTargets(hit2New, bucket)
    assert.equal(hit2New[0].graphed, true)
    assert.match(hit2New[0].compressed, /id="4"/)
  })

  it('falls back to default maxRefs on plain bucket objects without maxRefs', () => {
    const plainBucket = { refs: new Map(), nextId: 0 }
    const content = big('plain', 1024)

    graphDeduplicateTargets([{ text: content, index: 0 }], plainBucket)
    const repeat = [{ text: content, index: 0 }]
    graphDeduplicateTargets(repeat, plainBucket)
    assert.equal(repeat[0].graphed, true)
    assert.match(repeat[0].compressed, /id="1"/)
  })
})
