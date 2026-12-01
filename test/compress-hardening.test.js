import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { safeCountTokens, countTokens } from '../lib/tokens.js'
import { safeCountTokens as bm25SafeCountTokens, trimLinesByRelevance } from '../lib/bm25.js'
import {
  compressText,
  compressBlock,
  compressRequest,
  clearCache,
  isLoopbackUrl,
} from '../compress.js'
import { anthropic } from '../providers.js'
import { assertCpuBudget, assertCpuBudgetAsync } from './helpers/timing.js'

describe('safe tokenizer (lib/tokens.js)', () => {
  it('handles 512KB space-padded adversarial payload fast with no WASM crash', async () => {
    safeCountTokens('warm')
    const payload = ' '.repeat(512 * 1024) + 'trailing'
    const { result: tokens } = assertCpuBudget(
      'safeCountTokens(512KB space-padded)',
      () => safeCountTokens(payload),
      500,
      { maxWallMs: 5000 }
    )
    assert.ok(tokens > 0)
    assert.equal(countTokens, safeCountTokens)
    assert.equal(bm25SafeCountTokens, safeCountTokens)

    // End-to-end through compressRequest (whitespace stage compresses spaces and counts tokens)
    const body = {
      model: 'claude-sonnet-4-20250514',
      messages: [
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_adv', content: 'x' + ' '.repeat(512 * 1024) + '\n' }] },
      ],
    }
    const { result: { stats } } = await assertCpuBudgetAsync(
      'compressRequest(512KB space-padded)',
      () => compressRequest(body, { minSize: 50, stages: ['whitespace'], log: false }, anthropic),
      1000,
      { maxWallMs: 5000 }
    )
    assert.equal(stats[0].method, 'normalize')
  })
})

describe('compressBlock cache isolation across stage configs', () => {
  it('does not collide when stages or minSize differ for the same input', async () => {
    clearCache()
    const input = JSON.stringify([
      { id: 1, name: 'Alice', email: 'alice@example.com' },
      { id: 2, name: 'Bob', email: 'bob@example.com' },
      { id: 3, name: 'Charlie', email: 'charlie@example.com' },
      { id: 4, name: 'Diana', email: 'diana@example.com' },
    ], null, 2)

    const minified = await compressBlock(input, { minSize: 50, stages: ['minify'], log: false })
    assert.equal(minified?.method, 'minify')

    const tooned = await compressBlock(input, { minSize: 50, stages: ['minify', 'toon'], log: false })
    assert.equal(tooned?.method, 'toon', 'different stages must not hit stale minify cache entry')

    const skippedByMinSize = await compressBlock(input, { minSize: input.length + 100, stages: ['minify'], log: false })
    assert.equal(skippedByMinSize, null, 'higher minSize must not hit cached entry from lower minSize')
  })
})

describe('verbatim-critical guard covers all neural/LLM stages', () => {
  it('does not fall through to textpress or foundation-models when llmlingua skips verbatim-critical text', async () => {
    clearCache()
    let ollamaHits = 0
    const server = http.createServer((req, res) => {
      ollamaHits += 1
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ message: { content: 'short' } }))
    })
    await new Promise(r => server.listen(0, '127.0.0.1', r))
    const { port } = server.address()

    try {
      const text = [
        'Logs written to /Users/stas/.config/tamp/tamp.err.log during deploy.',
        'More prose explaining the startup status without extra whitespace to avoid normalize.',
        'The configuration service confirmed all handlers registered cleanly at startup time.',
      ].join('\n')

      const sync = compressText(text, {
        minSize: 10,
        stages: ['llmlingua', 'foundation-models', 'textpress'],
        llmLinguaUrl: 'http://127.0.0.1:8788',
        foundationModelsPath: '/usr/bin/true',
        textpressOllamaUrl: `http://127.0.0.1:${port}`,
        log: false,
      })
      assert.equal(sync, null, 'must not route verbatim-critical text to any neural stage')

      const block = await compressBlock(text, {
        minSize: 10,
        stages: ['textpress'],
        textpressOllamaUrl: `http://127.0.0.1:${port}`,
        log: false,
      })
      assert.equal(block, null)
      assert.equal(ollamaHits, 0, 'textpress backend must never be called on verbatim-critical text')
    } finally {
      server.close()
    }
  })
})

