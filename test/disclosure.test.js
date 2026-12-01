import { describe, it, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { summarize, findReferenceQuotes, rehydrateReferences, REF_MARKER } from '../lib/disclosure.js'
import { anthropic } from '../providers.js'
import { createBrCache } from '../lib/br-cache.js'
import { compressRequest } from '../compress.js'

function freshDir(tag) {
  return mkdtempSync(join(tmpdir(), `tamp-disclosure-${tag}-`))
}

function bigBody(marker, bytes) {
  const chunk = `${marker} the quick brown fox jumps over the lazy dog 0123456789 `
  const repeats = Math.ceil(bytes / chunk.length)
  return chunk.repeat(repeats).slice(0, bytes)
}

function sha256hex(text) {
  return createHash('sha256').update(text).digest('hex')
}

function extractMarker(text) {
  const re = new RegExp(REF_MARKER.source, REF_MARKER.flags)
  return re.exec(text)
}

function buildAnthropicRequestWithToolResult(body) {
  return {
    model: 'claude-3-5-sonnet-20241022',
    max_tokens: 1024,
    messages: [
      { role: 'user', content: 'Please compress this file.' },
      {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'tu_1', name: 'read_file', input: { path: '/tmp/huge.txt' } },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'tu_1', content: body },
        ],
      },
    ],
  }
}

function buildAnthropicRequestQuotingRef(refMarker) {
  return {
    model: 'claude-3-5-sonnet-20241022',
    max_tokens: 1024,
    messages: [
      { role: 'user', content: 'Please compress this file.' },
      {
        role: 'user',
        content: [
          { type: 'text', text: `Can you expand ${refMarker} and show me the middle?` },
        ],
      },
    ],
  }
}

describe('summarize - size gate', () => {
  it('returns null for text below minSize', () => {
    const text = bigBody('x', 1024)
    assert.equal(summarize(text, { minSize: 32 * 1024 }), null)
  })

  it('returns a summary for text >= minSize', () => {
    const text = bigBody('y', 64 * 1024)
    const result = summarize(text, { minSize: 32 * 1024 })
    assert.ok(result, 'summary should be produced')
    assert.equal(result.originalBytes, Buffer.byteLength(text, 'utf8'))
    assert.ok(result.summaryBytes < result.originalBytes, 'summary must be smaller than original')
  })
})

describe('summarize - structure', () => {
  it('contains a well-formed <tamp-ref:v1:HASH:BYTES> marker with correct sha256 and byte count', () => {
    const text = bigBody('z', 100 * 1024)
    const bytes = Buffer.byteLength(text, 'utf8')
    const expectedHash = sha256hex(text)
    const result = summarize(text, { minSize: 32 * 1024 })
    assert.ok(result)
    const expectedMarker = `<tamp-ref:v1:${expectedHash}:${bytes}>`
    assert.ok(result.summary.includes(expectedMarker), 'summary must include the exact marker')
    assert.equal(result.hash, expectedHash)
    assert.equal(result.originalBytes, bytes)
  })

  it('contains the head excerpt verbatim (first 2 KB)', () => {
    const text = bigBody('HEAD', 80 * 1024)
    const head = Buffer.from(text, 'utf8').slice(0, 2048).toString('utf8')
    const result = summarize(text, { minSize: 32 * 1024, headBytes: 2048, tailBytes: 1024 })
    assert.ok(result.summary.includes(head), 'head excerpt missing')
  })

  it('contains the tail excerpt verbatim (last 1 KB)', () => {
    const text = bigBody('TAIL', 80 * 1024)
    const buf = Buffer.from(text, 'utf8')
    const tail = buf.slice(buf.length - 1024).toString('utf8')
    const result = summarize(text, { minSize: 32 * 1024, headBytes: 2048, tailBytes: 1024 })
    assert.ok(result.summary.includes(tail), 'tail excerpt missing')
  })
})

