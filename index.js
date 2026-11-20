/**
 * Host half of dsh-scripts.
 *
 * Owns three things:
 * - one JSON document (`<DSH_HOME>/dsh-scripts.json`) with scripts and the last
 *   run of each,
 * - the process supervisor (see `lib/supervisor.js`),
 * - the `/api/dsh-scripts/*` routes the browser panel talks to, and the
 *   `script_manager` tool so the model can do the same from a conversation.
 *
 * The browser half never touches the filesystem; every mutation is one POST to
 * `action`, serialized here so two tabs cannot interleave read-modify-write.
 *
 * @module dsh-scripts
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

import { emptyState, normalizeEnv, readStore, writeStore } from './lib/store.js'
import { importLegacy } from './lib/legacy.js'
import { Supervisor } from './lib/supervisor.js'

export const name = 'dsh-scripts'

/** The loopback web server is the only required service (the tool is optional). */
export const inject = ['webServer']

const BASE = '/api/dsh-scripts'
const ROUTE_STATE = `${BASE}/state`
const ROUTE_ACTION = `${BASE}/action`
const ROUTE_LOGS = `${BASE}/logs`
const ROUTE_DIAG = `${BASE}/diag`
/** Largest accepted POST body (a script command is small; logs are GETs). */
const MAX_BODY_BYTES = 256 * 1024
const KINDS = ['service', 'task']
const EDITABLE = ['name', 'kind', 'group', 'cwd', 'env', 'command']

/**
 * @param {any} ctx
 * @param {any} _config
 */
