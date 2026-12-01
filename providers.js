function applyTargets(body, targets) {
  for (const t of targets) {
    if (t.skip || !t.compressed) continue
    let obj = body
    const path = t.path
    for (let i = 0; i < path.length - 1; i++) obj = obj[path[i]]
    obj[path[path.length - 1]] = t.compressed
  }
}

// Stable identity for a target so the replay memo can find it again in a
// later request. Sub-blocks of array content get `#j`. No id, no replay.
function targetId(id, j) {
  if (typeof id !== 'string' || !id) return undefined
  return j === undefined ? id : `${id}#${j}`
}

function findLatestEligibleGroup(items, extractTargets) {
  let fallback = null
  for (let i = items.length - 1; i >= 0; i--) {
    const targets = extractTargets(items[i], i)
    if (!targets.length) continue
    fallback ||= targets
    if (targets.some(target => !target.skip)) return targets
  }
  return fallback || []
}

function findLatestContiguousGroup(items, isToolItem, extractTargets) {
  const targets = []
  let found = false
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (!isToolItem(item)) {
      if (found) break
      continue
    }
    found = true
    targets.unshift(...extractTargets(item, i))
  }
  return targets
}

function extractAnthropicMessageTargets(msg, mi) {
  const targets = []
  if (!msg || msg.role !== 'user') return targets

  if (typeof msg.content === 'string') {
    targets.push({ path: ['messages', mi, 'content'], text: msg.content, index: mi })
  } else if (Array.isArray(msg.content)) {
    for (let i = 0; i < msg.content.length; i++) {
      const block = msg.content[i]
      if (!block || block.type !== 'tool_result') continue
      if (block.is_error) {
        targets.push({ skip: 'error', index: i })
        continue
      }

      if (typeof block.content === 'string') {
        targets.push({ path: ['messages', mi, 'content', i, 'content'], text: block.content, index: i, id: targetId(block.tool_use_id) })
      } else if (Array.isArray(block.content)) {
        for (let j = 0; j < block.content.length; j++) {
          const sub = block.content[j]
          if (sub && sub.type === 'text') {
            targets.push({ path: ['messages', mi, 'content', i, 'content', j, 'text'], text: sub.text, index: i, id: targetId(block.tool_use_id, j) })
          }
        }
      }
    }
  }

  return targets
}

function getLastUserTextFromAnthropicMessages(messages) {
  if (!Array.isArray(messages)) return null
  // Walk back across user messages until we find one with actual text
  // content. Latest user messages in a Claude Code session are often
  // pure tool_result blocks; the human's intent text is in an earlier turn.
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (msg?.role !== 'user') continue
    if (typeof msg.content === 'string') return msg.content
    if (Array.isArray(msg.content)) {
      for (const b of msg.content) {
        if (b?.type === 'text' && typeof b.text === 'string') return b.text
      }
    }
    // No text in this user message — keep walking back
  }
  return null
}

function appendToLastUserMessageAnthropic(messages, text) {
  if (!Array.isArray(messages) || !text) return false
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (msg?.role !== 'user') continue
    if (typeof msg.content === 'string') {
      msg.content = msg.content + '\n\n' + text
      return true
    }
    if (Array.isArray(msg.content)) {
      for (let j = msg.content.length - 1; j >= 0; j--) {
        const b = msg.content[j]
        if (b?.type === 'text' && typeof b.text === 'string') {
          b.text = b.text + '\n\n' + text
          return true
        }
      }
      msg.content.push({ type: 'text', text })
      return true
    }
    return false
  }
  return false
}

// ---- Disclosure: find and rehydrate <tamp-ref:v1:...> quotes (Phase 5) ----

const DISCLOSURE_MARKER = /<tamp-ref:v1:([a-f0-9]{64}):(\d+)>/g
const DISCLOSURE_MAX_DEPTH = 64

function scanStringForRefs(str, pathDesc, out) {
  if (typeof str !== 'string' || str.indexOf('<tamp-ref:v1:') === -1) return
  const re = new RegExp(DISCLOSURE_MARKER.source, DISCLOSURE_MARKER.flags)
  let m
  while ((m = re.exec(str)) !== null) {
    out.push({ hash: m[1], bytes: Number(m[2]), match: m[0], path: pathDesc.slice() })
  }
}