describe('findReferenceQuotes - marker extraction', () => {
  it('finds a <tamp-ref:v1:HASH:BYTES> quoted inside a user text block', () => {
    const hash = '0'.repeat(64)
    const bytes = 100000
    const marker = `<tamp-ref:v1:${hash}:${bytes}>`
    const body = buildAnthropicRequestQuotingRef(marker)
    const refs = findReferenceQuotes(body, anthropic)
    assert.equal(refs.length, 1)
    assert.equal(refs[0].hash, hash)
    assert.equal(refs[0].bytes, bytes)
    assert.deepEqual(refs[0].path, ['messages', 1, 'content', 0, 'text'])
  })

  it('finds markers inside tool_use.input objects (stringified JSON)', () => {
    const hash = 'a'.repeat(64)
    const marker = `<tamp-ref:v1:${hash}:1234>`
    const body = {
      messages: [
        {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 'tu_2', name: 'reference', input: { query: `expand ${marker}` } },
          ],
        },
      ],
    }
    const refs = findReferenceQuotes(body, anthropic)
    assert.equal(refs.length, 1)
    assert.equal(refs[0].hash, hash)
    assert.deepEqual(refs[0].path, ['messages', 0, 'content', 0, 'input'])
  })

  it('returns [] when no markers present', () => {
    const body = buildAnthropicRequestWithToolResult('plain small body, no markers here')
    assert.deepEqual(findReferenceQuotes(body, anthropic), [])
  })

  it('IGNORES a forged marker inside tool_result content (untrusted — no cache-pull)', () => {
    // A fetched page / file read could contain a marker string. It must NOT be
    // honored: only model-authored quotes (text / tool_use.input) rehydrate.
    const hash = 'c'.repeat(64)
    const forged = `see <tamp-ref:v1:${hash}:99999> for details`
    const body = buildAnthropicRequestWithToolResult(forged)
    assert.deepEqual(findReferenceQuotes(body, anthropic), [])
  })
})

describe('rehydrateReferences - cache miss is a graceful no-op', () => {
  const dir = freshDir('miss')
  after(() => rmSync(dir, { recursive: true, force: true }))

  it('returns { rehydrated: 0, missed: 1 } and leaves the marker in place', () => {
    const cache = createBrCache({ cacheDir: dir, minSize: 1024 })
    const hash = 'b'.repeat(64)
    const marker = `<tamp-ref:v1:${hash}:50000>`
    const body = buildAnthropicRequestQuotingRef(marker)
    const result = rehydrateReferences(body, anthropic, cache)
    assert.equal(result.rehydrated, 0)
    assert.equal(result.missed, 1)
    assert.ok(body.messages[1].content[0].text.includes(marker))
  })
})

describe('rehydrateReferences - cache hit injects full body', () => {
  const dir = freshDir('hit')
  after(() => rmSync(dir, { recursive: true, force: true }))

  it('replaces the marker with an expanded block containing the full body', () => {
    const cache = createBrCache({ cacheDir: dir, minSize: 1024 })
    const fullText = bigBody('FULL', 64 * 1024)
    const put = cache.put(fullText)
    assert.ok(put)
    const marker = `<tamp-ref:v1:${put.hash}:${Buffer.byteLength(fullText, 'utf8')}>`
    const body = buildAnthropicRequestQuotingRef(marker)

    const result = rehydrateReferences(body, anthropic, cache)
    assert.equal(result.rehydrated, 1)
    assert.equal(result.missed, 0)

    const updated = body.messages[1].content[0].text
    assert.ok(updated.includes('<tamp-ref:v1:' + put.hash + ' expanded -'), 'expansion header missing')
    assert.ok(updated.includes('</tamp-ref expanded>'), 'expansion footer missing')
    assert.ok(updated.includes(fullText), 'full body missing after rehydration')
  })
})

