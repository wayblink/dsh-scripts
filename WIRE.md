# dsh-scripts wire contract (Host ⇄ Client)

Both halves are hand-written JavaScript shipped in this bundle: `index.js` (Host,
Node, `webServer` routes) and `client.js` (browser module, `window.__ModuleLoader__`).
They must agree on everything in this document; change both sides together.

Base path: `/api/dsh-scripts`. Every response is `no-store`.

## `GET /api/dsh-scripts/state`

```json
{
  "scripts": [
    {
      "id": "s_1a2b3c4d",
      "name": "隧道 · ws-8080",
      "kind": "service",
      "group": "隧道",
      "cwd": "/Users/jyxc-dz-0101035",
      "env": { "LOCAL_PORT": "8080" },
      "command": "exec ssh -N -L 8080:127.0.0.1:8080 ws",
      "createdAt": "2026-11-20T09:00:00.000Z",
      "updatedAt": "2026-11-20T09:00:00.000Z"
    }
  ],
  "groups": ["隧道", "服务"],
  "runs": {
    "s_1a2b3c4d": {
      "id": "r_9f8e7d6c",
      "scriptId": "s_1a2b3c4d",
      "status": "running",
      "startedAt": 1763658000000,
      "endedAt": null,
      "exitCode": null,
      "signal": null,
      "logPath": "/Users/jyxc-dz-0101035/.dsh/dsh-scripts/logs/s_1a2b3c4d/r_9f8e7d6c.log",
      "truncated": false
    }
  },
  "migratedLegacy": true,
  "now": 1763658060000
}
```

- `kind`: `"service"` (long-lived, supervised, has a status light) or `"task"`
  (runs once per start, ends in `succeeded` / `failed`).
- `groups` is the ordered library list. It may contain empty groups (a group is
  created before its first script) and always contains every script's group.
- `runs` only contains scripts that have a run in this Host lifetime or whose
  last run was restored from the store; missing key = never ran.
- `status`: `"running" | "succeeded" | "failed" | "stopped" | "canceled"`.
  - service exit code 0 → `stopped`; non-zero → `failed`.
  - task exit code 0 → `succeeded`; non-zero → `failed`; killed by user → `canceled`.
- `truncated`: the in-memory tail ring dropped old bytes (the log file keeps everything).

## `POST /api/dsh-scripts/action`

Headers required: `content-type: application/json` and `x-dsh-scripts-write: 1`.
Body is one JSON object with `op`:

| body | response |
| --- | --- |
| `{ "op": "create", "script": { name, kind, group, cwd, env, command } }` | `{ "script": Script }` |
| `{ "op": "update", "id": string, "patch": { ...allowed fields } }` | `{ "script": Script }` |
| `{ "op": "delete", "id": string }` | `{ "deleted": true }` |
| `{ "op": "duplicate", "id": string }` | `{ "script": Script }` |
| `{ "op": "start", "id": string }` | `{ "run": Run }` |
| `{ "op": "stop", "id": string }` | `{ "run": Run }` |
| `{ "op": "restart", "id": string }` | `{ "run": Run }` |
| `{ "op": "importLegacy" }` | `{ "imported": number, "scripts": Script[] }` |
| `{ "op": "createGroup", "name": string }` | `{ "groups": string[] }` |
| `{ "op": "reorderGroups", "names": string[] }` | `{ "groups": string[] }` |

- `start` on an already-running script is a no-op that returns the live run.
- `stop` is asynchronous: it signals the process group and returns the run still
  marked `running`; the client polls `state` until the run settles. `stop` on a
  script that is not running returns the last run (or 400 when none).
- Errors: `400 { "error": "<code>", "message": "<human text>" }`, e.g. `invalid_json`,
  `not_found`, `empty_command`, `no_run`, `too_large`. `500` for internal failures.

## `GET /api/dsh-scripts/logs?id=<scriptId>&run=<runId>&tail=<bytes>`

- `text/plain; charset=utf-8`, the last `tail` bytes (default 20000, max 131072).
- `run` omitted → the script's last run. Unknown script/run → `404` text body.
- `412` while no run exists yet.

## Host lifetime

Processes are children of the DSH Host process: quitting DSH stops every service.
Services are spawned detached (own process group) so `stop` can kill the whole
tree (`kill(-pgid)`), which is what makes `ssh -N` and its children go away.

## Store and logs

- Store: `<DSH_HOME>/dsh-scripts.json` (atomic write, serialized mutations).
- Logs: `<DSH_HOME>/dsh-scripts/logs/<scriptId>/<runId>.log`, newest 20 runs kept.
- Legacy import: on first load, when the store has no scripts and no
  `migratedLegacy` marker, command-type tasks from `<DSH_HOME>/storages/task_runner.json`
  are imported as `service` scripts in group `隧道`. The source file is untouched.
