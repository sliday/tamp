import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compressRequest } from '../compress.js'
import { evictStaleImages } from '../lib/stale-images.js'
import { anthropic, openai, openaiResponses, kimi, moonshot, gemini } from '../providers.js'

// Image blocks inside tool_results are invisible to tamp's target extractor,
// which only collects `type: 'text'` sub-blocks. Measured across 403 code-only
// sessions they carry 79% of all tokens — the single largest untouched mass.
//
// They are also the safest thing to drop, for the reason magic-compact gives:
// an image is reloadable. The agent can re-Read the file or re-screenshot.
// What is NOT safe is dropping the image the agent just asked for, so eviction
// is scoped by age: the newest turns keep their pixels.

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function imageResult(toolUseId, bytes = 4000) {
  return {
    type: 'tool_result',
    tool_use_id: toolUseId,
    content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG.repeat(Math.ceil(bytes / PNG.length)) } }],
  }
}

// `turns` screenshot turns, oldest first. Each is an assistant Read + a user
// tool_result carrying one image.
function session(turns, { paths = [] } = {}) {
  const messages = [{ role: 'user', content: 'look at these' }]
  for (let i = 0; i < turns; i++) {
    messages.push({ role: 'assistant', content: [
      { type: 'tool_use', id: `tu_${i}`, name: 'Read', input: { file_path: paths[i] || `/shot-${i}.png` } },
    ] })
    messages.push({ role: 'user', content: [imageResult(`tu_${i}`)] })
  }
  return { messages }
}

const config = { minSize: 10, stages: ['stale-images'], llmLinguaUrl: null, log: false, cacheSafe: false }
const off = { ...config, stages: ['whitespace'] }

const imageBlocks = msg => (Array.isArray(msg.content) ? msg.content : [])
  .flatMap(b => (Array.isArray(b.content) ? b.content : []))
  .filter(b => b?.type === 'image')

describe('stale-images — evict old screenshots, keep recent ones', () => {
  it('drops the image from an old turn', async () => {
    const { body: out } = await compressRequest(session(5), config, anthropic)
    assert.equal(imageBlocks(out.messages[2]).length, 0, 'oldest turn should have lost its image')
  })

  it('keeps images in the two most recent turns', async () => {
    const { body: out } = await compressRequest(session(5), config, anthropic)
    const last = out.messages[out.messages.length - 1]
    const secondLast = out.messages[out.messages.length - 3]
    assert.equal(imageBlocks(last).length, 1, 'newest image must survive — the agent just asked for it')
    assert.equal(imageBlocks(secondLast).length, 1, 'second-newest image must survive')
  })

  it('leaves a notice naming the file so the agent can reload it', async () => {
    const { body: out } = await compressRequest(session(5, { paths: ['/sprites/hero.png'] }), config, anthropic)
    const text = JSON.stringify(out.messages[2])
    assert.match(text, /\/sprites\/hero\.png/, 'notice should name the source path')
    assert.match(text, /re-?read/i, 'notice should tell the agent how to recover the image')
  })

  it('does nothing when the stage is off', async () => {
    const { body: out } = await compressRequest(session(5), off, anthropic)
    for (let i = 2; i < out.messages.length; i += 2) {
      assert.equal(imageBlocks(out.messages[i]).length, 1, `turn ${i} must be untouched when stage is off`)
    }
  })

  it('reports how many images it evicted', async () => {
    const { staleImages } = await compressRequest(session(5), config, anthropic)
    assert.equal(staleImages?.evicted, 3, 'five turns minus two kept = three evicted')
  })

  it('never evicts when the session is shorter than the keep window', async () => {
    const { body: out } = await compressRequest(session(2), config, anthropic)
    assert.equal(imageBlocks(out.messages[2]).length, 1)
    assert.equal(imageBlocks(out.messages[4]).length, 1)
  })

  it('leaves text tool_results alone', async () => {
    const s = session(4)
    s.messages[2].content.push({ type: 'tool_result', tool_use_id: 'tu_x', content: 'plain text body' })
    const { body: out } = await compressRequest(s, config, anthropic)
    const survived = out.messages[2].content.some(b => b.content === 'plain text body')
    assert.ok(survived, 'stale-images must not touch text results')
  })
})

