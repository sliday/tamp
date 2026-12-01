# Tamp level sweep — v0.9.1

- Mode: **dry** (local only, no API calls)
- Scenarios: 12
- Generated: 2026-12-01T17:00:35.385Z

## All configurations (sorted by avg savings)

| Config | Stages | Avg Savings % | Token Savings % | Lossy | Quality |
|--------|--------|---------------|-----------------|-------|---------|
| `preset:aggressive` | cmd-strip, minify, toon, strip-lines, whitespace, llmlingua, dedup, diff, read-diff, prune, strip-comments, textpress, br-cache, disclosure, bm25-trim | 42.96% | 45.16% | yes | — |
| `preset:recommended` | cmd-strip, minify, toon, strip-lines, whitespace, dedup, diff, read-diff, prune, strip-comments, textpress, br-cache, disclosure, bm25-trim | 42.96% | 45.16% | yes | — |
| `loo:read-diff` | cmd-strip, minify, toon, strip-lines, whitespace, llmlingua, dedup, diff, prune, strip-comments, textpress, br-cache, disclosure, bm25-trim | 42.96% | 45.16% | yes | — |
| `loo:br-cache` | cmd-strip, minify, toon, strip-lines, whitespace, llmlingua, dedup, diff, read-diff, prune, strip-comments, textpress, disclosure, bm25-trim | 42.96% | 45.16% | yes | — |
| `loo:disclosure` | cmd-strip, minify, toon, strip-lines, whitespace, llmlingua, dedup, diff, read-diff, prune, strip-comments, textpress, br-cache, bm25-trim | 42.96% | 45.16% | yes | — |
| `loo:bm25-trim` | cmd-strip, minify, toon, strip-lines, whitespace, llmlingua, dedup, diff, read-diff, prune, strip-comments, textpress, br-cache, disclosure | 42.96% | 45.16% | yes | — |
| `L6` | minify, whitespace, strip-lines, cmd-strip, toon, dedup, diff, llmlingua, read-diff, prune, strip-comments | 42.96% | 45.16% | yes | — |
| `L7` | minify, whitespace, strip-lines, cmd-strip, toon, dedup, diff, llmlingua, read-diff, prune, strip-comments, textpress, br-cache | 42.96% | 45.16% | yes | — |
| `L8` | minify, whitespace, strip-lines, cmd-strip, toon, dedup, diff, llmlingua, read-diff, prune, strip-comments, textpress, br-cache, disclosure, bm25-trim | 42.96% | 45.16% | yes | — |
| `L9` | minify, whitespace, strip-lines, cmd-strip, toon, dedup, diff, llmlingua, read-diff, prune, strip-comments, textpress, br-cache, disclosure, bm25-trim, graph, foundation-models | 42.96% | 45.16% | yes | — |
| `preset:balanced` | cmd-strip, minify, toon, strip-lines, whitespace, llmlingua, dedup, diff, read-diff, prune | 42.92% | 45.12% | yes | — |
| `L5` | minify, whitespace, strip-lines, cmd-strip, toon, dedup, diff, llmlingua, read-diff, prune | 42.92% | 45.12% | yes | — |
| `loo:cmd-strip` | minify, toon, strip-lines, whitespace, llmlingua, dedup, diff, read-diff, prune, strip-comments, textpress, br-cache, disclosure, bm25-trim | 42.76% | 44.95% | yes | — |
| `v0.5-baseline` | minify, toon, strip-lines, whitespace, llmlingua, dedup, diff, prune | 42.72% | 44.90% | yes | — |
| `preset:conservative` | cmd-strip, minify, toon, strip-lines, whitespace, dedup, diff | 25.74% | 28.22% | no | — |
| `L4` | minify, whitespace, strip-lines, cmd-strip, toon, dedup, diff | 25.74% | 28.22% | no | — |
| `L3` | minify, whitespace, strip-lines, cmd-strip | 19.57% | 26.72% | no | — |
| `L2` | minify, whitespace, strip-lines | 19.37% | 26.50% | no | — |
| `L1` | minify | 18.84% | 25.93% | no | — |

## Incremental ladder (L1–L9)

| Level | Stages | Avg Savings % | Token Savings % | Lossy | Quality |
|-------|--------|---------------|-----------------|-------|---------|
| `L1` | minify | 18.84% | 25.93% | no | — |
| `L2` | minify, whitespace, strip-lines | 19.37% | 26.50% | no | — |
| `L3` | minify, whitespace, strip-lines, cmd-strip | 19.57% | 26.72% | no | — |
| `L4` | minify, whitespace, strip-lines, cmd-strip, toon, dedup, diff | 25.74% | 28.22% | no | — |
| `L5` | minify, whitespace, strip-lines, cmd-strip, toon, dedup, diff, llmlingua, read-diff, prune | 42.92% | 45.12% | yes | — |
| `L6` | minify, whitespace, strip-lines, cmd-strip, toon, dedup, diff, llmlingua, read-diff, prune, strip-comments | 42.96% | 45.16% | yes | — |
| `L7` | minify, whitespace, strip-lines, cmd-strip, toon, dedup, diff, llmlingua, read-diff, prune, strip-comments, textpress, br-cache | 42.96% | 45.16% | yes | — |
| `L8` | minify, whitespace, strip-lines, cmd-strip, toon, dedup, diff, llmlingua, read-diff, prune, strip-comments, textpress, br-cache, disclosure, bm25-trim | 42.96% | 45.16% | yes | — |
| `L9` | minify, whitespace, strip-lines, cmd-strip, toon, dedup, diff, llmlingua, read-diff, prune, strip-comments, textpress, br-cache, disclosure, bm25-trim, graph, foundation-models | 42.96% | 45.16% | yes | — |

## Reference baselines

| Config | Avg Savings % | Token Savings % |
|--------|---------------|-----------------|
| `preset:conservative` | 25.74% | 28.22% |
| `preset:balanced` | 42.92% | 45.12% |
| `preset:aggressive` | 42.96% | 45.16% |
| `preset:recommended` | 42.96% | 45.16% |
| `v0.5-baseline` | 42.72% | 44.90% |

## Leave-one-out (aggressive minus one stage)

| Dropped stage | Avg Savings % | Token Savings % | Δ vs aggressive |
|---------------|---------------|-----------------|-----------------|
| `cmd-strip` | 42.76% | 44.95% | -0.20% |
| `read-diff` | 42.96% | 45.16% | 0.00% |
| `br-cache` | 42.96% | 45.16% | 0.00% |
| `disclosure` | 42.96% | 45.16% | 0.00% |
| `bm25-trim` | 42.96% | 45.16% | 0.00% |