export function apply(ctx) {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  const storePath = join(home, 'dsh-scripts.json')
  const logsRoot = join(home, 'dsh-scripts', 'logs')

  /** @type {ReturnType<typeof emptyState>} */
  let state = emptyState()
  /** Serializes store mutations (never two writers). */
  let queue = Promise.resolve()

  /** @template T @param {() => Promise<T>} task @returns {Promise<T>} */
  const serialize = (task) => {
    const next = queue.then(task, task)
    queue = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  const persist = () => serialize(() => writeStore(storePath, state))

  /** Load the document and, on a fresh store, import legacy run-config tasks. */
  const ready = serialize(async () => {
    state = await readStore(storePath)
    if (!state.migratedLegacy && state.scripts.length === 0) {
      const imported = await importLegacy(state, home)
      state.migratedLegacy = true
      if (imported > 0) await writeStore(storePath, state)
    }
    if (syncGroups()) await writeStore(storePath, state)
    await mkdir(logsRoot, { recursive: true })
  })

  const supervisor = new Supervisor({
    logsRoot,
    onRun: (run) => {
      state.runs[run.scriptId] = run
      persist().catch((error) => ctx.logger.warn(`[dsh-scripts] persist run failed: ${String(error)}`))
    },
  })

  // A Host shutdown stops every service: nothing of ours may outlive the plugin.
  ctx.effect(
    () => () => supervisor.stopAll(),
    'dsh-scripts: stop supervised processes',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: ROUTE_STATE,
        handler: guardRoute(async (request, response) => {
          await ready
          sendJson(response, 200, {
            scripts: state.scripts,
            groups: state.groups,
            runs: { ...state.runs, ...liveRuns(supervisor) },
            migratedLegacy: state.migratedLegacy,
            now: Date.now(),
          })
        }),
      }),
    'dsh-scripts: state route',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: ROUTE_ACTION,
        handler: guardRoute(async (request, response) => {
          await ready
          const payload = await readJsonBody(request)
          const result = await performAction(payload)
          sendJson(response, result.status, result.body)
        }),
      }),
    'dsh-scripts: action route',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: ROUTE_DIAG,
        handler: guardRoute(async (request, response) => {
          const payload = await readJsonBody(request)
          await appendDiag(payload)
          sendJson(response, 200, { ok: true })
        }),
      }),
    'dsh-scripts: client diag route',
  )

  /** Append one client-side failure report (best effort, never throws to caller). */
  async function appendDiag(payload) {
    const file = join(home, 'dsh-scripts', 'client-errors.log')
    const line = `${JSON.stringify({ at: new Date().toISOString(), ...payload })}\n`
    await mkdir(join(home, 'dsh-scripts'), { recursive: true })
    // Keep the diagnostic file small: diagnostics must never become a disk issue.
    const existing = await readFile(file, 'utf8').catch(() => '')
    const next = (existing.length > 256_000 ? existing.slice(existing.length - 128_000) : existing) + line
    await writeFile(file, next).catch(() => undefined)
  }

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: ROUTE_LOGS,
        handler: guardRoute(async (request, response) => {
          await ready
          const url = new URL(request.url ?? ROUTE_LOGS, 'http://127.0.0.1')
          const id = url.searchParams.get('id') ?? ''
          const runId = url.searchParams.get('run')
          const tail = Number(url.searchParams.get('tail') ?? '20000')
          const script = findScript(id)
          if (script === undefined) {
            sendText(response, 404, 'unknown script')
            return
          }
          const run = currentRun(script.id)
          if (run === null || (runId !== null && runId !== '' && run.id !== runId)) {
            sendText(response, 404, 'unknown run')
            return
          }
          const body = await supervisor.readTail(run, tail)
          response.writeHead(200, {
            'content-type': 'text/plain; charset=utf-8',
            'cache-control': 'no-store',
          })
          response.end(body)
        }),
      }),
    'dsh-scripts: logs route',
  )

  // The model-facing surface. Register lazily so a deployment without the tool
  // registry still gets the panel.
  ctx.inject(['tools'], (toolCtx) => {
    const tools = toolCtx.get('tools')
    if (tools === undefined) return
    ctx.effect(() => {
      try {
        return tools.register(scriptManagerTool())
      } catch (error) {
        // A registry that rejects the definition must not take the panel down.
        ctx.logger?.warn?.(`[dsh-scripts] script_manager registration failed: ${messageOf(error)}`)
        return undefined
      }
    }, 'dsh-scripts: script_manager tool')
  })

  /** Add a script's group to the ordered library list when it is new. */
  function ensureGroup(name) {
    if (typeof name !== 'string' || name === '') return false
    if (state.groups.includes(name)) return false
    state.groups.push(name)
    return true
  }

  /** Append every script group that predates the ordered list. */
  function syncGroups() {
    let changed = false
    for (const script of state.scripts) {
      if (ensureGroup(script.group)) changed = true
    }
    return changed
  }

  /** The live run, else the last finished run, else the persisted one. */
  function currentRun(scriptId) {
    return supervisor.getRun(scriptId) ?? state.runs[scriptId] ?? null
  }

  /** @param {string} id */
  function findScript(id) {
    return state.scripts.find((script) => script.id === id)
  }

  /** @param {Record<string, unknown>} input */
  function createScript(input) {
    const script = {
      id: `s_${randomUUID().replaceAll('-', '').slice(0, 12)}`,
      name: requireText(input.name, 'name', 120),
      kind: requireKind(input.kind),
      group: typeof input.group === 'string' ? input.group.trim().slice(0, 60) : '',
      cwd: typeof input.cwd === 'string' ? input.cwd.trim() : '',
      env: normalizeEnv(input.env),
      command: requireText(input.command, 'command', 20_000),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }
    state.scripts.push(script)
    ensureGroup(script.group)
    return script
  }

  /** @param {ReturnType<typeof createScript>} script @param {Record<string, unknown>} patch */
  function updateScript(script, patch) {
    for (const key of EDITABLE) {
      if (!(key in patch)) continue
      if (key === 'name') script.name = requireText(patch.name, 'name', 120)
      else if (key === 'kind') script.kind = requireKind(patch.kind)
      else if (key === 'command') script.command = requireText(patch.command, 'command', 20_000)
      else if (key === 'group') script.group = String(patch.group ?? '').trim().slice(0, 60)
      else if (key === 'cwd') script.cwd = String(patch.cwd ?? '').trim()
      else if (key === 'env') script.env = normalizeEnv(patch.env)
    }
    script.updatedAt = new Date().toISOString()
    ensureGroup(script.group)
    return script
  }

  /**
   * One action request. Errors are returned as data so both callers (HTTP and
   * the model tool) can report them without throwing across the wire.
   *
   * @param {Record<string, unknown>} payload
   * @returns {Promise<{ status: number, body: any }>}
   */
  async function performAction(payload) {
    try {
      return await runAction(payload)
    } catch (error) {
      const code = /** @type {any} */ (error)?.code
      if (typeof code === 'string' && /^[a-z_]+$/.test(code)) {
        return { status: 400, body: { error: code, message: messageOf(error) } }
      }
      ctx.logger.warn(`[dsh-scripts] action ${String(payload?.op)} failed: ${messageOf(error)}`)
      return { status: 500, body: { error: 'internal_error', message: messageOf(error) } }
    }
  }

  /** @param {Record<string, unknown>} payload */
  async function runAction(payload) {
    const op = typeof payload?.op === 'string' ? payload.op : ''
    if (op === 'create') {
      const script = createScript(/** @type {Record<string, unknown>} */ (payload.script))
      await persist()
      return { status: 200, body: { script } }
    }
    if (op === 'createGroup') {
      const name = requireText(payload.name, 'name', 60)
      if (state.groups.some((group) => group === name)) throw fail('duplicate_group', `group ${JSON.stringify(name)} already exists`)
      state.groups.push(name)
      await persist()
      return { status: 200, body: { groups: state.groups } }
    }
    if (op === 'reorderGroups') {
      const names = Array.isArray(payload.names) ? payload.names.filter((value) => typeof value === 'string') : []
      const known = new Set(state.groups)
      for (const name of names) {
        if (!known.has(name)) throw fail('unknown_group', `group ${JSON.stringify(name)} does not exist`)
      }
      // Requested order first, then any group the caller did not mention.
      const ordered = names.filter((name, index) => names.indexOf(name) === index)
      for (const name of state.groups) if (!ordered.includes(name)) ordered.push(name)
      state.groups = ordered
      await persist()
      return { status: 200, body: { groups: state.groups } }
    }
    if (op === 'importLegacy') {
      const imported = await importLegacy(state, home)
      state.migratedLegacy = true
      await persist()
      return { status: 200, body: { imported, scripts: state.scripts } }
    }

    const id = typeof payload.id === 'string' ? payload.id : ''
    const script = findScript(id)
    if (script === undefined) throw fail('not_found', `script ${JSON.stringify(id)} does not exist`)

    switch (op) {
      case 'update': {
        const patch = payload.patch !== null && typeof payload.patch === 'object' ? payload.patch : {}
        updateScript(script, /** @type {Record<string, unknown>} */ (patch))
        await persist()
        return { status: 200, body: { script } }
      }
      case 'duplicate': {
        const copy = createScript({
          name: `${script.name} copy`,
          kind: script.kind,
          group: script.group,
          cwd: script.cwd,
          env: script.env,
          command: script.command,
        })
        await persist()
        return { status: 200, body: { script: copy } }
      }
      case 'delete': {
        if (supervisor.getRun(id)?.status === 'running') {
          supervisor.stop(id)
          await supervisor.waitForExit(id, 6_000)
        }
        state.scripts = state.scripts.filter((value) => value.id !== id)
        delete state.runs[id]
        await persist()
        return { status: 200, body: { deleted: true } }
      }
      case 'start': {
        const run = await supervisor.start({ ...script, cwd: script.cwd === '' ? home : script.cwd })
        return { status: 200, body: { run } }
      }
      case 'stop': {
        const run = supervisor.stop(id)
        if (run === null) throw fail('no_run', 'this script has never run')
        return { status: 200, body: { run } }
      }
      case 'restart': {
        const run = await supervisor.restart({ ...script, cwd: script.cwd === '' ? home : script.cwd })
        return { status: 200, body: { run } }
      }
      default:
        throw fail('unknown_op', `unknown action ${JSON.stringify(op)}`)
    }
  }

  /**
   * `script_manager` — the same actions, exposed to the model.
   * The definition is hand-written (no `@deepseek-ai/dsh-tools` import) so this
   * bundle depends on nothing but Node builtins.
   */
  function scriptManagerTool() {
    return {
      name: 'script_manager',
      description:
        'Manage dsh-scripts: scripts shown in the Web right sidebar, split into long-lived "service" entries (status light, start/stop/restart) and one-off "task" entries (run once, keep exit code and log). Use action=list to see them before acting; create/update/delete/start/stop/restart as the user asks. action=logs returns the tail of that run output; kind="service" entries are long-lived (start/stop/restart), kind="task" entries run once and keep their exit code.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'get', 'create', 'update', 'delete', 'start', 'stop', 'restart', 'logs'],
            description: 'The operation.',
          },
          id: { type: 'string', description: 'Script id; required except for list/create.' },
          name: { type: 'string', description: 'Display name (create; optional in update).' },
          kind: {
            type: 'string',
            enum: KINDS,
            description: '"service" (long-lived, status light) or "task" (runs once).',
          },
          group: { type: 'string', description: 'Library group shown in the panel.' },
          cwd: { type: 'string', description: 'Working directory; empty = the DSH home directory.' },
          command: { type: 'string', description: 'Shell command; required for create/kind=task.' },
          env: {
            type: 'object',
            description: 'Environment variables merged over the Host environment, e.g. {"LOCAL_PORT":"8080"}.',
          },
          tail: { type: 'integer', description: 'With action=logs: bytes of the tail to return (default 20000).' },
        },
        // `required` is a JSON Schema array of property names, not a flag — a
        // per-property `required: true` is rejected outright by the gateway
        // (deepseek-v4.1-flash is strict: "true is not of type array").
        required: ['action'],
      },
      output: {
        // `text` carries the action payload as JSON: one fixed shape keeps the
        // result schema inside the supported subset, and the renderer hands the
        // model exactly that text.
        schema: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            text: { type: 'string' },
          },
          required: ['ok', 'text'],
          additionalProperties: false,
        },
        render: (_args, value) => [{ type: 'text', text: value.text }],
      },
      async execute(args) {
        await ready
        const action = String(args?.action ?? '')
        /** Wrap one payload so both success and failure keep the fixed shape. */
        const answer = (value) => ({ ok: true, text: JSON.stringify(value, null, 2) })
        const failure = (message) => ({ ok: false, text: JSON.stringify({ ok: false, message }, null, 2) })
        if (action === 'list') {
          return answer({ scripts: state.scripts, runs: { ...state.runs, ...liveRuns(supervisor) } })
        }
        if (action === 'get') {
          const script = findScript(String(args.id ?? ''))
          if (script === undefined) return failure('script not found')
          return answer({ script, run: currentRun(script.id) ?? undefined })
        }
        if (action === 'logs') {
          const script = findScript(String(args.id ?? ''))
          if (script === undefined) return failure('script not found')
          const run = currentRun(script.id)
          if (run === null) return failure('this script has never run')
          const log = await supervisor.readTail(run, args.tail)
          return answer({ script, run, log })
        }
        /** @type {Record<string, unknown>} */
        const payload =
          action === 'create'
            ? {
                op: 'create',
                script: {
                  name: args.name,
                  kind: args.kind,
                  group: args.group,
                  cwd: args.cwd,
                  command: args.command,
                  env: args.env,
                },
              }
            : action === 'update'
              ? {
                  op: 'update',
                  id: args.id,
                  patch: pick(args, ['name', 'kind', 'group', 'cwd', 'command', 'env']),
                }
              : { op: action, id: args.id }
        const result = await performAction(payload)
        if (result.status >= 400) {
          return failure(result.body?.message ?? result.body?.error ?? 'request failed')
        }
        return answer(result.body)
      },
    }
  }
}