// The stage is only reachable if config.js accepts the name: TAMP_STAGES is
// validated against ALL_STAGES and unknown entries are dropped with a warning.
describe('stale-images — registration', () => {
  it('is a recognised opt-in stage', async () => {
    const { ALL_STAGES, DEFAULT_STAGES } = await import('../metadata.js')
    assert.ok(ALL_STAGES.includes('stale-images'), 'must be accepted by TAMP_STAGES')
    assert.ok(!DEFAULT_STAGES.includes('stale-images'), 'must stay opt-in — it invalidates the prompt cache')
  })

  it('is declared lossy', async () => {
    const { isLossy } = await import('../metadata.js')
    assert.ok(isLossy('stale-images'), 'dropped pixels are not recoverable from tamp itself')
  })
})

describe('stale-images — epoch batching (batchSize)', () => {
  it('quantizes eviction to multiples of batchSize to preserve prompt cache prefix', async () => {
    const batched = { ...config, staleImageKeepRecent: 2, staleBatchSize: 3 }

    // 3 and 4 turns: eligible = 1 and 2, below batchSize=3 -> 0 evicted
    assert.equal((await compressRequest(session(3), batched, anthropic)).staleImages, null)
    assert.equal((await compressRequest(session(4), batched, anthropic)).staleImages, null)

    // 5 turns: eligible = 3 -> evicts first 3 turns (0, 1, 2)
    const r5 = await compressRequest(session(5), batched, anthropic)
    assert.equal(r5.staleImages?.evicted, 3)

    // 6 and 7 turns: eligible = 4 and 5 -> still evicts only first 3 turns (prefix stays identical)
    const r6 = await compressRequest(session(6), batched, anthropic)
    assert.equal(r6.staleImages?.evicted, 3)
    assert.deepEqual(r6.body.messages.slice(0, 7), r5.body.messages.slice(0, 7))
    assert.equal(imageBlocks(r6.body.messages[8]).length, 1, 'turn 3 not yet evicted in this epoch')

    const r7 = await compressRequest(session(7), batched, anthropic)
    assert.equal(r7.staleImages?.evicted, 3)

    // 8 turns: eligible = 6 -> crosses next epoch boundary, evicts 6 turns
    const r8 = await compressRequest(session(8), batched, anthropic)
    assert.equal(r8.staleImages?.evicted, 6)
  })
})


// ---- Multi-provider stale-images helpers & test suites ----

function b64Payload(bytes = 4000) {
  return PNG.repeat(Math.ceil(bytes / PNG.length))
}

function pngDataUri(bytes = 4000, mime = 'image/png') {
  return `data:${mime};base64,${b64Payload(bytes)}`
}

function openaiChatSession(turns, { paths = [], stringUrl = false } = {}) {
  const messages = [{ role: 'user', content: 'inspect screenshots' }]
  for (let i = 0; i < turns; i++) {
    const uri = pngDataUri()
    messages.push({
      role: 'assistant',
      content: null,
      tool_calls: [{
        id: `call_${i}`,
        type: 'function',
        function: { name: 'Read', arguments: JSON.stringify({ file_path: paths[i] || `/chat-${i}.png` }) },
      }],
    })
    messages.push({
      role: 'tool',
      tool_call_id: `call_${i}`,
      content: [
        { type: 'text', text: `caption ${i}` },
        stringUrl
          ? { type: 'image_url', image_url: uri }
          : { type: 'image_url', image_url: { url: uri, detail: 'high' } },
      ],
    })
  }
  return { messages }
}

function responsesSession(turns, { paths = [], custom = false, compatImageUrl = false } = {}) {
  const input = [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'check shots' }] }]
  for (let i = 0; i < turns; i++) {
    const uri = pngDataUri()
    const path = paths[i] || `/resp-${i}.png`
    if (custom) {
      input.push({
        type: 'custom_tool_call',
        call_id: `rcall_${i}`,
        name: 'view_image',
        input: JSON.stringify({ file_path: path }),
      })
    } else {
      input.push({
        type: 'function_call',
        call_id: `rcall_${i}`,
        name: 'Read',
        arguments: JSON.stringify({ file_path: path }),
      })
    }
    input.push({
      type: custom ? 'custom_tool_call_output' : 'function_call_output',
      call_id: `rcall_${i}`,
      output: [
        { type: 'input_text', text: `label ${i}` },
        compatImageUrl
          ? { type: 'image_url', image_url: { url: uri } }
          : { type: 'input_image', image_url: uri },
      ],
    })
  }
  return { input }
}

