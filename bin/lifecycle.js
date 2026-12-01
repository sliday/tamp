import { readFileSync, writeFileSync, unlinkSync, mkdirSync, realpathSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import http from 'node:http'
import { CONFIG_PATH } from '../config.js'

const TAMP_DIR = dirname(CONFIG_PATH)

function normalizePort(port) {
  if (typeof port === 'number') {
    return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null
  }
  if (typeof port === 'string' && /^[1-9]\d{0,4}$/.test(port)) {
    const n = Number(port)
    return n >= 1 && n <= 65535 ? n : null
  }
  return null
}

export function pidFilePath(port) {
  const validPort = normalizePort(port)
  if (validPort === null) {
    throw new RangeError('Invalid port: expected integer between 1 and 65535')
  }
  return join(TAMP_DIR, `tamp-${validPort}.pid`)
}

// Symlink-safe resolver. Returns the real filesystem path for an existing
// PID file, or the original path when the file doesn't exist yet (so write
// operations land on the expected path). This prevents a symlink-swap
// attacker from redirecting our read/write to a privileged file.
function resolvePidPath(port) {
  const p = pidFilePath(port)
  try {
    if (existsSync(p)) return realpathSync(p)
  } catch { /* fall through to raw path */ }
  return p
}

export function writePidFile(port) {
  const validPort = normalizePort(port)
  if (validPort === null) {
    throw new RangeError('Invalid port: expected integer between 1 and 65535')
  }
  mkdirSync(TAMP_DIR, { recursive: true, mode: 0o700 })
  const file = resolvePidPath(validPort)
  writeFileSync(file, `${process.pid}\n${Date.now()}\n`, { mode: 0o600 })
  return file
}

export function readPidFile(port) {
  const validPort = normalizePort(port)
  if (validPort === null) return null
  try {
    const [pidStr, startedStr] = readFileSync(resolvePidPath(validPort), 'utf8').split('\n')
    const pid = Number(pidStr)
    if (!pid) return null
    return { pid, startedAt: Number(startedStr) || null }
  } catch { return null }
}

export function clearPidFile(port) {
  const validPort = normalizePort(port)
  if (validPort === null) return
  try { unlinkSync(resolvePidPath(validPort)) } catch {}
}

export function isProcessAlive(pid) {
  if (!pid) return false
  try { process.kill(pid, 0); return true } catch { return false }
}

function isTampCommand(cmd) {
  if (!cmd) return false
  const lower = cmd.toLowerCase()
  return /\btamp\b/.test(lower) || lower.includes('tamp.js') || /(?:^|[/\\])tamp(?:[/\\]|$)/.test(lower)
}

export function isTampProcess(pid, { readCmd } = {}) {
  if (!pid) return false
  if (!readCmd && process.platform === 'win32') return null
  try {
    const raw = readCmd
      ? readCmd(pid)
      : execFileSync('ps', ['-p', String(pid), '-o', 'command='], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        })
    if (raw == null) return null
    const cmd = String(raw).trim()
    if (!cmd) return false
    return isTampCommand(cmd)
  } catch {
    return null
  }
}

export function checkPort(port, timeoutMs = 1000) {
  const validPort = normalizePort(port)
  if (validPort === null) return Promise.resolve(false)
  return new Promise(resolve => {
    let settled = false
    const done = (val) => {
      if (settled) return
      settled = true
      resolve(val)
    }
    const req = http.get(`http://127.0.0.1:${validPort}/health`, (res) => {
      res.on('error', () => done(false))
      res.resume()
      done(res.statusCode === 200)
    })
    req.on('error', () => done(false))
    req.setTimeout(timeoutMs, () => {
      done(false)
      req.destroy()
    })
  })
}