/** Live runs keyed by script id (overrides the persisted last run). */
function liveRuns(supervisor) {
  /** @type {Record<string, any>} */
  const runs = {}
  for (const run of supervisor.liveRuns()) runs[run.scriptId] = run
  return runs
}

/** @param {Record<string, unknown>} value @param {string} key @param {number} max */
function requireText(value, key, max) {
  if (typeof value !== 'string' || value.trim().length === 0) throw fail('invalid_input', `${key} is required`)
  if (value.length > max) throw fail('invalid_input', `${key} is too long`)
  return value
}

/** @param {unknown} value */
function requireKind(value) {
  if (typeof value !== 'string' || !KINDS.includes(value)) throw fail('invalid_input', 'kind must be "service" or "task"')
  return /** @type {"service"|"task"} */ (value)
}

/** @param {Record<string, unknown>} source @param {string[]} keys */
function pick(source, keys) {
  /** @type {Record<string, unknown>} */
  const result = {}
  for (const key of keys) if (key in source) result[key] = source[key]
  return result
}

/** An error whose `code` becomes the JSON `error` field. */
function fail(code, message) {
  return Object.assign(new Error(message), { code })
}

/**
 * Wrap a route with the shared checks: same-origin on writes, JSON body, and
 * the panel's own header (which makes a cross-site form POST impossible).
 *
 * @param {(request: any, response: any) => Promise<void>} handler
 */
