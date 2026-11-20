/**
 * Development checks for the Host half (no DSH needed).
 *
 * Run with `node --test scripts/dev-test.mjs`. These cover the invariants the
 * panel depends on: status mapping, process-group kill, log tail, store
 * normalization, and the idempotent legacy import. Not a UI test.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Supervisor } from '../lib/supervisor.js'
import { emptyState, normalizeState } from '../lib/store.js'
import { importLegacy } from '../lib/legacy.js'

/** A script fixture in the shape the supervisor expects. */
function service(name, command, kind = 'service') {
  return { id: `s_${name}`, name, kind, group: 'test', cwd: '', env: {}, command }
}

async function tempHome() {
  return mkdtemp(join(tmpdir(), 'dsh-scripts-test-'))
}

test('store: a persisted "running" run is restored as stopped', () => {
  const state = normalizeState({
    scripts: [{ id: 's_1', name: 'n', kind: 'service', group: '', cwd: '', env: {}, command: 'sleep 1' }],
    runs: { s_1: { id: 'r_1', status: 'running', startedAt: 1, endedAt: null, exitCode: null, signal: null, logPath: '/tmp/x' } },
    migratedLegacy: true,
  })
  assert.equal(state.runs.s_1.status, 'stopped')
  assert.equal(state.migratedLegacy, true)
})

test('legacy import: command tasks become services, idempotent by name', async () => {
  const home = await tempHome()
  await mkdir(join(home, 'storages'), { recursive: true })
  await writeFile(
    join(home, 'storages', 'task_runner.json'),
    JSON.stringify({
      tables: {
        tasks: {
          a: { name: '隧道 · ws-8080', type: 'command', command: 'ssh -N ws' },
          b: { name: 'LLM thing', type: 'llm', llmPrompt: 'hi' },
        },
      },
    }),
  )
  const state = emptyState()
  assert.equal(await importLegacy(state, home), 1)
  assert.equal(state.scripts.length, 1)
  assert.equal(state.scripts[0].kind, 'service')
  assert.equal(state.scripts[0].group, '隧道')
  assert.equal(await importLegacy(state, home), 0, 'second import is a no-op')
  // The legacy document itself is untouched.
  const raw = JSON.parse(await readFile(join(home, 'storages', 'task_runner.json'), 'utf8'))
  assert.ok(raw.tables.tasks.a)
})

test('supervisor: service runs, logs, and stop kills the whole group', async () => {
  const home = await tempHome()
  const runs = []
  const supervisor = new Supervisor({ logsRoot: join(home, 'logs'), onRun: (run) => runs.push(run) })
  const script = service('svc', "printf 'hello-service\\n'; sleep 30")
  const run = await supervisor.start(script)
  assert.equal(run.status, 'running')

  // Give the shell a moment to write its first line.
  await new Promise((resolve) => setTimeout(resolve, 250))
  assert.match(await supervisor.readTail(run), /hello-service/)

  const record = supervisor.active.get(script.id)
  assert.ok(record, 'record is live')
  const pid = record.child.pid
  supervisor.stop(script.id)
  await supervisor.waitForExit(script.id, 6000)
  assert.equal(run.status, 'stopped')
  assert.equal(run.exitCode, null, 'a signal-terminated run has no exit code')
  assert.throws(() => process.kill(pid, 0), /ESRCH/, 'process group is gone')
  assert.equal(runs.at(-1), run)
})

test('supervisor: task status maps exit codes (succeeded / failed / canceled)', async () => {
  const home = await tempHome()
  const supervisor = new Supervisor({ logsRoot: join(home, 'logs'), onRun: () => undefined })

  const ok = await supervisor.start(service('ok', "printf 'done\\n'", 'task'))
  await supervisor.waitForExit('s_ok', 6000)
  assert.equal(ok.status, 'succeeded')
  assert.equal(ok.exitCode, 0)
  assert.match(await supervisor.readTail(ok), /done/)

  const bad = await supervisor.start(service('bad', 'exit 7', 'task'))
  await supervisor.waitForExit('s_bad', 6000)
  assert.equal(bad.status, 'failed')
  assert.equal(bad.exitCode, 7)

  const slow = await supervisor.start(service('slow', 'sleep 30', 'task'))
  supervisor.stop('s_slow')
  await supervisor.waitForExit('s_slow', 6000)
  assert.equal(slow.status, 'canceled')
})

test('supervisor: restart replaces the process', async () => {
  const home = await tempHome()
  const supervisor = new Supervisor({ logsRoot: join(home, 'logs'), onRun: () => undefined })
  const script = service('svc', 'sleep 30')
  const first = await supervisor.start(script)
  const second = await supervisor.restart(script)
  assert.notEqual(second.id, first.id)
  assert.equal(second.status, 'running')
  assert.equal(first.status, 'stopped')
  supervisor.stopAll()
})
