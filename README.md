# dsh-scripts

[English](README.md) · [中文](README.zh-CN.md)

> Run local scripts and long-lived services without leaving DeepSeek Harness.

`dsh-scripts` adds a **Scripts** tab to the DeepSeek Harness right sidebar. It splits the commands you keep re-running into two kinds: **services** that stay up — an SSH tunnel, a dev server — and **tasks** that run once and report back. Both get a name, a working directory, environment variables and a command, and the panel shows their state, output and recent runs.

The processes belong to the DSH Host. Start them here and they run while DSH runs; quit DSH and they stop. Nothing is written to your shell profile, and no second daemon is started.

![The Scripts tab in the DSH right sidebar](docs/images/panel.png)

*Services carry a status light and uptime; tasks keep their exit code and last log.*

## Features

- **Two kinds, one list.** A `service` gets start / stop / restart, a live status light and uptime. A `task` runs once and keeps its exit code, duration and log.
- **Grouped library.** Create an empty group, drag group headers to reorder them, drag a script onto another group to move it. Groups collapse, and scripts sort by name inside a group.
- **Reads well in a narrow column.** The panel is master → detail at sidebar width (320–480 px), and switches to a side-by-side list/detail layout once its own container reaches 640 px — a CSS container query, not a window breakpoint.
- **Live logs.** The detail pane tails the selected run (last 20 KB) and polls once a second while it runs. Failures appear inline and clear on the next success; there are no `alert()` popups.
- **Whole-tree stop.** Services are spawned detached in their own process group, so **Stop** signals the group. `ssh -N` and the children it started actually go away.
- **Agent access.** The Host registers a `script_manager` tool with `list`, `get`, `create`, `update`, `delete`, `start`, `stop`, `restart` and `logs` actions, so the model can start a tunnel or fetch a log from chat.
- **One-time legacy import.** On first load, command-type entries from the old `@xiaoso/dsh-run-config` store are imported as services in the `隧道` group. The source file is left untouched.
- **English and Chinese UI**, registered through the DSH client locale service.

## Install

Requirement: DeepSeek Harness `0.2.2-rc.2` or newer. Node is provided by DSH.

Install from a local checkout:

```sh
git clone https://github.com/wayblink/dsh-scripts.git
cd dsh-scripts
dsh plugin --profile desktop add link:$PWD
```

Pick the profile you actually run: `desktop` for the desktop app, `web` for `dsh web`. The app's plugin page works as well — point **Add plugin** at this directory. Restart DSH afterwards (for a `web` profile, refresh the page too).

## Usage

Open the right sidebar, choose **+ → Scripts**, then **+ New** and fill in the form:

- **Name** — anything you will recognize in a list.
- **Kind** — service or task.
- **Group** — an existing group or a new name.
- **Working directory** — where the command runs.
- **Environment** — one `KEY=VALUE` per line.
- **Command** — the shell command.

Examples:

```text
# service: keep a port tunnel open
ssh -N -L 8080:127.0.0.1:8080 ws

# task: pull once and keep the result
git pull --ff-only
```

For a service, **Start** turns the light green and shows uptime, **Stop** ends the process group, and **Restart** does both. For a task, **Run** executes once and leaves the exit code and log in the detail pane. The list row always carries the last state: `2m` for a running service, `exit 1` for a failed task, `—` if it has never run.

The model can drive the same operations from chat — for example, “start the ws-8080 tunnel and show me its log”.

## Configuration

There is no settings file to edit; the panel stores what it needs.

| What | Where |
|---|---|
| Scripts, groups, last runs | `<DSH_HOME>/dsh-scripts.json` — atomic writes, serialized mutations |
| Run logs | `<DSH_HOME>/dsh-scripts/logs/<scriptId>/<runId>.log` — newest 20 runs per script |
| HTTP routes | `/api/dsh-scripts/state`, `/action`, `/logs` on the DSH web server |

`<DSH_HOME>` defaults to `~/.dsh`. Writes are one `POST /api/dsh-scripts/action` with `content-type: application/json` and the `x-dsh-scripts-write: 1` header; read routes answer `no-store`. The full request and response contract lives in [WIRE.md](WIRE.md), and the interface rules in [UI-SPEC.md](UI-SPEC.md).

## How it works

Two hand-written halves ship in one bundle. The Host half (`index.js`) owns the JSON document, a process supervisor and the routes the panel calls; the browser half (`client.js`) renders the panel and polls `state` every 1.5 seconds while mounted. The store is the only shared state, and every mutation is queued, so two open tabs cannot interleave a read-modify-write.

A service is spawned detached with its own process group so that **Stop** can signal the group instead of a single PID. That is what makes an `ssh -N` tunnel exit cleanly together with the children it started.

## Limitations

- Services live and die with the DSH Host: no boot persistence, no crash restart, no scheduler. Use launchd/cron or DSH's own scheduled tasks for anything that must survive a restart.
- Logs are kept per run, not rotated by size. Only the newest 20 runs per script are retained, and the panel shows the last 20 KB of a run.
- One DSH instance per store. Two Hosts sharing `<DSH_HOME>` would race, even with serialized writes.

## Development

No build step — both halves are plain ES modules. The `scripts/` directory holds harnesses that need no DSH:

```sh
node --test scripts/dev-test.mjs       # status mapping, process-group kill, log tail, store, legacy import
node --test scripts/http-test.mjs      # real loopback HTTP against the Host routes
node --test scripts/tool-schema-test.mjs
node --test scripts/render-smoke.mjs   # single-pass render with a stub React
```

`scripts/react-render.mjs` uses a real React when one is available on the machine and skips otherwise. To try changes live, restart DSH — the Host half loads at startup; the panel picks up a rebuilt `client.js` on refresh.

## License

[MIT](LICENSE)
