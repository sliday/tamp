# Evidence Bundle: stale-images-multiprovider

## Summary
- Overall status: PASS
- Last updated: 2026-11-27T04:08:00+00:00
- Branch: `feat/stale-images-multiprovider` (base commit `66d2560`)
- Changed files: `lib/stale-images.js`, `compress.js`, `test/stale-images.test.js`

## Acceptance criteria evidence

### AC1 — Anthropic parity
- Status: PASS
- Proof:
  - `lib/stale-images.js` preserves Anthropic `tool_result` `type: 'image'` detection on `role === 'user'` messages, `chars` measurement via `typeof sub.source?.data === 'string' ? sub.source.data.length : 0`, `{ type: 'text', text: notice(path, chars) }` replacement with exact `<tamp-stale-image>...</tamp-stale-image>` wording, and `{ evicted, chars }` return contract (`{ evicted: 0, chars: 0 }` on no-op).
  - Path lookup (`pickFilePath`) checks `['file_path', 'path', 'filePath', 'filename']` in order on `role === 'assistant'` `content[]` `tool_use` blocks matching `tool_result.tool_use_id`.
  - All 10 pre-existing Anthropic tests in `test/stale-images.test.js` remain unmodified and pass, plus an added `filename` parity test (`raw/test-unit.txt`).
- Gaps:
  - None.

### AC2 — Inline base64 data-URI detection & external URL preservation
- Status: PASS
- Proof:
  - `lib/stale-images.js` (`BASE64_IMAGE_DATA_URI_RE = /^data:image\/[^;,]+;base64,/i`, `extractImageUrl`, `isEvictableDataUri`, `dataUriPayloadLength`) supports both `block.image_url` string and `block.image_url.url` string forms and computes `chars` strictly via `url.slice(url.indexOf(',') + 1).length`.
  - External `http://` / `https://` URLs, non-image data URIs (`data:text/plain;base64,...`), non-base64 data URIs (`data:image/svg+xml,...`), `file_id`-only `input_image` blocks, and malformed/non-string URLs are rejected by `isEvictableDataUri`, never counted toward image-bearing turns, and left untouched in place.
  - Verified by `stale-images — external URLs & non-evictable blocks preserved` and `stale-images — OpenAI Chat / Kimi / Moonshot` tests in `test/stale-images.test.js` (`raw/test-unit.txt`).
- Gaps:
  - None.

### AC3 — OpenAI Chat / Kimi / Moonshot eviction on `body.messages[]`
- Status: PASS
- Proof:
  - `lib/stale-images.js` (`evictMessages`, `buildMessagesPathIndex`) counts each image-bearing `role === 'user'` message as its own turn and groups contiguous `role === 'tool'` runs (including interleaved text-only tool messages) with ≥1 evictable base64 `image_url` block into a single turn; any non-`tool` role (`user`, `assistant`, `system`, `developer`) breaks the run.
  - Evicted `image_url` blocks are replaced with `{ type: 'text', text: notice(path, chars) }`, preserving sibling `text`, `thinking`, `partial`, external `image_url`, and string `content`.
  - Path attribution matches `msg.tool_call_id` against assistant `tool_calls[].id`, safely parsing `tc.function?.arguments` (JSON string or plain object) via `try/catch` for `file_path`, `path`, `filePath`, `filename`; malformed JSON and user-attached images fall back safely to unattributed `Image dropped — ...`.
  - Verified by unit and `compressRequest` integration tests for `openai`, `kimi`, and `moonshot` in `test/stale-images.test.js` (`raw/test-unit.txt`, `raw/test-integration.txt`).
- Gaps:
  - None.