function scanToolUseInputForRefs(node, pathDesc, out, visited = new Set(), depth = 0) {
  if (depth > DISCLOSURE_MAX_DEPTH || !node || typeof node !== 'object') return
  if (visited.has(node)) return
  visited.add(node)
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      const val = node[i]
      if (typeof val === 'string') {
        scanStringForRefs(val, pathDesc, out)
      } else if (val && typeof val === 'object') {
        scanToolUseInputForRefs(val, pathDesc, out, visited, depth + 1)
      }
    }
  } else {
    for (const key of Object.keys(node)) {
      const val = node[key]
      if (typeof val === 'string') {
        scanStringForRefs(val, pathDesc, out)
      } else if (val && typeof val === 'object') {
        scanToolUseInputForRefs(val, pathDesc, out, visited, depth + 1)
      }
    }
  }
}

function findAnthropicReferences(body) {
  const out = []
  if (!Array.isArray(body?.messages)) return out
  for (let mi = 0; mi < body.messages.length; mi++) {
    const msg = body.messages[mi]
    if (!msg) continue
    if (typeof msg.content === 'string') {
      scanStringForRefs(msg.content, ['messages', mi, 'content'], out)
      continue
    }
    if (!Array.isArray(msg.content)) continue
    for (let bi = 0; bi < msg.content.length; bi++) {
      const block = msg.content[bi]
      if (!block) continue
      if (block.type === 'text' && typeof block.text === 'string') {
        scanStringForRefs(block.text, ['messages', mi, 'content', bi, 'text'], out)
      } else if (block.type === 'tool_use') {
        if (block.input && typeof block.input === 'object') {
          scanToolUseInputForRefs(block.input, ['messages', mi, 'content', bi, 'input'], out)
        } else if (typeof block.input === 'string') {
          scanStringForRefs(block.input, ['messages', mi, 'content', bi, 'input'], out)
        }
      }
      // NOTE: tool_result content is deliberately NOT scanned for markers. A
      // marker is only honored when the MODEL quotes it (assistant text or
      // tool_use.input) — that is the disclosure contract. tool_result bodies
      // are untrusted tool output (fetched pages, file reads); scanning them
      // would (1) let attacker-controlled content forge a <tamp-ref:v1:...>
      // marker and pull an arbitrary body out of the shared br-cache into the
      // outbound request (cross-conversation cache-pull + existence oracle),
      // and (2) auto-rehydrate a disclosure summary's own marker every turn,
      // defeating the compression. See rehydrateReferences.
    }
  }
  return out
}

function getAtPath(body, path) {
  let obj = body
  for (let i = 0; i < path.length; i++) obj = obj?.[path[i]]
  return obj
}

function setAtPath(body, path, value) {
  let obj = body
  for (let i = 0; i < path.length - 1; i++) obj = obj[path[i]]
  obj[path[path.length - 1]] = value
}

function rehydrateString(current, items) {
  if (typeof current !== 'string' || current.indexOf('<tamp-ref:v1:') === -1) {
    return { value: current, replaced: 0 }
  }
  let updated = current
  let replaced = 0
  const seenMatch = new Set()
  for (const ref of items) {
    if (!ref.match || seenMatch.has(ref.match)) continue
    seenMatch.add(ref.match)
    const expandedSentinel = `<tamp-ref:v1:${ref.hash} expanded -`
    // Idempotency across passes: skip if the INCOMING string already carried
    // this expansion. Check `current` (the original), not `updated`, so an
    // expansion we insert this pass cannot suppress a sibling marker that
    // shares the same hash.
    if (current.indexOf(expandedSentinel) !== -1) continue
    if (current.indexOf(ref.match) === -1) continue
    // Replace every occurrence literally: the model may quote the same marker
    // more than once in one string, and expansions may contain newlines,
    // quotes, backslashes, or `$&`/`$$` sequences.
    const parts = updated.split(ref.match)
    if (parts.length > 1) {
      replaced += parts.length - 1
      updated = parts.join(ref.expansion)
    }
  }
  return { value: updated, replaced }
}