const chatImageBlocks = msg => (Array.isArray(msg?.content) ? msg.content : [])
  .filter(b => b?.type === 'image_url')

const responsesImageBlocks = item => {
  const list = Array.isArray(item?.output) ? item.output : Array.isArray(item?.content) ? item.content : []
  return list.filter(b => b?.type === 'input_image' || b?.type === 'image_url')
}

describe('stale-images — Anthropic path attribution parity (filename)', () => {
  it('supports filename field in Anthropic tool_use.input', () => {
    const s = {
      messages: [
        { role: 'user', content: 'start' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'tu_0', name: 'Read', input: { filename: '/by-filename.png' } }] },
        { role: 'user', content: [imageResult('tu_0')] },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'tu_1', name: 'Read', input: { file_path: '/keep-1.png' } }] },
        { role: 'user', content: [imageResult('tu_1')] },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'tu_2', name: 'Read', input: { file_path: '/keep-2.png' } }] },
        { role: 'user', content: [imageResult('tu_2')] },
      ],
    }
    const r = evictStaleImages(s, { keepRecent: 2 })
    assert.equal(r.evicted, 1)
    assert.match(s.messages[2].content[0].content[0].text, /Image of \/by-filename\.png dropped/)
  })
})

describe('stale-images — OpenAI Chat / Kimi / Moonshot', () => {
  it('evicts old base64 image_url blocks in tool messages (object & string forms) and measures payload chars strictly', async () => {
    const payload = b64Payload(1000)
    const sObj = openaiChatSession(4)
    const { body: outObj, staleImages: rObj } = await compressRequest(sObj, config, openai)
    assert.equal(rObj?.evicted, 2)
    assert.equal(rObj?.chars, b64Payload().length * 2)

    // Oldest two tool turns evicted with type:'text' notice; sibling text preserved
    assert.equal(chatImageBlocks(outObj.messages[2]).length, 0)
    assert.equal(outObj.messages[2].content[0].text, 'caption 0')
    assert.equal(outObj.messages[2].content[1].type, 'text')
    assert.match(outObj.messages[2].content[1].text, /<tamp-stale-image>/)
    assert.match(outObj.messages[2].content[1].text, /Image of \/chat-0\.png dropped/)
    assert.match(outObj.messages[2].content[1].text, new RegExp(`Dropped: ${b64Payload().length} base64 characters`))

    // Newest two tool turns kept
    assert.equal(chatImageBlocks(outObj.messages[6]).length, 1)
    assert.equal(chatImageBlocks(outObj.messages[8]).length, 1)

    // String image_url form + exact payload-after-comma char counting
    const sStr = {
      messages: [
        {
          role: 'assistant',
          tool_calls: [{ id: 'c0', type: 'function', function: { name: 'Read', arguments: JSON.stringify({ path: '/str-url.jpg' }) } }],
        },
        { role: 'tool', tool_call_id: 'c0', content: [{ type: 'image_url', image_url: `DATA:IMAGE/JPEG;BASE64,${payload}` }] },
        { role: 'user', content: [{ type: 'image_url', image_url: pngDataUri(500) }] },
        { role: 'user', content: [{ type: 'image_url', image_url: pngDataUri(500) }] },
      ],
    }
    const rStr = evictStaleImages(sStr, { keepRecent: 2 })
    assert.equal(rStr.evicted, 1)
    assert.equal(rStr.chars, payload.length)
    assert.equal(sStr.messages[1].content[0].type, 'text')
    assert.match(sStr.messages[1].content[0].text, /Image of \/str-url\.jpg dropped/)
    assert.match(sStr.messages[1].content[0].text, new RegExp(`Dropped: ${payload.length} base64 characters`))
  })

  it('evicts user-attached base64 image_url blocks with unattributed notice and preserves string content', () => {
    const s = {
      messages: [
        { role: 'user', content: 'plain string user turn' },
        { role: 'user', content: [{ type: 'text', text: 'first shot' }, { type: 'image_url', image_url: { url: pngDataUri(200) } }] },
        { role: 'assistant', content: 'noted' },
        { role: 'user', content: [{ type: 'image_url', image_url: { url: pngDataUri(200) } }] },
        { role: 'user', content: [{ type: 'image_url', image_url: { url: pngDataUri(200) } }] },
      ],
    }
    const r = evictStaleImages(s, { keepRecent: 2 })
    assert.equal(r.evicted, 1)
    assert.equal(s.messages[0].content, 'plain string user turn')
    assert.equal(s.messages[1].content[0].text, 'first shot')
    assert.equal(s.messages[1].content[1].type, 'text')
    assert.match(s.messages[1].content[1].text, /<tamp-stale-image>\nImage dropped —/)
    assert.equal(chatImageBlocks(s.messages[3]).length, 1)
    assert.equal(chatImageBlocks(s.messages[4]).length, 1)
  })

  it('groups contiguous tool messages (including interleaved text-only tool messages) as a single turn', () => {
    const s = {
      messages: [
        {
          role: 'assistant',
          tool_calls: [
            { id: 'c1', type: 'function', function: { name: 'Read', arguments: JSON.stringify({ file_path: '/a.png' }) } },
            { id: 'c2', type: 'function', function: { name: 'Read', arguments: JSON.stringify({ file_path: '/notes.txt' }) } },
            { id: 'c3', type: 'function', function: { name: 'Read', arguments: JSON.stringify({ file_path: '/b.png' }) } },
          ],
        },
        // Contiguous run 1: [tool(img1), tool(text), tool(img2)] -> 1 turn
        { role: 'tool', tool_call_id: 'c1', content: [{ type: 'image_url', image_url: { url: pngDataUri(300) } }] },
        { role: 'tool', tool_call_id: 'c2', content: 'plain string tool result' },
        { role: 'tool', tool_call_id: 'c3', content: [{ type: 'image_url', image_url: { url: pngDataUri(300) } }] },
        // System message breaks contiguous tool run
        { role: 'system', content: 'checkpoint' },
        // Contiguous run 2 -> turn 2
        { role: 'tool', tool_call_id: 'c4', content: [{ type: 'image_url', image_url: { url: pngDataUri(300) } }] },
        // Developer message breaks contiguous tool run
        { role: 'developer', content: 'guard' },
        // Contiguous run 3 -> turn 3
        { role: 'tool', tool_call_id: 'c5', content: [{ type: 'image_url', image_url: { url: pngDataUri(300) } }] },
      ],
    }

    const r = evictStaleImages(s, { keepRecent: 2 })
    // 3 turns total, keepRecent=2 -> evicts run 1 (both c1 and c3 together)
    assert.equal(r.evicted, 2)
    assert.equal(chatImageBlocks(s.messages[1]).length, 0)
    assert.match(s.messages[1].content[0].text, /Image of \/a\.png dropped/)
    assert.equal(s.messages[2].content, 'plain string tool result')
    assert.equal(chatImageBlocks(s.messages[3]).length, 0)
    assert.match(s.messages[3].content[0].text, /Image of \/b\.png dropped/)
    // Runs 2 and 3 survive
    assert.equal(chatImageBlocks(s.messages[5]).length, 1)
    assert.equal(chatImageBlocks(s.messages[7]).length, 1)
  })

  it('attributes paths across file_path/path/filePath/filename, plain objects, and handles malformed JSON arguments safely', () => {
    const s = {
      messages: [
        {
          role: 'assistant',
          tool_calls: [
            { id: 't1', type: 'function', function: { name: 'Read', arguments: JSON.stringify({ file_path: '/p1.png', path: '/ignored.png' }) } },
            { id: 't2', type: 'function', function: { name: 'Read', arguments: JSON.stringify({ path: '/p2.png', filePath: '/ignored.png' }) } },
            { id: 't3', type: 'function', function: { name: 'Read', arguments: { filePath: '/p3.png' } } },
            { id: 't4', type: 'function', function: { name: 'Read', arguments: JSON.stringify({ filename: '/p4.png' }) } },
            { id: 't5', type: 'function', function: { name: 'Read', arguments: '{not-valid-json' } },
          ],
        },
        { role: 'tool', tool_call_id: 't1', content: [{ type: 'image_url', image_url: { url: pngDataUri(200) } }] },
        { role: 'assistant', content: 'next' },
        { role: 'tool', tool_call_id: 't2', content: [{ type: 'image_url', image_url: { url: pngDataUri(200) } }] },
        { role: 'assistant', content: 'next' },
        { role: 'tool', tool_call_id: 't3', content: [{ type: 'image_url', image_url: { url: pngDataUri(200) } }] },
        { role: 'assistant', content: 'next' },
        { role: 'tool', tool_call_id: 't4', content: [{ type: 'image_url', image_url: { url: pngDataUri(200) } }] },
        { role: 'assistant', content: 'next' },
        { role: 'tool', tool_call_id: 't5', content: [{ type: 'image_url', image_url: { url: pngDataUri(200) } }] },
      ],
    }

    const r = evictStaleImages(s, { keepRecent: 0 })
    assert.equal(r.evicted, 5)
    assert.match(s.messages[1].content[0].text, /Image of \/p1\.png dropped/)
    assert.match(s.messages[3].content[0].text, /Image of \/p2\.png dropped/)
    assert.match(s.messages[5].content[0].text, /Image of \/p3\.png dropped/)
    assert.match(s.messages[7].content[0].text, /Image of \/p4\.png dropped/)
    assert.match(s.messages[9].content[0].text, /<tamp-stale-image>\nImage dropped —/)
  })

  it('runs via compressRequest for kimi (preserving thinking/partial blocks) and moonshot', async () => {
    const kimiBody = openaiChatSession(4, { paths: ['/kimi-0.png', '/kimi-1.png', '/kimi-2.png', '/kimi-3.png'] })
    kimiBody.messages[2].content.unshift(
      { type: 'thinking', thinking: 'internal thought', signature: 'sig-1' },
      { type: 'partial', text: 'partial chunk' },
    )
    const { body: kOut, staleImages: kRes } = await compressRequest(kimiBody, config, kimi)
    assert.equal(kRes?.evicted, 2)
    assert.deepEqual(kOut.messages[2].content[0], { type: 'thinking', thinking: 'internal thought', signature: 'sig-1' })
    assert.deepEqual(kOut.messages[2].content[1], { type: 'partial', text: 'partial chunk' })
    assert.equal(kOut.messages[2].content[2].text, 'caption 0')
    assert.equal(kOut.messages[2].content[3].type, 'text')
    assert.match(kOut.messages[2].content[3].text, /Image of \/kimi-0\.png dropped/)
    assert.equal(chatImageBlocks(kOut.messages[6]).length, 1)
    assert.equal(chatImageBlocks(kOut.messages[8]).length, 1)

    const moonBody = openaiChatSession(4, { paths: ['/moon-0.png', '/moon-1.png', '/moon-2.png', '/moon-3.png'] })
    const { body: mOut, staleImages: mRes } = await compressRequest(moonBody, config, moonshot)
    assert.equal(mRes?.evicted, 2)
    assert.match(mOut.messages[2].content[1].text, /Image of \/moon-0\.png dropped/)
    assert.equal(chatImageBlocks(mOut.messages[6]).length, 1)
  })
})

