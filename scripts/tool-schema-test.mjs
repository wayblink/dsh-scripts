/**
 * The registered `script_manager` definition, checked as a JSON Schema.
 *
 * The DSH gateway validates tool schemas strictly and rejects the whole request
 * with `Invalid schema for function 'script_manager': …` when a schema is
 * malformed (seen on deepseek-v4.1-flash: a per-property `required: true`
 * instead of an object-level `required: ['action']`). A rejected schema takes
 * every run down, so the shape is pinned here.
 *
 * Run with `node --test scripts/tool-schema-test.mjs`.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply } from '../index.js'

/** Apply the plugin with a stub context and capture the registered tool. */
async function registeredTool() {
  const home = await mkdtemp(join(tmpdir(), 'dsh-scripts-tool-'))
  await mkdir(join(home, 'storages'), { recursive: true })
  process.env.DSH_HOME = home

  /** @type {any} */
  let tool
  const tools = {
    register: (definition) => {
      tool = definition
      return () => undefined
    },
  }
  const ctx = {
    webServer: { register: () => () => undefined },
    effect: (fn) => fn(),
    inject: (_deps, cb) => cb(ctx),
    get: (name) => (name === 'tools' ? tools : undefined),
    logger: { warn: () => undefined, info: () => undefined },
  }
  apply(ctx, {})
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.ok(tool, 'script_manager is registered')
  return tool
}

test('tool schema: `required` is an array of existing properties, never a flag', async () => {
  const tool = await registeredTool()
  const schema = tool.parameters
  assert.equal(schema.type, 'object')

  const properties = schema.properties ?? {}
  for (const [name, property] of Object.entries(properties)) {
    assert.equal(
      Object.hasOwn(property, 'required'),
      false,
      `property ${name} must not carry \`required\` — JSON Schema puts it on the object as an array`,
    )
  }

  assert.ok(Array.isArray(schema.required), 'object-level `required` is an array')
  assert.ok(schema.required.includes('action'), 'action is required')
  for (const name of schema.required) {
    assert.ok(Object.hasOwn(properties, name), `required "${name}" is a declared property`)
  }
})