function rehydrateToolUseInput(node, items, visited = new Set(), depth = 0) {
  if (depth > DISCLOSURE_MAX_DEPTH || !node || typeof node !== 'object') return 0
  if (visited.has(node)) return 0
  visited.add(node)
  let replaced = 0
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      const val = node[i]
      if (typeof val === 'string') {
        const res = rehydrateString(val, items)
        if (res.replaced > 0) {
          node[i] = res.value
          replaced += res.replaced
        }
      } else if (val && typeof val === 'object') {
        replaced += rehydrateToolUseInput(val, items, visited, depth + 1)
      }
    }
  } else {
    for (const key of Object.keys(node)) {
      const val = node[key]
      if (typeof val === 'string') {
        const res = rehydrateString(val, items)
        if (res.replaced > 0) {
          node[key] = res.value
          replaced += res.replaced
        }
      } else if (val && typeof val === 'object') {
        replaced += rehydrateToolUseInput(val, items, visited, depth + 1)
      }
    }
  }
  return replaced
}

// Replace marker(s) at each ref's path with the expanded block. For
// tool_use.input objects/arrays we walk string leaves in place so expansions
// preserve valid object structure without JSON round-tripping. Idempotent: if
// a string leaf already contains the "expanded -" sentinel for the same hash,
// we skip further replacement in that leaf. Returns exact replaced count.
function applyAnthropicRehydration(body, refs) {
  if (!Array.isArray(refs) || refs.length === 0) return 0
  const groups = new Map()
  for (const ref of refs) {
    if (!ref?.expansion || !Array.isArray(ref.path) || ref.path.length === 0) continue
    const key = ref.path.join('|')
    if (!groups.has(key)) groups.set(key, { path: ref.path, items: [] })
    groups.get(key).items.push(ref)
  }

  let totalReplaced = 0
  for (const { path, items } of groups.values()) {
    const val = getAtPath(body, path)
    const isToolUseInput = path[path.length - 1] === 'input'
    if (isToolUseInput && val && typeof val === 'object') {
      totalReplaced += rehydrateToolUseInput(val, items)
      continue
    }
    if (typeof val !== 'string') continue
    const { value, replaced } = rehydrateString(val, items)
    if (replaced > 0) {
      setAtPath(body, path, value)
      totalReplaced += replaced
    }
  }
  return totalReplaced
}

const anthropic = {
  name: 'anthropic',
  match(method, url) {
    return method === 'POST' && url.startsWith('/v1/messages')
  },
  extract(body, config = {}) {
    if (!Array.isArray(body?.messages) || !body.messages.length) return []
    if (config.cacheSafe) {
      return findLatestEligibleGroup(body.messages, extractAnthropicMessageTargets)
    }

    return body.messages.flatMap(extractAnthropicMessageTargets)
  },
  apply(body, targets) {
    applyTargets(body, targets)
  },
  getLastUserText(body) {
    return getLastUserTextFromAnthropicMessages(body?.messages)
  },
  injectOutputHint(body, text) {
    return appendToLastUserMessageAnthropic(body?.messages, text)
  },
  findReferences(body) {
    return findAnthropicReferences(body)
  },
  applyRehydration(body, refs) {
    return applyAnthropicRehydration(body, refs)
  },
}

// OpenAI-compatible block types we don't know how to recompress safely.
// Kimi's "thinking" / "partial" deltas in particular must be left alone —
// they are not tool_result text and compressing them breaks the wire format.
const OPENAI_COMPAT_SKIP_BLOCK_TYPES = new Set(['thinking', 'partial'])

function extractOpenAIChatTargets(msg, i) {
  if (!msg || msg.role !== 'tool') return []
  // Some OpenAI-compat providers (Kimi, etc.) emit non-string tool content
  // with typed blocks like { type: 'thinking' }. Skip those.
  if (typeof msg.content !== 'string') {
    if (Array.isArray(msg.content)) {
      const targets = []
      for (let j = 0; j < msg.content.length; j++) {
        const block = msg.content[j]
        if (!block || typeof block !== 'object') continue
        if (OPENAI_COMPAT_SKIP_BLOCK_TYPES.has(block.type)) continue
        if (block.type === 'text' && typeof block.text === 'string') {
          targets.push({ path: ['messages', i, 'content', j, 'text'], text: block.text, index: i, id: targetId(msg.tool_call_id, j) })
        }
      }
      return targets
    }
    return []
  }
  return [{ path: ['messages', i, 'content'], text: msg.content, index: i, id: targetId(msg.tool_call_id) }]
}

