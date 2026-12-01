# Tamp

**Token compression proxy for coding agents.** 52.6% fewer input tokens, 60-70% combined with output compression. Zero code changes. Works with Claude Code, Codex CLI, opencode, Aider, Cursor, Cline, Windsurf, 🦞 [OpenClaw](https://openclaw.app), and any OpenAI-compatible agent.

```
npx @sliday/tamp
```

### Claude Code

```bash
# Install the plugin (auto-starts Tamp each session)
claude plugin marketplace add sliday/claude-plugins
claude plugin install tamp@sliday
```

The plugin adds `/tamp:status` and `/tamp:config` commands. It auto-starts Tamp but does not route traffic. Point Claude Code at Tamp once by adding to `~/.claude/settings.json`:

```json
{ "env": { "ANTHROPIC_BASE_URL": "http://localhost:7778" } }
```

That line makes Claude Code depend on Tamp. Run `tamp install-service` in the same sitting so the proxy is up at every login, and keep `~/.claude/settings.json.backup` until you trust the setup. To undo, delete the `ANTHROPIC_BASE_URL` key.

### 🦞 OpenClaw

```bash
TAMP_STAGES=minify,toon,strip-lines,whitespace,dedup,diff,prune tamp -y
```

Set provider to `http://localhost:7778` → done. Full guide: [docs/openclaw-setup.md](docs/openclaw-setup.md)

## How It Works

```
Claude Code ──► Tamp (localhost:7778) ──► Anthropic API
Aider/Cursor ──►          │          ──► OpenAI API
Gemini CLI ────►          │          ──► Google AI API
```

Auto-detects API format, compresses tool output, forwards upstream. Error results skipped. JSON minified, arrays encoded columnarly, text/code normalized or semantically compressed.

**Compression Stages** (10 enabled by default in `balanced` / L5):

| Stage | What |
|-------|------|
| `cmd-strip` | Strip ANSI escapes, spinners, and passing-run noise (`npm`, `pnpm`/`bun`, `pip`, `cargo`, `docker`, `prisma`, `terraform`, `git`, `pytest`, `jest`, `vitest`, `node --test`, `go test`, `wget`/`curl`) |
| `minify` | Strip JSON whitespace |
| `toon` | Columnar array encoding |
| `strip-lines` | Remove line-number prefixes |
| `whitespace` | Collapse blank lines |
| `llmlingua` | Neural text compression (prose only; verbatim-critical guard skips paths/JSON/SHAs) |
| `dedup` | Replace duplicates with refs |
| `diff` | Replace similar re-reads with diffs |
| `read-diff` | Session-scoped unified diff for file re-reads across Anthropic, OpenAI Chat, OpenAI Responses (Codex), and Kimi |
| `prune` | Remove low-value npm/lockfile metadata |

**Opt-in stages** (10 extra stages, 20 total):
- `strip-comments` — Remove code comments (preserves directives, CSS hex colors, JS private fields)
- `textpress` — LLM semantic compression via Ollama or OpenRouter (guarded by verbatim-critical check)
- `foundation-models` — Apple Intelligence on-device neural compression (macOS 15+, Apple Silicon, 100% local)
- `graph` — Session-scoped dedup across requests (works on any coding agent — Codex, Claude Code, Aider — up to -99% per repeat block)
- `br-cache` — Disk-backed Brotli store (`~/.cache/tamp/br/`) for large tool results (>8 KB), enabling cross-turn rehydration
- `disclosure` — 3-tier summary for >32 KB tool results with `<tamp-ref:v1:...>` on-demand rehydration (bypassed on dangerous tasks)
- `bm25-trim` — Query-aware code-block BM25 line ranker for >64 KB tool results (bypassed on dangerous tasks)
- `px-render` — Renders dense 4–64 KB tool results as PNG image blocks via [pxpipe](https://github.com/teamchong/pxpipe) with a verbatim identifier factsheet (model-gated to vision-legible models like Fable 5; see `docs/notes-px-render.md`)
- `stale-inputs` — Prunes payloads from `tool_use.input` in older turns while keeping call headers (measured 18% on realistic sessions)
- `stale-images` — Evicts base64 images from older turns while keeping the newest turns (~4%)

`stale-inputs` and `stale-images` rewrite older turns, which invalidates the prompt cache. Both stay opt-in for that reason; set `TAMP_STALE_BATCH_SIZE` (e.g. `8`) to evict in quantized epochs instead of every turn, and watch live `cacheHitRate` in `tamp status` / `/health`. See `reports/magic-compact-review.md`.

### LLMLingua sidecar

The `llmlingua` stage is enabled by default but requires a Python sidecar running on port 8788.

Tamp auto-starts the sidecar when [`uv`](https://docs.astral.sh/uv/) is installed. Manual starts for all other cases:

```bash
uv run --with fastapi --with uvicorn --with llmlingua \
  uvicorn server:app --host 127.0.0.1 --port 8788 \
  --app-dir "$(npm root -g)/@sliday/tamp/sidecar"

curl -s http://localhost:8788/health # Verify: {"status":"ok","model_loaded":true}

tamp stop && tamp -y # restart Tamp, health endpoint will show `sidecar: ok`
```

**What it will not touch.** LLMLingua-2 paraphrases, and a paraphrased file path is a broken file path. At the default rate of 0.7 it turned real command output into this:

| Before | After |
|--------|-------|
| `/Users/x/.config/tamp/tamp.err.log` | `/Users/x./tamp..` |
| `"version":"0.8.17"` | `"version""0.. 17"` |
| `launchctl bootout gui/501/dev.tamp.proxy` | `launchctl bootout gui/501/dev..` |

So Tamp skips the sidecar for any block carrying paths, URLs, JSON separators, hex ids, or semver, and sends only prose. Across Tamp's own benchmark fixtures that guard fires on 92% of text blocks, which is the honest measure of how much `llmlingua` contributes to a coding agent: very little. Keep it for doc-heavy and web-fetch traffic, drop it if you want a fully lossless pipeline:

```bash
TAMP_STAGES=cmd-strip,minify,toon,strip-lines,whitespace,dedup,diff,read-diff,prune tamp -y
```

## Quick Start

```bash
# Option A: One-line installer
curl -fsSL https://tamp.dev/setup.sh | bash

# Option B: Manual
npx @sliday/tamp
export ANTHROPIC_BASE_URL=http://localhost:7778   # Claude Code
export OPENAI_API_BASE=http://localhost:7778/v1   # Aider, Cline
```

Use your agent as normal — Tamp compresses silently.

### Codex CLI

Codex CLI reads its upstream from `~/.codex/config.toml`, not an env var. Add a custom provider:

```toml
model_provider = "tamp"

[model_providers.tamp]
name = "Tamp Proxy"
base_url = "http://localhost:7778/v1"
env_key = "OPENAI_API_KEY"
wire_api = "responses"
```

Then `export OPENAI_API_KEY=sk-...` and run `codex` or `codex exec "..."` as usual. Tamp routes `/v1/responses` through the `openai-responses` adapter and compresses every `function_call_output` and `custom_tool_call_output` block, including outputs carried as `input_text` content arrays.

**ChatGPT Plus / Pro subscription.** If you sign in with `codex login` instead of using an API key, add this line to `~/.codex/config.toml`:

```toml
openai_base_url = "http://localhost:7778/v1"
```

Tamp detects OAuth bearer tokens and routes them to `chatgpt.com/backend-api/codex` automatically, so your ChatGPT Plus/Pro subscription keeps paying for inference while Tamp compresses every tool result in flight. Verified against `codex-cli 0.146.0`.

One transport caveat: Codex 0.146 opens a WebSocket to `<base>/responses` first. Tamp proxies HTTP only, so it answers that upgrade with `501` and Codex falls back to its HTTPS transport. Expect a handful of `failed to connect to websocket` lines in the log; the session then runs normally.

### Cursor

1. Start Tamp: `npx @sliday/tamp -y`
2. Open Cursor → **Settings** (`⌘,`) → **Models**
3. Scroll to **OpenAI API Key**, paste your `sk-...` key
4. Click **"Override OpenAI Base URL"**, paste `http://localhost:7778/v1`
5. Click **Verify**, then enable any OpenAI-family model (`gpt-4o`, `gpt-5-codex`, etc.)
6. Use Cursor as normal — Tamp compresses every tool call

> **Cursor Pro subscription caveat.** Cursor's bundled `cursor-*`, `composer-*`, `claude-*`, and `gpt-*` models are routed through Cursor's own servers (`api2.cursor.sh`) regardless of the "Override OpenAI Base URL" setting — Tamp cannot intercept them. Compression only applies when you (a) bring your own OpenAI key and (b) select a model Cursor treats as external (e.g. an unbundled `gpt-4o` with BYOK, or a custom model name via a public tunnel).

### opencode

opencode **silently ignores** `OPENAI_API_BASE` / `OPENAI_BASE_URL`. Configure base URLs per provider in `~/.config/opencode/opencode.json`:

```json
{
  "provider": {
    "anthropic":  { "options": { "baseURL": "http://localhost:7778" } },
    "openai":     { "options": { "baseURL": "http://localhost:7778/v1" } },
    "openrouter": { "options": { "baseURL": "http://localhost:7778/v1/openrouter" } },
    "opencode":   { "options": { "baseURL": "http://localhost:7778/v1/zen" } }
  }
}
```

Restart opencode. Tamp's adapter table routes each provider to the correct upstream.

### Kimi Code

Config lives at `~/.kimi-code/config.toml` (not `~/.kimi/`), and the provider table is named after the managed provider:

```toml
[providers."managed:kimi-code"]
base_url = "http://localhost:7778/kimi/coding/v1"

# Moonshot API key instead of a subscription:
[providers.moonshot]
base_url = "http://localhost:7778/moonshot/v1"
```

> **Read this before you edit that file.** Kimi Code stores its OAuth token under a key derived from the provider environment, and `base_url` is part of that key. Change the URL and the CLI loses the token it already has:
>
> ```
> No token for "kimi-code-env-92f579c50dab5f50". Run /login to authenticate.
> ```
>
> Every running agent fails at once, including background ones. Run `/login` in Kimi after the edit to re-authenticate under the new key, or leave `base_url` alone and accept no compression on Kimi. Restoring the original URL restores the original token.

An API-key Moonshot setup has no such problem; only the OAuth subscription path is affected.

### VS Code

#### Cline (recommended)

1. Install [Cline](https://marketplace.visualstudio.com/items?itemName=saoudrizwan.claude-dev) from the VS Code marketplace
2. Start Tamp: `npx @sliday/tamp -y`
3. Click the Cline icon in the activity bar → **Settings** (⚙️)
4. **API Provider**: `OpenAI Compatible`
5. **Base URL**: `http://localhost:7778/v1`
6. **API Key**: your `sk-...`
7. **Model ID**: `gpt-4o`, `claude-sonnet-4-5`, or any model your key supports

Cline talks directly to the configured base URL for every request — works seamlessly through Tamp.

#### Continue

1. Install [Continue](https://marketplace.visualstudio.com/items?itemName=Continue.continue)
2. Start Tamp: `npx @sliday/tamp -y`
3. Open `~/.continue/config.json` and add:

```json
{
  "models": [
    {
      "title": "GPT-4o (via Tamp)",
      "provider": "openai",
      "model": "gpt-4o",
      "apiKey": "sk-...",
      "apiBase": "http://localhost:7778/v1"
    }
  ]
}
```

#### GitHub Copilot

Copilot does not expose a base URL setting and routes everything through GitHub's servers. Tamp **cannot** intercept Copilot traffic. Use Cline or Continue instead if you want compression in VS Code.

## Configuration

Run `tamp init` to create `~/.config/tamp/config`. All variables work via env or config file.

### Compression levels

One knob, nine stops. The 1–9 ladder is prefix-preserving (each level adds stages on top of the previous), so you can dial compression up or down without reasoning about individual stages.

| Level | Stages (cumulative) | Lossy | Expected savings | Preset alias |
|---|---|---|---|---|
| 1 | minify | — | ~15% | — |
| 2 | + whitespace, strip-lines | — | ~25% | — |
| 3 | + cmd-strip | — | ~35% | — |
| 4 | + toon, dedup, diff | — | ~45% | `conservative` |
| 5 | + llmlingua, read-diff, prune | yes | ~53% | **`balanced` (default)** |
| 6 | + strip-comments | yes | ~58% | — |
| 7 | + textpress, br-cache | yes | ~62% | — |
| 8 | + disclosure, bm25-trim | yes | ~67% | `aggressive` |
| 9 | + graph, foundation-models | yes | ~72% | `max` |

Three interchangeable ways to pick a level:

```bash
tamp --level 7              # CLI flag
TAMP_LEVEL=7 tamp           # Environment variable
tamp settings               # Interactive slider (+ advanced stage picker)
```

Precedence: `--level` > `TAMP_LEVEL` > config file > preset alias > default (`balanced` / L5). Setting `TAMP_STAGES` explicitly still wins over any level — the banner will show the full stage list instead of the Level line.

### Compression Presets

The named presets are aliases of levels and still work unchanged:

| Preset | Level | Savings | Description |
|--------|-------|---------|-------------|
| `conservative` | L4 | 45-50% | Lossless only (no neural) |
| `balanced` (default) | L5 | 52-58% | Default, includes LLMLingua and `read-diff` |
| `aggressive` | L8 | 65-72% | Maximum, lossy stages enabled |
| `recommended` | — | 63-80% | Best measured savings/quality trade-off (`aggressive` minus `llmlingua`; pair with `TAMP_MIN_SIZE=1024`) |

```bash
# Use a preset
export TAMP_COMPRESSION_PRESET=balanced

# Or override specific stages
TAMP_COMPRESSION_PRESET=balanced
TAMP_STAGES=minify,toon  # Override preset
```

### Output Compression — Caveman Mode

Task-type-aware output compression. Tamp classifies each request as `safe` (typo fixes, env var changes, doc updates) or `dangerous` (security, debug, refactor) and injects matching rules into the last user message before forwarding. Cache-safe — the prefix stays untouched so prompt caching keeps working.

**Opt in** (default is `off` — zero behavior change unless you flip the switch):

```bash
export TAMP_OUTPUT_MODE=balanced  # off | conservative | balanced | aggressive
export TAMP_AUTO_DETECT_TASK_TYPE=true  # default; set to false to force 'complex'
```

**Mode behavior:**
- **off** *(default)*: No injection. Pass-through.
- **conservative**: Professional but concise for all tasks (40-50% output savings).
- **balanced**: Terse on safe tasks, full output on dangerous (65-75% on safe).
- **aggressive**: Minimal caveman-style (75-85% on safe, partial on dangerous).

Supported on all providers: Anthropic, OpenAI Chat, OpenAI Responses (Codex), Gemini.

### Other Settings

| Variable | Default | Description |
|----------|---------|-------------|
| `TAMP_PORT` | `7778` | Listen port |
| `TAMP_HOST` | `127.0.0.1` | Bind address. Loopback by default; set `0.0.0.0` to expose beyond the local machine (e.g. in a container) |
| `TAMP_UPSTREAM` | `https://api.anthropic.com` | Anthropic (default) upstream |
| `TAMP_UPSTREAM_OPENAI` | `https://api.openai.com` | Upstream for OpenAI-compatible routes (`/v1/chat/completions`, `/v1/responses`) |
| `TAMP_UPSTREAM_GEMINI` | `https://generativelanguage.googleapis.com` | Upstream for Gemini (`generateContent`) routes |
| `TAMP_UPSTREAM_KIMI` | `https://api.kimi.com` | Upstream for Kimi Code routes |
| `TAMP_UPSTREAM_MOONSHOT` | `https://api.moonshot.cn` | Upstream for Moonshot OpenAI-compatible routes |
| `TAMP_UPSTREAM_CHATGPT` | `https://chatgpt.com` | Upstream for Codex CLI ChatGPT Plus/Pro OAuth routing |
| `TAMP_UPSTREAM_TIMEOUT` | `0` | Upstream socket idle timeout in ms (`0` = disabled) |
| `TAMP_MIN_SIZE` | `200` | Min content size (chars) |
| `TAMP_MAX_BODY` | `10485760` | Max request body (bytes, 10 MB). Larger bodies pass through uncompressed |
| `TAMP_LOG` | `true` | Enable logging |
| `TAMP_LOG_FILE` | *(none)* | Append logs to this file path, in addition to stderr |
| `TAMP_CACHE_SAFE` | `true` | Compress newest only (prompt-cache safe) |
| `TAMP_REPLAY` | `true` | Re-send older tool results exactly as Tamp first sent them (savings persist, cache prefix stays stable, secrets stay masked) |
| `TAMP_REPLAY_MAX_BYTES` | `67108864` | Memory bound for the replay memo (bytes, 64 MiB). Least recently used entries go first |
| `TAMP_STALE_IMAGE_KEEP_RECENT` | `2` | Number of recent image-bearing turns kept intact by `stale-images` |
| `TAMP_STALE_INPUT_KEEP_RECENT` | `2` | Number of recent tool-call turns kept intact by `stale-inputs` |
| `TAMP_STALE_BATCH_SIZE` | `1` | Epoch batch size for `stale-images`/`stale-inputs` (set e.g. `8` to amortize prompt-cache writes) |
| `TAMP_REDACT` | `true` | Mask secrets in tool output before anything leaves the machine |
| `TAMP_REDACT_MODE` | `mask` | `mask` (replace with marker) or `remove` (delete value) |
| `TAMP_LLMLINGUA_URL` | *(none)* | LLMLingua sidecar URL. Set to `http://localhost:8788` to skip the auto-probe (avoids startup race if sidecar is still loading the model) |

**Recommended setups:**

```bash
# Default (balanced preset = L5)
npx @sliday/tamp

# Conservative (no Python, lossless only)
TAMP_LEVEL=4 npx @sliday/tamp -y

# Aggressive (maximum compression)
TAMP_LEVEL=8 npx @sliday/tamp -y
```

## CLI Tools

### compress-config (New!)

Compress CLAUDE.md and config files by 40-45%:

```bash
# Dry run (preview savings)
tamp compress-config --dry-run ~/.claude/CLAUDE.md

# Compress with backup
tamp compress-config ~/.claude/CLAUDE.md

# Compress multiple files
tamp compress-config ~/.config/tamp/config ~/.claude/CLAUDE.md
```

Inspired by [JuliusBrussee/caveman-compress](https://github.com/JuliusBrussee/caveman).

## Lifecycle

Tamp writes a PID file at `~/.config/tamp/tamp-${port}.pid` on start and cleans it up on graceful shutdown (SIGINT, SIGTERM, SIGHUP). If a terminal dies and leaves the port bound, `tamp -y` will now detect it and print a friendly error instead of a cryptic EADDRINUSE:

```
[tamp] Tamp v0.5.4 already running on :7778 (pid 12345, started 3m ago).
  Run 'tamp stop' to replace it, or set TAMP_PORT=7779 to run alongside it.
```

- `tamp stop` — graceful SIGTERM to the running proxy, falls back to SIGKILL after 2s
- `tamp -y --force` — replace any existing Tamp on the same port in one step (for scripts)

## Installation

```bash
# npx (no install)
npx @sliday/tamp

# npm global
npm install -g @sliday/tamp
tamp
```

### Keep it running

Read this before you point an agent at Tamp permanently. Once `ANTHROPIC_BASE_URL` (or a `config.toml` `base_url`) names `localhost:7778`, that agent talks to nothing when Tamp is down. Every session fails until you start it again.

```bash
tamp install-service   # launchd on macOS, systemd user unit on Linux
tamp status            # confirm it came up
tamp uninstall-service # remove it
```

macOS installs `~/Library/LaunchAgents/dev.tamp.proxy.plist` with `RunAtLoad` and `KeepAlive`, so Tamp starts at login and restarts if it dies. Logs land in `~/.config/tamp/tamp.err.log`.

If you would rather not add a background service, keep the agent on its normal endpoint and start Tamp by hand when you want the savings.

### Verify a global install actually replaced the old one

`npm install -g` writes to `npm config get prefix`, which is not always the directory your shell resolves from. Check the copy you actually run:

```bash
grep '"version"' "$(dirname "$(readlink -f "$(command -v tamp)")")/../package.json"
```

If that disagrees with `npm view @sliday/tamp version`, install into the prefix your PATH uses:

```bash
npm install -g --prefix "$(dirname "$(dirname "$(readlink -f "$(command -v tamp)")")")" @sliday/tamp
```

## Monitoring

Check session stats and live prompt-cache hit rate any time via `tamp status` or the health endpoint:

```bash
tamp status                                 # Live summary incl. cache hit rate
curl -s 'http://localhost:7778/health?text' # Human-readable
# Tamp v0.9.1 | 10 stages active | sidecar: n/a
# Requests: 63 | Blocks: 18
# Tokens saved: 42180 | Chars: 168420/312500 (53.9%)
# Est. savings: $0.1265 (Sonnet $3/Mtok) | $0.6327 (Opus $15/Mtok)
# Cache hit rate: 91.4%

curl -s http://localhost:7778/health # JSON (includes usage, replay, disclosure, redacted, staleImages, staleInputs)
```

Inside Claude Code, run `/tamp:status`.

## Token Savings

Claude Code sends full conversation history on every API call. Tool results accumulate — files, listings, outputs — all re-sent as input tokens.

**With 52.6% average input compression:** Save $0.19–$0.32 per 200-request session (Sonnet/Opus 4.6). Max subscribers get 47% more requests from fixed budgets. See the [v0.9.1 whitepaper PDF](site/whitepaper.pdf) ([web summary](https://tamp.dev/whitepaper-latest)) for full benchmarks.

**Output compression:** Task-type-aware rules reduce output tokens by 65-75% on safe tasks (env vars, typos, docs) while preserving full output for dangerous tasks (security, debugging). Inspired by [JuliusBrussee/caveman](https://github.com/JuliusBrussee/caveman).

**Combined impact:** With Caveman-integrated features, Tamp achieves 60-70% total token savings (input + output) in balanced mode. In the 14-iteration autoresearch fact-retention study, `TAMP_COMPRESSION_PRESET=recommended` paired with `TAMP_MIN_SIZE=1024` reached **79.95% token savings** (62.92% local-only) at **20/20** QA retention.

### Benchmarks & Whitepaper (v0.9.1)

Three complementary harnesses measure Tamp honestly:

- **Live micro-fixture sweep (`bench/results/level-sweep.json`):** 100% quality across **216/216** live A/B tasks (45.34% bytes / 47.56% tokens at L5). On the synced v0.9.1 canonical ladder (`bench/results/level-sweep-dry.json`, offline), lossless L4 (`conservative`) saves 25.74% bytes / 28.22% tokens and L5 (`balanced`) saves 42.92% / 45.12% after tightening verbatim-critical guards. Because these 12 fixtures are single-turn and ≤18 KB, session-scoped stages (`read-diff`, `graph`, `br-cache`, `disclosure`, `stale-inputs`, `stale-images`) register 0% here and pay off in multi-turn sessions.
- **Large-payload fact-retention study (`bench/recommend-eval.js`):** 9 scenarios (including 40–46 KB payloads) and 20 planted facts. `recommended` (`aggressive` minus `llmlingua`, `TAMP_MIN_SIZE=1024`) scores **79.95% savings at 20/20** (62.92% with no network backends).
- **Offline `bm25-trim` retrieval eval (`bench/retrieval-eval.js`):** 15 multi-language source files trimmed to a 4,096-token budget. v0.9.1's subtoken + code-chunk ranker lifts mean `NDCG@10` from **0.441 → 0.931**, recall from **46.7% → 100.0%**, and preserves **100.0%** of target definitions.

Reproduce offline without API keys:

```bash
node bench/runner.js --sweep            # 19-config v0.9.1 dry sweep -> bench/results/level-sweep-dry.*
node bench/retrieval-eval.js --write    # 15-fixture BM25 retrieval eval -> bench/results/retrieval-eval.json
node bench/render.js                    # regenerate whitepaper HTML + PDF
```

For live OpenRouter A/B runs, set `OPENROUTER_API_KEY` and pass `--live` (`node bench/runner.js --sweep --live`).

## Security

Tamp runs on `localhost` and forwards to the upstream you configure. Most stages are local-only: `llmlingua` talks to a sidecar on `127.0.0.1`, `foundation-models` stays on-device. The one stage that sends content off-box is `textpress` (opt-in, level 7+), which posts to OpenRouter when `OPENROUTER_API_KEY` is set — leave it off if your tool output is sensitive.

**Secret redaction** is on by default ([#6](https://github.com/sliday/tamp/issues/6)). Before any stage runs — including ones that ship text off-box — Tamp masks high-confidence secrets in tool output: provider-shaped keys (AWS, GitHub, Anthropic, OpenAI, OpenRouter, Google, Slack, Stripe, npm, PyPI, HuggingFace, Groq, xAI), JWTs, PEM private-key blocks, and `UPPER_SNAKE` secret assignments from `.env`/shell (`API_TOKEN=…`, `DATABASE_PASSWORD=…`). Masking is idempotent and keeps structure (`API_TOKEN=‹redacted:secret›`) so the model still reasons about it. Set `TAMP_REDACT=false` to disable, or `TAMP_REDACT_MODE=remove` to delete rather than mask. Detection favors precision over recall: it won't catch every secret, so treat your upstream's data policy as the final boundary.

This repo ships an agent harness (built with [harn.app](https://harn.app)): `AGENTS.md` plus PreToolUse / Stop hooks under `scripts/harness/` that block dangerous shell commands and gate completion on `npm test`. See `.claude/settings.json`.

## Development

```bash
npm test
node smoke.js
```

## Star History

[![Star History Chart](https://api.star-history.com/svg?repos=sliday/tamp&type=Date)](https://star-history.com/#sliday/tamp&Date)

## License

MIT © [Stas Kulesh](https://sliday.com)