function guardRoute(handler) {
  return async (request, response) => {
    try {
      if (request.method === 'OPTIONS') {
        response.writeHead(204, { allow: 'GET, POST, OPTIONS' })
        response.end()
        return
      }
      if (request.method === 'POST' && !isSameOrigin(request)) {
        sendJson(response, 403, { error: 'cross_origin', message: 'cross-origin writes are refused' })
        return
      }
      if (request.method === 'POST' && request.headers['x-dsh-scripts-write'] !== '1') {
        sendJson(response, 403, { error: 'missing_write_header', message: 'missing x-dsh-scripts-write header' })
        return
      }
      await handler(request, response)
    } catch (error) {
      const code = /** @type {any} */ (error)?.code
      if (code === 'store_corrupt') {
        sendJson(response, 500, { error: 'store_corrupt', message: messageOf(error) })
        return
      }
      if (code === 'too_large') {
        sendJson(response, 400, { error: 'too_large', message: 'request body is too large' })
        return
      }
      if (code === 'invalid_json') {
        sendJson(response, 400, { error: 'invalid_json', message: 'body is not JSON' })
        return
      }
      sendJson(response, 500, { error: 'internal_error', message: messageOf(error) })
    }
  }
}

/** Same-origin check for writes (mirrors dsh-phrase's guard). */
function isSameOrigin(request) {
  const origin = typeof request.headers?.origin === 'string' ? request.headers.origin : ''
  if (origin === '') return true
  try {
    return new URL(origin).host === request.headers.host
  } catch {
    return false
  }
}

/** Read a JSON body with a hard size cap. */
function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    if (request.method !== 'POST') {
      reject(Object.assign(new Error('method_not_allowed'), { code: 'invalid_json' }))
      return
    }
    const type = String(request.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
    if (type !== 'application/json') {
      reject(Object.assign(new Error('expected application/json'), { code: 'invalid_json' }))
      return
    }
    /** @type {Buffer[]} */
    const chunks = []
    let length = 0
    request.on('data', (chunk) => {
      length += chunk.length
      if (length > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('too_large'), { code: 'too_large' }))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(Object.assign(new Error('invalid_json'), { code: 'invalid_json' }))
      }
    })
    request.on('error', (error) => reject(error))
  })
}

/** @param {any} response @param {number} status @param {unknown} value */
function sendJson(response, status, value) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(JSON.stringify(value))
}

/** @param {any} response @param {number} status @param {string} text */
function sendText(response, status, text) {
  response.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(text)
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}