describe('SSRF loopback URL validation', () => {
  it('allows localhost, 127.x.y.z, and IPv6 [::1]; blocks lookalike domains and non-http schemes', () => {
    assert.equal(isLoopbackUrl('http://localhost:8788'), true)
    assert.equal(isLoopbackUrl('http://127.0.0.1:8788'), true)
    assert.equal(isLoopbackUrl('http://127.0.1.5:11434'), true)
    assert.equal(isLoopbackUrl('http://[::1]:8788'), true)
    assert.equal(isLoopbackUrl('https://[::1]:8788'), true)

    assert.equal(isLoopbackUrl('http://127.evil.com:8788'), false)
    assert.equal(isLoopbackUrl('http://127.0.0.1.evil.com:8788'), false)
    assert.equal(isLoopbackUrl('http://127.0.0.999:8788'), false)
    assert.equal(isLoopbackUrl('http://localhost@evil.com:8788'), false)
    assert.equal(isLoopbackUrl('file:///etc/passwd'), false)
    assert.equal(isLoopbackUrl('not-a-url'), false)
  })
})

describe('strip-comments hardening', () => {
  const cfg = { minSize: 1, stages: ['strip-comments'], log: false }

  it('preserves JS private fields, C/Rust directives, CSS hex colors, and handles escaped backslashes', () => {
    const padding = '// ' + 'comment padding to ensure >10% compression savings '.repeat(6)
    const source = [
      padding,
      '#include <stdio.h>',
      '#define MAX_SIZE 128',
      '#pragma once',
      '#if DEBUG',
      '#[derive(Debug)]',
      'const next = ++this.#count + obj.#priv',
      'const style = "color: #fff; bg: #1a2b3c;"',
      'color: #fff; background: #1a2b3c;',
      "const escaped = 'foo\\\\' // trailing comment after escaped backslash",
      "const inside = 'foo\\' // stays inside string'",
      'x = 1  # python inline comment',
      '# standalone python comment',
    ].join('\n')

    const res = compressText(source, cfg)
    assert.ok(res, 'should compress via strip-comments')
    const out = res.text

    assert.ok(out.includes('#include <stdio.h>'), 'preserves #include')
    assert.ok(out.includes('#define MAX_SIZE 128'), 'preserves #define')
    assert.ok(out.includes('#pragma once'), 'preserves #pragma')
    assert.ok(out.includes('#if DEBUG'), 'preserves #if')
    assert.ok(out.includes('#[derive(Debug)]'), 'preserves Rust attribute #[')
    assert.ok(out.includes('this.#count'), 'preserves JS private field access')
    assert.ok(out.includes('color: #fff; background: #1a2b3c;'), 'preserves CSS hex colors')
    assert.ok(out.includes("const escaped = 'foo\\\\'"), 'preserves string ending in escaped backslash')
    assert.ok(!out.includes('trailing comment after escaped backslash'), 'strips // comment after escaped backslash string')
    assert.ok(out.includes("const inside = 'foo\\' // stays inside string'"), 'preserves // inside string with escaped quote')
    assert.ok(out.includes('x = 1') && !out.includes('python inline comment'), 'strips inline # comment')
    assert.ok(!out.includes('standalone python comment'), 'strips standalone # comment')
  })
})

