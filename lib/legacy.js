/**
 * One-time import of legacy run-config command tasks.
 *
 * `@xiaoso/dsh-run-config` stored command tasks in
 * `<DSH_HOME>/storages/task_runner.json` (a storage-domain document). Those
 * entries are the scripts this user already had — mostly `ssh -N` tunnels — so
 * the first start of dsh-scripts adopts them as `service` entries. Import is
 * idempotent by name and never writes the legacy file.
 *
 * @module dsh-scripts/legacy
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

/** Scripts imported from the legacy store live in this group. */
export const LEGACY_GROUP = '隧道'

/**
 * Append every command-type legacy task that is not already present.
 *
 * @param {{ scripts: any[] }} state - the in-memory store document (mutated).
 * @param {string} home - `$DSH_HOME`.
 * @returns {Promise<number>} how many scripts were appended.
 */
export async function importLegacy(state, home) {
  const legacyPath = join(home, 'storages', 'task_runner.json')
  let raw
  try {
    raw = await readFile(legacyPath, 'utf8')
  } catch (error) {
    if (/** @type {any} */ (error)?.code === 'ENOENT') return 0
    throw error
  }
  /** @type {any} */
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return 0
  }
  const tasks = parsed?.tables?.tasks
  if (tasks === null || typeof tasks !== 'object') return 0
  let imported = 0
  for (const task of Object.values(tasks)) {
    const value = /** @type {any} */ (task)
    if (value?.type !== 'command') continue
    if (typeof value.command !== 'string' || value.command.trim().length === 0) continue
    const name =
      typeof value.name === 'string' && value.name.trim().length > 0
        ? value.name.trim()
        : value.command.trim().slice(0, 60)
    if (state.scripts.some((script) => script.name === name)) continue
    const now = new Date().toISOString()
    state.scripts.push({
      id: `s_${randomUUID().replaceAll('-', '').slice(0, 12)}`,
      name,
      kind: 'service',
      group: LEGACY_GROUP,
      cwd: typeof value.workspacePath === 'string' ? value.workspacePath : '',
      env: {},
      command: value.command,
      createdAt: now,
      updatedAt: now,
    })
    imported += 1
  }
  return imported
}
