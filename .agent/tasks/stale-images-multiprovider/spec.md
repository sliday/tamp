# Task Spec: stale-images-multiprovider

## Metadata
- Task ID: stale-images-multiprovider
- Created: 2026-11-27T02:03:49+00:00
- Frozen: 2026-11-27T02:05:00+00:00
- Repo root: /Users/stas/Playground/tamp
- Working directory at init: /Users/stas/Playground/tamp

## Guidance sources
- `AGENTS.md`
- `CLAUDE.md`
- `LEARNED.md`

## Original task statement
Fix T-10 (RICE #1, score 5.1): Multi-provider stale-images eviction. 1) Extend lib/stale-images.js beyond Anthropic tool_result image blocks to also evict older inline base64 data-URI images in OpenAI Chat / Kimi / Moonshot (messages[].content[] image_url blocks with data:image/...;base64,... in tool or user messages, replacing with type:"text" notice and attributing file path via assistant tool_calls[]) and OpenAI Responses / Codex CLI (input[] function_call_output/custom_tool_call_output output[] and user message content[] input_image blocks with data:image/...;base64,..., grouping contiguous output turns, replacing with type:"input_text" notice, and attributing file path via function_call/custom_tool_call). 2) Preserve 100% of existing Anthropic behavior, leave external http/https image URLs and non-image text blocks untouched, and enforce identical keepRecent + batchSize epoch batching across all providers for prompt-cache prefix stability. 3) Update compress.js so stale-images runs for anthropic, openai, openai-responses, kimi, and moonshot while keeping gemini/unknown shapes as safe no-ops. 4) Add deterministic unit and compressRequest integration tests in test/stale-images.test.js covering all providers, path attribution, external URL preservation, contiguous Responses turn grouping, epoch batching, and Gemini safe no-op.

## Acceptance criteria

- **AC1 (Anthropic parity):** `evictStaleImages(body, opts)` and `compressRequest(..., anthropic)` preserve 100% of existing Anthropic `tool_result` image eviction behavior:
  - Detects `type: 'image'` sub-blocks inside `type: 'tool_result'` array `content` on `role === 'user'` messages.
  - Counts `chars` as `typeof sub.source?.data === 'string' ? sub.source.data.length : 0`.
  - Attributes file paths from preceding/present `role === 'assistant'` `content[]` `tool_use` blocks matching `tool_result.tool_use_id` (checking `file_path`, `path`, `filePath`, `filename` in order).
  - Replaces each evicted image sub-block with `{ type: 'text', text: notice(path, chars) }` using the exact existing `<tamp-stale-image>...</tamp-stale-image>` format.
  - Returns `{ evicted, chars }`; returns `{ evicted: 0, chars: 0 }` when nothing is evicted.
  - All 10 existing tests in `test/stale-images.test.js` remain unchanged and pass.

- **AC2 (Inline base64 data-URI detection & external URL preservation):** For OpenAI Chat (`image_url`) and OpenAI Responses (`input_image` or `image_url`) image blocks:
  - A block is evictable if and only if its URL string (supporting both `block.image_url` as a string and `block.image_url.url` as a string) matches `/^data:image\/[^;,]+;base64,/i`.
  - `chars` is measured strictly as the base64 payload length after the comma (`url.slice(url.indexOf(',') + 1).length`).
  - External `http://` / `https://` URLs, non-image data URIs (e.g., `data:text/plain;base64,...`), non-base64 data URIs (e.g., `data:image/svg+xml,...`), `file_id`-only `input_image` blocks, and malformed/non-string URLs are NOT evictable, do NOT count toward image-bearing turn counts, and remain untouched in place.

- **AC3 (OpenAI Chat / Kimi / Moonshot eviction on `body.messages[]`):**
  - Identifies image-bearing turns across `body.messages[]`:
    - Each `role === 'user'` message whose `Array.isArray(msg.content)` contains ≥1 Anthropic `tool_result` image block OR ≥1 evictable base64 `image_url` block counts as its own single turn.
    - Contiguous runs of `role === 'tool'` messages (consecutive elements in `body.messages[]` with `msg?.role === 'tool'`, matching `findLatestContiguousGroup` in `providers.js`) where ≥1 message in the run has `Array.isArray(msg.content)` containing ≥1 evictable base64 `image_url` block count as a **single** turn; all image-bearing tool messages in that run are evicted together when that turn is evicted.
    - Non-`tool` messages (`user`, `assistant`, `system`, `developer`) break any contiguous `role === 'tool'` run.
  - Replaces each evicted `image_url` block with `{ type: 'text', text: notice(path, chars) }`, leaving sibling `text`, `thinking`, `partial`, external `image_url`, and non-array string `content` untouched.
  - Attributes `path` for `role === 'tool'` messages by matching `msg.tool_call_id` against `role === 'assistant'` `tool_calls[]` (`tc.id`), safely parsing `tc.function?.arguments` (JSON string or plain object) for `file_path`, `path`, `filePath`, `filename`. Malformed JSON arguments never throw and gracefully fall back to unattributed notice (`Image dropped — ...`).
  - User-attached direct `image_url` blocks (without a `tool_call_id`) emit the unattributed notice (`Image dropped — ...`).

- **AC4 (OpenAI Responses / Codex CLI eviction on `body.input[]`):**
  - When `Array.isArray(body?.input)` (and `body.messages` is not an array), identifies image-bearing turns across `body.input[]`:
    - Contiguous runs of `function_call_output` / `custom_tool_call_output` items (matching `isResponsesToolOutput` in `providers.js`) where ≥1 item in the run has `Array.isArray(item.output)` containing ≥1 evictable base64 `input_image` or `image_url` block count as a **single** turn; all image-bearing output items in that run are evicted together when that turn is evicted.
    - Each user message item (`(item?.type === undefined || item?.type === 'message') && item?.role === 'user'` with `Array.isArray(item.content)`) containing ≥1 evictable base64 `input_image` or `image_url` block counts as its own single turn (and breaks any contiguous tool-output run).
    - All other item types (`function_call`, `custom_tool_call`, `reasoning`, assistant messages, etc.) break contiguous tool-output runs and are never treated as image-bearing turns.
  - Replaces each evicted image block in `body.input[]` with `{ type: 'input_text', text: notice(path, chars) }` (using `input_text`, not `text`), leaving sibling `input_text` blocks, string `output`, external image URLs, and `file_id`-only image blocks untouched.
  - Attributes `path` for `function_call_output` / `custom_tool_call_output` items by matching `item.call_id` against `function_call` / `custom_tool_call` items in `body.input[]`, safely parsing `item.arguments` and `item.input` (JSON string or plain object) for `file_path`, `path`, `filePath`, `filename`. Malformed JSON or freeform raw `custom_tool_call.input` strings never throw and gracefully fall back to unattributed notice.

- **AC5 (Unified `keepRecent` + `batchSize` epoch batching):**
  - All supported providers share the identical epoch-batching calculation with defaults `keepRecent = 2` and `batchSize = 1`:
    - `eligible = imageTurns.length - keepRecent`
    - `batch = Number.isInteger(batchSize) && batchSize > 0 ? batchSize : 1`
    - `evictCount = eligible > 0 ? Math.floor(eligible / batch) * batch : 0`
  - When `evictCount <= 0`, `body` is not mutated and `{ evicted: 0, chars: 0 }` is returned.
  - Within an epoch (between multiples of `batchSize`), previously processed prefix messages/items remain byte-identical as new turns arrive, across Anthropic, OpenAI Chat, and OpenAI Responses.

- **AC6 (`compress.js` multi-provider wiring & safe no-ops):**
  - `compress.js` defines `STALE_IMAGES_PROVIDERS = new Set(['anthropic', 'openai', 'openai-responses', 'kimi', 'moonshot'])` and widens the `stale-images` stage guard from `provider.name === 'anthropic'` to `STALE_IMAGES_PROVIDERS.has(provider.name)`.
  - `stale-images` continues to execute after `provider.apply(body, targets)` and memo persistence so target extraction never sees eviction notices.
  - `gemini` requests (via `compressRequest(..., gemini)`) and unknown/empty body shapes (`null`, `undefined`, `{}`, `{ contents: [...] }`) are safe no-ops: `evictStaleImages` returns `{ evicted: 0, chars: 0 }` without mutating input, and `compressRequest` returns `staleImages: null`.

- **AC7 (Deterministic test coverage & regression gate):**
  - All 10 existing tests in `test/stale-images.test.js` remain intact and pass.
  - `test/stale-images.test.js` adds deterministic unit and `compressRequest` integration tests covering:
    - OpenAI Chat `tool` + `user` messages (both `{ url }` and string `image_url`), contiguous `tool` turn grouping (including mixed image + text tool messages), path attribution (`file_path`/`path`/`filePath`/`filename`), and malformed JSON `arguments` safety.
    - Kimi and Moonshot via `compressRequest` (including preserving Kimi `thinking`/`partial` blocks).
    - OpenAI Responses / Codex CLI (`function_call_output`, `custom_tool_call_output`, and user `message` items), contiguous output turn grouping, `{ type: 'input_text' }` replacement, and path attribution via `function_call` + `custom_tool_call` (JSON and freeform non-JSON safety).
    - External `http://` / `https://`, non-base64 data URI, non-image data URI, and `file_id`-only image preservation (neither evicted nor counted as image turns).
    - Epoch batching (`keepRecent` + `batchSize`) prefix stability on both OpenAI Chat and OpenAI Responses.
    - Gemini via `compressRequest` and unknown/empty body shapes returning no-op (`staleImages: null` / `{ evicted: 0, chars: 0 }`) without mutation.
  - Both `node --test test/stale-images.test.js` and full `npm test` pass with zero failures.

## Constraints
- **Stack:** Plain Node.js ESM JavaScript only — no TypeScript, no build step, no new external dependencies.
- **File scope:** Edit strictly `lib/stale-images.js`, `compress.js`, and `test/stale-images.test.js`. Do not modify `metadata.js`, `providers.js`, `lib/path-extract.js`, `lib/stale-inputs.js`, or any other production/test file.
- **Stage contract:** Keep `stale-images` opt-in and lossy (`metadata.js` and the 1–9 level ladder untouched).
- **Minimal diff:** Avoid unrelated reformatting or comment churn outside modified logic.
- **Git hygiene (per `AGENTS.md` / `LEARNED.md`):** Never commit or push directly to `main`.

## Non-goals
- Gemini (`body.contents[].parts[].inlineData`) image eviction (explicitly kept as a safe no-op in this task).
- Changing the `<tamp-stale-image>` notice wording or adding pixel-dimension/token estimation to `stale-images`.
- Refactoring `lib/path-extract.js` or `lib/stale-inputs.js` to share internal helpers with `lib/stale-images.js` (file scope is strictly limited to `lib/stale-images.js`, `compress.js`, and `test/stale-images.test.js`).
- Evicting external `http://`/`https://` image URLs or `file_id`-referenced images.
- Modifying `metadata.js`, `config.js`, CLI flags, or proxy routing in `index.js`.

## Narrow ambiguity resolutions & assumptions
1. **Contiguous `role: 'tool'` / Responses output run containing interleaved text-only tool results:** If a parallel tool-call turn produces `[tool(img1), tool(text), tool(img2)]` (or `[function_call_output(img1), function_call_output(text), function_call_output(img2)]`), the entire contiguous run of `role === 'tool'` messages (or `isResponsesToolOutput` items) forms **one** turn. If the run contains ≥1 evictable image across its items, it contributes 1 entry to `imageTurns`; if it contains 0 evictable images, it contributes 0 entries.
2. **Mixed Anthropic + OpenAI Chat blocks in `body.messages[]`:** A single `messages[]` walker handles both Anthropic `tool_result` (`type: 'image'`) and OpenAI Chat (`type: 'image_url'` base64 data URI) shapes without needing a provider parameter on `evictStaleImages(body, opts)`, keeping the exported signature backwards-compatible.
3. **Responses user message `type` field:** OpenAI Responses user messages may appear as `{ type: 'message', role: 'user', content: [...] }` or `{ role: 'user', content: [...] }` (without `type`). Both are matched (`(item.type === undefined || item.type === 'message') && item.role === 'user'`).
4. **Responses image block `type` variants:** Both `type: 'input_image'` (canonical Responses API) and `type: 'image_url'` (compat) inside `body.input[]` arrays are recognized when they carry a matching base64 `data:image/...;base64,...` URL in `block.image_url` (string) or `block.image_url.url` (string), and both are replaced with `{ type: 'input_text', text: notice(path, chars) }`.
5. **Path field priority:** Consistent with `lib/path-extract.js`, path lookup checks `['file_path', 'path', 'filePath', 'filename']` in order and accepts the first non-empty string. For `custom_tool_call`, `item.arguments` is checked first and `item.input` second.
6. **Precedence if both `body.messages` and `body.input` exist:** Check `Array.isArray(body?.messages)` first, then `Array.isArray(body?.input)`, matching `lib/stale-inputs.js`.

## Verification plan
- **Build:** N/A (plain Node.js ESM, no build step).
- **Unit & integration tests:**
  - Targeted suite: `node --test test/stale-images.test.js`
  - Full repo test & retrieval gate: `npm test`
- **Lint / static sanity:**
  - Verify modified files strictly match allowed set (`git diff --name-only`).
  - Confirm all 10 original test cases in `test/stale-images.test.js` are unmodified.
- **Manual checks:**
  - Inspect `compress.js` diff to confirm `STALE_IMAGES_PROVIDERS` matches `STALE_INPUTS_PROVIDERS` and `stale-images` remains post-`apply`/post-memo.
  - Inspect `lib/stale-images.js` to confirm no uncaught `JSON.parse` paths and no external URL mutation.
