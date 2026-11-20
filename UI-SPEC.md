# dsh-scripts client UI spec

The tab lives in the DSH right sidebar, which is narrow (often 320–480 px) and
resizable. It must read well at 320 px and use the space at ≥ 640 px.

## Shape

Title row: `脚本` (i18n `tabTitle`) on the left, `+ 新建` button on the right.

The panel is **master → detail**, not two fixed columns:
- No selection → list view: scripts grouped by `group` (collapsible sections,
  group order = first appearance, scripts sorted by name), each row is
  `status dot · name · kind chip`, with the last-run hint on the right
  (`2m` for a running service, `exit 1` for a failed task, `—` when never ran).
- Selecting a row → detail view: `←` back, name, kind switch (服务 / 任务),
  group, working directory, environment (`KEY=VALUE` per line), command
  (monospace, 4 rows min), then the action row and the log pane.
- When the panel's own container is ≥ 640 px wide (CSS container query), render
  list and detail side by side instead (list 240 px, detail fills the rest).

## Status

- Dot color: running = green (`--dsw-alias-state-success-primary`), failed = red
  (`--dsw-alias-state-error-primary`), stopped/canceled = gray
  (`--dsw-alias-label-tertiary`), task running = amber
  (`--dsw-alias-state-warn-primary`). Pulsing ring only while running.
- Detail header shows a status pill with the same semantics plus
  `uptime` (running service) or `耗时 / exit code` (finished).
- The list dot for a `task` shows the last run's terminal state; a `service` dot
  shows live state.

## Actions

- service: `启动` / `停止` / `重启` (start disabled while running, stop disabled
  while not running).
- task: `运行` (single action; clicking while running is disabled).
- `保存` only enabled when the form is dirty; `复制` and `删除` (confirm) always.
- Every failure surfaces inline text (no alert()), auto-clears on next success.

## Log pane

- Plain `<pre>` with the tail (20 KB) of the selected run, monospace 11–12 px,
  auto-scroll to the bottom on new content unless the user scrolled up.
- Poll `logs` every 1000 ms while the selected run is `running`, else fetch once
  per selection/run change.
- `复制` copies the visible text; empty state explains nothing ran yet.

## Rules

- Only `h()`/React hooks from `require("react")`; no imports of other packages.
- All colors from DSH theme tokens (`--dsw-alias-*`); no fixed light/dark colors
  except the status hues above.
- All visible strings through the client locale service (`ctx.locale.register`,
  `zh` + `en`), never hard-coded.
- Poll `state` every 1500 ms while the panel is mounted; stop on unmount.
- Writes go through `POST /api/dsh-scripts/action` with header
  `x-dsh-scripts-write: 1` and `content-type: application/json`.
- Keep the Dozo Scripts page feel: quiet, dense, gray-scale chrome, one accent
  only on the primary action.
