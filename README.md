# dsh-scripts

DeepSeek Harness 插件：右侧栏里的本机脚本管理器，把脚本分成**服务**（常驻、有状态灯、可启停）和**任务**（跑一次、看退出码与日志）两类。样式参照 Dozo 的 Scripts 页。

![status](https://img.shields.io/badge/dsh-0.2.2--rc.2%2B-4d6bfe)

## 能力

- 右侧栏 tab「脚本」：分组列表 + 详情 + 日志，窄栏单列、宽栏双列（容器查询）；左侧可新建分组、拖动分组排序、把脚本拖到别的分组
- 服务：状态灯（运行/停止/失败）、启动/停止/重启、运行时长、实时日志；停止时按进程组杀干净
- 任务：运行一次，保留退出码、耗时与完整日志
- 自动化：Host 注册 `script_manager` 工具，模型可从聊天里增删改、启停、看日志
- 迁移：首次启动导入旧 `@xiaoso/dsh-run-config` 的命令型配置（分组「隧道」），不动原数据

## 安装

```sh
dsh plugin --profile desktop add link:$PWD
```

本机开发时由 DSH Desktop 的插件管理直接安装目录即可。

## 数据

- 配置：`<DSH_HOME>/dsh-scripts.json`（原子写，串行化变更）
- 日志：`<DSH_HOME>/dsh-scripts/logs/<scriptId>/<runId>.log`（每脚本保留最近 20 次）

## 限制

进程是 DSH Host 的子进程，**DSH 退出服务即停止**；没有 cron 与崩溃自动重启（v2 再议）。

协议契约见 [WIRE.md](./WIRE.md)，界面规格见 [UI-SPEC.md](./UI-SPEC.md)。

## License

MIT
