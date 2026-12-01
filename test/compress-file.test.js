/**
 * Unit tests for lib/compress-file.js
 * File compression utilities
 */

import { describe, it } from 'node:test'
import assert from 'node:assert'
import http from 'node:http'
import { readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  detectFileStrategy,
  compressContent,
  compressFile,
  compressFiles,
  formatResult,
} from '../lib/compress-file.js'
import { clearCache } from '../compress.js'

describe('detectFileStrategy', () => {
  it('detects claude-rules strategy for CLAUDE.md files', () => {
    assert.strictEqual(detectFileStrategy('CLAUDE.md'), 'claude-rules')
    assert.strictEqual(detectFileStrategy('/path/to/CLAUDE.md'), 'claude-rules')
    assert.strictEqual(detectFileStrategy('/path/to/claude.md'), 'claude-rules')
    assert.strictEqual(detectFileStrategy('/path/.claude/CLAUDE.md'), 'claude-rules')
  })

  it('detects markdown strategy for .md files', () => {
    assert.strictEqual(detectFileStrategy('README.md'), 'markdown')
    assert.strictEqual(detectFileStrategy('docs.md'), 'markdown')
    assert.strictEqual(detectFileStrategy('/path/to/file.md'), 'markdown')
  })

  it('detects json strategy for .json files', () => {
    assert.strictEqual(detectFileStrategy('package.json'), 'json')
    assert.strictEqual(detectFileStrategy('config.json'), 'json')
    assert.strictEqual(detectFileStrategy('/path/to/data.json'), 'json')
  })

  it('defaults to text strategy for unknown extensions', () => {
    assert.strictEqual(detectFileStrategy('config.txt'), 'text')
    assert.strictEqual(detectFileStrategy('data.xml'), 'text')
    assert.strictEqual(detectFileStrategy('Makefile'), 'text')
  })
})