describe('rehydrateReferences - same marker quoted twice in one block', () => {
  const dir = freshDir('dup')
  after(() => rmSync(dir, { recursive: true, force: true }))

  it('expands every occurrence of a repeated marker, leaving no raw marker behind', () => {
    const cache = createBrCache({ cacheDir: dir, minSize: 1024 })
    const fullText = bigBody('DUP', 64 * 1024)
    const put = cache.put(fullText)
    assert.ok(put)
    const bytes = Buffer.byteLength(fullText, 'utf8')
    const marker = `<tamp-ref:v1:${put.hash}:${bytes}>`
    const body = {
      model: 'claude-3-5-sonnet-20241022',
      max_tokens: 1024,
      messages: [
        { role: 'user', content: 'Please compress this file.' },
        {
          role: 'user',
          content: [
            { type: 'text', text: `Compare the start of ${marker} with the end of ${marker}.` },
          ],
        },
      ],
    }

    const result = rehydrateReferences(body, anthropic, cache)
    assert.equal(result.rehydrated, 2, 'both quoted markers should count as rehydrated')

    const updated = body.messages[1].content[0].text
    assert.ok(!updated.includes(marker), 'no raw <tamp-ref:...:BYTES> marker may remain after rehydration')
    const headerCount = updated.split(`<tamp-ref:v1:${put.hash} expanded -`).length - 1
    assert.equal(headerCount, 2, 'both markers must be expanded into full blocks')
  })
})

describe('compressRequest - two-turn disclosure + rehydration pipeline', () => {
  const dir = freshDir('pipeline')
  after(() => rmSync(dir, { recursive: true, force: true }))

  it('turn 1 summarizes body >= 32 KB; turn 2 rehydrates it from br-cache', async () => {
    const brCache = createBrCache({ cacheDir: dir, minSize: 4 * 1024 })
    const config = {
      minSize: 50,
      stages: ['br-cache', 'disclosure'],
      llmLinguaUrl: null,
      brCache,
    }

    const fullText = bigBody('PIPE', 100 * 1024)
    const turn1 = buildAnthropicRequestWithToolResult(fullText)
    const originalBytes = Buffer.byteLength(fullText, 'utf8')

    const { body: out1, disclosure } = await compressRequest(turn1, config, anthropic)
    const summarized = out1.messages[2].content[0].content
    assert.ok(typeof summarized === 'string')
    assert.ok(summarized.length < fullText.length, 'summarized body must be smaller than original')
    assert.equal(disclosure?.disclosed, 1)

    const match = extractMarker(summarized)
    assert.ok(match, 'summary must contain a tamp-ref marker')
    const hash = match[1]
    const bytes = Number(match[2])
    assert.equal(bytes, originalBytes)
    assert.equal(hash, sha256hex(fullText))

    const turn2 = buildAnthropicRequestQuotingRef(match[0])
    const { body: out2, disclosure: d2 } = await compressRequest(turn2, config, anthropic)
    assert.equal(d2?.rehydrated, 1)
    const rehydratedText = out2.messages[1].content[0].text
    assert.ok(rehydratedText.includes(fullText), 'full body must be present after rehydration')
    assert.ok(rehydratedText.length > originalBytes, 'rehydrated text must be at least as big as original')
  })
})

describe('disclosure stage - dangerous task bypass', () => {
  const dir = freshDir('dangerous')
  after(() => rmSync(dir, { recursive: true, force: true }))

  it('skips disclosure when the latest user message is a dangerous task', async () => {
    const brCache = createBrCache({ cacheDir: dir, minSize: 4 * 1024 })
    const config = {
      minSize: 50,
      stages: ['br-cache', 'disclosure'],
      llmLinguaUrl: null,
      brCache,
    }

    const dangerousText = 'debug and investigate this memory leak in the upload handler'
    const fullText = bigBody('DANGER', 80 * 1024)

    const body = {
      model: 'claude-3-5-sonnet-20241022',
      max_tokens: 1024,
      messages: [
        { role: 'user', content: dangerousText },
        {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'tu_d', name: 'read_file', input: { path: '/a.txt' } }],
        },
        {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'tu_d', content: fullText },
          ],
        },
      ],
    }

    const { body: out, disclosure } = await compressRequest(body, config, anthropic)
    const after = out.messages[2].content[0].content
    assert.equal(after, fullText, 'tool_result must pass through untouched when task is dangerous')
    assert.ok(!disclosure || !disclosure.disclosed, 'no disclosure should be recorded')
  })
})

