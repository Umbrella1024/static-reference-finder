# 静态引用查找器维护说明

本目录及下列路径均相对于插件根目录 `extensions/static-reference-finder/`。插件相关计划、设计和专用脚本集中维护在插件内。

## 文档

- [引用扫描顺序优化](plans/execution/2026-10-26-static-reference-search-order.md)
- [重复资源查找](plans/execution/2026-10-27-duplicate-resource-finder.md)
- [右键菜单与批量移动](plans/execution/2026-10-27-resource-context-move.md)
- [丢失引用查找](plans/execution/2026-10-28-missing-reference-finder.md)
- [丢失引用设计](ai/specs/2026-10-28-static-reference-missing-design.md)

计划记录当时的验证结论及未验证边界；历史耗时、测试数及项目扫描结果不代表当前项目状态。

## 常规回归与重载

在插件目录运行：

```powershell
npm.cmd run check
```

该命令执行 smoke 和本插件专项测试，文件操作使用系统临时目录。它不执行 `scripts/ai/` 中的手动实测脚本。项目根也可以使用 `npm.cmd --prefix extensions/static-reference-finder run check`。

修改后在 Creator 扩展管理器重载插件，核对控制台 `[static-reference-finder] loaded v1.0.5`。界面、真实多选及完整项目扫描需要在 Creator 中单独验收；Node 或模拟 DOM 测试不代表界面验收。

## 手动 AI 验证脚本

脚本会根据自身位置定位当前插件及所属项目，不依赖启动终端的工作目录。

| 脚本 | 用途及执行边界 |
| --- | --- |
| [compare-search-order.cjs](../scripts/ai/compare-search-order.cjs) | 对比引用扫描顺序；依赖当时目标资源及 `.ai-artifacts/static-reference-search-order-20261026/main.before.js` 快照，只读扫描项目，输出 comparison.json。历史快照随本地调试产物保留，不随 Git 分发。 |
| [live-missing-readonly.cjs](../scripts/ai/live-missing-readonly.cjs) | 通过本机 3000 端口的 Creator MCP 核验真实 UUID；序列化测试样本只在系统临时目录创建并清理，不修改项目资源。依赖项目中现有图片和纹理子资源。 |
| [live-move-probe.cjs](../scripts/ai/live-move-probe.cjs) | 手动 AssetDB 移动接口验证；会在当前项目创建、移动并清理专用测试资源。依赖 Creator MCP，运行前会核对项目并检查测试文件名未被占用。 |
| [live-module-probe.cjs](../scripts/ai/live-module-probe.cjs) | 手动验证生产移动模块、批量及冲突命名；同样会经 AssetDB 创建、移动并清理专用资源，目标目录需存在。 |

需要使用时，从任意目录显式运行对应脚本，例如在插件目录：

```powershell
node scripts/ai/live-missing-readonly.cjs
```

两个移动脚本只应在明确需要真实资源操作验证时手动运行，不要加入常规回归或因整理目录而执行。所有实测脚本均保留当时的测试资源及本机 MCP 前提，应先检查这些前提是否仍成立。

## 本地调试产物

原项目根 `log/` 下本插件专属的四个调试目录已集中到插件的 `.ai-artifacts/`。其中保留历史日志、扫描 JSON 和 `.before` 快照；这些文件被忽略，不作为运行插件的依赖。脚本本体位于 `scripts/ai/`，与忽略的运行产物分开维护。
