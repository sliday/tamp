// Stale image eviction (opt-in, lossy).
//
// Tamp's target extractor only collects `type: 'text'` sub-blocks, so base64
// image blocks inside tool_results pass through untouched. Measured across 403
// code-only sessions they carry 79% of all tokens: reading PNGs in graphics and
// game projects, not just browser screenshots.
//
// Images are also the safest thing to drop, because they are reloadable — the
// agent can re-Read the file or re-take the screenshot. What is not safe is
// dropping the image the agent just asked to see, so eviction is scoped by age:
// the newest `keepRecent` image-bearing turns keep their pixels.
//
// Cost: rewriting old turns invalidates the prompt cache, which is exactly what
// tamp's cacheSafe mode exists to avoid. That is why this stage is opt-in.
// Supports Anthropic (messages[].content[] tool_result), OpenAI Chat / Kimi /
// Moonshot (messages[].content[] image_url), and OpenAI Responses / Codex CLI
// (input[] function_call_output / custom_tool_call_output output[] and user
// content[] input_image / image_url).

const DEFAULT_KEEP_RECENT = 2
const DEFAULT_BATCH_SIZE = 1
const BASE64_IMAGE_DATA_URI_RE = /^data:image\/[^;,]+;base64,/i
const PATH_KEYS = ['file_path', 'path', 'filePath', 'filename']

function isPlainObject(val) {
  return val !== null && typeof val === 'object' && !Array.isArray(val)
}

function pickFilePath(obj) {
  if (!isPlainObject(obj)) return null
  for (const key of PATH_KEYS) {
    const val = obj[key]
    if (typeof val === 'string' && val.length > 0) return val
  }
  return null
}

