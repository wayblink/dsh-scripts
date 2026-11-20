/**
 * Browser half of dsh-scripts.
 *
 * One right-Sidebar tab ("脚本" / "Scripts") over the Host routes described in
 * WIRE.md. The tab is a master→detail view because the sidebar is often only
 * 320–480 px wide: the list (grouped library) and the detail (form + actions +
 * log) are two screens when narrow, two columns when the pane is at least
 * 640 px. That mirrors the Dozo Scripts page the user asked for, without
 * assuming a full page.
 *
 * Everything here is hand-written: React comes from the module table, there is
 * no build step and no third-party import. Styles are one injected <style>
 * element using DSH theme tokens, so light/dark follow the host.
 */

window.__ModuleLoader__.load({
  id: "dsh-scripts",
  factory(require) {
    const React = require("react");
    const h = React.createElement;
    const { useCallback, useEffect, useMemo, useRef, useState } = React;

    const NS = "dsh-scripts";
    const TAB_KIND = "dsh-scripts";
    const TAB_ID = "dsh-scripts/panel";
    const BASE = "/api/dsh-scripts";
    const POLL_STATE_MS = 1500;
    const POLL_LOG_MS = 1000;
    const TWO_COLUMN_MIN_WIDTH = 640;

    // ---------------------------------------------------------------- locale

    const DICTS = {
      zh: {
        tabTitle: "脚本",
        guideTitle: "脚本",
        guideDescription: "服务与任务：服务有状态灯与启停，任务跑一次并保留退出码和日志。",
        newScript: "新建",
        newGroup: "新分组",
        newGroupPlaceholder: "新分组名",
        createGroup: "创建",
        emptyGroup: "空分组",
        dropHere: "放到这里",
        back: "返回",
        name: "名称",
        kind: "类型",
        group: "分组",
        cwd: "工作目录",
        env: "环境变量",
        command: "命令",
        envHint: "每行一个 KEY=VALUE",
        cwdHint: "留空 = DSH 主目录",
        service: "服务",
        task: "任务",
        start: "启动",
        stop: "停止",
        restart: "重启",
        run: "运行",
        save: "保存",
        copy: "复制",
        copyLog: "复制日志",
        copied: "已复制",
        delete: "删除",
        confirmDelete: "确认删除",
        cancel: "取消",
        statusRunning: "运行中",
        statusSucceeded: "成功",
        statusFailed: "失败",
        statusStopped: "已停止",
        statusCanceled: "已取消",
        never: "未运行",
        exitCode: "exit {code}",
        logTitle: "日志",
        logEmpty: "还没有运行记录",
        loadingLog: "加载日志…",
        emptyList: "还没有脚本。点右上角「新建」创建第一个服务或任务。",
        selectOne: "从左边选一个脚本，或新建一个。",
        loadFailed: "加载失败：{message}",
        retry: "重试",
        requiredFields: "名称和命令都是必填项",
        saveFirst: "先保存再运行",
        deleted: "已删除",
        saved: "已保存",
        started: "已启动",
        stopping: "正在停止…",
        loading: "加载中…",
        logNoOutput: "本次运行没有输出",
        logUnavailable: "日志暂不可用",
        nothingToShow: "暂无",
        ungrouped: "未分组",
      },
      en: {
        tabTitle: "Scripts",
        guideTitle: "Scripts",
        guideDescription: "Services with status lights and start/stop, and one-off tasks that keep their exit code and log.",
        newScript: "New",
        newGroup: "New group",
        newGroupPlaceholder: "Group name",
        createGroup: "Create",
        emptyGroup: "Empty group",
        dropHere: "Drop here",
        back: "Back",
        name: "Name",
        kind: "Type",
        group: "Group",
        cwd: "Working directory",
        env: "Environment",
        command: "Command",
        envHint: "One KEY=VALUE per line",
        cwdHint: "Empty = DSH home directory",
        service: "Service",
        task: "Task",
        start: "Start",
        stop: "Stop",
        restart: "Restart",
        run: "Run",
        save: "Save",
        copy: "Copy",
        copyLog: "Copy log",
        copied: "Copied",
        delete: "Delete",
        confirmDelete: "Confirm delete",
        cancel: "Cancel",
        statusRunning: "Running",
        statusSucceeded: "Succeeded",
        statusFailed: "Failed",
        statusStopped: "Stopped",
        statusCanceled: "Canceled",
        never: "Never ran",
        exitCode: "exit {code}",
        logTitle: "Log",
        logEmpty: "No run yet",
        loadingLog: "Loading log…",
        emptyList: "No scripts yet. Create the first service or task from “New”.",
        selectOne: "Pick a script on the left, or create one.",
        loadFailed: "Load failed: {message}",
        retry: "Retry",
        requiredFields: "Name and command are required",
        saveFirst: "Save it before running",
        deleted: "Deleted",
        saved: "Saved",
        started: "Started",
        stopping: "Stopping…",
        loading: "Loading…",
        logNoOutput: "No output for this run",
        logUnavailable: "Log unavailable right now",
        nothingToShow: "—",
        ungrouped: "Ungrouped",
      },
    };

    /** Latest bound translator; replaced when the host locale changes. */
    let translate = (key) => key;
    /** Components that re-render when the locale changes. */
    const localeListeners = new Set();

    function useT() {
      const [, force] = useState(0);
      useEffect(() => {
        const listener = () => force((value) => value + 1);
        localeListeners.add(listener);
        return () => {
          localeListeners.delete(listener);
        };
      }, []);
      return translate;
    }

    /** `t("exitCode", { code: 7 })` → "exit 7". */
    function fill(template, values) {
      return String(template).replace(/\{(\w+)\}/g, (whole, key) =>
        Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : whole,
      );
    }

    // ------------------------------------------------------------------- api

    async function readJson(path) {
      const response = await fetch(path, { cache: "no-store", credentials: "same-origin" });
      if (!response.ok) throw await httpError(response);
      return response.json();
    }

    async function httpError(response) {
      let message = `HTTP ${response.status}`;
      try {
        const body = await response.json();
        message = body.message || body.error || message;
      } catch {
        // non-JSON error body: keep the status line
      }
      const error = new Error(message);
      error.status = response.status;
      return error;
    }

    function readState() {
      return readJson(`${BASE}/state`);
    }

    async function postAction(payload) {
      const response = await fetch(`${BASE}/action`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-dsh-scripts-write": "1" },
        credentials: "same-origin",
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw await httpError(response);
      return response.json();
    }

    async function readLog(scriptId, runId) {
      const query = new URLSearchParams({ id: scriptId, tail: "20000" });
      if (typeof runId === "string" && runId !== "") query.set("run", runId);
      const response = await fetch(`${BASE}/logs?${query.toString()}`, {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (!response.ok) throw await httpError(response);
      return response.text();
    }

    // -------------------------------------------------------------- formatting

    function messageOf(error) {
      return error instanceof Error ? error.message : String(error);
    }

    /** "3.2s", "2m 05s", "1h 03m". */
    function formatDuration(ms) {
      const total = Math.max(0, Math.floor(Number(ms) || 0) / 1000);
      if (total < 10) return `${total.toFixed(1)}s`;
      if (total < 60) return `${Math.floor(total)}s`;
      const minutes = Math.floor(total / 60);
      const seconds = Math.floor(total % 60);
      if (minutes < 60) return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
      const hours = Math.floor(minutes / 60);
      return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
    }

    /** Seconds the run has been (or was) alive. */
    function runDuration(run, now) {
      if (run === null || run === undefined) return 0;
      const end = run.endedAt === null ? now : run.endedAt;
      return Math.max(0, end - run.startedAt);
    }

    /** Status → CSS tone suffix. */
    function toneOf(status, kind) {
      if (status === "running") return kind === "task" ? "warn" : "ok";
      if (status === "failed") return "err";
      if (status === "succeeded") return "ok";
      return "muted";
    }

    /** One-line hint shown at the right end of a list row. */
    function rowHint(t, run, kind, now) {
      if (run === null || run === undefined) return t("nothingToShow");
      if (run.status === "running") return formatDuration(runDuration(run, now));
      if (run.exitCode !== null && run.exitCode !== undefined && run.exitCode !== 0) {
        return fill(t("exitCode"), { code: run.exitCode });
      }
      const statusKey = `status${run.status[0].toUpperCase()}${run.status.slice(1)}`;
      return `${t(statusKey)} · ${formatDuration(runDuration(run, now))}`;
    }

    /** Status pill text: state + duration + exit code. */
    function runSummary(t, run, kind, now) {
      if (run === null || run === undefined) return t("never");
      const parts = [t(`status${run.status[0].toUpperCase()}${run.status.slice(1)}`)];
      if (run.status === "running") {
        parts.push(formatDuration(runDuration(run, now)));
      } else {
        if (run.exitCode !== null && run.exitCode !== undefined) {
          parts.push(fill(t("exitCode"), { code: run.exitCode }));
        }
        parts.push(formatDuration(runDuration(run, now)));
      }
      return parts.join(" · ");
    }

    // --------------------------------------------------------------- drafting

    function emptyDraft() {
      return { name: "", kind: "service", group: "", cwd: "", envText: "", command: "" };
    }

    function toDraft(script) {
      return {
        name: script.name,
        kind: script.kind,
        group: script.group,
        cwd: script.cwd,
        envText: Object.entries(script.env)
          .map(([key, value]) => `${key}=${value}`)
          .join("\n"),
        command: script.command,
      };
    }

    /** `KEY=VALUE` lines → object; blank lines and `#` comments are ignored. */
    function parseEnv(text) {
      const env = {};
      for (const line of String(text).split("\n")) {
        const trimmed = line.trim();
        if (trimmed === "" || trimmed.startsWith("#")) continue;
        const index = trimmed.indexOf("=");
        if (index <= 0) continue;
        const key = trimmed.slice(0, index).trim();
        if (key === "") continue;
        env[key] = trimmed.slice(index + 1);
      }
      return env;
    }

    function draftPayload(draft) {
      return {
        name: draft.name.trim(),
        kind: draft.kind,
        group: draft.group.trim(),
        cwd: draft.cwd.trim(),
        env: parseEnv(draft.envText),
        command: draft.command,
      };
    }

    // ------------------------------------------------------------------ styles

    const CSS = `
      .ds-root {
        display: flex;
        flex-direction: column;
        flex: 1 1 auto;
        height: 100%;
        min-height: 0;
        overflow: hidden;
        color: var(--dsw-alias-label-primary, currentColor);
        background: var(--dsw-alias-bg-layer-1, transparent);
        font-size: 12px;
        line-height: 18px;
      }
      .ds-root *, .ds-root *::before, .ds-root *::after { box-sizing: border-box; }
      .ds-head {
        display: flex; align-items: center; gap: 8px;
        padding: 10px 12px; flex: none;
        border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08));
      }
      .ds-title { font-size: 13px; font-weight: 600; flex: 1; min-width: 0;
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .ds-body { display: flex; flex: 1; min-height: 0; }
      .ds-body > .ds-list { flex: 1 1 auto; min-width: 0; }
      .ds-body.ds-two-column > .ds-list { flex: 0 0 240px; border-right: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08)); }
      .ds-body.ds-two-column > .ds-detail { flex: 1 1 auto; min-width: 0; }
      .ds-list { overflow-y: auto; padding: 6px; min-height: 0; }
      .ds-newgroup { display: flex; gap: 6px; padding: 2px 2px 6px; }
      .ds-newgroup input {
        flex: 1; min-width: 0; box-sizing: border-box;
        background: var(--dsw-alias-fill-l1, rgba(0,0,0,.03));
        border: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.12));
        border-radius: 7px; padding: 3px 8px; font: inherit; font-size: 11px; color: inherit; outline: none;
      }
      .ds-newgroup input:focus { border-color: var(--dsw-alias-accent, #4d6bfe); }
      .ds-group-head.ds-dragging, .ds-row.ds-dragging { opacity: .45; }
      .ds-drag-ghost {
        position: fixed; z-index: 1300; pointer-events: none;
        padding: 2px 8px; border-radius: 6px; font-size: 11px; line-height: 16px;
        background: var(--dsw-alias-bg-layer-1, #fff);
        border: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.16));
        box-shadow: var(--dsw-shadow-lv2, 0 2px 8px rgba(0,0,0,.18));
        color: var(--dsw-alias-label-primary, currentColor);
        max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
        transform: translate(10px, 10px);
      }
      .ds-group-head.ds-dragover {
        background: var(--dsw-alias-accent-soft, rgba(77,107,254,.15));
        outline: 1px dashed var(--dsw-alias-accent, #4d6bfe);
      }
      .ds-group-empty { padding: 2px 10px 6px; font-size: 10px; color: var(--dsw-alias-label-dimmed, rgba(0,0,0,.3)); }
      .ds-list::-webkit-scrollbar { width: 8px; }
      .ds-list::-webkit-scrollbar-thumb { background: var(--dsw-alias-scrollbar-bg-l2, rgba(0,0,0,.15)); border-radius: 4px; }

      .ds-group { margin-bottom: 4px; }
      .ds-group-head {
        display: flex; align-items: center; gap: 6px; width: 100%;
        padding: 5px 8px; border: 0; background: transparent; cursor: pointer;
        color: var(--dsw-alias-label-tertiary, rgba(0,0,0,.45));
        font-size: 11px; letter-spacing: .04em; text-transform: uppercase;
        border-radius: 6px; text-align: left;
      }
      .ds-group-head:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.05)); }
      .ds-group-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .ds-group-count { color: var(--dsw-alias-label-dimmed, rgba(0,0,0,.3)); }
      .ds-chevron { display: inline-flex; transition: transform .12s ease-out; }
      .ds-chevron.collapsed { transform: rotate(-90deg); }

      .ds-row {
        display: flex; align-items: center; gap: 8px; width: 100%;
        padding: 6px 8px; border: 0; border-radius: 8px; background: transparent;
        color: inherit; text-align: left; cursor: pointer; font: inherit;
      }
      .ds-row:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.05)); }
      .ds-row.selected { background: var(--dsw-alias-interactive-bg-active, rgba(0,0,0,.08)); }
      .ds-row-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
      .ds-row-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .ds-row-meta { font-size: 10px; color: var(--dsw-alias-label-tertiary, rgba(0,0,0,.45)); }
      .ds-row-hint { flex: none; max-width: 96px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 10px; color: var(--dsw-alias-label-tertiary, rgba(0,0,0,.45)); font-variant-numeric: tabular-nums; }

      .ds-dot {
        flex: none; width: 7px; height: 7px; border-radius: 50%;
        background: var(--dsw-alias-label-dimmed, rgba(0,0,0,.3));
      }
      .ds-dot.ok { background: var(--dsw-alias-state-success-primary, #2f9e5e); color: var(--dsw-alias-state-success-primary, #2f9e5e); }
      .ds-dot.err { background: var(--dsw-alias-state-error-primary, #d64545); color: var(--dsw-alias-state-error-primary, #d64545); }
      .ds-dot.warn { background: var(--dsw-alias-state-warn-primary, #c98a1c); color: var(--dsw-alias-state-warn-primary, #c98a1c); }
      .ds-dot.muted { background: var(--dsw-alias-label-dimmed, rgba(0,0,0,.3)); color: var(--dsw-alias-label-dimmed, rgba(0,0,0,.3)); }
      .ds-dot.ds-pulse { animation: ds-pulse 1.6s ease-out infinite; }
      @keyframes ds-pulse {
        0% { box-shadow: 0 0 0 0 color-mix(in srgb, currentColor 35%, transparent); }
        70% { box-shadow: 0 0 0 5px transparent; }
        100% { box-shadow: 0 0 0 0 transparent; }
      }
      @media (prefers-reduced-motion: reduce) { .ds-dot.ds-pulse { animation: none; } }

      .ds-empty { padding: 24px 16px; text-align: center; color: var(--dsw-alias-label-tertiary, rgba(0,0,0,.45)); }

      .ds-detail { display: flex; flex-direction: column; flex: 1 1 auto; min-width: 0; min-height: 0; overflow-y: auto; padding: 10px 12px 14px; gap: 10px; }
      .ds-detail::-webkit-scrollbar { width: 8px; }
      .ds-detail::-webkit-scrollbar-thumb { background: var(--dsw-alias-scrollbar-bg-l2, rgba(0,0,0,.15)); border-radius: 4px; }
      .ds-detail-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .ds-detail-head .ds-name { flex: 1 1 160px; min-width: 0; }
      .ds-pill {
        flex: none; display: inline-flex; align-items: center; gap: 5px;
        padding: 2px 8px; border-radius: 999px; font-size: 10px; line-height: 16px;
        background: var(--dsw-alias-fill-l1, rgba(0,0,0,.04));
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.65));
        font-variant-numeric: tabular-nums;
      }
      .ds-pill.ok { color: var(--dsw-alias-state-success-primary, #2f9e5e); }
      .ds-pill.err { color: var(--dsw-alias-state-error-primary, #d64545); }
      .ds-pill.warn { color: var(--dsw-alias-state-warn-primary, #c98a1c); }
      .ds-pill.muted { color: var(--dsw-alias-label-tertiary, rgba(0,0,0,.45)); }

      .ds-field { display: flex; flex-direction: column; gap: 3px; }
      .ds-label { font-size: 10px; letter-spacing: .04em; text-transform: uppercase;
        color: var(--dsw-alias-label-tertiary, rgba(0,0,0,.45)); }
      .ds-hint { font-size: 10px; color: var(--dsw-alias-label-dimmed, rgba(0,0,0,.3)); }
      .ds-input, .ds-textarea {
        width: 100%; padding: 5px 8px; font: inherit; color: inherit;
        background: var(--dsw-alias-fill-l1, rgba(0,0,0,.03));
        border: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.12));
        border-radius: 7px; outline: none;
        transition: border-color .12s ease-out, box-shadow .12s ease-out;
      }
      .ds-textarea { resize: vertical; font-family: var(--dsw-font-mono, ui-monospace, monospace); font-size: 11px; line-height: 17px; min-height: 60px; }
      .ds-input:focus, .ds-textarea:focus {
        border-color: var(--dsw-alias-accent, #4d6bfe);
        box-shadow: 0 0 0 3px var(--dsw-alias-accent-soft, rgba(77,107,254,.15));
      }
      .ds-input::placeholder, .ds-textarea::placeholder { color: var(--dsw-alias-label-dimmed, rgba(0,0,0,.3)); }
      .ds-seg {
        display: inline-flex; border: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.12));
        border-radius: 999px; padding: 2px; gap: 2px;
        background: var(--dsw-alias-fill-l1, rgba(0,0,0,.03)); align-self: flex-start;
      }
      .ds-seg button {
        border: 0; background: transparent; color: var(--dsw-alias-label-secondary, rgba(0,0,0,.65));
        padding: 2px 10px; border-radius: 999px; font: inherit; font-size: 11px; cursor: pointer;
      }
      .ds-seg button.active {
        background: var(--dsw-alias-interactive-bg-active, rgba(0,0,0,.08));
        color: var(--dsw-alias-label-primary, currentColor); font-weight: 500;
      }

      .ds-actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
      .ds-btn {
        border: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.12));
        background: transparent; color: var(--dsw-alias-label-secondary, rgba(0,0,0,.65));
        padding: 4px 10px; border-radius: 7px; font: inherit; font-size: 11px; cursor: pointer;
        transition: background .12s ease-out, color .12s ease-out;
      }
      .ds-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.05)); color: var(--dsw-alias-label-primary, currentColor); }
      .ds-btn:disabled { opacity: .4; cursor: default; }
      .ds-btn.primary {
        background: var(--dsw-alias-button-primary-fill, #4d6bfe);
        border-color: transparent;
        color: var(--dsw-alias-label-primary-foreground, #fff);
      }
      .ds-btn.primary:hover:not(:disabled) { filter: brightness(1.05); }
      .ds-btn.danger { color: var(--dsw-alias-state-error-primary, #d64545); }
      .ds-btn.ghost { border-color: transparent; padding: 2px 6px; }

      .ds-notice { font-size: 11px; color: var(--dsw-alias-state-success-primary, #2f9e5e); }
      .ds-error { font-size: 11px; color: var(--dsw-alias-state-error-primary, #d64545); }

      .ds-log { display: flex; flex-direction: column; gap: 4px; min-height: 120px; }
      .ds-log-head { display: flex; align-items: center; gap: 8px; }
      .ds-log-title { flex: 1; font-size: 10px; letter-spacing: .04em; text-transform: uppercase;
        color: var(--dsw-alias-label-tertiary, rgba(0,0,0,.45)); }
      .ds-log-body {
        margin: 0; padding: 8px 10px; flex: 1; min-height: 100px; max-height: 320px;
        overflow: auto; white-space: pre-wrap; word-break: break-word;
        font-family: var(--dsw-font-mono, ui-monospace, monospace); font-size: 11px; line-height: 16px;
        background: var(--dsw-alias-bg-base, rgba(0,0,0,.02));
        border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08)); border-radius: 8px;
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.7));
      }
      .ds-log-empty { padding: 14px; text-align: center; font-size: 11px;
        color: var(--dsw-alias-label-dimmed, rgba(0,0,0,.3)); }
    `;

    // -------------------------------------------------------------- components

    function Dot({ status, kind }) {
      const tone = toneOf(status, kind);
      const pulse = status === "running" ? " ds-pulse" : "";
      return h("span", { className: `ds-dot ${tone}${pulse}`, "aria-hidden": "true" });
    }

    function Pill({ run, kind, now, t }) {
      const tone = toneOf(run && run.status, kind);
      return h("span", { className: `ds-pill ${tone}`, role: "status" }, runSummary(t, run, kind, now));
    }

    function Field({ label, hint, children }) {
      return h(
        "label",
        { className: "ds-field" },
        h("span", { className: "ds-label" }, label),
        children,
        hint === undefined ? null : h("span", { className: "ds-hint" }, hint),
      );
    }

    function Chevron({ collapsed }) {
      return h(
        "span",
        { className: `ds-chevron${collapsed ? " collapsed" : ""}`, "aria-hidden": "true" },
        h(
          "svg",
          { width: 10, height: 10, viewBox: "0 0 10 10", fill: "none" },
          h("path", { d: "M2 3.5 L5 6.5 L8 3.5", stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round" }),
        ),
      );
    }

    /** The library list: ordered group sections, new-group row, pointer drag & drop. */
    function ListPane({
      loaded,
      scripts,
      groups,
      runs,
      now,
      selectedId,
      collapsed,
      onToggleGroup,
      onSelect,
      onCreateGroup,
      onReorderGroup,
      onMoveScript,
      t,
    }) {
      const [groupName, setGroupName] = useState("");
      const [ghost, setGhost] = useState(null);
      const [overGroup, setOverGroup] = useState(null);
      /** One in-flight drag: {kind, id?, name?, label, startX, startY, active, over}. */
      const dragRef = useRef(null);
      const suppressClickRef = useRef(false);
      /** Latest callbacks, so the window listeners subscribe once. */
      const handlersRef = useRef({ onReorderGroup, onMoveScript });
      handlersRef.current = { onReorderGroup, onMoveScript };

      /** Named groups in library order, plus any group only a script knows. */
      const ordered = useMemo(() => {
        const list = Array.isArray(groups) ? [...groups] : [];
        for (const script of scripts) {
          if (script.group !== "" && !list.includes(script.group)) list.push(script.group);
        }
        return list;
      }, [groups, scripts]);

      const byGroup = useMemo(() => {
        const map = new Map();
        for (const script of scripts) {
          if (!map.has(script.group)) map.set(script.group, []);
          map.get(script.group).push(script);
        }
        for (const list of map.values()) list.sort((a, b) => a.name.localeCompare(b.name, "zh"));
        return map;
      }, [scripts]);

      // Pointer-based dragging: HTML5 dnd (`draggable` + dragstart/drop) proved
      // unreliable inside the DSH sidebar, so the panel tracks pointer events
      // itself and resolves the drop target with elementFromPoint.
      useEffect(() => {
        const onMove = (event) => {
          const drag = dragRef.current;
          if (drag === null) return;
          if (!drag.active) {
            const distance = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
            if (distance < 5) return;
            drag.active = true;
            suppressClickRef.current = true;
            reportClientEvent({ kind: "drag", message: "active", label: drag.label });
          }
          event.preventDefault();
          const element = typeof document.elementFromPoint === "function" ? document.elementFromPoint(event.clientX, event.clientY) : null;
          const title = element !== null && typeof element.closest === "function" ? element.closest("[data-ds-group]") : null;
          const name = title === null ? null : title.getAttribute("data-ds-group");
          drag.over = name;
          drag.x = event.clientX;
          drag.y = event.clientY;
          setOverGroup(name);
          setGhost({ x: event.clientX, y: event.clientY, label: drag.label });
        };
        const onUp = () => {
          const drag = dragRef.current;
          dragRef.current = null;
          setGhost(null);
          setOverGroup(null);
          if (drag === null) return;
          if (!drag.active) return;
          setTimeout(() => {
            suppressClickRef.current = false;
          }, 80);
          const target = drag.over;
          reportClientEvent({ kind: "drag", message: "drop", label: drag.label, target, active: drag.active });
          if (target === null) return;
          if (drag.kind === "group") {
            if (target !== "" && target !== drag.name) handlersRef.current.onReorderGroup(drag.name, target);
          } else if (drag.kind === "script") {
            handlersRef.current.onMoveScript(drag.id, target);
          }
        };
        const onCancel = (event) => {
          if (event.key !== "Escape") return;
          dragRef.current = null;
          setGhost(null);
          setOverGroup(null);
        };
        window.addEventListener("pointermove", onMove, true);
        window.addEventListener("pointerup", onUp, true);
        window.addEventListener("pointercancel", onUp, true);
        window.addEventListener("keydown", onCancel, true);
        return () => {
          window.removeEventListener("pointermove", onMove, true);
          window.removeEventListener("pointerup", onUp, true);
          window.removeEventListener("pointercancel", onUp, true);
          window.removeEventListener("keydown", onCancel, true);
        };
      }, []);

      if (!loaded) {
        return h("div", { className: "ds-list" }, h("div", { className: "ds-empty" }, t("loading")));
      }

      const submitGroup = async (event) => {
        event.preventDefault();
        const name = groupName.trim();
        if (name === "") return;
        const created = await onCreateGroup(name);
        if (created) setGroupName("");
      };

      /** Arm a drag; it only becomes active once the pointer moves 5 px. */
      const beginDrag = (payload) => (event) => {
        if (typeof event.button === "number" && event.button !== 0) return;
        dragRef.current = {
          ...payload,
          startX: event.clientX,
          startY: event.clientY,
          x: event.clientX,
          y: event.clientY,
          active: false,
          over: null,
        };
      };

      const renderRow = (script) => {
        const run = runs[script.id];
        return h(
          "button",
          {
            type: "button",
            key: script.id,
            className: `ds-row${script.id === selectedId ? " selected" : ""}`,
            onPointerDown: beginDrag({ kind: "script", id: script.id, label: script.name }),
            onClick: () => {
              if (!suppressClickRef.current) onSelect(script.id);
            },
          },
          h(Dot, { status: run && run.status, kind: script.kind }),
          h(
            "span",
            { className: "ds-row-main" },
            h("span", { className: "ds-row-name" }, script.name),
            h("span", { className: "ds-row-meta" }, t(script.kind)),
          ),
          h("span", { className: "ds-row-hint" }, rowHint(t, run, script.kind, now)),
        );
      };

      const renderGroupHead = (group, count, collapsedState) => {
        const canDrag = group !== "";
        return h(
          "div",
          {
            className: `ds-group-head${overGroup === group ? " ds-dragover" : ""}`,
            role: "button",
            tabIndex: 0,
            "aria-expanded": !collapsedState,
            "data-ds-group": group,
            onPointerDown: canDrag ? beginDrag({ kind: "group", name: group, label: group }) : undefined,
            onClick: () => {
              if (!suppressClickRef.current) onToggleGroup(group);
            },
            onKeyDown: (event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onToggleGroup(group);
              }
            },
          },
          h(Chevron, { collapsed: collapsedState }),
          h("span", { className: "ds-group-name" }, group === "" ? t("ungrouped") : group),
          h("span", { className: "ds-group-count" }, count),
        );
      };

      const ungrouped = byGroup.get("") ?? [];
      const emptyHint = h("div", { className: "ds-group-empty" }, t("emptyGroup"));

      return h(
        "div",
        { className: "ds-list" },
        h(
          "form",
          { className: "ds-newgroup", onSubmit: submitGroup },
          h("input", {
            value: groupName,
            placeholder: t("newGroupPlaceholder"),
            "aria-label": t("newGroup"),
            onChange: (event) => setGroupName(event.target.value),
          }),
          h("button", { type: "submit", className: "ds-btn", disabled: groupName.trim() === "" }, t("createGroup")),
        ),
        ordered.map((group) => {
          const list = byGroup.get(group) ?? [];
          const isCollapsed = collapsed.has(group);
          return h(
            "div",
            { className: "ds-group", key: group === "" ? "__ungrouped" : group },
            renderGroupHead(group, list.length, isCollapsed),
            isCollapsed ? null : list.length === 0 ? emptyHint : list.map(renderRow),
          );
        }),
        ungrouped.length === 0
          ? null
          : h(
              "div",
              { className: "ds-group", key: "__ungrouped" },
              renderGroupHead("", ungrouped.length, collapsed.has("")),
              collapsed.has("") ? null : ungrouped.map(renderRow),
            ),
        ghost === null
          ? null
          : h(
              "div",
              { className: "ds-drag-ghost", style: { left: `${ghost.x}px`, top: `${ghost.y}px` } },
              ghost.label,
            ),
      );
    }

    /** The log pane; fetches its own tail and stops polling when the run ends. */
    function LogPane({ scriptId, run, t }) {
      const [text, setText] = useState("");
      const [loaded, setLoaded] = useState(false);
      const [error, setError] = useState(null);
      const [stick, setStick] = useState(true);
      const [copied, setCopied] = useState(false);
      const preRef = useRef(null);

      useEffect(() => {
        setCopied(false);
      }, [scriptId, run && run.id]);

      useEffect(() => {
        let alive = true;
        setText("");
        setLoaded(false);
        setError(null);
        if (scriptId === null || run === null) return undefined;
        const tick = async () => {
          if (document.visibilityState === "hidden") return;
          try {
            const body = await readLog(scriptId, run.id);
            if (!alive) return;
            setText(body);
            setLoaded(true);
            setError(null);
          } catch (failure) {
            if (!alive) return;
            // A run whose log file is gone is not an error worth shouting about.
            if (failure && failure.status === 404) {
              setText("");
              setLoaded(true);
              setError(null);
              return;
            }
            setError(`${t("logUnavailable")} · ${messageOf(failure)}`);
          }
        };
        tick();
        let timer;
        if (run.status === "running") timer = setInterval(tick, POLL_LOG_MS);
        return () => {
          alive = false;
          if (timer !== undefined) clearInterval(timer);
        };
      }, [scriptId, run && run.id, run && run.status]);

      useEffect(() => {
        const element = preRef.current;
        if (element !== null && stick) element.scrollTop = element.scrollHeight;
      }, [text, stick]);

      const onScroll = () => {
        const element = preRef.current;
        if (element === null) return;
        setStick(element.scrollTop + element.clientHeight >= element.scrollHeight - 24);
      };

      const copy = async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
        } catch {
          setCopied(false);
        }
      };

      return h(
        "div",
        { className: "ds-log" },
        h(
          "div",
          { className: "ds-log-head" },
          h("span", { className: "ds-log-title" }, t("logTitle")),
          h(
            "button",
            { type: "button", className: "ds-btn ghost", onClick: copy, disabled: text === "" },
            copied ? t("copied") : t("copyLog"),
          ),
        ),
        error !== null
          ? h("div", { className: "ds-error" }, error)
          : run === null
            ? h("div", { className: "ds-log-empty" }, t("logEmpty"))
            : !loaded
              ? h("div", { className: "ds-log-empty" }, t("loadingLog"))
              : text === ""
                ? h("div", { className: "ds-log-empty" }, t("logNoOutput"))
                : h("pre", { className: "ds-log-body", ref: preRef, onScroll }, text),
      );
    }

    /** Detail form: fields, action row, log. */
    function DetailPane({
      creating,
      draft,
      setDraft,
      dirty,
      script,
      run,
      now,
      t,
      busy,
      error,
      notice,
      confirmDelete,
      onBack,
      onSave,
      onRunOp,
      onDuplicate,
      onDeleteRequest,
      onDeleteConfirm,
      onDeleteCancel,
      logKey,
    }) {
      const isService = draft.kind === "service";
      const running = run !== null && run.status === "running";
      const canSave = (dirty || creating) && draft.name.trim() !== "" && draft.command.trim() !== "";
      const update = (key) => (event) => setDraft({ ...draft, [key]: event.target.value });

      return h(
        "div",
        { className: "ds-detail" },
        h(
          "div",
          { className: "ds-detail-head" },
          onBack === null
            ? null
            : h("button", { type: "button", className: "ds-btn ghost", onClick: onBack }, `← ${t("back")}`),
          h("input", {
            className: "ds-input ds-name",
            value: draft.name,
            placeholder: t("name"),
            "aria-label": t("name"),
            onChange: update("name"),
            spellCheck: false,
          }),
          creating ? null : h(Pill, { run, kind: draft.kind, now, t }),
        ),
        error === null ? null : h("div", { className: "ds-error" }, error),
        notice === null ? null : h("div", { className: "ds-notice" }, notice),
        h(
          "div",
          { className: "ds-field" },
          h("span", { className: "ds-label" }, t("kind")),
          h(
            "div",
            { className: "ds-seg", role: "group" },
            h(
              "button",
              {
                type: "button",
                className: draft.kind === "service" ? "active" : "",
                "aria-pressed": draft.kind === "service",
                disabled: running,
                onClick: () => setDraft({ ...draft, kind: "service" }),
              },
              t("service"),
            ),
            h(
              "button",
              {
                type: "button",
                className: draft.kind === "task" ? "active" : "",
                "aria-pressed": draft.kind === "task",
                disabled: running,
                onClick: () => setDraft({ ...draft, kind: "task" }),
              },
              t("task"),
            ),
          ),
        ),
        h(
          "div",
          { className: "ds-field" },
          h("span", { className: "ds-label" }, t("group")),
          h("input", { className: "ds-input", value: draft.group, placeholder: t("group"), onChange: update("group"), spellCheck: false }),
        ),
        h(
          Field,
          { label: t("cwd"), hint: t("cwdHint") },
          h("input", { className: "ds-input", value: draft.cwd, placeholder: "/", onChange: update("cwd"), spellCheck: false }),
        ),
        h(
          Field,
          { label: t("env"), hint: t("envHint") },
          h("textarea", {
            className: "ds-textarea",
            value: draft.envText,
            onChange: update("envText"),
            spellCheck: false,
            rows: 3,
          }),
        ),
        h(
          Field,
          { label: t("command") },
          h("textarea", {
            className: "ds-textarea",
            value: draft.command,
            onChange: update("command"),
            spellCheck: false,
            rows: 5,
            placeholder: "ssh -N -L 8080:127.0.0.1:8080 ws",
          }),
        ),
        h(
          "div",
          { className: "ds-actions" },
          isService
            ? [
                h(
                  "button",
                  { type: "button", className: "ds-btn primary", disabled: busy || running || creating, onClick: () => onRunOp("start"), key: "start" },
                  t("start"),
                ),
                h(
                  "button",
                  { type: "button", className: "ds-btn", disabled: busy || !running, onClick: () => onRunOp("stop"), key: "stop" },
                  t("stop"),
                ),
                h(
                  "button",
                  { type: "button", className: "ds-btn", disabled: busy || creating, onClick: () => onRunOp("restart"), key: "restart" },
                  t("restart"),
                ),
              ]
            : h(
                "button",
                { type: "button", className: "ds-btn primary", disabled: busy || running || creating, onClick: () => onRunOp("start") },
                t("run"),
              ),
          h("span", { style: { flex: 1 } }),
          h("button", { type: "button", className: "ds-btn", disabled: busy || !canSave, onClick: onSave }, t("save")),
          h(
            "button",
            { type: "button", className: "ds-btn", disabled: busy || creating, onClick: onDuplicate },
            t("copy"),
          ),
          confirmDelete
            ? [
                h("button", { type: "button", className: "ds-btn danger", disabled: busy, onClick: onDeleteConfirm, key: "yes" }, t("confirmDelete")),
                h("button", { type: "button", className: "ds-btn", disabled: busy, onClick: onDeleteCancel, key: "no" }, t("cancel")),
              ]
            : h("button", { type: "button", className: "ds-btn danger", disabled: busy || creating, onClick: onDeleteRequest }, t("delete")),
        ),
        h(LogPane, { scriptId: creating ? null : script === null ? null : script.id, run, t, key: logKey }),
      );
    }

    // -------------------------------------------------------------- diagnostics

    /** Post one diagnostic line to the Host (best effort, never throws). */
    function reportClientEvent(payload) {
      try {
        void fetch(`${BASE}/diag`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-dsh-scripts-write": "1" },
          credentials: "same-origin",
          body: JSON.stringify(payload),
        }).catch(() => undefined);
      } catch {
        // ignore
      }
    }

    /** Report a client-side failure to the Host (survives the console). */
    function reportClientError(error, detail) {
      try {
        reportClientEvent({
          kind: "error",
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? String(error.stack ?? "") : "",
          componentStack: typeof detail === "string" ? detail : "",
          url: typeof location === "object" ? String(location.href) : "",
        });
      } catch {
        // A reporter that throws is worse than no reporter.
      }
    }

    /** Catches render/effect failures so the pane shows the reason instead of white. */
    class PanelBoundary extends React.Component {
      constructor(props) {
        super(props);
        this.state = { error: null };
      }

      static getDerivedStateFromError(error) {
        return { error };
      }

      componentDidCatch(error, info) {
        reportClientError(error, info && info.componentStack);
      }

      render() {
        if (this.state.error !== null) {
          const error = this.state.error;
          return h(
            "pre",
            {
              style: {
                padding: "12px",
                margin: "0",
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
                color: "var(--dsw-alias-state-error-primary, #d64545)",
                fontSize: "11px",
                lineHeight: "16px",
              },
            },
            String((error && error.stack) || error),
          );
        }
        return this.props.children;
      }
    }

    /** Registered slot component: the boundary wraps the real panel. */
    function ScriptsPanelRoot(props) {
      return h(PanelBoundary, null, h(ScriptsPanel, props));
    }

    // ------------------------------------------------------------------- panel

    function ScriptsPanel() {
      const t = useT();
      const [snap, setSnap] = useState({ scripts: [], groups: [], runs: {}, now: Date.now() });
      const [loadError, setLoadError] = useState(null);
      const [loaded, setLoaded] = useState(false);
      const [selectedId, setSelectedId] = useState(null);
      const [creating, setCreating] = useState(false);
      const [draft, setDraft] = useState(emptyDraft);
      const [dirty, setDirty] = useState(false);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState(null);
      const [notice, setNotice] = useState(null);
      const [confirmDelete, setConfirmDelete] = useState(false);
      const [stopping, setStopping] = useState(false);
      /** Unsaved drafts, keyed by script id, so switching rows keeps them. */
      const draftsRef = useRef(new Map());
      const [collapsed, setCollapsed] = useState(() => new Set());
      const [wide, setWide] = useState(false);
      const [now, setNow] = useState(Date.now());
      const rootRef = useRef(null);
      const aliveRef = useRef(true);

      // Breadcrumb: distinguishes "never rendered" from "rendered then crashed".
      useEffect(() => {
        reportClientEvent({ kind: "mount", message: "dsh-scripts panel mounted" });
      }, []);

      const inFlightRef = useRef(false);
      const refresh = useCallback(async () => {
        // A slow host must not stack requests: one state read at a time.
        if (inFlightRef.current) return;
        inFlightRef.current = true;
        try {
          const next = await readState();
          if (!aliveRef.current) return;
          setSnap({
            scripts: Array.isArray(next.scripts) ? next.scripts : [],
            groups: Array.isArray(next.groups) ? next.groups : [],
            runs: next.runs !== null && typeof next.runs === "object" ? next.runs : {},
            now: typeof next.now === "number" ? next.now : Date.now(),
          });
          setLoaded(true);
          setLoadError(null);
        } catch (failure) {
          if (aliveRef.current) setLoadError(messageOf(failure));
        } finally {
          inFlightRef.current = false;
        }
      }, []);

      useEffect(() => {
        aliveRef.current = true;
        refresh();
        const timer = setInterval(() => {
          if (document.visibilityState !== "hidden") refresh();
        }, POLL_STATE_MS);
        return () => {
          aliveRef.current = false;
          clearInterval(timer);
        };
      }, [refresh]);

      useEffect(() => {
        const timer = setInterval(() => {
          if (document.visibilityState !== "hidden") setNow(Date.now());
        }, 1000);
        return () => clearInterval(timer);
      }, []);

      useEffect(() => {
        const element = rootRef.current;
        if (element === null) return undefined;
        const observer = new ResizeObserver((entries) => {
          const entry = entries[0];
          if (entry !== undefined) setWide(entry.contentRect.width >= TWO_COLUMN_MIN_WIDTH);
        });
        observer.observe(element);
        return () => observer.disconnect();
      }, []);

      const selected = creating ? null : snap.scripts.find((script) => script.id === selectedId) || null;

      // A refreshed record must not stomp edits the user is making.
      useEffect(() => {
        if (creating || dirty || selected === null) return;
        setDraft(toDraft(selected));
      }, [creating, dirty, selected === null ? null : selected.id, selected === null ? null : selected.updatedAt]);

      // Deleted by another tab (or by the tool): drop the stale selection.
      useEffect(() => {
        if (creating || !loaded || selectedId === null) return;
        if (!snap.scripts.some((script) => script.id === selectedId)) setSelectedId(null);
      }, [creating, loaded, selectedId, snap.scripts]);

      const run = selectedId === null ? null : snap.runs[selectedId] || null;

      const act = useCallback(
        async (payload) => {
          setBusy(true);
          setError(null);
          setNotice(null);
          try {
            const result = await postAction(payload);
            if (payload.op === "create" && result.script !== undefined) {
              setSelectedId(result.script.id);
              setCreating(false);
              setDirty(false);
              setNotice(t("saved"));
            } else if (payload.op === "duplicate" && result.script !== undefined) {
              setSelectedId(result.script.id);
              setCreating(false);
              setDirty(false);
            } else if (payload.op === "delete") {
              setSelectedId(null);
              setCreating(false);
              setDirty(false);
              setNotice(t("deleted"));
            } else if (payload.op === "update") {
              setDirty(false);
              draftsRef.current.delete(payload.id);
              setNotice(t("saved"));
            } else if (payload.op === "start") {
              setNotice(t("started"));
            } else if (payload.op === "stop") {
              setStopping(true);
            }
            await refresh();
            return true;
          } catch (failure) {
            setError(messageOf(failure));
            return false;
          } finally {
            setBusy(false);
          }
        },
        [refresh, t],
      );

      /** Create an empty group; resolves true when the host accepted it. */
      const createGroup = useCallback(
        async (name) => {
          return act({ op: "createGroup", name });
        },
        [act],
      );

      /** Move `dragged` before `target` in the library order. */
      const reorderGroup = useCallback(
        (dragged, target) => {
          if (dragged === target) return;
          const order = (snap.groups ?? []).filter((group) => group !== dragged);
          const index = order.indexOf(target);
          if (index < 0) return;
          order.splice(index, 0, dragged);
          if (order.join("\u0000") === (snap.groups ?? []).join("\u0000")) return;
          void act({ op: "reorderGroups", names: order });
        },
        [act, snap.groups],
      );

      /** Put one script into another group (the host keeps the group list in sync). */
      const moveScript = useCallback(
        (id, group) => {
          void act({ op: "update", id, patch: { group } });
        },
        [act],
      );

      const startCreate = () => {
        setCreating(true);
        setSelectedId(null);
        setDraft(emptyDraft());
        setDirty(false);
        setError(null);
        setNotice(null);
        setConfirmDelete(false);
      };

      const select = (id) => {
        const previous = selectedId;
        if (previous !== null && dirty) draftsRef.current.set(previous, { draft, dirty: true });
        const cached = draftsRef.current.get(id);
        setSelectedId(id);
        setCreating(false);
        setError(null);
        setNotice(null);
        setConfirmDelete(false);
        if (cached !== undefined) {
          setDraft(cached.draft);
          setDirty(cached.dirty);
        } else {
          const script = snap.scripts.find((value) => value.id === id);
          setDraft(script === undefined ? emptyDraft() : toDraft(script));
          setDirty(false);
        }
        setStopping(false);
      };

      const back = () => {
        setSelectedId(null);
        setCreating(false);
        setDirty(false);
        setConfirmDelete(false);
        setError(null);
        setNotice(null);
      };

      const save = () => {
        if (draft.name.trim() === "" || draft.command.trim() === "") {
          setError(t("requiredFields"));
          return;
        }
        if (creating) act({ op: "create", script: draftPayload(draft) });
        else act({ op: "update", id: selectedId, patch: draftPayload(draft) });
      };

      const runOp = (op) => {
        if (selectedId === null) return;
        if (dirty) {
          setError(t("saveFirst"));
          return;
        }
        act({ op, id: selectedId });
      };

      const duplicate = () => {
        if (selectedId === null) return;
        act({ op: "duplicate", id: selectedId });
      };

      const toggleGroup = (group) => {
        setCollapsed((previous) => {
          const next = new Set(previous);
          if (next.has(group)) next.delete(group);
          else next.add(group);
          return next;
        });
      };

      // "Stopping…" is true only while the run is still running.
      useEffect(() => {
        if (!stopping) return;
        if (run === null || run.status !== "running") setStopping(false);
      }, [stopping, run]);

      const detailVisible = selectedId !== null || creating;
      const twoColumn = wide;

      return h(
        "div",
        { className: "ds-root", ref: rootRef },
        h(
          "div",
          { className: "ds-head" },
          h("span", { className: "ds-title" }, t("tabTitle")),
          h("button", { type: "button", className: "ds-btn primary", onClick: startCreate }, `+ ${t("newScript")}`),
        ),
        loadError !== null && snap.scripts.length === 0
          ? h(
              "div",
              { className: "ds-empty" },
              h("div", null, fill(t("loadFailed"), { message: loadError })),
              h(
                "button",
                { type: "button", className: "ds-btn", style: { marginTop: 8 }, onClick: refresh },
                t("retry"),
              ),
            )
          : h(
              "div",
              { className: `ds-body${twoColumn ? " ds-two-column" : ""}` },
              twoColumn || !detailVisible
                ? h(ListPane, {
                    loaded,
                    scripts: snap.scripts,
                    groups: snap.groups,
                    runs: snap.runs,
                    now,
                    selectedId,
                    collapsed,
                    onToggleGroup: toggleGroup,
                    onSelect: select,
                    onCreateGroup: createGroup,
                    onReorderGroup: reorderGroup,
                    onMoveScript: moveScript,
                    t,
                  })
                : null,
              twoColumn || detailVisible
                ? detailVisible
                  ? h(DetailPane, {
                      creating,
                      draft,
                      setDraft: (value) => {
                        setDraft(value);
                        setDirty(true);
                        setError(null);
                        setNotice(null);
                      },
                      dirty,
                      script: selected,
                      run,
                      now,
                      t,
                      busy,
                      error,
                      notice: notice !== null ? notice : stopping ? t("stopping") : null,
                      confirmDelete,
                      onBack: twoColumn ? null : back,
                      onSave: save,
                      onRunOp: runOp,
                      onDuplicate: duplicate,
                      onDeleteRequest: () => setConfirmDelete(true),
                      onDeleteConfirm: () => {
                        setConfirmDelete(false);
                        act({ op: "delete", id: selectedId });
                      },
                      onDeleteCancel: () => setConfirmDelete(false),
                      logKey: creating ? "new" : selectedId,
                    })
                  : h("div", { className: "ds-detail" }, h("div", { className: "ds-empty" }, t("selectOne")))
                : null,
            ),
      );
    }

    /** The tab's 24 px glyph in the sidebar guide page. */
    function ScriptsGlyph({ size = 16, className }) {
      return h(
        "svg",
        { width: size, height: size, viewBox: "0 0 16 16", fill: "none", "aria-hidden": "true", className },
        h("path", { d: "M3 4.5 L6.5 8 L3 11.5", stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round" }),
        h("path", { d: "M8.5 12 H13", stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round" }),
      );
    }

    return {
      inject: ["slots", "sidebarRight", "sidebarRightTabs", "locale"],
      /** Headless-test seam: components rendered directly by scripts/react-render.mjs. */
      __internals: { PanelBoundary, ScriptsPanel, DetailPane, ListPane, LogPane },
      apply(ctx) {
        ctx.effect(() => {
          const tag = document.createElement("style");
          tag.dataset.dshScripts = "";
          tag.textContent = CSS;
          document.head.appendChild(tag);
          return () => tag.remove();
        }, "dsh-scripts: styles");
        ctx.effect(() => {
          const onError = (event) => {
            const error = event && event.error ? event.error : new Error(event && event.message ? event.message : "unknown error");
            reportClientError(error, "window.error");
          };
          const onRejection = (event) => {
            const reason = event && "reason" in event ? event.reason : "unhandled rejection";
            reportClientError(reason instanceof Error ? reason : new Error(String(reason)), "unhandledrejection");
          };
          window.addEventListener("error", onError);
          window.addEventListener("unhandledrejection", onRejection);
          return () => {
            window.removeEventListener("error", onError);
            window.removeEventListener("unhandledrejection", onRejection);
          };
        }, "dsh-scripts: global error reporting");
        ctx.effect(() => ctx.locale.register(NS, DICTS), "dsh-scripts: dictionaries");
        ctx.effect(() => {
          translate = ctx.locale.bind(NS);
          const off = ctx.locale.subscribe(() => {
            for (const listener of localeListeners) listener();
          });
          return () => {
            off();
            translate = (key) => key;
          };
        }, "dsh-scripts: locale binding");
        ctx.effect(() =>
          ctx.sidebarRightTabs.register({
            id: TAB_ID,
            kind: TAB_KIND,
            title: () => translate("tabTitle"),
            guide: [
              {
                id: "dsh-scripts-panel",
                order: 64,
                title: () => translate("guideTitle"),
                description: () => translate("guideDescription"),
                icon: ScriptsGlyph,
              },
            ],
          }),
        );
        ctx.effect(() =>
          ctx.slots.inject("sidebar.right.pane.tab", () =>
            ctx.slots.register({ name: "sidebar.right.pane.tab", key: TAB_ID }, ScriptsPanelRoot),
          ),
        );
      },
    };
  },
});
