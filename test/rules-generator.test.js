/**
 * Unit tests for lib/rules-generator.js
 * Task-type detection and rule generation
 */

import { describe, it } from 'node:test'
import assert from 'node:assert'
import {
  detectTaskType,
  generateOutputRules,
  injectOutputRules,
  OUTPUT_MODES,
  PER_AGENT_OVERRIDES,
} from '../lib/rules-generator.js'

describe('detectTaskType', () => {
  // Safe task patterns
  it('detects safe task: add env var', () => {
    assert.strictEqual(detectTaskType('add FOO=bar to .env'), 'safe')
    assert.strictEqual(detectTaskType('Add environment variable BAZ to config'), 'safe')
  })

  it('detects safe task: fix typo', () => {
    assert.strictEqual(detectTaskType('fix typo in README'), 'safe')
    assert.strictEqual(detectTaskType('Fix typo in function name'), 'safe')
  })

  it('detects safe task: update documentation', () => {
    assert.strictEqual(detectTaskType('update README with new info'), 'safe')
    assert.strictEqual(detectTaskType('Update docs for API changes'), 'safe')
  })

  it('detects safe task: install package', () => {
    assert.strictEqual(detectTaskType('install lodash package'), 'safe')
    assert.strictEqual(detectTaskType('uninstall deprecated package'), 'safe')
  })

  it('detects safe task: add dependency', () => {
    assert.strictEqual(detectTaskType('add express as dependency'), 'safe')
  })

  it('detects safe task: update version', () => {
    assert.strictEqual(detectTaskType('update version to 1.2.3'), 'safe')
  })

  it('detects safe task: format/lint', () => {
    assert.strictEqual(detectTaskType('format all files'), 'safe')
    assert.strictEqual(detectTaskType('run linter'), 'safe')
  })

  // Dangerous task patterns (checked first, higher priority)
  it('detects dangerous task: security', () => {
    assert.strictEqual(detectTaskType('fix security vulnerability'), 'dangerous')
    assert.strictEqual(detectTaskType('Investigate potential exploit'), 'dangerous')
  })

  it('detects dangerous task: debug', () => {
    assert.strictEqual(detectTaskType('debug memory leak'), 'dangerous')
    assert.strictEqual(detectTaskType('investigate why API fails'), 'dangerous')
    assert.strictEqual(detectTaskType('troubleshoot connection issue'), 'dangerous')
  })

  it('detects dangerous task: performance', () => {
    assert.strictEqual(detectTaskType('optimize slow query'), 'dangerous')
    assert.strictEqual(detectTaskType('improve performance of loop'), 'dangerous')
  })

  it('detects dangerous task: refactor/architecture', () => {
    assert.strictEqual(detectTaskType('refactor this module'), 'dangerous')
    assert.strictEqual(detectTaskType('design new architecture'), 'dangerous')
  })

  it('detects dangerous task: fix bug', () => {
    assert.strictEqual(detectTaskType('fix bug in auth logic'), 'dangerous')
  })

  it('detects dangerous task: explain/why/how', () => {
    assert.strictEqual(detectTaskType('explain how this works'), 'dangerous')
    assert.strictEqual(detectTaskType('why does this fail?'), 'dangerous')
    assert.strictEqual(detectTaskType('how does authentication work?'), 'dangerous')
  })

  it('detects dangerous task: test/coverage', () => {
    assert.strictEqual(detectTaskType('add unit tests'), 'dangerous')
    assert.strictEqual(detectTaskType('increase test coverage'), 'dangerous')
  })

  // Word-boundary regressions. Unanchored alternations matched inside ordinary
  // words, and a false 'dangerous' silently disables disclosure and bm25-trim
  // for the whole session (compress.js:136, compress.js:168).
  it('does not match dangerous keywords inside ordinary words', () => {
    assert.strictEqual(detectTaskType('use the latest version of react'), 'complex')
    assert.strictEqual(detectTaskType('add a contest banner'), 'complex')
    assert.strictEqual(detectTaskType('make the button specific to mobile'), 'complex')
    assert.strictEqual(detectTaskType('inspect the response headers'), 'complex')
    assert.strictEqual(detectTaskType('update the specification doc'), 'complex')
    assert.strictEqual(detectTaskType('rename the variable to userSpec'), 'complex')
  })

  it('still matches inflected forms of dangerous keywords', () => {
    assert.strictEqual(detectTaskType('debugging the parser'), 'dangerous')
    assert.strictEqual(detectTaskType('optimizing the render loop'), 'dangerous')
    assert.strictEqual(detectTaskType('optimising the render loop'), 'dangerous')
    assert.strictEqual(detectTaskType('run diagnostics on the pool'), 'dangerous')
    assert.strictEqual(detectTaskType('patch known vulnerabilities'), 'dangerous')
    assert.strictEqual(detectTaskType('add testing for the api'), 'dangerous')
    assert.strictEqual(detectTaskType('update the spec'), 'dangerous')
  })

  // Complex tasks (default)
  it('detects complex task: ambiguous request', () => {
    assert.strictEqual(detectTaskType('create a new feature'), 'complex')
    assert.strictEqual(detectTaskType('help me understand this code'), 'complex')
    assert.strictEqual(detectTaskType('make it faster'), 'complex')
  })

  it('detects complex task: empty or null input', () => {
    assert.strictEqual(detectTaskType(''), 'complex')
    assert.strictEqual(detectTaskType(null), 'complex')
    assert.strictEqual(detectTaskType(undefined), 'complex')
  })

  // Priority: dangerous patterns override safe patterns
  it('prioritizes dangerous over safe patterns', () => {
    // "debug typo" - debug (dangerous) takes precedence over typo (safe)
    assert.strictEqual(detectTaskType('debug typo in code'), 'dangerous')
    // "fix security typo" - security (dangerous) takes precedence
    assert.strictEqual(detectTaskType('fix security typo'), 'dangerous')
  })
})