describe('stale-images — OpenAI Responses / Codex CLI', () => {
  it('evicts old base64 input_image and compat image_url blocks with input_text notice via compressRequest', async () => {
    const { body: out, staleImages } = await compressRequest(responsesSession(4), config, openaiResponses)
    assert.equal(staleImages?.evicted, 2)
    assert.equal(staleImages?.chars, b64Payload().length * 2)

    // Oldest two outputs evicted as input_text; sibling input_text preserved
    assert.equal(responsesImageBlocks(out.input[2]).length, 0)
    assert.equal(out.input[2].output[0].text, 'label 0')
    assert.equal(out.input[2].output[1].type, 'input_text')
    assert.match(out.input[2].output[1].text, /Image of \/resp-0\.png dropped/)

    // Newest two outputs preserved
    assert.equal(responsesImageBlocks(out.input[6]).length, 1)
    assert.equal(responsesImageBlocks(out.input[8]).length, 1)

    // Compat image_url shape + custom_tool_call / custom_tool_call_output
    const { body: cOut, staleImages: cRes } = await compressRequest(
      responsesSession(3, { custom: true, compatImageUrl: true, paths: ['/custom-0.png', '/custom-1.png', '/custom-2.png'] }),
      config,
      openaiResponses,
    )
    assert.equal(cRes?.evicted, 1)
    assert.equal(cOut.input[2].output[1].type, 'input_text')
    assert.match(cOut.input[2].output[1].text, /Image of \/custom-0\.png dropped/)
    assert.equal(responsesImageBlocks(cOut.input[4]).length, 1)
    assert.equal(responsesImageBlocks(cOut.input[6]).length, 1)
  })

  it('groups contiguous tool outputs as one turn, handles user messages with or without type, and breaks runs on other items', () => {
    const body = {
      input: [
        { type: 'function_call', call_id: 'fc1', name: 'Read', arguments: JSON.stringify({ file_path: '/f1.png' }) },
        { type: 'custom_tool_call', call_id: 'ct1', name: 'view', input: { filename: '/f2.png' } },
        // Contiguous tool-output run 1: mixed function_call_output + string output + custom_tool_call_output -> 1 turn
        { type: 'function_call_output', call_id: 'fc1', output: [{ type: 'input_image', image_url: pngDataUri(200) }] },
        { type: 'function_call_output', call_id: 'fc_text', output: 'plain string output' },
        { type: 'custom_tool_call_output', call_id: 'ct1', output: [{ type: 'input_image', image_url: pngDataUri(200) }] },
        // Reasoning item breaks contiguous tool-output run
        { type: 'reasoning', summary: [{ type: 'summary_text', text: 'thinking...' }] },
        // User message without type field -> turn 2
        { role: 'user', content: [{ type: 'input_text', text: 'also this' }, { type: 'input_image', image_url: pngDataUri(200) }] },
        // Assistant message is never treated as an image turn
        { type: 'message', role: 'assistant', content: [{ type: 'input_image', image_url: pngDataUri(200) }] },
        // User message with type:'message' -> turn 3
        { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: pngDataUri(200) }] },
        // Contiguous tool-output run 2 -> turn 4
        { type: 'function_call_output', call_id: 'fc2', output: [{ type: 'input_image', image_url: pngDataUri(200) }] },
      ],
    }

    const r = evictStaleImages(body, { keepRecent: 2 })
    // 4 image turns: run 1 (2 images), user turn 2 (1 image), user turn 3 (kept), run 2 (kept)
    assert.equal(r.evicted, 3)
    assert.equal(body.input[2].output[0].type, 'input_text')
    assert.match(body.input[2].output[0].text, /Image of \/f1\.png dropped/)
    assert.equal(body.input[3].output, 'plain string output')
    assert.equal(body.input[4].output[0].type, 'input_text')
    assert.match(body.input[4].output[0].text, /Image of \/f2\.png dropped/)
    // Turn 2 user message evicted with unattributed input_text notice
    assert.equal(body.input[6].content[0].text, 'also this')
    assert.equal(body.input[6].content[1].type, 'input_text')
    assert.match(body.input[6].content[1].text, /<tamp-stale-image>\nImage dropped —/)
    // Assistant item untouched
    assert.equal(body.input[7].content[0].type, 'input_image')
    // Turns 3 and 4 survive
    assert.equal(responsesImageBlocks(body.input[8]).length, 1)
    assert.equal(responsesImageBlocks(body.input[9]).length, 1)
  })

  it('safely handles malformed JSON arguments and freeform raw custom_tool_call.input strings', () => {
    const body = {
      input: [
        { type: 'function_call', call_id: 'bad_json', name: 'Read', arguments: '{broken' },
        { type: 'function_call_output', call_id: 'bad_json', output: [{ type: 'input_image', image_url: pngDataUri(200) }] },
        { type: 'custom_tool_call', call_id: 'freeform', name: 'apply_patch', input: '*** Begin Patch\n*** Update File: a.txt\n*** End Patch' },
        { type: 'custom_tool_call_output', call_id: 'freeform', output: [{ type: 'input_image', image_url: pngDataUri(200) }] },
        { type: 'custom_tool_call', call_id: 'pref', name: 'view', arguments: JSON.stringify({ file_path: '/from-args.png' }), input: JSON.stringify({ file_path: '/from-input.png' }) },
        { type: 'custom_tool_call_output', call_id: 'pref', output: [{ type: 'input_image', image_url: pngDataUri(200) }] },
      ],
    }

    const r = evictStaleImages(body, { keepRecent: 0 })
    assert.equal(r.evicted, 3)
    assert.match(body.input[1].output[0].text, /<tamp-stale-image>\nImage dropped —/)
    assert.match(body.input[3].output[0].text, /<tamp-stale-image>\nImage dropped —/)
    assert.match(body.input[5].output[0].text, /Image of \/from-args\.png dropped/)
  })
})

