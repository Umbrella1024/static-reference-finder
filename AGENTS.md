# 静态引用查找器维护约定

用户要求本插件相关的 AI 脚本和文档随插件集中保存，本目录按此约定覆盖项目通用文档位置规则：

- 执行计划：`docs/plans/execution/`。
- AI 设计说明：`docs/ai/specs/`；维护入口：`docs/README.md`。
- 专用 AI 验证脚本：`scripts/ai/`；自动回归仍放在 `scripts/*.test.js`。
- 日志、扫描输出及历史源码快照：`.ai-artifacts/`，由本目录 `.gitignore` 忽略。
- 移动或新增上述文件时同步相对链接、模块引用和输出路径；不要在项目根 `docs/`、`log/` 留插件专属副本。

遵守上级项目的代码和 Git 约束。手动 AssetDB 移动验证脚本会创建、移动及清理专用测试资源，不属于常规回归命令；说明见 `docs/README.md`。
