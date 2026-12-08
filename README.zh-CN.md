# dsh-scripts

[English](README.md) · [中文](README.zh-CN.md)

> 在 DeepSeek Harness 里跑本机脚本和常驻服务，不用切终端。

`dsh-scripts` 在 DeepSeek Harness 右侧栏里加一个「脚本」标签页。它把反复要跑的命令分成两类：**服务**常驻不退出（`ssh -N` 端口隧道、本地 dev server），**任务**跑一次就结束（`git pull`、跑一遍脚本）。每个脚本有名字、工作目录、环境变量和命令，面板负责显示状态、输出和历史运行。

进程挂在 DSH Host 下面：在面板里启动，DSH 运行期间它就在跑；退出 DSH，它们一起停。不往 shell 配置里写东西，也不会另外起一个守护进程。

![右侧栏里的脚本面板](docs/images/panel.png)

*服务有状态灯和运行时长，任务保留退出码和上一次的日志。*

## 功能

- **两类脚本，一个列表。** 服务可以启动 / 停止 / 重启，有实时状态灯和运行时长；任务只跑一次，保留退出码、耗时和日志。
- **分组像文件夹。** 可以先建空分组，拖动分组头调整顺序，把脚本行拖到别的分组上就移过去。分组可折叠，组内按名称排序。
- **窄栏也读得下。** 右侧栏宽度（320–480 px）下是「列表 → 详情」的单列；面板自身宽度到 640 px 时，用 CSS 容器查询切成左列表右详情，不用改窗口大小。
- **实时日志。** 详情页看选中那次运行的末尾 20 KB，运行中每秒刷新。失败信息直接显示在表单里、下次成功自动消失，不会弹 `alert()`。
- **停止整个进程组。** 服务以独立进程组启动，**停止**发信号给整个组，`ssh -N` 和它拉起的子进程都会退出，不会留下孤儿进程。
- **模型也能操作。** Host 注册了 `script_manager` 工具，支持 `list`、`get`、`create`、`update`、`delete`、`start`、`stop`、`restart`、`logs`，在对话里就能让模型起隧道或取日志。
- **旧配置一次性导入。** 首次加载时，把旧的 `@xiaoso/dsh-run-config` 里命令型条目导入成「隧道」分组下的服务，源文件原样保留。
- **中英文界面**，走 DSH 的客户端 locale 服务。

## 安装

要求 DeepSeek Harness `0.2.2-rc.2` 或更新版本，Node 由 DSH 自带。

从本地仓库目录安装：

```sh
git clone https://github.com/wayblink/dsh-scripts.git
cd dsh-scripts
dsh plugin --profile desktop add link:$PWD
```

`--profile` 用你实际在跑的那套：桌面 App 是 `desktop`，命令行 `dsh web` 是 `web`。从 App 的插件页面装也行，**Add plugin** 选这个目录即可。装完重启 DSH（`web` 这套还要刷新页面）。

## 使用

打开右侧栏，点 **+ → 脚本**，再点 **+ 新建**，填几项就行：

- **名称** —— 列表里认得出的名字。
- **类型** —— 服务或任务。
- **分组** —— 选已有分组，或直接输入新名字。
- **工作目录** —— 命令在哪里跑。
- **环境变量** —— 每行一个 `KEY=VALUE`。
- **命令** —— 实际执行的 shell 命令。

例子：

```text
# 服务：把端口隧道一直开着
ssh -N -L 8080:127.0.0.1:8080 ws

# 任务：拉一次代码，留下结果
git pull --ff-only
```

服务点**启动**，状态灯变绿并开始显示运行时长；点**停止**结束整个进程组；**重启**是两步合一。任务点**运行**执行一次，退出码和日志留在详情页。列表行一直显示上一次的状态：服务运行中显示 `2m`，任务失败显示 `exit 1`，从没跑过显示 `—`。

模型在对话里也能做同样的操作，比如「把 ws-8080 那个隧道启动起来，顺便把日志给我看」。

## 配置

没有需要手改的配置文件，面板自己记账。

| 内容 | 位置 |
|---|---|
| 脚本、分组、上次运行 | `<DSH_HOME>/dsh-scripts.json`，原子写、变更串行化 |
| 运行日志 | `<DSH_HOME>/dsh-scripts/logs/<scriptId>/<runId>.log`，每个脚本保留最近 20 次 |
| HTTP 路由 | DSH Web 服务上的 `/api/dsh-scripts/state`、`/action`、`/logs` |

`<DSH_HOME>` 默认是 `~/.dsh`。写操作统一走 `POST /api/dsh-scripts/action`，要求 `content-type: application/json` 和 `x-dsh-scripts-write: 1` 头；读接口返回 `no-store`。完整的请求 / 响应契约见 [WIRE.md](WIRE.md)，界面规则见 [UI-SPEC.md](UI-SPEC.md)。

## 工作原理

一个包里装两半手写代码。Host 侧（`index.js`）持有那份 JSON、进程 supervisor，以及面板调用的路由；浏览器侧（`client.js`）渲染面板，挂载期间每 1.5 秒轮询一次 `state`。store 是唯一的共享状态，所有变更排队执行，所以开两个标签页也不会把读-改-写交叉在一起。

服务以 detached 方式启动、独占一个进程组，**停止**时按进程组发信号而不是只杀一个 PID —— 这样 `ssh -N` 和它拉起的子进程才会干净退出。

## 限制

- 服务的生命周期绑在 DSH Host 上：没有开机自启、没有崩溃重启、没有定时调度。需要长期存活的话，用 launchd/cron，或用 DSH 自己的定时任务。
- 日志按次保留，不按大小轮转。每个脚本只留最近 20 次运行，页面只显示一次运行的最后 20 KB。
- 一份 store 只给一个 DSH 实例用。两个 Host 共用 `<DSH_HOME>` 会抢写，串行化也救不了。

## 开发

没有构建步骤，两半都是普通 ES 模块。`scripts/` 下是不依赖 DSH 的验证脚本：

```sh
node --test scripts/dev-test.mjs       # 状态映射、进程组杀干净、日志 tail、store、旧配置导入
node --test scripts/http-test.mjs      # 真起一个 loopback HTTP，打 Host 路由
node --test scripts/tool-schema-test.mjs
node --test scripts/render-smoke.mjs   # 用 stub React 跑一遍渲染
```

`scripts/react-render.mjs` 会在本机找真实的 React，找不到就跳过。改完要重启 DSH 才生效（Host 侧在启动时加载）；`client.js` 重新发布后刷新页面即可。

## 许可证

[MIT](LICENSE)
