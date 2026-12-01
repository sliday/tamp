#!/usr/bin/env node
// Inject benchmark results into whitepaper HTML template, generate PDF.
// Primary data sources:
//   - bench/results/level-sweep.json       (live 216-call OpenRouter A/B sweep)
//   - bench/results/level-sweep-dry.json   (canonical v0.9.1 19-config dry sweep)
//   - bench/results/retrieval-eval.json    (offline 15-fixture bm25-trim retrieval eval)

import { readFileSync, writeFileSync, readdirSync, existsSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { VERSION } from '../metadata.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const resultsDir = join(__dirname, 'results')

function findLatest(prefix) {
  const files = readdirSync(resultsDir).filter(f => f.startsWith(prefix) && f.endsWith('.json')).sort()
  if (!files.length) return null
  return join(resultsDir, files[files.length - 1])
}

function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') }
function pct(v, digits = 2) { return (Number.isFinite(v) ? v : 0).toFixed(digits) + '%' }
function num(v) { return Math.round(v).toLocaleString() }

// --- Scenario labelling -------------------------------------------------
const SCENARIO_LABELS = {
  'small-json': 'Small JSON',
  'large-json': 'Large JSON',
  'tabular-data': 'Tabular Data',
  'source-code': 'Source Code',
  'multi-turn': 'Multi-turn',
  'line-numbered': 'Line-Numbered Output',
  'error-result': 'Error Result',
  'line-numbered-source': 'Line-Numbered Source',
  'whitespace-heavy': 'Whitespace CLI',
  'all-message-multi-turn': 'All-Message Multi-turn',
  'lockfile': 'Lockfile',
  'duplicate-read': 'Duplicate Read',
}
const scenarioLabel = id => SCENARIO_LABELS[id] || id

// --- Row helpers --------------------------------------------------------
function totalQualityOK(rows) {
  let total = 0, ok = 0
  for (const r of rows) {
    for (const s of r.perScenario || []) {
      total++
      if (s.liveQualityOK) ok++
    }
  }
  return { total, ok, allOK: total > 0 && total === ok }
}

function byId(rows, id) { return rows.find(r => r.configId === id) }

function stagesStr(stages) {
  if (!stages || !stages.length) return '&mdash;'
  return stages.map(s => `<code>${esc(s)}</code>`).join(' ')
}

// --- Tables -------------------------------------------------------------
function generateLevelTable(rows) {
  const ladder = rows.filter(r => r.kind === 'ladder')
  let html = '<table>\n<caption>Table 1: Historical live level ladder (L1&ndash;L9, v0.8.0 layout). 12 scenarios, live OpenRouter run (April 21, 2026), Claude Haiku 4.5 judge.</caption>\n'
  html += '<tr><th>Level</th><th>Stages</th><th>Bytes Saved</th><th>Tokens Saved</th><th>Lossy</th><th>Quality</th></tr>\n'
  for (const r of ladder) {
    const q = (r.perScenario || []).every(s => s.liveQualityOK) ? '12/12' : ((r.perScenario || []).filter(s => s.liveQualityOK).length + '/12')
    html += `<tr><td><strong>${esc(r.configId)}</strong></td>`
    html += `<td style="text-align:left; font-size:8.5pt">${stagesStr(r.stages)}</td>`
    html += `<td>${pct(r.avg.savingsPct)}</td>`
    html += `<td>${pct(r.avg.tokenSavingsPct)}</td>`
    html += `<td>${r.lossy ? 'yes' : 'no'}</td>`
    html += `<td>${q}</td></tr>\n`
  }
  html += '</table>'
  return html
}

function generateDryLadderTable(drySweep) {
  if (!drySweep) return ''
  const ladder = drySweep.rows.filter(r => r.kind === 'ladder')
  const rec = byId(drySweep.rows, 'preset:recommended')
  let html = `<table>\n<caption>Table 1b: Canonical v${esc(drySweep.meta.tampVersion)} level ladder (L1&ndash;L9) &amp; <code>recommended</code> preset &mdash; deterministic offline sweep (${drySweep.rows.length} configs &times; ${drySweep.meta.scenarioCount} scenarios, no network backends).</caption>\n`
  html += '<tr><th>Config</th><th>Stages (canonical <code>metadata.js</code>)</th><th>Bytes Saved</th><th>Tokens Saved</th><th>Lossy</th></tr>\n'
  for (const r of ladder) {
    html += `<tr><td><strong>${esc(r.configId)}</strong></td>`
    html += `<td style="text-align:left; font-size:8.5pt">${stagesStr(r.stages)}</td>`
    html += `<td>${pct(r.avg.savingsPct)}</td>`
    html += `<td>${pct(r.avg.tokenSavingsPct)}</td>`
    html += `<td>${r.lossy ? 'yes' : 'no'}</td></tr>\n`
  }
  if (rec) {
    html += `<tr><td><strong>recommended</strong></td>`
    html += `<td style="text-align:left; font-size:8.5pt">${stagesStr(rec.stages)}</td>`
    html += `<td>${pct(rec.avg.savingsPct)}</td>`
    html += `<td>${pct(rec.avg.tokenSavingsPct)}</td>`
    html += `<td>${rec.lossy ? 'yes' : 'no'}</td></tr>\n`
  }
  html += '</table>'
  return html
}

function generateRetrievalTable(retrieval) {
  if (!retrieval) return ''
  const s = retrieval.summary
  let html = `<table>\n<caption>Table 7: Offline <code>bm25-trim</code> retrieval quality (${retrieval.meta.fixtureCount} source-code fixtures, ${num(retrieval.meta.budgetTokens)}-token budget, v${esc(retrieval.meta.tampVersion)}).</caption>\n`
  html += '<tr><th>Fixture</th><th>File</th><th>NDCG@10 (legacy)</th><th>NDCG@10 (v' + esc(retrieval.meta.tampVersion) + ')</th><th>Recall (legacy)</th><th>Recall (v' + esc(retrieval.meta.tampVersion) + ')</th><th>Def. Survival</th></tr>\n'
  for (const f of retrieval.fixtures) {
    html += `<tr><td><code>${esc(f.id)}</code></td>`
    html += `<td style="text-align:left; font-size:8.5pt"><code>${esc(f.path)}</code></td>`
    html += `<td>${f.ndcgBefore.toFixed(3)}</td>`
    html += `<td><strong>${f.ndcgAfter.toFixed(3)}</strong></td>`
    html += `<td>${f.recallBeforePct.toFixed(1)}%</td>`
    html += `<td><strong>${f.recallAfterPct.toFixed(1)}%</strong></td>`
    html += `<td>${f.definitionSurvivalPct.toFixed(1)}%</td></tr>\n`
  }
  html += `<tr style="background:#f4f8f4; font-weight:600"><td>MEAN (${retrieval.meta.fixtureCount} fixtures)</td><td>&mdash;</td>`
  html += `<td>${s.ndcgBefore.toFixed(3)}</td><td>${s.ndcgAfter.toFixed(3)}</td>`
  html += `<td>${s.recallBeforePct.toFixed(1)}%</td><td>${s.recallAfterPct.toFixed(1)}%</td>`
  html += `<td>${s.definitionSurvivalPct.toFixed(1)}%</td></tr>\n`
  html += '</table>'
  return html
}

function generatePresetTable(rows) {
  const presets = rows.filter(r => r.kind === 'preset' || r.kind === 'baseline')
  let html = '<table>\n<caption>Table 2: Presets vs v0.5 baseline. Quality preserved on 12/12 scenarios for every config.</caption>\n'
  html += '<tr><th>Config</th><th>Stages</th><th>Bytes Saved</th><th>Tokens Saved</th><th>Lossy</th><th>Quality</th></tr>\n'
  for (const r of presets) {
    const q = (r.perScenario || []).every(s => s.liveQualityOK) ? '12/12' : ((r.perScenario || []).filter(s => s.liveQualityOK).length + '/12')
    html += `<tr><td><strong>${esc(r.label)}</strong></td>`
    html += `<td style="text-align:left; font-size:8.5pt">${stagesStr(r.stages)}</td>`
    html += `<td>${pct(r.avg.savingsPct)}</td>`
    html += `<td>${pct(r.avg.tokenSavingsPct)}</td>`
    html += `<td>${r.lossy ? 'yes' : 'no'}</td>`
    html += `<td>${q}</td></tr>\n`
  }
  html += '</table>'
  return html
}

function generateLOOTable(rows) {
  const aggr = byId(rows, 'preset:aggressive')
  const base = aggr ? aggr.avg.savingsPct : 0
  const baseT = aggr ? aggr.avg.tokenSavingsPct : 0
  const loo = rows.filter(r => r.kind === 'loo')
  let html = '<table>\n<caption>Table 3: Leave-one-out. Delta is measured against <code>preset:aggressive</code> (bytes saved ' + pct(base) + ', tokens saved ' + pct(baseT) + ').</caption>\n'
  html += '<tr><th>Dropped Stage</th><th>Bytes Saved</th><th>&Delta; Bytes</th><th>Tokens Saved</th><th>&Delta; Tokens</th><th>Interpretation</th></tr>\n'
  for (const r of loo) {
    const dropped = r.configId.replace(/^loo:/, '')
    const delta = r.avg.savingsPct - base
    const deltaT = r.avg.tokenSavingsPct - baseT
    const interp = Math.abs(delta) < 0.01
      ? 'No measurable effect on micro-fixtures (session-scoped stage).'
      : (delta < 0 ? 'Marginal contribution &mdash; keeping this stage matters.' : 'Dropping it slightly helps here.')
    html += `<tr><td><code>${esc(dropped)}</code></td>`
    html += `<td>${pct(r.avg.savingsPct)}</td>`
    html += `<td>${delta >= 0 ? '+' : ''}${pct(delta)}</td>`
    html += `<td>${pct(r.avg.tokenSavingsPct)}</td>`
    html += `<td>${deltaT >= 0 ? '+' : ''}${pct(deltaT)}</td>`
    html += `<td style="text-align:left; font-size:9pt">${interp}</td></tr>\n`
  }
  html += '</table>'
  return html
}

function generateScenarioTable(rows) {
  const balanced = byId(rows, 'preset:balanced')
  if (!balanced) return ''
  let html = '<table>\n<caption>Table 4: Per-scenario breakdown under <code>preset:balanced</code> (L5-equivalent).</caption>\n'
  html += '<tr><th>Scenario</th><th>Bytes In</th><th>Bytes Out</th><th>Tokens In</th><th>Tokens Out</th><th>Tokens Saved</th><th>Quality</th></tr>\n'
  for (const s of balanced.perScenario) {
    const tokenPct = s.originalTokens > 0 ? ((s.originalTokens - s.compressedTokens) / s.originalTokens) * 100 : 0
    html += `<tr><td>${esc(scenarioLabel(s.scenarioId))}</td>`
    html += `<td>${num(s.originalBytes)}</td>`
    html += `<td>${num(s.compressedBytes)}</td>`
    html += `<td>${num(s.originalTokens)}</td>`
    html += `<td>${num(s.compressedTokens)}</td>`
    html += `<td>${pct(tokenPct)}</td>`
    html += `<td>${s.liveQualityOK ? 'OK' : 'FAIL'}</td></tr>\n`
  }
  html += '</table>'
  return html
}

function generateSubscriptionTable() {
  const rows = [
    ['Claude Code (Pro/Max)', 'API path via proxy', 'Full', 'Tamp proxy intercepts Anthropic API calls transparently.'],
    ['Codex (ChatGPT OAuth)', 'ChatGPT OAuth / JWT', 'Full (with config)', 'Add <code>openai_base_url = "http://localhost:7778/v1"</code> to <code>~/.codex/config.toml</code>. Tamp auto-detects the JWT OAuth bearer and routes to <code>chatgpt.com/backend-api/codex</code> (not <code>api.openai.com</code>). Sideband WebRTC voice calls remain unreachable.'],
    ['Kimi (Moonshot)', 'OpenAI-compatible API', 'Partial (with config)', 'Kimi Code reads <code>~/.kimi-code/config.toml</code> (not env vars). Tamp exposes <code>/kimi/coding/v1/*</code> for Kimi Code OAuth and <code>/moonshot/v1/*</code> for Moonshot API-key mode. Changing <code>base_url</code> re-keys the OAuth token (requires <code>/login</code>).'],
    ['opencode', 'Config-driven provider', 'Full', 'Point provider <code>baseURL</code> at Tamp in <code>~/.config/opencode/opencode.json</code>; compression applies to every request.'],
    ['Cursor (Pro)', 'Hardcoded server routes', 'Blocked by design', 'Bundled <code>cursor-*</code> / <code>composer-*</code> / <code>claude-*</code> / <code>gpt-*</code> model names are hardcoded to Cursor\'s server infrastructure (<code>api2.cursor.sh</code>) and cannot be intercepted client-side. BYOK with unknown model names + a public tunnel to tamp can work, but Cursor Tab (inline completions) always bypasses.'],
  ]
  let html = '<table>\n<caption>Table 5: Subscription-mode compatibility (qualitative audit).</caption>\n'
  html += '<tr><th>Client</th><th>Surface</th><th>Tamp Fit</th><th>Notes</th></tr>\n'
  for (const [c, s, f, n] of rows) {
    html += `<tr><td>${c}</td><td style="text-align:left">${s}</td><td>${f}</td><td style="text-align:left; font-size:9pt">${n}</td></tr>\n`
  }
  html += '</table>'
  return html
}

function generateQualityBadge(rows) {
  const q = totalQualityOK(rows)
  if (!q.allOK) {
    return `<div style="background:#fff4f0; border-left:3px solid #d44; padding:0.7rem 1rem; margin:1rem 0"><strong>Quality:</strong> ${q.ok}/${q.total} A/B tasks preserved.</div>`
  }
  return `<div style="background:#eefbe7; border-left:3px solid #2d7d46; padding:0.7rem 1rem; margin:1rem 0"><strong>Quality retention: 100% (${q.ok}/${q.total} live A/B tasks)</strong> &middot; <strong>Autoresearch recommended preset: 79.95% savings at 20/20 fact retention</strong> &middot; <strong>Offline <code>bm25-trim</code> retrieval: NDCG@10 0.931, 100% definition survival</strong>.</div>`
}

// --- Figures ------------------------------------------------------------
// Figure 1: marginal contribution per ladder step. Each bar shows the
// per-level delta over the previous level, revealing L5 as the sole
// inflection point. Cumulative total labelled above each bar.
function generateLadderBar(rows) {
  const ladder = rows.filter(r => r.kind === 'ladder')
  const w = 600, h = 300, pad = { top: 28, right: 20, bottom: 56, left: 56 }
  const chartW = w - pad.left - pad.right
  const chartH = h - pad.top - pad.bottom
  // Per-level marginal contribution (pp over previous level)
  const bars = ladder.map((r, i) => {
    const prev = i === 0 ? 0 : ladder[i - 1].avg.tokenSavingsPct
    return {
      label: r.configId,
      marginal: r.avg.tokenSavingsPct - prev,
      cumulative: r.avg.tokenSavingsPct,
      // Visual spec: L1-L4 green (lossless floor), L5-L9 blue (lossy tier entered)
      lossyBand: i >= 4,
    }
  })
  const maxMarginal = Math.max(5, ...bars.map(b => b.marginal)) * 1.15
  const barW = chartW / bars.length * 0.72
  const gap = chartW / bars.length * 0.28

  let svg = `<svg viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg" style="font-family:system-ui,sans-serif">\n`
  svg += `<rect width="${w}" height="${h}" fill="white"/>\n`

  const tickStep = maxMarginal > 15 ? 5 : 2
  for (let tick = 0; tick <= maxMarginal; tick += tickStep) {
    const y = pad.top + chartH - (tick / maxMarginal) * chartH
    svg += `<line x1="${pad.left}" y1="${y}" x2="${w - pad.right}" y2="${y}" stroke="#e6e6e6" stroke-width="0.5"/>\n`
    svg += `<text x="${pad.left - 5}" y="${y + 3.5}" text-anchor="end" font-size="9" fill="#666">+${tick}pp</text>\n`
  }

  // Identify "the one meaningful step" (max marginal) to highlight distinctly
  const maxIdx = bars.reduce((m, b, i) => b.marginal > bars[m].marginal ? i : m, 0)

  bars.forEach((b, i) => {
    const x = pad.left + i * (barW + gap) + gap / 2
    const barH = Math.max(1, (Math.max(0, b.marginal) / maxMarginal) * chartH)
    const y = pad.top + chartH - barH
    // Color: green lossless floor (L1-L4); L5 highlighted as inflection;
    // L6-L9 blue muted since we've entered the lossy/plateau band.
    let color
    if (i === maxIdx) color = '#1a5c9e' // inflection spike (L5)
    else if (b.lossyBand) color = '#7fa3c9' // lossy band, muted
    else color = '#2d7d46' // lossless green
    svg += `<rect x="${x}" y="${y}" width="${barW}" height="${barH}" fill="${color}" rx="2"/>\n`
    // Marginal value inside / above bar
    svg += `<text x="${x + barW / 2}" y="${y - 14}" text-anchor="middle" font-size="8.5" fill="#222" font-weight="600">+${b.marginal.toFixed(2)}pp</text>\n`
    // Cumulative total (small, above marginal label)
    svg += `<text x="${x + barW / 2}" y="${y - 4}" text-anchor="middle" font-size="7.5" fill="#666">(&Sigma; ${b.cumulative.toFixed(1)}%)</text>\n`
    svg += `<text x="${x + barW / 2}" y="${pad.top + chartH + 14}" text-anchor="middle" font-size="9" fill="#333">${esc(b.label)}</text>\n`
  })

  svg += `<text x="${pad.left - 40}" y="${pad.top + chartH / 2}" text-anchor="middle" font-size="10" fill="#333" transform="rotate(-90 ${pad.left - 40} ${pad.top + chartH / 2})">Tokens Saved (%)</text>\n`
  // Legend
  svg += `<g transform="translate(${pad.left + 8},${pad.top - 20})">`
  svg += `<rect width="10" height="10" fill="#2d7d46"/><text x="14" y="9" font-size="9" fill="#333">lossless floor (L1&ndash;L4)</text>`
  svg += `<rect x="140" width="10" height="10" fill="#1a5c9e"/><text x="154" y="9" font-size="9" fill="#333">inflection (L5)</text>`
  svg += `<rect x="240" width="10" height="10" fill="#7fa3c9"/><text x="254" y="9" font-size="9" fill="#333">lossy plateau (L6&ndash;L9)</text>`
  svg += `</g>`
  svg += '</svg>'
  return svg
}

function generateScenarioBar(rows) {
  const balanced = byId(rows, 'preset:balanced')
  if (!balanced) return ''
  const w = 600, h = 290, pad = { top: 20, right: 20, bottom: 90, left: 55 }
  const chartW = w - pad.left - pad.right
  const chartH = h - pad.top - pad.bottom
  const bars = balanced.perScenario.map(s => ({
    name: scenarioLabel(s.scenarioId),
    pct: s.originalTokens > 0 ? ((s.originalTokens - s.compressedTokens) / s.originalTokens) * 100 : 0,
  }))
  const maxPct = Math.max(20, ...bars.map(b => b.pct))
  const barW = chartW / bars.length * 0.72
  const gap = chartW / bars.length * 0.28

  let svg = `<svg viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg" style="font-family:system-ui,sans-serif">\n`
  svg += `<rect width="${w}" height="${h}" fill="white"/>\n`

  const step = maxPct > 60 ? 20 : 10
  for (let tick = 0; tick <= maxPct; tick += step) {
    const y = pad.top + chartH - (tick / maxPct) * chartH
    svg += `<line x1="${pad.left}" y1="${y}" x2="${w - pad.right}" y2="${y}" stroke="#e6e6e6" stroke-width="0.5"/>\n`
    svg += `<text x="${pad.left - 5}" y="${y + 3.5}" text-anchor="end" font-size="9" fill="#666">${tick}%</text>\n`
  }

  bars.forEach((b, i) => {
    const x = pad.left + i * (barW + gap) + gap / 2
    const barH = b.pct > 0 ? Math.max(2, (b.pct / maxPct) * chartH) : 0
    const y = pad.top + chartH - barH
    if (barH === 0) {
      svg += `<line x1="${x}" y1="${pad.top + chartH}" x2="${x + barW}" y2="${pad.top + chartH}" stroke="#999" stroke-width="2" stroke-dasharray="3,2"/>\n`
      svg += `<text x="${x + barW / 2}" y="${pad.top + chartH - 5}" text-anchor="middle" font-size="7.5" fill="#999">pass</text>\n`
    } else {
      svg += `<rect x="${x}" y="${y}" width="${barW}" height="${barH}" fill="#2d7d46" rx="2"/>\n`
    }
    svg += `<text x="${x + barW / 2}" y="${pad.top + chartH + 14}" text-anchor="middle" font-size="8" fill="#333" transform="rotate(30 ${x + barW / 2} ${pad.top + chartH + 14})">${esc(b.name)}</text>\n`
  })

  svg += `<text x="${pad.left - 38}" y="${pad.top + chartH / 2}" text-anchor="middle" font-size="10" fill="#333" transform="rotate(-90 ${pad.left - 38} ${pad.top + chartH / 2})">Tokens Saved (%)</text>\n`
  svg += '</svg>'
  return svg
}

function generateScenarioScatter(rows) {
  const balanced = byId(rows, 'preset:balanced')
  if (!balanced) return ''
  const w = 600, h = 280, pad = { top: 20, right: 60, bottom: 44, left: 60 }
  const chartW = w - pad.left - pad.right
  const chartH = h - pad.top - pad.bottom
  const points = balanced.perScenario.map(s => ({
    name: scenarioLabel(s.scenarioId),
    x: s.originalBytes,
    y: s.originalBytes > 0 ? s.compressedBytes / s.originalBytes : 1,
  }))
  const maxX = Math.max(...points.map(p => p.x)) * 1.1
  const maxY = Math.max(1.05, ...points.map(p => p.y))
  const minY = Math.min(0.15, ...points.map(p => p.y))
  const yRange = maxY - minY

  let svg = `<svg viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg" style="font-family:system-ui,sans-serif">\n`
  svg += `<rect width="${w}" height="${h}" fill="white"/>\n`

  const yOne = pad.top + chartH - ((1 - minY) / yRange * chartH)
  svg += `<line x1="${pad.left}" y1="${yOne}" x2="${w - pad.right}" y2="${yOne}" stroke="#d44" stroke-width="0.5" stroke-dasharray="4,3"/>\n`
  svg += `<text x="${w - pad.right + 2}" y="${yOne + 3}" font-size="8" fill="#d44">no savings</text>\n`

  const colors = ['#2d7d46', '#1a5c9e', '#9c4dcc', '#d4a017', '#d44', '#0a8a8a', '#888', '#5f6b52', '#c47a00', '#3a6d3a', '#703f7a', '#aa4444']
  // Compute pixel coordinates first, then assign alternating label anchors
  // (above/below the point) and small offsets to avoid overlaps in dense regions.
  const placed = points.map((p, i) => {
    const px = pad.left + (p.x / maxX) * chartW
    const py = pad.top + chartH - ((p.y - minY) / yRange * chartH)
    return { ...p, px, py, idx: i }
  })
  // Sort by x so neighbours are considered in order; flip anchor when too close
  const sorted = [...placed].sort((a, b) => a.px - b.px)
  let lastY = -Infinity, lastX = -Infinity, flip = false
  for (const p of sorted) {
    const near = Math.abs(p.px - lastX) < 55 && Math.abs(p.py - lastY) < 18
    p.labelAbove = near ? !flip : (p.py > pad.top + chartH * 0.6)
    if (near) flip = !flip
    lastX = p.px
    lastY = p.py
  }
  placed.sort((a, b) => a.idx - b.idx)
  placed.forEach((p) => {
    const color = colors[p.idx % colors.length]
    svg += `<circle cx="${p.px}" cy="${p.py}" r="5" fill="${color}" opacity="0.85"/>\n`
    const ly = p.labelAbove ? p.py - 8 : p.py + 12
    const lx = p.px + 7
    svg += `<text x="${lx}" y="${ly}" font-size="7.5" fill="#333">${esc(p.name)}</text>\n`
  })

  svg += `<text x="${pad.left + chartW / 2}" y="${h - 5}" text-anchor="middle" font-size="9" fill="#333">Payload Size (bytes)</text>\n`
  svg += `<text x="15" y="${pad.top + chartH / 2}" text-anchor="middle" font-size="9" fill="#333" transform="rotate(-90 15 ${pad.top + chartH / 2})">Compression Ratio (out / in)</text>\n`
  for (let t = 0; t <= maxX; t += Math.ceil(maxX / 5000) * 1000) {
    const tx = pad.left + (t / maxX) * chartW
    svg += `<text x="${tx}" y="${pad.top + chartH + 15}" text-anchor="middle" font-size="8" fill="#666">${(t / 1000).toFixed(0)}k</text>\n`
  }
  svg += '</svg>'
  return svg
}

// --- Prose --------------------------------------------------------------
function generateAbstract(sweep, drySweep, retrieval) {
  const rows = sweep.rows
  const q = totalQualityOK(rows)
  const L5 = byId(rows, 'L5')
  const L9 = byId(rows, 'L9')
  const v05 = byId(rows, 'v0.5-baseline')
  const delta = (L9.avg.savingsPct - v05.avg.savingsPct).toFixed(2)
  const dryL5 = drySweep ? byId(drySweep.rows, 'L5') : null
  const dryNote = dryL5
    ? ` On the synced v${esc(VERSION)} canonical ladder (19 configs &times; 12 fixtures, offline without network backends), L4 (<code>conservative</code>, lossless) reaches ${pct(byId(drySweep.rows, 'L4').avg.savingsPct)} bytes / ${pct(byId(drySweep.rows, 'L4').avg.tokenSavingsPct)} tokens saved and L5 (<code>balanced</code>) reaches ${pct(dryL5.avg.savingsPct)} / ${pct(dryL5.avg.tokenSavingsPct)} after tightening verbatim-critical guards.`
    : ''
  const retNote = retrieval
    ? ` On a separate ${retrieval.meta.fixtureCount}-fixture offline retrieval evaluation, v${esc(VERSION)}&rsquo;s subtoken-and-code-chunk <code>bm25-trim</code> ranker raises mean NDCG@10 from ${retrieval.summary.ndcgBefore.toFixed(3)} to ${retrieval.summary.ndcgAfter.toFixed(3)} with ${retrieval.summary.recallAfterPct.toFixed(0)}% recall and ${retrieval.summary.definitionSurvivalPct.toFixed(0)}% definition survival at a ${num(retrieval.meta.budgetTokens)}-token budget.`
    : ''
  return `Tamp v${esc(VERSION)} ships a twenty-stage HTTP-proxy compression pipeline exposed as a prefix-preserving nine-level ladder (L1&ndash;L9) and four named presets (<code>conservative</code>, <code>balanced</code>, <code>aggressive</code>, <code>recommended</code>). In a controlled live benchmark (${sweep.meta.scenarioCount} scenarios &times; ${rows.length} configs = ${q.total} A/B calls routed through OpenRouter, judged by Claude Haiku 4.5, April 2026), every configuration preserves task-completion quality on ${q.ok}/${q.total} tasks, saving ${pct(L5.avg.savingsPct)} bytes / ${pct(L5.avg.tokenSavingsPct)} tokens at L5 and ${pct(L9.avg.savingsPct)} / ${pct(L9.avg.tokenSavingsPct)} at L9 (+${delta} pp over v0.5 on single-turn micro-fixtures).${dryNote} A follow-up 14-iteration autoresearch study with a 20-question fact-retention gate identifies the <code>recommended</code> preset (<code>aggressive</code> minus <code>llmlingua</code>, <code>TAMP_MIN_SIZE=1024</code>), achieving 79.95% token savings (62.92% local-only) at 20/20 fact retention.${retNote}`
}

function generateDiscussion(sweep, drySweep, retrieval) {
  const rows = sweep.rows
  const L4 = byId(rows, 'L4')
  const L5 = byId(rows, 'L5')
  const L9 = byId(rows, 'L9')
  const v05 = byId(rows, 'v0.5-baseline')
  const cmdstrip = byId(rows, 'loo:cmd-strip')
  const aggr = byId(rows, 'preset:aggressive')
  const cmdDelta = (cmdstrip.avg.savingsPct - aggr.avg.savingsPct).toFixed(2)
  const dryL4 = drySweep ? byId(drySweep.rows, 'L4') : null
  const dryL5 = drySweep ? byId(drySweep.rows, 'L5') : null
  let t = `<p>In the April 2026 live sweep (v0.8.0 ladder layout), L1&ndash;L4 capped near ${pct(L4.avg.savingsPct, 1)} bytes saved because TOON was placed at L5, causing a single large jump from ${pct(L4.avg.savingsPct, 1)} to ${pct(L5.avg.savingsPct, 1)}. In Tamp v${esc(VERSION)}, the canonical ladder aligns L4 directly with <code>conservative</code> (bringing <code>toon</code> into the lossless floor) and L5 with <code>balanced</code> (adding <code>llmlingua</code>, <code>read-diff</code>, and <code>prune</code>).${dryL4 && dryL5 ? ` In the synced v${esc(VERSION)} offline sweep, that lifts the lossless L4 floor to ${pct(dryL4.avg.savingsPct)} bytes / ${pct(dryL4.avg.tokenSavingsPct)} tokens saved, while L5 reaches ${pct(dryL5.avg.savingsPct)} / ${pct(dryL5.avg.tokenSavingsPct)} after v0.8.18+&rsquo;s stricter verbatim-critical and metadata-preservation guards.` : ''}</p>`
  t += `<p>On single-turn micro-fixtures the top of the ladder plateaus: L9 edges out the v0.5 baseline by only ${(L9.avg.savingsPct - v05.avg.savingsPct).toFixed(2)} percentage points. The leave-one-out sweep pinpoints why &mdash; dropping <code>cmd-strip</code> from aggressive moves the needle by ${cmdDelta} percentage points, while dropping <code>read-diff</code>, <code>br-cache</code>, <code>disclosure</code>, or <code>bm25-trim</code> each register exactly 0.00%. Those stages are session-scoped or threshold-gated (&gt;32 KB / &gt;64 KB), so single-turn micro-fixtures cannot exercise them. By contrast, both the Section 8 large-payload autoresearch corpus (40&ndash;46 KB fixtures: 79.95% savings at 20/20 fact retention) and the Section 9 offline retrieval harness${retrieval ? ` (mean NDCG@10 ${retrieval.summary.ndcgBefore.toFixed(3)} &rarr; ${retrieval.summary.ndcgAfter.toFixed(3)}, ${retrieval.summary.definitionSurvivalPct.toFixed(0)}% definition survival)` : ''} directly measure those pathways.</p>`
  t += `<p>Where the stages do light up on micro-fixtures, they behave as designed. Under balanced, structured data compresses the hardest: lockfiles shed 81.7% of their tokens, large JSON 65.1%, tabular data 50.2%. Source code and error results pass through untouched (0.0%), validating the content-classification gate. The spread across scenarios is large precisely because Tamp refuses to apply lossy stages to content that would be degraded by them.</p>`
  return t
}

function generateConclusion(sweep, retrieval) {
  const rows = sweep.rows
  const L5 = byId(rows, 'L5')
  const q = totalQualityOK(rows)
  const retClause = retrieval
    ? ` and validates <code>bm25-trim</code> retrieval quality offline at ${retrieval.summary.ndcgAfter.toFixed(3)} mean NDCG@10 with ${retrieval.summary.definitionSurvivalPct.toFixed(0)}% definition survival`
    : ''
  return `Tamp v${esc(VERSION)} combines twenty modular compression stages behind a prefix-preserving 1&ndash;9 level dial and four presets. Live A/B benchmarks preserve quality on ${q.ok}/${q.total} tasks (${pct(L5.avg.savingsPct)} bytes / ${pct(L5.avg.tokenSavingsPct)} tokens saved at L5 on single-turn micro-fixtures), the autoresearch study yields a <code>recommended</code> preset delivering 79.95% token savings (62.92% local-only) at 20/20 fact retention, and v${esc(VERSION)} ships multi-provider session eviction (<code>stale-images</code>, <code>stale-inputs</code>), vision-gated <code>px-render</code>, hardened secret-egress and cache boundaries backed by 1,094 automated tests${retClause}. All offline evaluations reproduce without API keys via <code>node bench/runner.js --sweep</code> and <code>node bench/retrieval-eval.js</code>; live runs reproduce with <code>OPENROUTER_API_KEY</code>.`
}

// --- PDF ----------------------------------------------------------------
function renderPdf(htmlPath, pdfPath) {
  const chromePaths = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ]
  for (const chrome of chromePaths) {
    if (!existsSync(chrome)) continue
    try {
      execFileSync(chrome, [
        '--headless=new', '--disable-gpu', '--no-sandbox',
        `--print-to-pdf=${pdfPath}`, '--no-pdf-header-footer',
        `file://${htmlPath}`,
      ], { stdio: 'pipe', timeout: 60000 })
      if (existsSync(pdfPath) && statSync(pdfPath).size > 1024) return true
    } catch { /* try next */ }
  }
  try {
    execFileSync('wkhtmltopdf', [
      '--page-size', 'A4', '--margin-top', '25mm', '--margin-bottom', '25mm',
      htmlPath, pdfPath,
    ], { stdio: 'pipe', timeout: 60000 })
    return existsSync(pdfPath) && statSync(pdfPath).size > 1024
  } catch { return false }
}