describe('disclosure stage - disabled by default', () => {
  const dir = freshDir('disabled')
  after(() => rmSync(dir, { recursive: true, force: true }))

  it('does not summarize even 1 MB bodies when stage is not in config.stages', async () => {
    const brCache = createBrCache({ cacheDir: dir, minSize: 4 * 1024 })
    const config = {
      minSize: 50,
      stages: ['br-cache'],
      llmLinguaUrl: null,
      brCache,
    }
    const fullText = bigBody('BIG', 1024 * 1024)
    const body = buildAnthropicRequestWithToolResult(fullText)

    const { body: out, disclosure } = await compressRequest(body, config, anthropic)
    const after = out.messages[2].content[0].content
    assert.equal(after.length, fullText.length, 'body must pass through when disclosure disabled')
    assert.equal(disclosure, null)
  })
})

describe('rehydrateReferences - tool_use.input recursive rehydration', () => {
  const dir = freshDir('tool-use-input')
  after(() => rmSync(dir, { recursive: true, force: true }))

  function buildToolUseBody(input) {
    return {
      model: 'claude-3-5-sonnet-20241022',
      max_tokens: 1024,
      messages: [
        {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 'tu_rehydrate', name: 'edit_file', input },
          ],
        },
      ],
    }
  }

  function makeRichBody(tag, minBytes) {
    const sample = [
      `line1:${tag} "double quoted" and 'single quoted'`,
      'windows\\path\\to\\file.js with \\"escaped\\" quotes',
      'embedded JSON: {"a":1,"b":"hello\\nworld","c":["x","y"]}',
      'js replace tokens: $& $$ $` $\' $1 $2',
      'crlf line\r\nnext line\n',
    ].join('\n')
    const repeats = Math.ceil(minBytes / Buffer.byteLength(sample, 'utf8'))
    return sample.repeat(repeats)
  }

  it('rehydrates flat and nested tool_use.input objects and arrays while preserving primitives', () => {
    const cache = createBrCache({ cacheDir: dir, minSize: 1024 })
    const fullText = bigBody('NESTED', 4 * 1024)
    const put = cache.put(fullText)
    assert.ok(put)
    const marker = `<tamp-ref:v1:${put.hash}:${Buffer.byteLength(fullText, 'utf8')}>`

    const body = buildToolUseBody({
      flat: `Flat: ${marker}`,
      count: 42,
      enabled: true,
      disabled: false,
      empty: null,
      nested: {
        deep: `Deep: ${marker}`,
        ratio: 0.5,
      },
      items: [
        `Arr0: ${marker}`,
        99,
        false,
        null,
        { inner: `ArrObj: ${marker}` },
      ],
    })

    const refs = findReferenceQuotes(body, anthropic)
    assert.equal(refs.length, 4)
    for (const ref of refs) {
      assert.deepEqual(ref.path, ['messages', 0, 'content', 0, 'input'])
    }

    const result = rehydrateReferences(body, anthropic, cache)
    assert.deepEqual(result, { rehydrated: 4, missed: 0 })

    const input = body.messages[0].content[0].input
    assert.equal(typeof input, 'object')
    assert.equal(input.count, 42)
    assert.equal(input.enabled, true)
    assert.equal(input.disabled, false)
    assert.equal(input.empty, null)
    assert.equal(input.nested.ratio, 0.5)
    assert.equal(input.items.length, 5)
    assert.equal(input.items[1], 99)
    assert.equal(input.items[2], false)
    assert.equal(input.items[3], null)

    for (const expanded of [input.flat, input.nested.deep, input.items[0], input.items[4].inner]) {
      assert.ok(expanded.includes(`<tamp-ref:v1:${put.hash} expanded -`))
      assert.ok(expanded.includes(fullText))
      assert.ok(expanded.includes('</tamp-ref expanded>'))
      assert.ok(!expanded.includes(marker))
    }
  })

  it('expands multiline, quoted, backslashed, JSON, and $&/$$ bodies verbatim in tool_use.input', () => {
    const cache = createBrCache({ cacheDir: dir, minSize: 1024 })
    const richBody = makeRichBody('RICH', 4 * 1024)
    const put = cache.put(richBody)
    assert.ok(put)
    const marker = `<tamp-ref:v1:${put.hash}:${Buffer.byteLength(richBody, 'utf8')}>`

    const body = buildToolUseBody({
      path: '/tmp/out.txt',
      content: `prefix\n${marker}\nsuffix`,
      meta: { lines: [marker] },
    })

    const result = rehydrateReferences(body, anthropic, cache)
    assert.deepEqual(result, { rehydrated: 2, missed: 0 })

    const input = body.messages[0].content[0].input
    assert.equal(typeof input, 'object')
    assert.equal(input.path, '/tmp/out.txt')
    const expectedExpansion = `<tamp-ref:v1:${put.hash} expanded - ${Buffer.byteLength(richBody, 'utf8')} bytes follow>\n${richBody}\n</tamp-ref expanded>`
    assert.equal(input.content, `prefix\n${expectedExpansion}\nsuffix`)
    assert.equal(input.meta.lines[0], expectedExpansion)
    assert.ok(input.content.includes('$& $$ $` $\' $1 $2'))
    assert.ok(input.content.includes('embedded JSON: {"a":1,"b":"hello\\nworld","c":["x","y"]}'))
  })

  it('scans and rehydrates string tool_use.input', () => {
    const cache = createBrCache({ cacheDir: dir, minSize: 1024 })
    const fullText = makeRichBody('STR_INPUT', 4 * 1024)
    const put = cache.put(fullText)
    assert.ok(put)
    const marker = `<tamp-ref:v1:${put.hash}:${Buffer.byteLength(fullText, 'utf8')}>`

    const body = buildToolUseBody(`raw input with ${marker}`)
    const refs = findReferenceQuotes(body, anthropic)
    assert.equal(refs.length, 1)
    assert.deepEqual(refs[0].path, ['messages', 0, 'content', 0, 'input'])

    const result = rehydrateReferences(body, anthropic, cache)
    assert.deepEqual(result, { rehydrated: 1, missed: 0 })
    assert.equal(typeof body.messages[0].content[0].input, 'string')
    assert.ok(body.messages[0].content[0].input.includes(fullText))
    assert.ok(!body.messages[0].content[0].input.includes(marker))
  })

  it('expands repeated markers in the same leaf and sibling leaves with exact counts', () => {
    const cache = createBrCache({ cacheDir: dir, minSize: 1024 })
    const fullText = bigBody('REPEAT', 4 * 1024)
    const put = cache.put(fullText)
    assert.ok(put)
    const marker = `<tamp-ref:v1:${put.hash}:${Buffer.byteLength(fullText, 'utf8')}>`

    const body = buildToolUseBody({
      sameLeaf: `first=${marker} second=${marker}`,
      siblingLeaf: `third=${marker}`,
      arr: [`fourth=${marker}`],
    })

    const result = rehydrateReferences(body, anthropic, cache)
    assert.deepEqual(result, { rehydrated: 4, missed: 0 })

    const input = body.messages[0].content[0].input
    const sentinel = `<tamp-ref:v1:${put.hash} expanded -`
    assert.equal(input.sameLeaf.split(sentinel).length - 1, 2)
    assert.equal(input.siblingLeaf.split(sentinel).length - 1, 1)
    assert.equal(input.arr[0].split(sentinel).length - 1, 1)
    for (const s of [input.sameLeaf, input.siblingLeaf, input.arr[0]]) {
      assert.ok(!s.includes(marker))
    }
  })

  it('enforces per-string idempotency while expanding unexpanded sibling leaves', () => {
    const cache = createBrCache({ cacheDir: dir, minSize: 1024 })
    const fullText = bigBody('IDEMP', 4 * 1024)
    const put = cache.put(fullText)
    assert.ok(put)
    const bytes = Buffer.byteLength(fullText, 'utf8')
    const marker = `<tamp-ref:v1:${put.hash}:${bytes}>`
    const alreadyExpanded = `<tamp-ref:v1:${put.hash} expanded - ${bytes} bytes follow>\n${fullText}\n</tamp-ref expanded>\nstill mentions ${marker}`

    const body = buildToolUseBody({
      already: alreadyExpanded,
      fresh: `needs expansion: ${marker}`,
    })

    const first = rehydrateReferences(body, anthropic, cache)
    assert.deepEqual(first, { rehydrated: 1, missed: 0 })
    assert.equal(body.messages[0].content[0].input.already, alreadyExpanded)
    assert.ok(body.messages[0].content[0].input.fresh.includes(fullText))
    assert.ok(!body.messages[0].content[0].input.fresh.includes(marker))

    const snapshot = JSON.stringify(body)
    const second = rehydrateReferences(body, anthropic, cache)
    assert.deepEqual(second, { rehydrated: 0, missed: 0 })
    assert.equal(JSON.stringify(body), snapshot)
  })

  it('never scans or mutates object keys containing markers', () => {
    const cache = createBrCache({ cacheDir: dir, minSize: 1024 })
    const fullText = bigBody('KEYSAFE', 4 * 1024)
    const put = cache.put(fullText)
    assert.ok(put)
    const marker = `<tamp-ref:v1:${put.hash}:${Buffer.byteLength(fullText, 'utf8')}>`

    const keyOnlyBody = buildToolUseBody({ [marker]: 'plain value' })
    assert.deepEqual(findReferenceQuotes(keyOnlyBody, anthropic), [])
    assert.deepEqual(rehydrateReferences(keyOnlyBody, anthropic, cache), { rehydrated: 0, missed: 0 })
    assert.deepEqual(Object.keys(keyOnlyBody.messages[0].content[0].input), [marker])
    assert.equal(keyOnlyBody.messages[0].content[0].input[marker], 'plain value')

    const mixedBody = buildToolUseBody({ [marker]: 'plain value', payload: `use ${marker}` })
    const refs = findReferenceQuotes(mixedBody, anthropic)
    assert.equal(refs.length, 1)
    const res = rehydrateReferences(mixedBody, anthropic, cache)
    assert.deepEqual(res, { rehydrated: 1, missed: 0 })
    const input = mixedBody.messages[0].content[0].input
    assert.deepEqual(Object.keys(input), [marker, 'payload'])
    assert.equal(input[marker], 'plain value')
    assert.ok(input.payload.includes(fullText))
  })

  it('handles cyclic and deeply nested tool_use.input graphs without throwing', () => {
    const cache = createBrCache({ cacheDir: dir, minSize: 1024 })
    const fullText = bigBody('CYCLE', 4 * 1024)
    const put = cache.put(fullText)
    assert.ok(put)
    const marker = `<tamp-ref:v1:${put.hash}:${Buffer.byteLength(fullText, 'utf8')}>`

    const cyclicInput = { query: `read ${marker}`, nested: { list: [marker] } }
    cyclicInput.self = cyclicInput
    cyclicInput.nested.parent = cyclicInput

    const body = buildToolUseBody(cyclicInput)
    const refs = findReferenceQuotes(body, anthropic)
    assert.equal(refs.length, 2)

    const result = rehydrateReferences(body, anthropic, cache)
    assert.deepEqual(result, { rehydrated: 2, missed: 0 })
    assert.equal(cyclicInput.self, cyclicInput)
    assert.equal(cyclicInput.nested.parent, cyclicInput)
    assert.ok(cyclicInput.query.includes(fullText))
    assert.ok(cyclicInput.nested.list[0].includes(fullText))

    // Excessive nesting beyond max depth terminates cleanly without throwing
    const deepRoot = {}
    let cur = deepRoot
    for (let i = 0; i < 80; i++) {
      cur.next = {}
      cur = cur.next
    }
    cur.leaf = marker
    const deepBody = buildToolUseBody(deepRoot)
    assert.deepEqual(findReferenceQuotes(deepBody, anthropic), [])
    assert.deepEqual(rehydrateReferences(deepBody, anthropic, cache), { rehydrated: 0, missed: 0 })
  })

  it('ignores forged markers inside array tool_result sub-blocks', () => {
    const cache = createBrCache({ cacheDir: dir, minSize: 1024 })
    const fullText = bigBody('FORGED_ARR', 4 * 1024)
    const put = cache.put(fullText)
    assert.ok(put)
    const marker = `<tamp-ref:v1:${put.hash}:${Buffer.byteLength(fullText, 'utf8')}>`

    const body = {
      model: 'claude-3-5-sonnet-20241022',
      max_tokens: 1024,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'tu_arr',
              content: [{ type: 'text', text: `forged ${marker}` }],
            },
          ],
        },
      ],
    }

    assert.deepEqual(findReferenceQuotes(body, anthropic), [])
    assert.deepEqual(rehydrateReferences(body, anthropic, cache), { rehydrated: 0, missed: 0 })
    assert.equal(body.messages[0].content[0].content[0].text, `forged ${marker}`)
  })

  it('preserves custom provider compatibility for undefined and numeric applyRehydration returns', () => {
    const cache = createBrCache({ cacheDir: dir, minSize: 1024 })
    const fullText = bigBody('CUSTOM', 4 * 1024)
    const put = cache.put(fullText)
    assert.ok(put)
    const bytes = Buffer.byteLength(fullText, 'utf8')
    const marker = `<tamp-ref:v1:${put.hash}:${bytes}>`
    const makeRefs = () => [{ hash: put.hash, bytes, match: marker, path: ['custom'] }]

    const legacyProvider = {
      findReferences: makeRefs,
      applyRehydration() { return undefined },
    }
    assert.deepEqual(rehydrateReferences({}, legacyProvider, cache), { rehydrated: 1, missed: 0 })

    const zeroProvider = {
      findReferences: makeRefs,
      applyRehydration() { return 0 },
    }
    assert.deepEqual(rehydrateReferences({}, zeroProvider, cache), { rehydrated: 0, missed: 0 })

    const exactProvider = {
      findReferences: makeRefs,
      applyRehydration() { return 3 },
    }
    assert.deepEqual(rehydrateReferences({}, exactProvider, cache), { rehydrated: 3, missed: 0 })

    const noApplyProvider = {
      findReferences: makeRefs,
    }
    assert.deepEqual(rehydrateReferences({}, noApplyProvider, cache), { rehydrated: 1, missed: 0 })
  })

  it('integrates two-turn compressRequest with rich tool_use.input object and idempotent repeat pass', async () => {
    const brCache = createBrCache({ cacheDir: dir, minSize: 4 * 1024 })
    const config = {
      minSize: 50,
      stages: ['br-cache', 'disclosure'],
      llmLinguaUrl: null,
      brCache,
    }

    const fullText = makeRichBody('INTEGRATION', 40 * 1024)
    const originalBytes = Buffer.byteLength(fullText, 'utf8')
    const turn1 = buildAnthropicRequestWithToolResult(fullText)

    const { body: out1, disclosure: d1 } = await compressRequest(turn1, config, anthropic)
    assert.equal(d1?.disclosed, 1)
    const summarized = out1.messages[2].content[0].content
    const match = extractMarker(summarized)
    assert.ok(match, 'turn 1 summary must contain a tamp-ref marker')
    assert.equal(Number(match[2]), originalBytes)

    const turn2 = {
      model: 'claude-3-5-sonnet-20241022',
      max_tokens: 1024,
      messages: [
        { role: 'user', content: 'Save the expanded file.' },
        {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: 'tu_write',
              name: 'write_file',
              input: {
                path: '/tmp/out.txt',
                content: `Header\n${match[0]}\nFooter`,
                line: 10,
                flags: [true, null],
              },
            },
          ],
        },
      ],
    }

    const { body: out2, disclosure: d2 } = await compressRequest(turn2, config, anthropic)
    assert.equal(d2?.rehydrated, 1)
    assert.equal(d2?.missed, 0)

    const input2 = out2.messages[1].content[0].input
    assert.equal(typeof input2, 'object')
    assert.equal(input2.path, '/tmp/out.txt')
    assert.equal(input2.line, 10)
    assert.deepEqual(input2.flags, [true, null])
    assert.ok(input2.content.includes(`<tamp-ref:v1:${match[1]} expanded -`))
    assert.ok(input2.content.includes(fullText))
    assert.ok(input2.content.includes('</tamp-ref expanded>'))
    assert.ok(!input2.content.includes(match[0]))

    const contentBeforeRepeat = input2.content
    const { body: out3, disclosure: d3 } = await compressRequest(out2, config, anthropic)
    assert.ok(d3 === null || d3.rehydrated === 0, 'repeat pass must report zero additional rehydrations')
    assert.equal(out3.messages[1].content[0].input.content, contentBeforeRepeat)
  })
})