describe('bm25-trim precomputed token reuse', () => {
  it('reuses bm25OriginalTokens and bm25TrimmedTokens in compressRequest stats', async () => {
    const lines = ['FILE: /var/log/app.log']
    const filler = 'debug heartbeat cache miss status=ok latency=1ms session=abc request=xyz '.repeat(12)
    for (let i = 0; i < 100; i++) lines.push(`LINE${i} ${filler}`)
    lines.splice(30, 0, 'async error handling failed in worker')
    lines.splice(60, 0, 'caught async exception timeout')
    lines.push('TRAILER: end')
    const text = lines.join('\n')
    const query = 'trace async error handling'

    const direct = trimLinesByRelevance(text, query)
    assert.ok(direct)

    const body = {
      model: 'claude-sonnet-4-20250514',
      messages: [
        { role: 'user', content: query },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'tu_1', name: 'Read', input: { file_path: '/var/log/app.log' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: text }] },
      ],
    }

    const { stats } = await compressRequest(body, { minSize: 50, stages: ['bm25-trim'], log: false }, anthropic)
    const stat = stats.find(s => s.method === 'bm25-trim')
    assert.ok(stat)
    assert.equal(stat.originalTokens, direct.originalTokens)
    assert.equal(stat.compressedTokens, direct.trimmedTokens)
  })
})