describe('compressContent', () => {
  it('returns success result for compressible content', async () => {
    const content = '# Test File\n\n\n\n' + 'This is a long piece of text with trailing spaces.          \n\n\n'.repeat(15)
    const result = await compressContent(content, 'text', { log: false })

    assert(result.success)
    assert(result.compressed)
    assert.strictEqual(result.originalLen, content.length)
    assert(result.compressedLen < content.length)
    assert.strictEqual(result.method, 'normalize')
    assert(result.savings)
  })

  it('returns skipped result for non-compressible content', async () => {
    const content = 'short'
    const result = await compressContent(content, 'text', { log: false })

    assert(!result.success)
    assert(result.skipped)
    assert.strictEqual(result.originalLen, content.length)
    assert(!result.compressed)
  })

  it('returns skipped (not method: unknown) when async textpress cannot reach a backend', async () => {
    clearCache()
    const savedKey = process.env.OPENROUTER_API_KEY
    delete process.env.OPENROUTER_API_KEY
    try {
      const content = 'This is already tight prose with no excess whitespace at all. '.repeat(10).trim()
      const result = await compressContent(content, 'text', {
        log: false,
        compressionConfig: { textpressOllamaUrl: 'http://127.0.0.1:1' },
      })
      assert.strictEqual(result.success, false)
      assert.strictEqual(result.skipped, 'not-compressible')
      assert.strictEqual(result.originalLen, content.length)
      assert.strictEqual(result.compressed, undefined)
    } finally {
      if (savedKey !== undefined) process.env.OPENROUTER_API_KEY = savedKey
    }
  })

  it('awaits async textpress stage via compressBlock when Ollama backend is available', async () => {
    clearCache()
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', c => body += c)
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ message: { content: 'Concise compressed summary.' } }))
      })
    })
    await new Promise(r => server.listen(0, '127.0.0.1', r))
    const { port } = server.address()
    try {
      const content = 'The quick brown fox jumps over the lazy dog repeatedly in plain prose. '.repeat(8).trim()
      const result = await compressContent(content, 'text', {
        log: false,
        compressionConfig: { textpressOllamaUrl: `http://127.0.0.1:${port}` },
      })
      assert.strictEqual(result.success, true)
      assert.strictEqual(result.method, 'textpress')
      assert.strictEqual(result.compressed, 'Concise compressed summary.')
    } finally {
      server.close()
    }
  })

  it('uses strategy-specific stages', async () => {
    const content = JSON.stringify({ key: 'value', nested: { data: 'test' } })
    const jsonResult = await compressContent(content, 'json', { log: false })
    const textResult = await compressContent(content, 'text', { log: false })

    // Both should succeed but potentially with different methods
    assert(jsonResult.success || jsonResult.skipped)
    assert(textResult.success || textResult.skipped)
  })

  it('json strategy output stays valid JSON (a .json file must not become TOON)', async () => {
    // Tabular data where TOON encoding would otherwise win on size.
    const content = JSON.stringify([
      { id: 1, name: 'Alice', email: 'alice@example.com', role: 'admin' },
      { id: 2, name: 'Bob', email: 'bob@example.com', role: 'user' },
      { id: 3, name: 'Charlie', email: 'charlie@example.com', role: 'user' },
      { id: 4, name: 'Diana', email: 'diana@example.com', role: 'admin' },
    ], null, 2)
    const result = await compressContent(content, 'json', { log: false })
    assert(result.success, 'tabular JSON should compress')
    assert.doesNotThrow(
      () => JSON.parse(result.compressed),
      'json-strategy output must remain parseable JSON — the file keeps its .json extension'
    )
    assert.deepStrictEqual(
      JSON.parse(result.compressed),
      JSON.parse(content),
      'minified JSON must preserve the original data'
    )
  })

  it('falls back to text strategy for prototype-chain keys and non-string strategy values', async () => {
    clearCache()
    const content = '# Notes\n\n\n\n' + 'This is a long prose line with trailing spaces.          \n\n\n'.repeat(15)
    for (const badStrategy of ['toString', 'constructor', 'valueOf', '__proto__', null, undefined, 42, {}]) {
      const result = await compressContent(content, badStrategy, { log: false })
      assert.strictEqual(result.success, true, `strategy ${String(badStrategy)} should fall back to text`)
      assert.strictEqual(result.method, 'normalize')
      assert.strictEqual(result.originalLen, content.length)
      assert(result.compressedLen < result.originalLen)
    }
  })

  it('guards empty and non-string content without throwing or emitting NaN%', async () => {
    clearCache()
    for (const input of ['', null, undefined]) {
      const result = await compressContent(input, 'text', { log: false })
      assert.deepStrictEqual(result, {
        success: false,
        skipped: 'not-compressible',
        originalLen: 0,
      })
      assert.notStrictEqual(result.savings, 'NaN%')
    }
  })

  it('blocks outbound textpress HTTP calls when secrets are present in tight prose', async () => {
    clearCache()
    let hit = false
    const server = http.createServer((req, res) => {
      hit = true
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ message: { content: 'Should never be called.' } }))
    })
    await new Promise(r => server.listen(0, '127.0.0.1', r))
    const { port } = server.address()
    const savedKey = process.env.OPENROUTER_API_KEY
    delete process.env.OPENROUTER_API_KEY
    try {
      const secretFixtures = [
        'sk-ant-test0000000000000000000000',
        'ghp_000000000000000000000000000000000000',
        'API_KEY=dummy_secret_value_123456',
      ]
      for (const secret of secretFixtures) {
        const content = `Token ${secret}. ` + 'This is already tight prose with no excess whitespace at all. '.repeat(8).trim()
        const result = await compressContent(content, 'text', {
          log: false,
          compressionConfig: { textpressOllamaUrl: `http://127.0.0.1:${port}` },
        })
        assert.strictEqual(result.success, false)
        assert.strictEqual(result.skipped, 'not-compressible')
        assert.strictEqual(result.originalLen, content.length)
        assert.strictEqual(hit, false, `textpress must not be called for secret ${secret}`)
      }
    } finally {
      if (savedKey !== undefined) process.env.OPENROUTER_API_KEY = savedKey
      await new Promise(r => server.close(r))
    }
  })

  it('returns skipped secrets-detected with zero HTTP requests when only textpress is configured', async () => {
    clearCache()
    let hit = false
    const server = http.createServer((req, res) => {
      hit = true
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ message: { content: 'Should never be called.' } }))
    })
    await new Promise(r => server.listen(0, '127.0.0.1', r))
    const { port } = server.address()
    const savedKey = process.env.OPENROUTER_API_KEY
    delete process.env.OPENROUTER_API_KEY
    try {
      const stages = ['textpress']
      const content = 'Credentials sk-ant-test0000000000000000000000 and ghp_000000000000000000000000000000000000. ' +
        'Additional prose to exceed minimum compression size threshold easily. '.repeat(6).trim()
      const result = await compressContent(content, 'text', {
        log: false,
        compressionConfig: {
          stages,
          textpressOllamaUrl: `http://127.0.0.1:${port}`,
        },
      })
      assert.strictEqual(result.success, false)
      assert.strictEqual(result.skipped, 'secrets-detected')
      assert.strictEqual(result.originalLen, content.length)
      assert.strictEqual(hit, false)
      assert.deepStrictEqual(stages, ['textpress'])
    } finally {
      if (savedKey !== undefined) process.env.OPENROUTER_API_KEY = savedKey
      await new Promise(r => server.close(r))
    }
  })

  it('returns skipped secrets-detected with zero HTTP requests when only llmlingua is configured', async () => {
    clearCache()
    let hit = false
    const server = http.createServer((req, res) => {
      hit = true
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ compressed_prompt: 'Should never be called.' }))
    })
    await new Promise(r => server.listen(0, '127.0.0.1', r))
    const { port } = server.address()
    try {
      const stages = ['llmlingua']
      const content = 'Config API_KEY=dummy_secret_value_123456 with enough surrounding prose. ' +
        'Repeated explanation text to exceed the minimum block size for llmlingua. '.repeat(6).trim()
      const result = await compressContent(content, 'text', {
        log: false,
        compressionConfig: {
          stages,
          llmLinguaUrl: `http://127.0.0.1:${port}`,
        },
      })
      assert.strictEqual(result.success, false)
      assert.strictEqual(result.skipped, 'secrets-detected')
      assert.strictEqual(result.originalLen, content.length)
      assert.strictEqual(hit, false)
      assert.deepStrictEqual(stages, ['llmlingua'])
    } finally {
      await new Promise(r => server.close(r))
    }
  })

  it('compresses secret-bearing whitespace-heavy prose locally without HTTP egress, redaction markers, or mutating stages', async () => {
    clearCache()
    let hit = false
    const server = http.createServer((req, res) => {
      hit = true
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ message: { content: 'Should never be called.' } }))
    })
    await new Promise(r => server.listen(0, '127.0.0.1', r))
    const { port } = server.address()
    const savedKey = process.env.OPENROUTER_API_KEY
    delete process.env.OPENROUTER_API_KEY
    try {
      const secret = 'sk-ant-test0000000000000000000000'
      const callerStages = ['textpress', 'whitespace']
      const content = `# Local Config\n\n\n\nAPI_KEY=dummy_secret_value_123456\n${secret}          \n\n\n` +
        'This line has excess trailing spaces and blank lines.          \n\n\n'.repeat(12)
      const result = await compressContent(content, 'text', {
        log: false,
        compressionConfig: {
          stages: callerStages,
          textpressOllamaUrl: `http://127.0.0.1:${port}`,
        },
      })
      assert.strictEqual(result.success, true)
      assert.strictEqual(result.method, 'normalize')
      assert.strictEqual(result.originalLen, content.length)
      assert(result.compressedLen < result.originalLen)
      assert.strictEqual(hit, false)
      assert(result.compressed.includes(secret), 'local secret value must remain intact')
      assert(result.compressed.includes('API_KEY=dummy_secret_value_123456'), 'env assignment secret must remain intact')
      assert(!result.compressed.includes('‹redacted:'), 'local file compression must not inject redaction markers')
      assert.deepStrictEqual(callerStages, ['textpress', 'whitespace'], 'caller stages array must not be mutated')
    } finally {
      if (savedKey !== undefined) process.env.OPENROUTER_API_KEY = savedKey
      await new Promise(r => server.close(r))
    }
  })

  it('allows outbound textpress on secret-bearing content only when redact is explicitly disabled', async () => {
    clearCache()
    let hit = false
    const server = http.createServer((req, res) => {
      hit = true
      let body = ''
      req.on('data', c => body += c)
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ message: { content: 'Compressed opt-out summary.' } }))
      })
    })
    await new Promise(r => server.listen(0, '127.0.0.1', r))
    const { port } = server.address()
    try {
      const content = 'Token sk-ant-test0000000000000000000000. ' +
        'The quick brown fox jumps over the lazy dog repeatedly in plain prose. '.repeat(8).trim()
      const result = await compressContent(content, 'text', {
        log: false,
        redact: false,
        compressionConfig: { textpressOllamaUrl: `http://127.0.0.1:${port}` },
      })
      assert.strictEqual(result.success, true)
      assert.strictEqual(result.method, 'textpress')
      assert.strictEqual(result.compressed, 'Compressed opt-out summary.')
      assert.strictEqual(hit, true)
    } finally {
      await new Promise(r => server.close(r))
    }
  })
})