describe('stale-images — external URLs & non-evictable blocks preserved', () => {
  it('leaves external http/https URLs, non-base64/non-image data URIs, file_id, and malformed URLs untouched and uncounted', () => {
    // OpenAI Chat: 2 base64 turns + 4 non-evictable turns -> with keepRecent=2, 0 evicted
    const chatBody = {
      messages: [
        { role: 'user', content: [{ type: 'image_url', image_url: { url: pngDataUri(200) } }] },
        { role: 'user', content: [{ type: 'image_url', image_url: { url: pngDataUri(200) } }] },
        { role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://example.com/a.png' } }] },
        { role: 'user', content: [{ type: 'image_url', image_url: { url: 'http://example.com/b.png' } }] },
        { role: 'tool', tool_call_id: 'c1', content: [{ type: 'image_url', image_url: { url: 'data:text/plain;base64,SGVsbG8=' } }] },
        { role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/svg+xml,<svg/>' } }] },
        { role: 'user', content: [{ type: 'image_url', image_url: { url: 42 } }] },
        { role: 'user', content: [{ type: 'image_url', image_url: null }] },
      ],
    }
    const chatBefore = structuredClone(chatBody)
    assert.deepEqual(evictStaleImages(chatBody, { keepRecent: 2 }), { evicted: 0, chars: 0 })
    assert.deepEqual(chatBody, chatBefore)

    // Even with keepRecent=0, non-evictable blocks remain intact while only base64 ones evict
    const rChat = evictStaleImages(chatBody, { keepRecent: 0 })
    assert.equal(rChat.evicted, 2)
    assert.equal(chatBody.messages[2].content[0].image_url.url, 'https://example.com/a.png')
    assert.equal(chatBody.messages[3].content[0].image_url.url, 'http://example.com/b.png')
    assert.equal(chatBody.messages[4].content[0].image_url.url, 'data:text/plain;base64,SGVsbG8=')
    assert.equal(chatBody.messages[5].content[0].image_url.url, 'data:image/svg+xml,<svg/>')
    assert.equal(chatBody.messages[6].content[0].image_url.url, 42)
    assert.equal(chatBody.messages[7].content[0].image_url, null)

    // OpenAI Responses: 2 base64 turns + non-evictable turns (including file_id-only) -> 0 evicted with keepRecent=2
    const respBody = {
      input: [
        { type: 'function_call_output', call_id: 'c1', output: [{ type: 'input_image', image_url: pngDataUri(200) }] },
        { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: pngDataUri(200) }] },
        { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: 'https://example.com/r.png' }] },
        { type: 'message', role: 'user', content: [{ type: 'input_image', file_id: 'file-abc123' }] },
        { type: 'function_call_output', call_id: 'c2', output: [{ type: 'input_image', image_url: 'data:image/svg+xml,<svg/>' }] },
        { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: 'data:text/plain;base64,SGVsbG8=' }] },
      ],
    }
    const respBefore = structuredClone(respBody)
    assert.deepEqual(evictStaleImages(respBody, { keepRecent: 2 }), { evicted: 0, chars: 0 })
    assert.deepEqual(respBody, respBefore)

    const rResp = evictStaleImages(respBody, { keepRecent: 0 })
    assert.equal(rResp.evicted, 2)
    assert.equal(respBody.input[2].content[0].image_url, 'https://example.com/r.png')
    assert.deepEqual(respBody.input[3].content[0], { type: 'input_image', file_id: 'file-abc123' })
    assert.equal(respBody.input[4].output[0].image_url, 'data:image/svg+xml,<svg/>')
    assert.equal(respBody.input[5].content[0].image_url, 'data:text/plain;base64,SGVsbG8=')
  })
})

