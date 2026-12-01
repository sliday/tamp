# Tamp level sweep — v0.8.0

- Mode: **live** (live — OpenRouter)
- Scenarios: 12
- Generated: 2026-04-21T14:40:53.376Z

## All configurations (sorted by avg savings)

| Config | Stages | Avg Savings % | Token Savings % | Lossy | Quality |
|--------|--------|---------------|-----------------|-------|---------|
| `preset:aggressive` | cmd-strip, minify, toon, strip-lines, whitespace, llmlingua, dedup, diff, read-diff, prune, strip-comments, textpress, br-cache, disclosure, bm25-trim | 45.39% | 47.61% | yes | 100% |
| `loo:read-diff` | cmd-strip, minify, toon, strip-lines, whitespace, llmlingua, dedup, diff, prune, strip-comments, textpress, br-cache, disclosure, bm25-trim | 45.39% | 47.61% | yes | 100% |
| `loo:br-cache` | cmd-strip, minify, toon, strip-lines, whitespace, llmlingua, dedup, diff, read-diff, prune, strip-comments, textpress, disclosure, bm25-trim | 45.39% | 47.61% | yes | 100% |
| `loo:disclosure` | cmd-strip, minify, toon, strip-lines, whitespace, llmlingua, dedup, diff, read-diff, prune, strip-comments, textpress, br-cache, bm25-trim | 45.39% | 47.61% | yes | 100% |
| `loo:bm25-trim` | cmd-strip, minify, toon, strip-lines, whitespace, llmlingua, dedup, diff, read-diff, prune, strip-comments, textpress, br-cache, disclosure | 45.39% | 47.61% | yes | 100% |
| `L8` | minify, whitespace, strip-lines, cmd-strip, dedup, diff, read-diff, prune, toon, llmlingua, graph, br-cache, strip-comments, textpress | 45.39% | 47.61% | yes | 100% |
| `L9` | minify, whitespace, strip-lines, cmd-strip, dedup, diff, read-diff, prune, toon, llmlingua, graph, br-cache, strip-comments, textpress, disclosure, bm25-trim, foundation-models | 45.39% | 47.61% | yes | 100% |
| `preset:balanced` | cmd-strip, minify, toon, strip-lines, whitespace, llmlingua, dedup, diff, read-diff, prune | 45.34% | 47.56% | yes | 100% |
| `L5` | minify, whitespace, strip-lines, cmd-strip, dedup, diff, read-diff, prune, toon | 45.34% | 47.56% | no | 100% |
| `L6` | minify, whitespace, strip-lines, cmd-strip, dedup, diff, read-diff, prune, toon, llmlingua | 45.34% | 47.56% | yes | 100% |
| `L7` | minify, whitespace, strip-lines, cmd-strip, dedup, diff, read-diff, prune, toon, llmlingua, graph, br-cache | 45.34% | 47.56% | yes | 100% |
| `loo:cmd-strip` | minify, toon, strip-lines, whitespace, llmlingua, dedup, diff, read-diff, prune, strip-comments, textpress, br-cache, disclosure, bm25-trim | 45.19% | 47.40% | yes | 100% |
| `v0.5-baseline` | minify, toon, strip-lines, whitespace, llmlingua, dedup, diff, prune | 45.15% | 47.35% | yes | 100% |
| `preset:conservative` | cmd-strip, minify, toon, strip-lines, whitespace, dedup, diff | 25.74% | 28.22% | no | 100% |
| `L3` | minify, whitespace, strip-lines, cmd-strip | 19.57% | 26.71% | no | 100% |
| `L4` | minify, whitespace, strip-lines, cmd-strip, dedup, diff | 19.57% | 26.71% | no | 100% |
| `L2` | minify, whitespace, strip-lines | 19.37% | 26.49% | no | 100% |
| `L1` | minify | 18.84% | 25.92% | no | 100% |

## Incremental ladder (L1–L9)

| Level | Stages | Avg Savings % | Token Savings % | Lossy | Quality |
|-------|--------|---------------|-----------------|-------|---------|
| `L1` | minify | 18.84% | 25.92% | no | 100% |
| `L2` | minify, whitespace, strip-lines | 19.37% | 26.49% | no | 100% |
| `L3` | minify, whitespace, strip-lines, cmd-strip | 19.57% | 26.71% | no | 100% |
| `L4` | minify, whitespace, strip-lines, cmd-strip, dedup, diff | 19.57% | 26.71% | no | 100% |
| `L5` | minify, whitespace, strip-lines, cmd-strip, dedup, diff, read-diff, prune, toon | 45.34% | 47.56% | no | 100% |
| `L6` | minify, whitespace, strip-lines, cmd-strip, dedup, diff, read-diff, prune, toon, llmlingua | 45.34% | 47.56% | yes | 100% |
| `L7` | minify, whitespace, strip-lines, cmd-strip, dedup, diff, read-diff, prune, toon, llmlingua, graph, br-cache | 45.34% | 47.56% | yes | 100% |
| `L8` | minify, whitespace, strip-lines, cmd-strip, dedup, diff, read-diff, prune, toon, llmlingua, graph, br-cache, strip-comments, textpress | 45.39% | 47.61% | yes | 100% |
| `L9` | minify, whitespace, strip-lines, cmd-strip, dedup, diff, read-diff, prune, toon, llmlingua, graph, br-cache, strip-comments, textpress, disclosure, bm25-trim, foundation-models | 45.39% | 47.61% | yes | 100% |

## Reference baselines

| Config | Avg Savings % | Token Savings % |
|--------|---------------|-----------------|
| `preset:conservative` | 25.74% | 28.22% |
| `preset:balanced` | 45.34% | 47.56% |
| `preset:aggressive` | 45.39% | 47.61% |
| `v0.5-baseline` | 45.15% | 47.35% |

## Leave-one-out (aggressive minus one stage)

| Dropped stage | Avg Savings % | Token Savings % | Δ vs aggressive |
|---------------|---------------|-----------------|-----------------|
| `cmd-strip` | 45.19% | 47.40% | -0.20% |
| `read-diff` | 45.39% | 47.61% | 0.00% |
| `br-cache` | 45.39% | 47.61% | 0.00% |
| `disclosure` | 45.39% | 47.61% | 0.00% |
| `bm25-trim` | 45.39% | 47.61% | 0.00% |