export function fetchHealth(port, timeoutMs = 1500, { maxBytes = 65536 } = {}) {
  const validPort = normalizePort(port)
  if (validPort === null) return Promise.resolve(null)
  const resolvedMaxBytes = Number.isSafeInteger(maxBytes) && maxBytes > 0 ? maxBytes : 65536
  return new Promise(resolve => {
    let settled = false
    const done = (val) => {
      if (settled) return
      settled = true
      resolve(val)
    }
    const req = http.get(`http://127.0.0.1:${validPort}/health`, (res) => {
      res.on('error', () => done(null))
      if (res.statusCode !== 200) {
        res.resume()
        done(null)
        return
      }
      const chunks = []
      let totalBytes = 0
      res.on('data', (chunk) => {
        if (settled) return
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        totalBytes += buf.length
        if (totalBytes > resolvedMaxBytes) {
          done(null)
          res.destroy()
          req.destroy()
          return
        }
        chunks.push(buf)
      })
      res.on('end', () => {
        if (settled) return
        try { done(JSON.parse(Buffer.concat(chunks, totalBytes).toString('utf8'))) }
        catch { done(null) }
      })
    })
    req.on('error', () => done(null))
    req.setTimeout(timeoutMs, () => {
      done(null)
      req.destroy()
    })
  })
}

export function formatAge(ms) {
  if (!ms || ms < 0) return 'unknown'
  const s = Math.floor(ms / 1000)
  if (s < 60) return `${s}s ago`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  return `${Math.floor(h / 24)}d ago`
}

export async function diagnoseBindConflict(port) {
  const health = await fetchHealth(port)
  if (health && health.status === 'ok' && health.version) {
    const rec = readPidFile(port)
    const pidInfo = rec && rec.startedAt
      ? ` (pid ${rec.pid}, started ${formatAge(Date.now() - rec.startedAt)})`
      : rec ? ` (pid ${rec.pid})` : ''
    return {
      kind: 'tamp',
      version: health.version,
      pid: rec?.pid || null,
      message: `Tamp v${health.version} already running on :${port}${pidInfo}.\n  Run 'tamp stop' to replace it, or set TAMP_PORT=${Number(port) + 1} to run alongside it.`,
    }
  }
  return {
    kind: 'other',
    message: `Port ${port} is in use by another process (not Tamp).\n  Free it with: lsof -ti:${port} | xargs kill\n  Or set TAMP_PORT=${Number(port) + 1}.`,
  }
}

export async function reconcileStalePidFile(port, { checkIsTamp = isTampProcess } = {}) {
  const rec = readPidFile(port)
  if (!rec) return { wasStale: false }
  if (!isProcessAlive(rec.pid)) {
    clearPidFile(port)
    return { wasStale: true, pid: rec.pid }
  }
  if (checkIsTamp(rec.pid) === false) {
    clearPidFile(port)
    return { wasStale: true, pid: rec.pid, reason: 'pid-reused' }
  }
  return { wasStale: false }
}

export function installShutdown({ server, getSidecar, port, onBeforeExit }) {
  let shuttingDown = false
  const handlers = {}

  function shutdown(signal) {
    if (shuttingDown) return
    shuttingDown = true

    if (port != null) clearPidFile(port)

    const sidecar = getSidecar?.()
    if (sidecar && !sidecar.killed) {
      try { sidecar.kill('SIGTERM') } catch {}
      const killTimer = setTimeout(() => {
        try { if (sidecar && !sidecar.killed) sidecar.kill('SIGKILL') } catch {}
      }, 500)
      killTimer.unref?.()
    }

    const forceExit = setTimeout(() => {
      try { server?.closeAllConnections?.() } catch {}
      process.exit(0)
    }, 2000)
    forceExit.unref?.()

    try {
      if (server && typeof server.close === 'function') {
        server.close(() => {
          clearTimeout(forceExit)
          onBeforeExit?.(signal)
          process.exit(0)
        })
      } else {
        clearTimeout(forceExit)
        onBeforeExit?.(signal)
        process.exit(0)
      }
    } catch {
      process.exit(0)
    }
  }

  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    handlers[sig] = () => shutdown(sig)
    process.on(sig, handlers[sig])
  }

  const exitHandler = () => {
    if (port != null) clearPidFile(port)
    const sidecar = getSidecar?.()
    try { sidecar?.kill('SIGKILL') } catch {}
  }
  process.on('exit', exitHandler)
  handlers.exit = exitHandler

  return function uninstall() {
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      if (handlers[sig]) process.off(sig, handlers[sig])
    }
    if (handlers.exit) process.off('exit', handlers.exit)
  }
}