describe('stale-images — epoch batching across OpenAI Chat & Responses', () => {
  it('preserves prefix stability across epochs on OpenAI Chat', async () => {
    const batched = { ...config, staleImageKeepRecent: 2, staleBatchSize: 3 }

    assert.equal((await compressRequest(openaiChatSession(3), batched, openai)).staleImages, null)
    assert.equal((await compressRequest(openaiChatSession(4), batched, openai)).staleImages, null)

    const r5 = await compressRequest(openaiChatSession(5), batched, openai)
    assert.equal(r5.staleImages?.evicted, 3)

    const r6 = await compressRequest(openaiChatSession(6), batched, openai)
    assert.equal(r6.staleImages?.evicted, 3)
    assert.deepEqual(r6.body.messages.slice(0, 7), r5.body.messages.slice(0, 7))
    assert.equal(chatImageBlocks(r6.body.messages[8]).length, 1)

    const r7 = await compressRequest(openaiChatSession(7), batched, openai)
    assert.equal(r7.staleImages?.evicted, 3)
    assert.deepEqual(r7.body.messages.slice(0, 7), r5.body.messages.slice(0, 7))

    const r8 = await compressRequest(openaiChatSession(8), batched, openai)
    assert.equal(r8.staleImages?.evicted, 6)
  })

  it('preserves prefix stability across epochs on OpenAI Responses', async () => {
    const batched = { ...config, staleImageKeepRecent: 2, staleBatchSize: 3 }

    assert.equal((await compressRequest(responsesSession(3), batched, openaiResponses)).staleImages, null)
    assert.equal((await compressRequest(responsesSession(4), batched, openaiResponses)).staleImages, null)

    const r5 = await compressRequest(responsesSession(5), batched, openaiResponses)
    assert.equal(r5.staleImages?.evicted, 3)

    const r6 = await compressRequest(responsesSession(6), batched, openaiResponses)
    assert.equal(r6.staleImages?.evicted, 3)
    assert.deepEqual(r6.body.input.slice(0, 7), r5.body.input.slice(0, 7))
    assert.equal(responsesImageBlocks(r6.body.input[8]).length, 1)

    const r7 = await compressRequest(responsesSession(7), batched, openaiResponses)
    assert.equal(r7.staleImages?.evicted, 3)
    assert.deepEqual(r7.body.input.slice(0, 7), r5.body.input.slice(0, 7))

    const r8 = await compressRequest(responsesSession(8), batched, openaiResponses)
    assert.equal(r8.staleImages?.evicted, 6)
  })
})