describe('compressFile', () => {
  let testFile

  it('compresses a file and creates backup', async () => {
    // Create test file
    const testDir = tmpdir()
    testFile = join(testDir, 'test-compress.md')
    const content = '# Test\n\n\n\n' + 'This is test content.          \n\n\n'.repeat(30)
    await writeFile(testFile, content, 'utf8')

    // Compress file
    const result = await compressFile(testFile, { dryRun: false })

    assert(result.success)
    assert.strictEqual(result.file, testFile)
    assert(result.backup)
    assert(result.compressedLen < content.length)

    // Verify backup exists
    const backupExists = existsSync(result.backup)
    assert(backupExists)

    // Cleanup
    const fs = await import('node:fs/promises')
    await fs.unlink(testFile)
    await fs.unlink(result.backup)
  })

  it('does not overwrite an existing backup on re-run (preserves the pristine original)', async () => {
    const testDir = tmpdir()
    const f = join(testDir, 'test-rerun-backup.json')
    const pretty = JSON.stringify({
      name: 'tamp',
      version: '0.8.3',
      keywords: ['claude', 'anthropic', 'proxy', 'compression', 'tokens', 'llm'],
      scripts: { start: 'node bin/tamp.js', test: 'node --test test/*.test.js' },
    }, null, 2)
    await writeFile(f, pretty, 'utf8')
    // Simulate a prior run's pristine backup.
    const bak = f + '.bak'
    await writeFile(bak, 'PRISTINE ORIGINAL CONTENT', 'utf8')

    const result = await compressFile(f, { dryRun: false })
    assert(result.success)

    const after = await readFile(bak, 'utf8')
    assert.strictEqual(
      after,
      'PRISTINE ORIGINAL CONTENT',
      'an existing backup must be preserved — re-running compress must not clobber the original'
    )

    const fs = await import('node:fs/promises')
    await fs.unlink(f)
    await fs.unlink(bak)
  })

  it('returns dry run result without writing file', async () => {
    const testDir = tmpdir()
    testFile = join(testDir, 'test-dryrun.md')
    const content = '# Test\n\n\n\n' + 'This is test content.          \n\n\n'.repeat(30)
    await writeFile(testFile, content, 'utf8')

    const result = await compressFile(testFile, { dryRun: true })

    assert(result.success)
    assert(result.dryRun)
    assert(!result.backup)

    // Verify original file unchanged
    const originalContent = await readFile(testFile, 'utf8')
    assert.strictEqual(originalContent, content)

    // Cleanup
    const fs = await import('node:fs/promises')
    await fs.unlink(testFile)
  })

  it('returns error for non-existent file', async () => {
    const result = await compressFile('/nonexistent/file.md')

    assert(!result.success)
    assert(result.error)
    assert(result.error.includes('not found'))
  })

  it('respects noBackup option', async () => {
    const testDir = tmpdir()
    testFile = join(testDir, 'test-nobackup.md')
    const content = '# Test\n\n\n\n' + 'This is test content.          \n\n\n'.repeat(30)
    await writeFile(testFile, content, 'utf8')

    const result = await compressFile(testFile, { dryRun: false, noBackup: true })

    assert(result.success)
    assert(!result.backup)

    // Cleanup
    const fs = await import('node:fs/promises')
    await fs.unlink(testFile)
  })
})