const openai = {
  name: 'openai',
  match(method, url) {
    return method === 'POST' && (
      url.startsWith('/v1/chat/completions') ||
      url.startsWith('/chat/completions')
    )
  },
  normalizeUrl(url) {
    if (url.startsWith('/chat/completions')) return '/v1' + url
    return url
  },
  extract(body, config = {}) {
    if (!Array.isArray(body?.messages) || !body.messages.length) return []

    if (config.cacheSafe) {
      return findLatestContiguousGroup(
        body.messages,
        msg => msg?.role === 'tool',
        extractOpenAIChatTargets,
      )
    }

    return body.messages.flatMap(extractOpenAIChatTargets)
  },
  apply(body, targets) {
    applyTargets(body, targets)
  },
  getLastUserText(body) {
    if (!body?.messages?.length) return null
    for (let i = body.messages.length - 1; i >= 0; i--) {
      const msg = body.messages[i]
      if (msg?.role !== 'user') continue
      if (typeof msg.content === 'string') return msg.content
      // OpenAI chat allows array content parts (vision, structured input).
      if (Array.isArray(msg.content)) {
        for (const b of msg.content) {
          if (b?.type === 'text' && typeof b.text === 'string') return b.text
        }
      }
    }
    return null
  },
  injectOutputHint(body, text) {
    if (!body?.messages?.length || !text) return false
    for (let i = body.messages.length - 1; i >= 0; i--) {
      const msg = body.messages[i]
      if (msg?.role !== 'user') continue
      if (typeof msg.content === 'string') {
        msg.content = msg.content + '\n\n' + text
        return true
      }
      if (Array.isArray(msg.content)) {
        for (let j = msg.content.length - 1; j >= 0; j--) {
          const b = msg.content[j]
          if (b?.type === 'text' && typeof b.text === 'string') {
            b.text = b.text + '\n\n' + text
            return true
          }
        }
        msg.content.push({ type: 'text', text })
        return true
      }
      return false
    }
    return false
  },
}

// Kimi Code (subscription) + Moonshot (OpenAI-compat API key) share wire
// format with OpenAI chat-completions aside from extra block types on
// streamed messages. Treat them as passthrough: same extract/apply contract
// as the openai adapter, but a different name so index.js can route them to
// api.kimi.com / api.moonshot.cn upstreams.
const kimi = {
  name: 'kimi',
  match(method, url) {
    if (method !== 'POST') return false
    return (
      url.startsWith('/coding/v1/chat/completions') ||
      url.startsWith('/kimi/v1/chat/completions') ||
      url.startsWith('/kimi/coding/v1/chat/completions')
    )
  },
  normalizeUrl(url) {
    // Strip the tamp-mount prefix so the upstream receives the canonical
    // Kimi Code path.
    if (url.startsWith('/kimi/coding/v1/')) return url.slice('/kimi'.length)
    if (url.startsWith('/kimi/v1/')) return '/coding' + url.slice('/kimi'.length)
    return url
  },
  extract: openai.extract,
  apply: openai.apply,
  getLastUserText: openai.getLastUserText,
  injectOutputHint: openai.injectOutputHint,
}

const moonshot = {
  name: 'moonshot',
  match(method, url) {
    if (method !== 'POST') return false
    return (
      url.startsWith('/moonshot/v1/chat/completions') ||
      url.startsWith('/moonshot/chat/completions')
    )
  },
  normalizeUrl(url) {
    if (url.startsWith('/moonshot/v1/')) return url.slice('/moonshot'.length)
    if (url.startsWith('/moonshot/chat/completions')) return '/v1' + url.slice('/moonshot'.length)
    return url
  },
  extract: openai.extract,
  apply: openai.apply,
  getLastUserText: openai.getLastUserText,
  injectOutputHint: openai.injectOutputHint,
}

function extractGeminiContentTargets(content, ci) {
  const targets = []
  if (!content || !content.parts?.length) return targets

  for (let pi = 0; pi < content.parts.length; pi++) {
    const part = content.parts[pi]
    if (!part || !part.functionResponse?.response) continue
    const resp = part.functionResponse.response
    const text = typeof resp === 'string' ? resp : JSON.stringify(resp, null, 2)
    targets.push({
      path: ['contents', ci, 'parts', pi, 'functionResponse', 'response'],
      text,
      index: pi,
      wasObject: typeof resp !== 'string',
      id: targetId(part.functionResponse.id),
    })
  }

  return targets
}