describe('foundation-models argv length guard', () => {
  it('returns null cleanly without spawning when input exceeds 64KB', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tamp-fm-argv-'))
    const markerFile = join(dir, 'ran.txt')
    const fakeApfel = join(dir, 'apfel.sh')
    writeFileSync(fakeApfel, `#!/bin/sh\necho ran > "${markerFile}"\nexit 0\n`)
    chmodSync(fakeApfel, 0o755)
    try {
      clearCache()
      const hugeProse = 'The quick brown fox jumps over the lazy dog in a long paragraph. '.repeat(1200)
      assert.ok(Buffer.byteLength(hugeProse, 'utf8') > 65536)
      const res = await compressBlock(hugeProse, {
        minSize: 50,
        stages: ['foundation-models'],
        foundationModelsPath: fakeApfel,
        log: false,
      })
      assert.equal(res, null)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('llmlingua sidecar output validation', () => {
  it('rejects empty, whitespace, non-string, expanded, and equal-length outputs; accepts strictly shorter output', async () => {
    const prose = 'The distributed build pipeline finished processing all queued artifacts cleanly without warnings or retries during the afternoon deployment window.'
    let responseBody = { text: '' }
    let hits = 0

    const server = http.createServer((req, res) => {
      hits += 1
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' })
      res.end(JSON.stringify(responseBody))
    })
    await new Promise(r => server.listen(0, '127.0.0.1', r))
    const { port } = server.address()
    const cfg = { minSize: 50, stages: ['llmlingua'], llmLinguaUrl: `http://127.0.0.1:${port}`, log: false }

    try {
      const invalidPayloads = [
        { label: 'empty string', body: { text: '' } },
        { label: 'whitespace-only', body: { text: '   \n' } },
        { label: 'numeric text', body: { text: 12345 } },
        { label: 'null text', body: { text: null } },
        { label: 'expanded string', body: { text: 'a'.repeat(prose.length + 25) } },
        { label: 'equal-length string', body: { text: 'a'.repeat(prose.length) } },
      ]

      for (const { label, body } of invalidPayloads) {
        clearCache()
        responseBody = body
        const res = await compressBlock(prose, cfg)
        assert.equal(res, null, `expected null for ${label}`)
      }

      clearCache()
      const validShort = 'Build pipeline finished processing queued artifacts cleanly.'
      responseBody = { text: validShort }
      const accepted = await compressBlock(prose, cfg)
      assert.ok(accepted, 'expected valid shorter output to be accepted')
      assert.equal(accepted.method, 'llmlingua')
      assert.equal(accepted.text, validShort)
      assert.equal(accepted.originalLen, prose.length)
      assert.equal(accepted.compressedLen, validShort.length)
      assert.equal(accepted.originalTokens, safeCountTokens(prose))
      assert.equal(accepted.compressedTokens, safeCountTokens(validShort))
      assert.equal(hits, invalidPayloads.length + 1)
    } finally {
      server.closeAllConnections?.()
      await new Promise(r => server.close(r))
    }
  })
})

describe('foundation-models subprocess and JSON guards', () => {
  const prose = 'The distributed build pipeline finished processing all queued artifacts cleanly without warnings or retries during the afternoon deployment window.'

  it('succeeds without deadlocking when subprocess writes >128 KiB to stderr', { skip: process.platform === 'win32' }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tamp-fm-stderr-'))
    const fakeApfel = join(dir, 'apfel-stderr.sh')
    const shortOut = 'Build pipeline finished cleanly.'
    writeFileSync(
      fakeApfel,
      `#!/bin/sh\nexec "${process.execPath}" -e 'const fs = require("node:fs"); fs.writeSync(2, Buffer.alloc(140 * 1024, 69)); process.stdout.write(JSON.stringify({ content: ${JSON.stringify(shortOut)} }));'\n`
    )
    chmodSync(fakeApfel, 0o755)
    try {
      clearCache()
      const res = await compressBlock(prose, {
        minSize: 50,
        stages: ['foundation-models'],
        foundationModelsPath: fakeApfel,
        foundationModelsTimeout: 5000,
        log: false,
      })
      assert.ok(res, 'expected foundation-models to succeed despite >128 KiB stderr')
      assert.equal(res.method, 'foundation-models')
      assert.equal(res.text, shortOut)
      assert.equal(res.originalLen, prose.length)
      assert.equal(res.compressedLen, shortOut.length)
      assert.equal(res.originalTokens, safeCountTokens(prose))
      assert.equal(res.compressedTokens, safeCountTokens(shortOut))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('aborts quickly and returns null when subprocess stdout exceeds 256 KiB', { skip: process.platform === 'win32' }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tamp-fm-stdout-'))
    const fakeApfel = join(dir, 'apfel-stdout.sh')
    writeFileSync(
      fakeApfel,
      `#!/bin/sh\nexec "${process.execPath}" -e 'const chunk = Buffer.alloc(16 * 1024, 65); for (let i = 0; i < 24; i++) { try { process.stdout.write(chunk); } catch { process.exit(0); } } setTimeout(() => {}, 5000);'\n`
    )
    chmodSync(fakeApfel, 0o755)
    try {
      clearCache()
      const start = Date.now()
      const res = await compressBlock(prose, {
        minSize: 50,
        stages: ['foundation-models'],
        foundationModelsPath: fakeApfel,
        foundationModelsTimeout: 5000,
        log: false,
      })
      const elapsed = Date.now() - start
      assert.equal(res, null)
      assert.ok(elapsed < 2500, `expected quick abort on stdout overflow, took ${elapsed}ms`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('returns null for non-string or whitespace-only JSON content fields', { skip: process.platform === 'win32' }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tamp-fm-json-'))
    const nonStringApfel = join(dir, 'apfel-num.sh')
    const whitespaceApfel = join(dir, 'apfel-ws.sh')
    writeFileSync(
      nonStringApfel,
      `#!/bin/sh\nexec "${process.execPath}" -e 'process.stdout.write(JSON.stringify({ content: 123 }));'\n`
    )
    writeFileSync(
      whitespaceApfel,
      `#!/bin/sh\nexec "${process.execPath}" -e 'process.stdout.write(JSON.stringify({ content: "   " }));'\n`
    )
    chmodSync(nonStringApfel, 0o755)
    chmodSync(whitespaceApfel, 0o755)
    try {
      clearCache()
      const numRes = await compressBlock(prose, {
        minSize: 50,
        stages: ['foundation-models'],
        foundationModelsPath: nonStringApfel,
        foundationModelsTimeout: 5000,
        log: false,
      })
      assert.equal(numRes, null)

      clearCache()
      const wsRes = await compressBlock(prose, {
        minSize: 50,
        stages: ['foundation-models'],
        foundationModelsPath: whitespaceApfel,
        foundationModelsTimeout: 5000,
        log: false,
      })
      assert.equal(wsRes, null)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('compressBlock foundation-models prompt isolation and LRU recency', () => {
  it('isolates cached entries by foundationModelsSystemPrompt for the same input text', { skip: process.platform === 'win32' }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tamp-fm-prompt-'))
    const fakeApfel = join(dir, 'apfel-prompt.sh')
    writeFileSync(
      fakeApfel,
      `#!/bin/sh\nexec "${process.execPath}" -e 'const idx = process.argv.indexOf("-s"); const prompt = idx >= 0 ? process.argv[idx + 1] : ""; process.stdout.write(JSON.stringify({ content: "Summary for " + prompt }));' -- "$@"\n`
    )
    chmodSync(fakeApfel, 0o755)
    try {
      clearCache()
      const prose = 'The distributed build pipeline finished processing all queued artifacts cleanly without warnings or retries during the afternoon deployment window.'
      const resAlpha = await compressBlock(prose, {
        minSize: 50,
        stages: ['foundation-models'],
        foundationModelsPath: fakeApfel,
        foundationModelsSystemPrompt: 'alpha',
        foundationModelsTimeout: 5000,
        log: false,
      })
      assert.equal(resAlpha?.method, 'foundation-models')
      assert.equal(resAlpha?.text, 'Summary for alpha')

      const resBeta = await compressBlock(prose, {
        minSize: 50,
        stages: ['foundation-models'],
        foundationModelsPath: fakeApfel,
        foundationModelsSystemPrompt: 'beta',
        foundationModelsTimeout: 5000,
        log: false,
      })
      assert.equal(resBeta?.method, 'foundation-models')
      assert.equal(resBeta?.text, 'Summary for beta')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refreshes Map LRU recency on cache hit so refreshed entries survive capacity eviction', async () => {
    let hits = 0
    const server = http.createServer((req, res) => {
      hits += 1
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' })
      res.end(JSON.stringify({ text: 'Short cached summary.' }))
    })
    await new Promise(r => server.listen(0, '127.0.0.1', r))
    const { port } = server.address()

    try {
      clearCache()
      const prose0 = 'The distributed build pipeline finished processing all queued artifacts cleanly without warnings or retries during the afternoon deployment window.'
      const llCfg = { minSize: 50, stages: ['llmlingua'], llmLinguaUrl: `http://127.0.0.1:${port}`, log: false }
      const minifyCfg = { minSize: 50, stages: ['minify'], log: false }

      // Entry #0 primed via llmlingua (hits = 1)
      const first = await compressBlock(prose0, llCfg)
      assert.equal(first?.method, 'llmlingua')
      assert.equal(hits, 1)

      // Fill entries #1..#499 via fast sync minify to reach MAX_CACHE = 500
      for (let i = 1; i <= 499; i++) {
        const payload = JSON.stringify({ id: i, label: 'cache filler payload entry', status: 'ok' }, null, 2)
        const filled = await compressBlock(payload, minifyCfg)
        assert.equal(filled?.method, 'minify')
      }

      // Re-access entry #0: cache hit refreshes its recency to the tail
      const refreshed = await compressBlock(prose0, llCfg)
      assert.equal(refreshed?.text, 'Short cached summary.')
      assert.equal(hits, 1)

      // Insert entry #500: evicts entry #1 (oldest), keeping refreshed entry #0
      const payload500 = JSON.stringify({ id: 500, label: 'cache filler payload entry', status: 'ok' }, null, 2)
      const overflowEntry = await compressBlock(payload500, minifyCfg)
      assert.equal(overflowEntry?.method, 'minify')

      // Re-access entry #0 again: must still be cached (hits remains 1)
      const afterEviction = await compressBlock(prose0, llCfg)
      assert.equal(afterEviction?.text, 'Short cached summary.')
      assert.equal(hits, 1, 'refreshed entry must not be evicted before older unused entries')
    } finally {
      server.closeAllConnections?.()
      await new Promise(r => server.close(r))
    }
  })
})