### AC4 — OpenAI Responses / Codex CLI eviction on `body.input[]`
- Status: PASS
- Proof:
  - `lib/stale-images.js` (`evictResponsesInput`, `buildResponsesPathIndex`, `isResponsesToolOutput`, `isResponsesUserMessage`, `isResponsesImageBlock`) handles `body.input[]` when `body.messages` is not an array: groups contiguous `function_call_output` / `custom_tool_call_output` runs with ≥1 evictable `input_image` or `image_url` block as a single turn, counts user messages (`(item?.type === undefined || item?.type === 'message') && item?.role === 'user'`) as individual turns, and breaks contiguous runs on all other item types (`function_call`, `custom_tool_call`, `reasoning`, assistant messages, etc.).
  - Replaces evicted image blocks in `body.input[]` with `{ type: 'input_text', text: notice(path, chars) }`, leaving sibling `input_text`, string `output`, external URLs, and `file_id`-only blocks untouched.
  - Attributes paths by matching `item.call_id` against `function_call` / `custom_tool_call` items, checking `arguments` then `input` (JSON string or plain object) with safe fallback on malformed JSON or raw freeform `custom_tool_call.input` strings.
  - Verified by unit and `compressRequest` integration tests for `openaiResponses` in `test/stale-images.test.js` (`raw/test-unit.txt`, `raw/test-integration.txt`).
- Gaps:
  - None.

### AC5 — Unified `keepRecent` + `batchSize` epoch batching
- Status: PASS
- Proof:
  - `lib/stale-images.js` (`computeEvictCount`) uses the identical epoch formula (`eligible = turnCount - keepRecent`, `batch = Number.isInteger(batchSize) && batchSize > 0 ? batchSize : 1`, `evictCount = eligible > 0 ? Math.floor(eligible / batch) * batch : 0`) with defaults `keepRecent = 2`, `batchSize = 1` across both `evictMessages` and `evictResponsesInput`, returning `{ evicted: 0, chars: 0 }` without mutating `body` when `evictCount <= 0`.
  - Byte-identical prefix stability across epochs (`keepRecent = 2`, `batchSize = 3`) verified on Anthropic, OpenAI Chat, and OpenAI Responses in `test/stale-images.test.js` (`raw/test-unit.txt`).
- Gaps:
  - None.

### AC6 — `compress.js` multi-provider wiring & safe no-ops
- Status: PASS
- Proof:
  - `compress.js` defines `STALE_IMAGES_PROVIDERS = new Set(['anthropic', 'openai', 'openai-responses', 'kimi', 'moonshot'])` and guards `stale-images` with `STALE_IMAGES_PROVIDERS.has(provider.name)` after `provider.apply(body, targets)` and replay memo persistence.
  - `gemini` requests via `compressRequest(..., gemini)` return `staleImages: null` without mutating `body.contents`, and `evictStaleImages` on `null`, `undefined`, `{}`, and `{ contents: [...] }` returns `{ evicted: 0, chars: 0 }` with zero mutation (`raw/test-unit.txt`, `raw/test-integration.txt`).
- Gaps:
  - None.

### AC7 — Deterministic test coverage & regression gate
- Status: PASS
- Proof:
  - All 10 existing Anthropic tests in `test/stale-images.test.js` remain unmodified and pass; 14 new deterministic unit and `compressRequest` integration tests pass (`24/24` across `9` suites).
  - Full regression suite `npm test` passed `1015/1015` tests across `234` suites plus `bench/retrieval-eval.js` `PASS` (mean NDCG@10 `0.931`, recall `100.0%`, definition survival `100.0%`).
  - Proxy smoke test `node smoke.js` passed all 6 checks (`raw/test-unit.txt`, `raw/test-integration.txt`, `raw/lint.txt`).
- Gaps:
  - None.

## Commands run
- `node --version` -> `v22.17.0`
- `node --check lib/stale-images.js compress.js test/stale-images.test.js` -> exit 0
- `node --test test/stale-images.test.js` -> exit 0 (24/24 pass, 9 suites)
- `node --test test/stale-images.test.js test/stale-inputs.test.js` -> exit 0 (49/49 pass, 15 suites)
- `npm test` -> exit 0 (1015/1015 pass, 234 suites; `bench/retrieval-eval.js` PASS)
- `node smoke.js` -> exit 0 (`All checks passed!`)
- `git status --short` & `git diff --name-only` & `git diff --stat` -> exit 0 (strictly 3 scoped files changed)

## Raw artifacts
- `.agent/tasks/stale-images-multiprovider/raw/build.txt`
- `.agent/tasks/stale-images-multiprovider/raw/lint.txt`
- `.agent/tasks/stale-images-multiprovider/raw/test-unit.txt`
- `.agent/tasks/stale-images-multiprovider/raw/test-integration.txt`

## Known gaps
- None.