describe('stale-images — Gemini & unknown shapes safe no-op', () => {
  it('leaves Gemini contents untouched and reports staleImages: null', async () => {
    const geminiBody = {
      contents: [0, 1, 2, 3].map(i => ({
        role: 'user',
        parts: [
          { text: `turn ${i}` },
          { inlineData: { mimeType: 'image/png', data: b64Payload(300) } },
        ],
      })),
    }
    const snapshot = structuredClone(geminiBody)
    const res = await compressRequest(geminiBody, config, gemini)
    assert.equal(res.staleImages, null)
    assert.deepEqual(res.body, snapshot)
  })

  it('returns { evicted: 0, chars: 0 } without mutating null, undefined, empty, or unknown body shapes', () => {
    assert.deepEqual(evictStaleImages(null), { evicted: 0, chars: 0 })
    assert.deepEqual(evictStaleImages(undefined), { evicted: 0, chars: 0 })
    const empty = {}
    assert.deepEqual(evictStaleImages(empty), { evicted: 0, chars: 0 })
    assert.deepEqual(empty, {})

    const contentsBody = { contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/png', data: PNG } }] }] }
    const snapshot = structuredClone(contentsBody)
    assert.deepEqual(evictStaleImages(contentsBody), { evicted: 0, chars: 0 })
    assert.deepEqual(contentsBody, snapshot)
  })
})
