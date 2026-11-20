/**
 * Process supervisor for dsh-scripts.
 *
 * Every script run is a detached child in its own process group, so `stop` can
 * signal the whole tree (`kill(-pgid)`): `ssh -N` spawned by an `exec ssh` line,
 * a shell wrapper, and anything else the command started all go away together.
 *
 * The ring buffer keeps the last ~200 KB for the UI; the log file keeps
 * everything, and the newest 20 runs per script survive.
 *
 * @module dsh-scripts/supervisor
 */

import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { mkdir, open, readdir, stat, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

/** How many bytes the in-memory tail keeps for the UI. */
const RING_BYTES = 200_000
/** Runs kept on disk per script. */
const KEEP_RUNS = 20
/** SIGKILL grace period after SIGTERM. */
const KILL_GRACE_MS = 5_000

/** @typedef {{ id: string, scriptId: string, status: 'running'|'succeeded'|'failed'|'stopped'|'canceled', startedAt: number, endedAt: number|null, exitCode: number|null, signal: string|null, logPath: string, truncated: boolean }} Run */

/** @typedef {{ id: string, name: string, kind: 'service'|'task', group: string, cwd: string, env: Record<string,string>, command: string }} Script */

export class Supervisor {
  /**
   * @param {{ logsRoot: string, onRun: (run: Run) => void }} options
   */
  constructor({ logsRoot, onRun }) {
    this.logsRoot = logsRoot
    this.onRun = onRun
    /** @type {Map<string, any>} scriptId → live record */
    this.active = new Map()
    /** @type {Map<string, Run>} scriptId → last finished run */
    this.last = new Map()
  }

  /** The live or last run of one script, or null. */
  getRun(scriptId) {
    const live = this.active.get(scriptId)
    if (live !== undefined) return live.run
    return this.last.get(scriptId) ?? null
  }

  /** Every live run (used for the state payload). */
  liveRuns() {
    return [...this.active.values()].map((record) => record.run)
  }

  /**
   * Start one script. A `service` stays running until stopped or it exits; a
   * `task` ends on its own. Starting a running script is a no-op.
   *
   * @param {Script} script
   * @returns {Promise<Run>}
   */
  async start(script) {
    const live = this.active.get(script.id)
    if (live !== undefined) return live.run

    const runId = `r_${randomUUID().replaceAll('-', '').slice(0, 12)}`
    const dir = join(this.logsRoot, script.id)
    const logPath = join(dir, `${runId}.log`)
    /** @type {Run} */
    const run = {
      id: runId,
      scriptId: script.id,
      status: 'running',
      startedAt: Date.now(),
      endedAt: null,
      exitCode: null,
      signal: null,
      logPath,
      truncated: false,
    }

    let child
    try {
      await mkdir(dir, { recursive: true })
      child = spawn(script.command, {
        shell: true,
        cwd: script.cwd === '' ? undefined : script.cwd,
        env: { ...process.env, ...script.env },
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      run.status = 'failed'
      run.endedAt = run.startedAt
      this.finish(script, run, `[dsh-scripts] failed to start: ${messageOf(error)}\n`)
      return run
    }

    const stream = createWriteStream(logPath, { flags: 'a' })
    const record = {
      scriptId: script.id,
      script,
      child,
      run,
      ring: '',
      stream,
      stopping: false,
      done: false,
      /** @type {NodeJS.Timeout|null} */
      killTimer: null,
    }
    this.active.set(script.id, record)

    const append = (chunk) => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      if (text.length === 0) return
      record.ring += text
      if (record.ring.length > RING_BYTES) {
        record.ring = record.ring.slice(record.ring.length - RING_BYTES)
        run.truncated = true
      }
      stream.write(text)
    }

    child.stdout?.on('data', append)
    child.stderr?.on('data', append)
    child.on('error', (error) => {
      append(`[dsh-scripts] spawn error: ${messageOf(error)}\n`)
      this.settle(record, null, null)
    })
    // `close` (not `exit`) so both pipes have been flushed into the log first.
    child.on('close', (code, signal) => this.settle(record, code, signal))

    this.onRun(run)
    return run
  }

  /**
   * Signal one script's process group; escalates to SIGKILL after a grace
   * period. Returns the run that was stopped (or the last run when idle).
   *
   * @param {string} scriptId
   * @returns {Run|null}
   */
  stop(scriptId) {
    const record = this.active.get(scriptId)
    if (record === undefined) return this.last.get(scriptId) ?? null
    if (record.stopping) return record.run
    record.stopping = true
    const pid = record.child.pid
    signalGroup(pid, 'SIGTERM')
    record.killTimer = setTimeout(() => signalGroup(pid, 'SIGKILL'), KILL_GRACE_MS)
    record.killTimer?.unref?.()
    return record.run
  }

  /**
   * Stop then start; used by the 重启 button.
   *
   * @param {Script} script
   * @returns {Promise<Run>}
   */
  async restart(script) {
    this.stop(script.id)
    await this.waitForExit(script.id, KILL_GRACE_MS + 1_000)
    return this.start(script)
  }

  /** Wait until a script leaves the active map (or the deadline passes). */
  async waitForExit(scriptId, timeoutMs) {
    const deadline = Date.now() + timeoutMs
    while (this.active.has(scriptId) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }

  /** Kill everything this supervisor started (plugin dispose / Host shutdown). */
  stopAll() {
    for (const [scriptId] of this.active) {
      this.stop(scriptId)
    }
  }

  /** Tail of one run's log file (the bytes actually shown in the panel). */
  async readTail(run, bytes = 20_000) {
    if (run === null || run === undefined || run.logPath === '') return ''
    const limit = Math.min(Math.max(Number.isFinite(bytes) ? bytes : 20_000, 1), 131_072)
    const handle = await open(run.logPath, 'r').catch(() => null)
    if (handle === null) return ''
    try {
      const info = await handle.stat()
      const start = Math.max(0, info.size - limit)
      const length = info.size - start
      if (length === 0) return ''
      const buffer = Buffer.alloc(length)
      await handle.read(buffer, 0, length, start)
      return buffer.toString('utf8')
    } finally {
      await handle.close()
    }
  }

  /** Finalize a record exactly once: status mapping, timers, persistence. */
  settle(record, code, signal) {
    if (record.done) return
    record.done = true
    if (record.killTimer !== null) clearTimeout(record.killTimer)
    const run = record.run
    run.endedAt = Date.now()
    run.exitCode = Number.isFinite(code) ? code : null
    run.signal = typeof signal === 'string' ? signal : null
    if (record.stopping) {
      // User-initiated stop: a service is `stopped`, a task is `canceled`.
      run.status = record.script.kind === 'task' ? 'canceled' : 'stopped'
    } else if (record.script.kind === 'task') {
      run.status = code === 0 ? 'succeeded' : 'failed'
    } else {
      run.status = code === 0 ? 'stopped' : 'failed'
    }
    record.stream.end()
    this.active.delete(record.scriptId)
    this.last.set(record.scriptId, run)
    this.onRun(run)
    this.prune(record.scriptId).catch(() => undefined)
  }

  /** Mark a run failed without a child (spawn failure). */
  finish(script, run, detail) {
    run.endedAt = Date.now()
    this.last.set(script.id, run)
    this.onRun(run)
    void detail
  }

  /** Keep only the newest KEEP_RUNS log files of one script. */
  async prune(scriptId) {
    const dir = join(this.logsRoot, scriptId)
    const names = await readdir(dir).catch(() => [])
    if (names.length <= KEEP_RUNS) return
    const stamped = await Promise.all(
      names
        .filter((name) => name.endsWith('.log'))
        .map(async (name) => {
          const info = await stat(join(dir, name)).catch(() => null)
          return { name, mtime: info?.mtimeMs ?? 0 }
        }),
    )
    stamped.sort((a, b) => b.mtime - a.mtime)
    for (const { name } of stamped.slice(KEEP_RUNS)) {
      await unlink(join(dir, name)).catch(() => undefined)
    }
  }
}

/** Signal a whole process group, ignoring a group that already left. */
function signalGroup(pid, signal) {
  if (!Number.isInteger(pid) || pid <= 0) return
  try {
    process.kill(-pid, signal)
  } catch {
    try {
      process.kill(pid, signal)
    } catch {
      // Already gone: nothing to do.
    }
  }
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}