describe('compressFiles', () => {
  it('compresses multiple files', async () => {
    const testDir = tmpdir()
    const file1 = join(testDir, 'test1.md')
    const file2 = join(testDir, 'test2.md')
    const content = '# Test\n\n' + 'Content. '.repeat(50)

    await writeFile(file1, content, 'utf8')
    await writeFile(file2, content, 'utf8')

    const results = await compressFiles([file1, file2], { dryRun: true })

    assert.strictEqual(results.length, 2)
    assert(results[0].success || results[0].skipped)
    assert(results[1].success || results[1].skipped)

    // Cleanup
    const fs = await import('node:fs/promises')
    await fs.unlink(file1)
    await fs.unlink(file2)
  })
})

describe('formatResult', () => {
  it('formats successful compression result', () => {
    const result = {
      success: true,
      file: '/path/to/file.md',
      strategy: 'markdown',
      originalLen: 1000,
      compressedLen: 600,
      method: 'llmlingua',
      savings: '40.0%',
      backup: '/path/to/file.md.bak',
    }

    const formatted = formatResult(result)
    assert(formatted.includes('✓'))
    assert(formatted.includes('/path/to/file.md'))
    assert(formatted.includes('40.0%'))
    assert(formatted.includes('llmlingua'))
  })

  it('formats dry run result', () => {
    const result = {
      success: true,
      file: '/path/to/file.md',
      strategy: 'markdown',
      originalLen: 1000,
      compressedLen: 600,
      method: 'textpress',
      savings: '40.0%',
      dryRun: true,
    }

    const formatted = formatResult(result)
    assert(formatted.includes('DRY RUN'))
    assert(formatted.includes('/path/to/file.md'))
  })

  it('formats skipped result', () => {
    const result = {
      success: false,
      file: '/path/to/file.md',
      skipped: 'too small',
      originalLen: 50,
    }

    const formatted = formatResult(result)
    assert(formatted.includes('⊘'))
    assert(formatted.includes('Skipped'))
    assert(formatted.includes('too small'))
  })

  it('formats error result', () => {
    const result = {
      success: false,
      file: '/path/to/file.md',
      error: 'File not found',
    }

    const formatted = formatResult(result)
    assert(formatted.includes('✗'))
    assert(formatted.includes('Error'))
    assert(formatted.includes('File not found'))
  })
})