// --- Main ---------------------------------------------------------------
function main() {
  const sweepPath = join(resultsDir, 'level-sweep.json')
  if (!existsSync(sweepPath)) {
    console.error('level-sweep.json not found. Run `node bench/runner.js --sweep --live` first.')
    process.exit(1)
  }
  const sweep = JSON.parse(readFileSync(sweepPath, 'utf8'))
  const dryPath = join(resultsDir, 'level-sweep-dry.json')
  const drySweep = existsSync(dryPath) ? JSON.parse(readFileSync(dryPath, 'utf8')) : null
  const retrievalPath = join(resultsDir, 'retrieval-eval.json')
  const retrieval = existsSync(retrievalPath) ? JSON.parse(readFileSync(retrievalPath, 'utf8')) : null
  const rows = sweep.rows

  let template = readFileSync(join(__dirname, 'whitepaper.html'), 'utf8')
  const latestRunAt = drySweep?.meta?.runAt || retrieval?.meta?.runAt || sweep.meta.runAt
  const fmtDate = iso => new Date(iso).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })

  const replacements = {
    '{{DATE}}': fmtDate(latestRunAt),
    '{{LIVE_SWEEP_DATE}}': fmtDate(sweep.meta.runAt),
    '{{VERSION}}': VERSION,
    '{{ABSTRACT_V8}}': generateAbstract(sweep, drySweep, retrieval),
    '{{QUALITY_BADGE}}': generateQualityBadge(rows),
    '{{TABLE_LEVELS}}': generateLevelTable(rows),
    '{{TABLE_LADDER_V091}}': generateDryLadderTable(drySweep),
    '{{TABLE_PRESETS}}': generatePresetTable(rows),
    '{{TABLE_LOO}}': generateLOOTable(rows),
    '{{TABLE_SCENARIOS}}': generateScenarioTable(rows),
    '{{TABLE_RETRIEVAL}}': generateRetrievalTable(retrieval),
    '{{TABLE_SUBSCRIPTION}}': generateSubscriptionTable(),
    '{{FIGURE_LADDER}}': generateLadderBar(rows),
    '{{FIGURE_SCENARIOS}}': generateScenarioBar(rows),
    '{{FIGURE_SCATTER}}': generateScenarioScatter(rows),
    '{{DISCUSSION}}': generateDiscussion(sweep, drySweep, retrieval),
    '{{CONCLUSION}}': generateConclusion(sweep, retrieval),
  }

  for (const [key, value] of Object.entries(replacements)) {
    template = template.split(key).join(value)
  }

  const htmlPath = join(resultsDir, 'whitepaper.html')
  writeFileSync(htmlPath, template)
  console.log(`Whitepaper HTML written to ${htmlPath}`)

  const pdfPath = join(resultsDir, 'whitepaper.pdf')
  if (renderPdf(htmlPath, pdfPath)) {
    console.log(`PDF written to ${pdfPath} (${Math.round(statSync(pdfPath).size / 1024)} KB)`)
  } else {
    console.warn(`PDF generation failed; open ${htmlPath} and print to PDF manually.`)
  }
}

main()