describe('OUTPUT_MODES', () => {
  it('has all three modes defined', () => {
    assert(OUTPUT_MODES.conservative)
    assert(OUTPUT_MODES.balanced)
    assert(OUTPUT_MODES.aggressive)
  })

  it('conservative mode has no compression for dangerous tasks', () => {
    assert.strictEqual(OUTPUT_MODES.conservative.dangerousTaskCompression, 'none')
    assert.strictEqual(OUTPUT_MODES.conservative.safeTaskCompression, 'none')
  })

  it('balanced mode compresses safe but not dangerous tasks', () => {
    assert.strictEqual(OUTPUT_MODES.balanced.safeTaskCompression, 'aggressive')
    assert.strictEqual(OUTPUT_MODES.balanced.dangerousTaskCompression, 'none')
  })

  it('aggressive mode compresses all tasks', () => {
    assert.strictEqual(OUTPUT_MODES.aggressive.safeTaskCompression, 'maximum')
    assert.strictEqual(OUTPUT_MODES.aggressive.dangerousTaskCompression, 'partial')
  })
})

describe('generateOutputRules', () => {
  it('returns rules for conservative mode with dangerous task', () => {
    const rules = generateOutputRules('conservative', 'dangerous')
    assert(rules.length > 0)  // Conservative mode always generates rules
    assert(rules.includes('Conservative'))
  })

  it('returns empty string for balanced mode with dangerous task', () => {
    const rules = generateOutputRules('balanced', 'dangerous')
    assert.strictEqual(rules, '')
  })

  it('returns rules for balanced mode with safe task', () => {
    const rules = generateOutputRules('balanced', 'safe')
    assert(rules.length > 0)
    assert(rules.includes('Token-Efficient Output'))
    assert(rules.includes('Safe Task'))  // Capitalized "Safe Task"
  })

  it('returns rules for aggressive mode with any task', () => {
    const rules = generateOutputRules('aggressive', 'safe')
    assert(rules.length > 0)
    assert(rules.includes('Minimal'))

    const dangerousRules = generateOutputRules('aggressive', 'dangerous')
    assert(dangerousRules.length > 0)
  })

  it('returns rules for conservative mode with safe task', () => {
    const rules = generateOutputRules('conservative', 'safe')
    assert(rules.length > 0)
    assert(rules.includes('Conservative'))
    assert(!rules.includes('Maximum'))
  })

  it('defaults to balanced mode for invalid mode', () => {
    const rules = generateOutputRules('invalid', 'safe')
    assert(rules.length > 0)
    assert(rules.includes('Balanced'))
  })

  it('guards prototype-chain keys passed as mode', () => {
    const protoKeys = ['toString', 'constructor', 'valueOf', '__proto__']
    const expectedBalancedSafe = generateOutputRules('balanced', 'safe')

    for (const key of protoKeys) {
      const safeRules = generateOutputRules(key, 'safe')
      assert.strictEqual(typeof safeRules, 'string')
      assert.strictEqual(safeRules, expectedBalancedSafe)

      const complexRules = generateOutputRules(key, 'complex')
      assert.strictEqual(typeof complexRules, 'string')
      assert.strictEqual(complexRules, '')

      const dangerousRules = generateOutputRules(key, 'dangerous')
      assert.strictEqual(typeof dangerousRules, 'string')
      assert.strictEqual(dangerousRules, '')
    }
  })

  it('guards prototype-chain and unknown keys passed as taskType', () => {
    const invalidTaskTypes = ['toString', 'constructor', 'valueOf', '__proto__', 'unknown']
    const expectedConservative = generateOutputRules('conservative', 'safe')

    for (const taskType of invalidTaskTypes) {
      for (const mode of ['balanced', 'aggressive', 'invalid', 'toString']) {
        const result = generateOutputRules(mode, taskType)
        assert.strictEqual(typeof result, 'string')
        assert.strictEqual(result, '')
      }

      const conservative = generateOutputRules('conservative', taskType)
      assert.strictEqual(typeof conservative, 'string')
      assert.strictEqual(conservative, expectedConservative)
    }
  })

  it('guards prototype-chain keys passed as agent and preserves valid overrides', () => {
    const protoKeys = ['toString', 'constructor', 'valueOf', '__proto__']
    const sharedBalancedSafe = generateOutputRules('balanced', 'safe')
    const sharedAggressiveComplex = generateOutputRules('aggressive', 'complex')
    const sharedConservative = generateOutputRules('conservative', 'safe')

    for (const key of protoKeys) {
      assert.strictEqual(generateOutputRules('balanced', 'safe', key), sharedBalancedSafe)
      assert.strictEqual(generateOutputRules('aggressive', 'complex', key), sharedAggressiveComplex)
      assert.strictEqual(generateOutputRules('conservative', 'safe', key), sharedConservative)

      // Known agent with prototype-chain taskType must never leak Object.prototype properties
      const codexBalanced = generateOutputRules('balanced', key, 'codex')
      assert.strictEqual(typeof codexBalanced, 'string')
      assert.strictEqual(codexBalanced, '')

      const codexAggressive = generateOutputRules('aggressive', key, 'codex')
      assert.strictEqual(typeof codexAggressive, 'string')
      assert.strictEqual(codexAggressive, '')

      const codexConservative = generateOutputRules('conservative', key, 'codex')
      assert.strictEqual(typeof codexConservative, 'string')
      assert.strictEqual(codexConservative, sharedConservative)
    }

    // Valid per-agent overrides remain intact
    assert.strictEqual(generateOutputRules('balanced', 'safe', 'codex'), PER_AGENT_OVERRIDES.codex.safe)
    assert.strictEqual(generateOutputRules('aggressive', 'complex', 'codex'), PER_AGENT_OVERRIDES.codex.complex)
  })
})