const gemini = {
  name: 'gemini',
  match(method, url) {
    return method === 'POST' && url.includes('generateContent')
  },
  extract(body, config = {}) {
    if (!Array.isArray(body?.contents) || !body.contents.length) return []
    if (config.cacheSafe) {
      return findLatestEligibleGroup(body.contents, extractGeminiContentTargets)
    }

    return body.contents.flatMap(extractGeminiContentTargets)
  },
  getLastUserText(body) {
    if (!body?.contents?.length) return null
    for (let i = body.contents.length - 1; i >= 0; i--) {
      const c = body.contents[i]
      if (c?.role && c.role !== 'user') continue
      if (!Array.isArray(c?.parts)) continue
      for (const p of c.parts) {
        if (typeof p?.text === 'string') return p.text
      }
    }
    return null
  },
  injectOutputHint(body, text) {
    if (!body?.contents?.length || !text) return false
    for (let i = body.contents.length - 1; i >= 0; i--) {
      const c = body.contents[i]
      if (c?.role && c.role !== 'user') continue
      if (!Array.isArray(c?.parts)) continue
      for (let j = c.parts.length - 1; j >= 0; j--) {
        const p = c.parts[j]
        if (typeof p?.text === 'string') {
          p.text = p.text + '\n\n' + text
          return true
        }
      }
      c.parts.push({ text })
      return true
    }
    return false
  },
  apply(body, targets) {
    for (const t of targets) {
      if (t.skip || !t.compressed) continue
      let obj = body
      const path = t.path
      for (let i = 0; i < path.length - 1; i++) obj = obj[path[i]]
      if (t.wasObject) {
        // Gemini's functionResponse.response must be a JSON object. If the
        // compressed form isn't valid JSON (e.g. TOON), writing it as a string
        // produces a request the API rejects — keep the original object.
        try {
          obj[path[path.length - 1]] = JSON.parse(t.compressed)
        } catch { /* not valid JSON: leave the original object untouched */ }
        continue
      }
      obj[path[path.length - 1]] = t.compressed
    }
  },
}

// Codex CLI 0.146 emits two tool-result item types (`function_call_output`
// for JSON-schema tools, `custom_tool_call_output` for freeform ones) and
// carries `output` either as a plain string (older wire format) or as an
// array of `input_text` content parts. Matching only the string form left
// every Codex tool result uncompressed.
function isResponsesToolOutput(type) {
  return type === 'function_call_output' || type === 'custom_tool_call_output'
}

function extractOpenAIResponsesTargets(item, i) {
  if (!isResponsesToolOutput(item?.type)) return []
  if (typeof item.output === 'string') {
    return [{ path: ['input', i, 'output'], text: item.output, index: i, id: targetId(item.call_id) }]
  }
  if (Array.isArray(item.output)) {
    const targets = []
    for (const [j, part] of item.output.entries()) {
      if (part?.type === 'input_text' && typeof part.text === 'string') {
        targets.push({ path: ['input', i, 'output', j, 'text'], text: part.text, index: i, id: targetId(item.call_id, j) })
      }
    }
    return targets
  }
  return []
}

const openaiResponses = {
  name: 'openai-responses',
  match(method, url) {
    return method === 'POST' && (
      url.startsWith('/v1/responses') ||
      url.startsWith('/responses')
    )
  },
  normalizeUrl(url) {
    if (url.startsWith('/responses')) return '/v1' + url
    return url
  },
  extract(body, config = {}) {
    if (!Array.isArray(body?.input) || !body.input.length) return []

    if (config.cacheSafe) {
      return findLatestContiguousGroup(
        body.input,
        item => isResponsesToolOutput(item?.type),
        extractOpenAIResponsesTargets,
      )
    }

    return body.input.flatMap(extractOpenAIResponsesTargets)
  },
  apply(body, targets) {
    applyTargets(body, targets)
  },
  getLastUserText(body) {
    if (!Array.isArray(body?.input) || !body.input.length) return null
    // Walk back across user items until we find one with actual text content
    for (let i = body.input.length - 1; i >= 0; i--) {
      const item = body.input[i]
      if (item?.role !== 'user' || !Array.isArray(item.content)) continue
      for (const block of item.content) {
        if (block?.type === 'input_text' && typeof block.text === 'string') return block.text
      }
    }
    return null
  },
  injectOutputHint(body, text) {
    if (!Array.isArray(body?.input) || !body.input.length || !text) return false
    // Target the LATEST user item (cache-safe). If it has no input_text
    // block we push one, so injection always succeeds for any user item.
    for (let i = body.input.length - 1; i >= 0; i--) {
      const item = body.input[i]
      if (item?.role !== 'user' || !Array.isArray(item.content)) continue
      for (let j = item.content.length - 1; j >= 0; j--) {
        const block = item.content[j]
        if (block?.type === 'input_text' && typeof block.text === 'string') {
          block.text = block.text + '\n\n' + text
          return true
        }
      }
      item.content.push({ type: 'input_text', text })
      return true
    }
    return false
  },
}