function parseArgs(raw) {
  if (!raw) return null
  if (isPlainObject(raw)) return raw
  if (typeof raw !== 'string') return null
  try {
    const parsed = JSON.parse(raw)
    return isPlainObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

function extractImageUrl(block) {
  if (!block || typeof block !== 'object') return null
  if (typeof block.image_url === 'string') return block.image_url
  if (typeof block.image_url?.url === 'string') return block.image_url.url
  return null
}

function isEvictableDataUri(url) {
  return typeof url === 'string' && BASE64_IMAGE_DATA_URI_RE.test(url)
}

function dataUriPayloadLength(url) {
  return url.slice(url.indexOf(',') + 1).length
}

function isAnthropicImageBlock(block) {
  return block?.type === 'image'
}

function hasAnthropicImage(block) {
  return block?.type === 'tool_result'
    && Array.isArray(block.content)
    && block.content.some(isAnthropicImageBlock)
}

function isOpenAIChatImageBlock(block) {
  return block?.type === 'image_url' && isEvictableDataUri(extractImageUrl(block))
}

function isResponsesImageBlock(block) {
  return (block?.type === 'input_image' || block?.type === 'image_url')
    && isEvictableDataUri(extractImageUrl(block))
}

function isResponsesToolOutput(item) {
  return item?.type === 'function_call_output' || item?.type === 'custom_tool_call_output'
}

function isResponsesUserMessage(item) {
  return (item?.type === undefined || item?.type === 'message')
    && item?.role === 'user'
    && Array.isArray(item.content)
}

function computeEvictCount(turnCount, keepRecent, batchSize) {
  const eligible = turnCount - keepRecent
  if (eligible <= 0) return 0
  const batch = Number.isInteger(batchSize) && batchSize > 0 ? batchSize : DEFAULT_BATCH_SIZE
  return Math.floor(eligible / batch) * batch
}

// Map<tool_use_id | tool_call_id, file_path> so the notice can name what was dropped.
function buildMessagesPathIndex(messages) {
  const index = new Map()
  for (const msg of messages) {
    if (msg?.role !== 'assistant') continue
    if (Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (block?.type !== 'tool_use' || typeof block.id !== 'string' || !block.id) continue
        const path = pickFilePath(block.input)
        if (path) index.set(block.id, path)
      }
    }
    if (Array.isArray(msg.tool_calls)) {
      for (const tc of msg.tool_calls) {
        if (!tc || typeof tc.id !== 'string' || !tc.id) continue
        const path = pickFilePath(parseArgs(tc.function?.arguments))
        if (path) index.set(tc.id, path)
      }
    }
  }
  return index
}

// Map<call_id, file_path> for OpenAI Responses / Codex CLI input[] items.
function buildResponsesPathIndex(input) {
  const index = new Map()
  for (const item of input) {
    if (!item || (item.type !== 'function_call' && item.type !== 'custom_tool_call')) continue
    if (typeof item.call_id !== 'string' || !item.call_id) continue
    const path = pickFilePath(parseArgs(item.arguments)) || pickFilePath(parseArgs(item.input))
    if (path) index.set(item.call_id, path)
  }
  return index
}

// Named source beats a bare "an image": it tells the agent what to re-read.
function notice(path, chars) {
  const subject = path ? `Image of ${path}` : 'Image'
  return `<tamp-stale-image>\n${subject} dropped — it is older than the most recent turns and images are reloadable.\nIf you still need to see it, re-read the file (or re-take the screenshot).\nDropped: ${chars} base64 characters\n</tamp-stale-image>`
}

function evictMessages(messages, keepRecent, batchSize) {
  const none = { evicted: 0, chars: 0 }
  const imageTurns = []
  let i = 0
  while (i < messages.length) {
    const msg = messages[i]
    if (msg?.role === 'tool') {
      const run = []
      while (i < messages.length && messages[i]?.role === 'tool') {
        const toolMsg = messages[i]
        if (Array.isArray(toolMsg.content) && toolMsg.content.some(isOpenAIChatImageBlock)) {
          run.push(i)
        }
        i += 1
      }
      if (run.length > 0) imageTurns.push(run)
      continue
    }
    if (msg?.role === 'user' && Array.isArray(msg.content)) {
      if (msg.content.some(b => hasAnthropicImage(b) || isOpenAIChatImageBlock(b))) {
        imageTurns.push([i])
      }
    }
    i += 1
  }

  const evictCount = computeEvictCount(imageTurns.length, keepRecent, batchSize)
  if (evictCount <= 0) return none

  const paths = buildMessagesPathIndex(messages)
  const stale = imageTurns.slice(0, evictCount)
  let evicted = 0
  let chars = 0

  for (const turn of stale) {
    for (const mi of turn) {
      const msg = messages[mi]
      if (msg.role === 'tool') {
        const path = paths.get(msg.tool_call_id)
        msg.content = msg.content.map(block => {
          if (!isOpenAIChatImageBlock(block)) return block
          const size = dataUriPayloadLength(extractImageUrl(block))
          evicted += 1
          chars += size
          return { type: 'text', text: notice(path, size) }
        })
      } else {
        msg.content = msg.content.map(block => {
          if (hasAnthropicImage(block)) {
            block.content = block.content.map(sub => {
              if (!isAnthropicImageBlock(sub)) return sub
              const size = typeof sub.source?.data === 'string' ? sub.source.data.length : 0
              evicted += 1
              chars += size
              return { type: 'text', text: notice(paths.get(block.tool_use_id), size) }
            })
            return block
          }
          if (isOpenAIChatImageBlock(block)) {
            const size = dataUriPayloadLength(extractImageUrl(block))
            evicted += 1
            chars += size
            return { type: 'text', text: notice(undefined, size) }
          }
          return block
        })
      }
    }
  }

  return { evicted, chars }
}

function evictResponsesInput(input, keepRecent, batchSize) {
  const none = { evicted: 0, chars: 0 }
  const imageTurns = []
  let i = 0
  while (i < input.length) {
    const item = input[i]
    if (isResponsesToolOutput(item)) {
      const run = []
      while (i < input.length && isResponsesToolOutput(input[i])) {
        const outItem = input[i]
        if (Array.isArray(outItem.output) && outItem.output.some(isResponsesImageBlock)) {
          run.push(i)
        }
        i += 1
      }
      if (run.length > 0) imageTurns.push(run)
      continue
    }
    if (isResponsesUserMessage(item) && item.content.some(isResponsesImageBlock)) {
      imageTurns.push([i])
    }
    i += 1
  }

  const evictCount = computeEvictCount(imageTurns.length, keepRecent, batchSize)
  if (evictCount <= 0) return none

  const paths = buildResponsesPathIndex(input)
  const stale = imageTurns.slice(0, evictCount)
  let evicted = 0
  let chars = 0

  for (const turn of stale) {
    for (const idx of turn) {
      const item = input[idx]
      if (isResponsesToolOutput(item)) {
        const path = paths.get(item.call_id)
        item.output = item.output.map(block => {
          if (!isResponsesImageBlock(block)) return block
          const size = dataUriPayloadLength(extractImageUrl(block))
          evicted += 1
          chars += size
          return { type: 'input_text', text: notice(path, size) }
        })
      } else {
        item.content = item.content.map(block => {
          if (!isResponsesImageBlock(block)) return block
          const size = dataUriPayloadLength(extractImageUrl(block))
          evicted += 1
          chars += size
          return { type: 'input_text', text: notice(undefined, size) }
        })
      }
    }
  }

  return { evicted, chars }
}

export function evictStaleImages(body, { keepRecent = DEFAULT_KEEP_RECENT, batchSize = DEFAULT_BATCH_SIZE } = {}) {
  if (Array.isArray(body?.messages)) {
    return evictMessages(body.messages, keepRecent, batchSize)
  }
  if (Array.isArray(body?.input)) {
    return evictResponsesInput(body.input, keepRecent, batchSize)
  }
  return { evicted: 0, chars: 0 }
}