describe('injectOutputRules', () => {
  it('returns existingContent untouched when generateOutputRules returns empty string', () => {
    const doc = '# Project\n\nExisting content.\n'
    assert.strictEqual(injectOutputRules(doc, 'balanced', 'dangerous'), doc)
    assert.strictEqual(injectOutputRules(doc, 'balanced', 'complex'), doc)
    assert.strictEqual(injectOutputRules(doc, 'balanced', 'toString'), doc)
    assert.strictEqual(injectOutputRules('', 'balanced', 'dangerous'), '')
  })

  it('handles empty and whitespace-only existingContent cleanly without leading blank lines', () => {
    const expected = generateOutputRules('balanced', 'safe').trim() + '\n'
    assert.strictEqual(injectOutputRules('', 'balanced', 'safe'), expected)
    assert.strictEqual(injectOutputRules('   \n\t\n  ', 'balanced', 'safe'), expected)
    assert(!expected.startsWith('\n'))
  })

  it('appends rules cleanly to existing markdown and ignores inline prose mentions', () => {
    const doc = '# Guide\n\nSee ## Token-Efficient Output for details.\n'
    const rules = generateOutputRules('conservative', 'safe').trim()
    const result = injectOutputRules(doc, 'conservative', 'safe')

    assert.strictEqual(result, doc.trimEnd() + '\n\n' + rules + '\n')
    assert(result.includes('See ## Token-Efficient Output for details.'))
  })

  it('replaces rules section at start of file without losing trailing ## and # sections', () => {
    const initial = [
      '## Token-Efficient Output (Balanced Mode)',
      '',
      'Old intro.',
      '',
      '### Core Rules',
      '- old rule',
      '',
      '## Architecture',
      'Keep architecture details.',
      '',
      '# Appendix',
      'Keep appendix details.',
      '',
    ].join('\n')

    const updated = injectOutputRules(initial, 'conservative', 'safe')
    const expected = [
      generateOutputRules('conservative', 'safe').trim(),
      '',
      '## Architecture',
      'Keep architecture details.',
      '',
      '# Appendix',
      'Keep appendix details.',
      '',
    ].join('\n')

    assert.strictEqual(updated, expected)
    assert(!updated.includes('### Core Rules'))
    assert(!updated.includes('Old intro.'))
  })

  it('replaces rules section in middle of file without losing preceding or trailing sections', () => {
    const before = '# Project Rules\n\nFollow repo conventions.\n\n'
    const after = [
      '## Testing',
      'Run npm test before committing.',
      '',
      '## Deployment',
      'Tag releases cleanly.',
      '',
      '# Notes',
      'Final section.',
      '',
    ].join('\n')
    const initial = before + generateOutputRules('aggressive', 'safe').trim() + '\n\n' + after

    const updated = injectOutputRules(initial, 'conservative', 'safe')
    assert.strictEqual(updated, before + generateOutputRules('conservative', 'safe').trim() + '\n\n' + after)
    assert(!updated.includes('### Core Rules'))
    assert(!updated.includes('### Safe Task Maximum Compression'))
  })

  it('replaces rules section at end of file cleanly', () => {
    const before = '# Project\n\nCore docs.\n\n'
    const initial = before + generateOutputRules('balanced', 'safe').trim() + '\n'

    const updated = injectOutputRules(initial, 'aggressive', 'dangerous')
    assert.strictEqual(updated, before + generateOutputRules('aggressive', 'dangerous').trim() + '\n')
    assert(!updated.includes('### Safe Task Optimizations'))
    assert(updated.includes('### Dangerous Task Partial Compression'))
  })

  it('replaces multi-subsection blocks with ### and #### headings without leaving orphans', () => {
    const initial = [
      '# Top',
      '',
      '## Token-Efficient Output (Aggressive Mode)',
      '',
      '### Core Rules',
      '- terse',
      '',
      '#### Deep Subheading',
      '- deep detail',
      '',
      '### Safe Task Maximum Compression',
      '- one char',
      '',
      '## Keep Me',
      'Body intact.',
      '',
    ].join('\n')

    const updated = injectOutputRules(initial, 'conservative', 'safe')
    assert.strictEqual(
      updated,
      '# Top\n\n' + generateOutputRules('conservative', 'safe').trim() + '\n\n## Keep Me\nBody intact.\n'
    )
    assert(!updated.includes('### Core Rules'))
    assert(!updated.includes('#### Deep Subheading'))
    assert(!updated.includes('### Safe Task Maximum Compression'))
  })

  it('handles zero-body section followed immediately by next heading and CRLF endings', () => {
    const zeroBody = '# Top\n\n## Token-Efficient Output\n## Next\nKeep this.\n'
    const updatedZero = injectOutputRules(zeroBody, 'conservative', 'safe')
    assert.strictEqual(
      updatedZero,
      '# Top\n\n' + generateOutputRules('conservative', 'safe').trim() + '\n\n## Next\nKeep this.\n'
    )

    const crlf = '# Top\r\n\r\n## Token-Efficient Output (Balanced Mode)\r\n\r\n### Core Rules\r\n- old\r\n\r\n## Next\r\nKeep CRLF.\r\n'
    const updatedCrlf = injectOutputRules(crlf, 'conservative', 'safe')
    assert.strictEqual(
      updatedCrlf,
      '# Top\r\n\r\n' + generateOutputRules('conservative', 'safe').trim() + '\n\n## Next\r\nKeep CRLF.\r\n'
    )
  })

  it('is byte-for-byte idempotent on repeat calls across modes, layouts, and transitions', () => {
    const layouts = [
      '',
      '   \n',
      '# Append Target\n\nExisting notes.\n',
      '# Inline Mention\n\nMentions ## Token-Efficient Output inline.\n',
      '## Token-Efficient Output (Conservative Mode)\n\nOld.\n\n## After\nKeep.\n',
      '# Before\n\n## Token-Efficient Output (Balanced Mode)\n\n### Core Rules\n- old\n\n## After\nKeep.\n',
      '# Before\n\n## Token-Efficient Output (Aggressive Mode)\n\n### Core Rules\n- old\n',
    ]

    const modePairs = [
      ['conservative', 'safe'],
      ['balanced', 'safe'],
      ['aggressive', 'safe'],
      ['aggressive', 'dangerous'],
      ['aggressive', 'complex'],
    ]

    for (const doc of layouts) {
      for (const [mode, taskType] of modePairs) {
        const once = injectOutputRules(doc, mode, taskType)
        const twice = injectOutputRules(once, mode, taskType)
        assert.strictEqual(twice, once)
      }

      // Mode transitions: aggressive -> conservative -> balanced -> aggressive
      const s1 = injectOutputRules(doc, 'aggressive', 'safe')
      const s2 = injectOutputRules(s1, 'conservative', 'safe')
      const s3 = injectOutputRules(s2, 'balanced', 'safe')
      const s4 = injectOutputRules(s3, 'aggressive', 'safe')
      assert.strictEqual(injectOutputRules(s2, 'conservative', 'safe'), s2)
      assert.strictEqual(injectOutputRules(s3, 'balanced', 'safe'), s3)
      assert.strictEqual(s4, s1)
    }
  })
})
