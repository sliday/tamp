import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import worker from '../site/_worker.js'

function read(path) {
  return readFileSync(new URL(path, import.meta.url), 'utf8')
}

describe('docs and helper scripts', () => {
  it('uses OPENAI_API_BASE consistently in user-facing shell guidance', () => {
    assert.ok(read('./../README.md').includes('OPENAI_API_BASE='))
    assert.ok(read('./../bin/tamp.js').includes('OPENAI_API_BASE='))
    assert.ok(read('./../bin/ui/Banner.js').includes('OPENAI_API_BASE='))
    assert.ok(!read('./../README.md').includes('OPENAI_BASE_URL='))
  })

  it('suggests binding the llmlingua sidecar to localhost, not all interfaces', () => {
    // The sidecar is a local-only helper (tamp's SSRF guard only connects to
    // localhost). Suggesting --host 0.0.0.0 would expose it to the LAN.
    const sources = ['./../index.js', './../README.md', './../bin/tamp.js']
    for (const src of sources) {
      const text = read(src)
      if (text.includes('uvicorn')) {
        assert.ok(
          !text.includes('--host 0.0.0.0') && !text.includes("'0.0.0.0'"),
          `${src} must not bind the sidecar to 0.0.0.0`
        )
      }
    }
  })

  it('keeps test-live.sh on current TAMP naming and repo-relative paths', () => {
    const script = read('./../test-live.sh')
    assert.ok(!script.includes('TOONA_'))
    assert.ok(!script.includes('/Users/stas/Playground/tamp'))
    assert.ok(script.includes('ROOT_DIR='))
  })

  it('keeps setup.sh and site/setup.sh byte-identical with accurate install and env guidance', () => {
    const rootSetup = read('./../setup.sh')
    const siteSetup = read('./../site/setup.sh')
    assert.equal(rootSetup, siteSetup)
    assert.ok(rootSetup.includes('add_var "ANTHROPIC_BASE_URL" "http://localhost:$PORT"'))
    assert.ok(rootSetup.includes('add_var "OPENAI_API_BASE" "http://localhost:$PORT/v1"'))
    assert.ok(rootSetup.includes('npm install -g @sliday/tamp@latest'))
    assert.ok(!rootSetup.includes('npm update -g'))
    assert.ok(rootSetup.includes('~/.claude/settings.json'))
    assert.ok(!rootSetup.includes('skip all this'))
  })

  it('documents valid CLI invocation and /v1 OPENAI_API_BASE in site/index.md', () => {
    const md = read('./../site/index.md')
    assert.ok(!md.includes('tamp start'))
    assert.ok(md.includes('OPENAI_API_BASE="http://localhost:7778/v1"'))
  })

  it('keeps site/index.html WebMCP preset enum and Compression Presets synced', () => {
    const html = read('./../site/index.html')
    const toolMatch = html.match(/name:\s*'get_config_example'[\s\S]*?enum:\s*\[([^\]]+)\]/)
    assert.ok(toolMatch, 'get_config_example WebMCP schema enum not found')
    assert.ok(toolMatch[1].includes("'recommended'"))
    assert.ok(html.includes('20 stage names'))
    assert.ok(!html.includes('10 stage names'))
    const presetsIdx = html.indexOf('Compression Presets')
    assert.ok(presetsIdx !== -1, 'Compression Presets section not found')
    const presetsSection = html.slice(presetsIdx, presetsIdx + 4000)
    assert.ok(presetsSection.includes('TAMP_COMPRESSION_PRESET=recommended'))
    assert.ok(presetsSection.includes('TAMP_MIN_SIZE=1024'))
    assert.ok(presetsSection.includes('63–80%'))
  })
})

function assertCommonHeaders(headers) {
  assert.equal(headers.get('access-control-allow-origin'), '*')
  assert.equal(headers.get('referrer-policy'), 'strict-origin-when-cross-origin')
  assert.equal(headers.get('x-content-type-options'), 'nosniff')
}

function makeEnv(handler) {
  const calls = []
  return {
    calls,
    env: {
      ASSETS: {
        async fetch(request) {
          calls.push(new URL(request.url).pathname)
          return handler(request)
        }
      }
    }
  }
}

