/**
 * Persistent state of dsh-scripts.
 *
 * One JSON document at `<DSH_HOME>/dsh-scripts.json` holds every script plus the
 * last run of each one (enough to show "exit 1 / 3.4s" after a DSH restart).
 * Writes are atomic (tmp + rename) and go through the caller's serialization:
 * the store itself owns no lock, because the Host route handler is the only
 * writer.
 *
 * @module dsh-scripts/store
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/** The empty document; also the shape every read is normalized into. */
export function emptyState() {
  return { version: 1, scripts: [], runs: {}, groups: [], migratedLegacy: false }
}

/**
 * Read the store; a missing file is an empty document, malformed JSON throws
 * with `code = "store_corrupt"` so the route can report it instead of resetting
 * the user's scripts.
 *
 * @param {string} file
 * @returns {Promise<ReturnType<typeof emptyState>>}
 */
export async function readStore(file) {
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (/** @type {any} */ (error)?.code === 'ENOENT') return emptyState()
    throw error
  }
  try {
    return normalizeState(JSON.parse(raw))
  } catch {
    throw Object.assign(new Error('store_corrupt'), { code: 'store_corrupt', path: file })
  }
}

/**
 * Replace the document atomically.
 *
 * @param {string} file
 * @param {ReturnType<typeof emptyState>} state
 */
export async function writeStore(file, state) {
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
  await rename(tmp, file)
}

/** Keep only known fields, coerce types, and drop unreadable records. */
export function normalizeState(raw) {
  const state = emptyState()
  if (raw === null || typeof raw !== 'object') return state
  if (Array.isArray(raw.scripts)) {
    for (const value of raw.scripts) {
      const script = normalizeScript(value)
      if (script !== undefined) state.scripts.push(script)
    }
  }
  if (raw.runs !== null && typeof raw.runs === 'object' && !Array.isArray(raw.runs)) {
    for (const [id, value] of Object.entries(raw.runs)) {
      const run = normalizeRun(id, value)
      if (run !== undefined) state.runs[id] = run
    }
  }
  if (Array.isArray(raw.groups)) {
    const seen = new Set()
    for (const value of raw.groups) {
      if (typeof value !== 'string') continue
      const name = value.trim()
      if (name === '' || seen.has(name)) continue
      seen.add(name)
      state.groups.push(name)
    }
  }
  state.migratedLegacy = raw.migratedLegacy === true
  return state
}

/** One script record; `undefined` when the record is unusable. */
function normalizeScript(raw) {
  if (raw === null || typeof raw !== 'object') return undefined
  if (typeof raw.id !== 'string' || raw.id.length === 0) return undefined
  if (typeof raw.command !== 'string' || raw.command.trim().length === 0) return undefined
  const kind = raw.kind === 'task' ? 'task' : 'service'
  return {
    id: raw.id,
    name: typeof raw.name === 'string' && raw.name.trim().length > 0 ? raw.name.trim() : raw.command.trim().split('\n')[0].slice(0, 60),
    kind,
    group: typeof raw.group === 'string' ? raw.group.trim() : '',
    cwd: typeof raw.cwd === 'string' ? raw.cwd : '',
    env: normalizeEnv(raw.env),
    command: raw.command,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  }
}

/** `{ KEY: "value" }` with string values only. */
export function normalizeEnv(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
  /** @type {Record<string, string>} */
  const env = {}
  for (const [key, value] of Object.entries(raw)) {
    if (typeof key !== 'string' || key.trim().length === 0) continue
    if (typeof value === 'string') env[key] = value
    else if (typeof value === 'number' || typeof value === 'boolean') env[key] = String(value)
  }
  return env
}

/** One persisted last-run record. */
function normalizeRun(scriptId, raw) {
  if (raw === null || typeof raw !== 'object') return undefined
  if (typeof raw.id !== 'string' || raw.id.length === 0) return undefined
  const status = ['running', 'succeeded', 'failed', 'stopped', 'canceled'].includes(raw.status) ? raw.status : 'stopped'
  // A run persisted as `running` cannot be alive after a Host restart: the
  // process belonged to the previous Host process. Present it as stopped.
  const restored = status === 'running'
  return {
    id: raw.id,
    scriptId,
    status: restored ? 'stopped' : status,
    startedAt: Number.isFinite(raw.startedAt) ? raw.startedAt : Date.now(),
    endedAt: Number.isFinite(raw.endedAt) ? raw.endedAt : restored ? Date.now() : null,
    exitCode: Number.isFinite(raw.exitCode) ? raw.exitCode : null,
    signal: typeof raw.signal === 'string' ? raw.signal : null,
    logPath: typeof raw.logPath === 'string' ? raw.logPath : '',
    truncated: raw.truncated === true,
  }
}