// ---- Auth-mode detection for OpenAI-like providers ----
//
// Codex CLI running in ChatGPT Plus mode does NOT use a traditional
// `sk-*` API key. It sends an OAuth JWT as the Bearer token, plus a
// `chatgpt-account-id` header. The upstream in that mode is
// https://chatgpt.com/backend-api/codex (NOT api.openai.com). See
// openai/codex `model-provider-info/src/lib.rs` for the canonical list.
//
// Returns:
//   'api-key'        — classic `Authorization: Bearer sk-...`
//   'chatgpt-oauth'  — JWT bearer OR chatgpt-account-id header present
//   'unknown'        — neither
function headerValue(headers, name) {
  if (!headers) return null
  // Node's IncomingHeaders are already lowercased, but be defensive for
  // plain objects passed from tests.
  if (headers[name] !== undefined) return headers[name]
  const lower = name.toLowerCase()
  if (headers[lower] !== undefined) return headers[lower]
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === lower) return headers[k]
  }
  return null
}

function extractBearer(auth) {
  if (typeof auth !== 'string') return null
  const m = auth.match(/^\s*Bearer\s+(.+?)\s*$/i)
  return m ? m[1] : null
}

function looksLikeJwt(token) {
  if (typeof token !== 'string') return false
  // Compact JWS: three base64url segments separated by dots. Header segment
  // starts with "eyJ" (base64-encoded `{"`). Good enough for detection.
  if (!token.startsWith('eyJ')) return false
  const parts = token.split('.')
  return parts.length === 3 && parts.every(p => p.length > 0)
}

export function detectOpenAIAuthMode(headersOrRequest) {
  const headers = headersOrRequest?.headers || headersOrRequest || {}
  const accountId = headerValue(headers, 'chatgpt-account-id')
  const auth = headerValue(headers, 'authorization')
  const token = extractBearer(auth)

  if (accountId) return 'chatgpt-oauth'
  if (token && token.startsWith('sk-')) return 'api-key'
  if (token && looksLikeJwt(token)) return 'chatgpt-oauth'
  return 'unknown'
}

// Route selection for OpenAI-like requests. Returns the upstream base URL
// and a path transformer. Callers are responsible for enforcing
// TAMP_DISABLE_CHATGPT_ROUTE (handled in index.js).
export function resolveOpenAIUpstream({ mode, base, providerName }) {
  if (mode === 'chatgpt-oauth') {
    return {
      base: base || 'https://chatgpt.com',
      transformPath(path) {
        // Codex calls land on /v1/responses or /v1/chat/completions. The
        // ChatGPT backend is unversioned and expects
        // /backend-api/codex/responses — keeping the /v1 segment yields a
        // 404 {"detail":"Not Found"} from chatgpt.com.
        if (path.startsWith('/backend-api/codex')) return path
        const unversioned = path.replace(/^\/v1(?=\/|$)/, '')
        return '/backend-api/codex' + unversioned
      },
      mode,
      providerName,
    }
  }
  return {
    base,
    transformPath(path) { return path },
    mode,
    providerName,
  }
}

const providers = [anthropic, openai, openaiResponses, gemini, kimi, moonshot]

// detectProvider(method, url, headers?) — headers is optional for b/c. When
// the path is OpenAI-like but headers carry a `x-tamp-target: kimi|moonshot`
// hint we route to the corresponding adapter. Path-based matching runs
// first so existing mounts keep working.
export function detectProvider(method, url, headers) {
  const hint = headers ? headerValue(headers, 'x-tamp-target') : null
  if (hint) {
    const hinted = providers.find(p => p.name === hint)
    if (hinted && hinted.match(method, url)) return hinted
    // Hint may point to a kimi/moonshot provider even if path doesn't carry
    // the tamp mount prefix (e.g. user pointed their client at /v1/...).
    if (hint === 'kimi' && openai.match(method, url)) return kimi
    if (hint === 'moonshot' && openai.match(method, url)) return moonshot
  }
  for (const p of providers) {
    if (p.match(method, url)) return p
  }
  return null
}

export { anthropic, openai, openaiResponses, gemini, kimi, moonshot }