describe('site/_worker.js', () => {
  it('blocks internal Pages files with 404, text/plain, common headers, and zero ASSETS calls', async () => {
    const blockedPaths = [
      '/_worker.js',
      '/_headers',
      '/_redirects',
      '/_routes.json',
      '/_WORKER.JS',
      '/_Headers'
    ]

    for (const path of blockedPaths) {
      const { env, calls } = makeEnv(() => new Response('should not be called', { status: 200 }))
      const res = await worker.fetch(new Request(`https://tamp.dev${path}`), env)

      assert.equal(res.status, 404, `expected 404 for ${path}`)
      assert.equal(await res.text(), 'Not Found', `expected Not Found body for ${path}`)
      assert.equal(res.headers.get('content-type'), 'text/plain; charset=utf-8', `content-type for ${path}`)
      assertCommonHeaders(res.headers)
      assert.equal(calls.length, 0, `ASSETS.fetch must not be called for ${path}`)
    }
  })

  it('negotiates Markdown-for-Agents on / and /index.html when Accept includes text/markdown', async () => {
    const mdBody = '# Tamp\n\nCompression proxy for LLM coding agents.\n'
    const expectedTokens = String(Math.ceil(mdBody.length / 4))

    for (const path of ['/', '/index.html']) {
      const { env, calls } = makeEnv((req) => {
        const reqPath = new URL(req.url).pathname
        if (reqPath === '/index.md') {
          return new Response(mdBody, {
            status: 200,
            headers: { 'content-type': 'text/plain' }
          })
        }
        return new Response('<html></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' }
        })
      })

      const res = await worker.fetch(
        new Request(`https://tamp.dev${path}`, { headers: { accept: 'text/markdown, text/html;q=0.9' } }),
        env
      )

      assert.equal(res.status, 200)
      assert.equal(await res.text(), mdBody)
      assert.equal(res.headers.get('content-type'), 'text/markdown; charset=utf-8')
      assert.equal(res.headers.get('x-markdown-tokens'), expectedTokens)
      assert.equal(res.headers.get('vary'), 'Accept')
      assert.equal(res.headers.get('cache-control'), 'public, max-age=3600')
      assert.ok(res.headers.get('link')?.includes('rel="api-catalog"'))
      assert.ok(res.headers.get('link')?.includes('rel="mcp-server-card"'))
      assertCommonHeaders(res.headers)
      assert.deepEqual(calls, ['/index.md'])
    }
  })

  it('falls back to HTML with Link, Vary, and common headers when /index.md returns 404', async () => {
    const htmlBody = '<!doctype html><html><body>Tamp</body></html>'

    for (const path of ['/', '/index.html']) {
      const { env, calls } = makeEnv((req) => {
        const reqPath = new URL(req.url).pathname
        if (reqPath === '/index.md') {
          return new Response('Missing', {
            status: 404,
            headers: { 'content-type': 'text/plain; charset=utf-8' }
          })
        }
        return new Response(htmlBody, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' }
        })
      })

      const res = await worker.fetch(
        new Request(`https://tamp.dev${path}`, { headers: { accept: 'TEXT/MARKDOWN' } }),
        env
      )

      assert.equal(res.status, 200)
      assert.equal(await res.text(), htmlBody)
      assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8')
      assert.equal(res.headers.get('x-markdown-tokens'), null)
      assert.equal(res.headers.get('vary'), 'Accept')
      assert.ok(res.headers.get('link')?.includes('rel="sitemap"'))
      assertCommonHeaders(res.headers)
      assert.deepEqual(calls, ['/index.md', path])
    }
  })

  it('adds Link, Vary, and common headers on HTML homepage / and /index.html', async () => {
    const htmlBody = '<!doctype html><html><body>Home</body></html>'

    for (const path of ['/', '/index.html']) {
      const { env, calls } = makeEnv(() => new Response(htmlBody, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' }
      }))

      const res = await worker.fetch(
        new Request(`https://tamp.dev${path}`, { headers: { accept: 'text/html' } }),
        env
      )

      assert.equal(res.status, 200)
      assert.equal(await res.text(), htmlBody)
      assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8')
      assert.equal(res.headers.get('vary'), 'Accept')
      assert.ok(res.headers.get('link')?.includes('</.well-known/api-catalog>; rel="api-catalog"'))
      assertCommonHeaders(res.headers)
      assert.deepEqual(calls, [path])
    }
  })

  it('applies Content-Type overrides on 200 for /.well-known/* and /setup.sh, but not on 404', async () => {
    const cases = [
      ['/.well-known/api-catalog', 'application/linkset+json; charset=utf-8'],
      ['/.well-known/mcp/server-card.json', 'application/json; charset=utf-8'],
      ['/setup.sh', 'text/x-shellscript; charset=utf-8']
    ]

    for (const [path, expectedType] of cases) {
      const okMock = makeEnv(() => new Response('payload', {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' }
      }))
      const okRes = await worker.fetch(new Request(`https://tamp.dev${path}`), okMock.env)
      assert.equal(okRes.status, 200)
      assert.equal(okRes.headers.get('content-type'), expectedType, `200 override for ${path}`)
      assertCommonHeaders(okRes.headers)

      const missingMock = makeEnv(() => new Response('<h1>404</h1>', {
        status: 404,
        headers: { 'content-type': 'text/html; charset=utf-8' }
      }))
      const missingRes = await worker.fetch(new Request(`https://tamp.dev${path}`), missingMock.env)
      assert.equal(missingRes.status, 404)
      assert.equal(
        missingRes.headers.get('content-type'),
        'text/html; charset=utf-8',
        `404 must not override content-type for ${path}`
      )
      assertCommonHeaders(missingRes.headers)
    }
  })

  it('handles prototype-key paths safely without throwing or mutating Content-Type', async () => {
    for (const path of ['/toString', '/constructor', '/__proto__']) {
      const { env } = makeEnv(() => new Response('static', {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' }
      }))

      const res = await worker.fetch(new Request(`https://tamp.dev${path}`), env)
      assert.equal(res.status, 200)
      assert.equal(await res.text(), 'static')
      assert.equal(res.headers.get('content-type'), 'application/octet-stream')
      assertCommonHeaders(res.headers)
    }
  })

  it('passes through regular static assets with common headers', async () => {
    const { env } = makeEnv(() => new Response('body{}', {
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'text/css; charset=utf-8', etag: '"abc"' }
    }))

    const res = await worker.fetch(new Request('https://tamp.dev/styles.css'), env)
    assert.equal(res.status, 200)
    assert.equal(await res.text(), 'body{}')
    assert.equal(res.headers.get('content-type'), 'text/css; charset=utf-8')
    assert.equal(res.headers.get('etag'), '"abc"')
    assert.equal(res.headers.get('link'), null)
    assert.equal(res.headers.get('vary'), null)
    assertCommonHeaders(res.headers)
  })
})
