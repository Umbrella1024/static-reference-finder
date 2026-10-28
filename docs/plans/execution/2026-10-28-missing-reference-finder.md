# 丢失引用查找实施计划

> 状态：已完成代码与专项验证，待用户编辑器界面验收
> 创建日期：2026-10-28
> 最后同步：2026-10-28
> 任务范围：static-reference-finder 新增只读丢失引用检查及独立结果窗口。

执行方式：本会话内依 superpowers:executing-plans 实施。用户已明确“可以开始修改”，不再请求执行方式或计划审批，不创建工作树、不进行 Git 写入。设计依据：[已确认设计](../../ai/specs/2026-10-28-static-reference-missing-design.md)。

## 目标与约束

仅识别已保存但目标失效的静态资源引用；忽略未赋值空槽位。Cocos Creator 3.7.4；使用现有 CommonJS、Node 测试及 Editor.Panel/Message；不增加依赖，不改框架、游戏资源或 Meta。保留既有工作区改动。运行态和替身测试证据分开记录。

## 入口职责

| 入口 / 文件 | 当前职责与数据来源 | 本次职责 | 异常处理及验证 |
| --- | --- | --- | --- |
| package.json contributions.menu | 引用、查重菜单 | 注册 findMissingReferences、快照消息及 missing simple 面板 | manifest 集成测试 |
| main.js | 引用、查重、移动 owner | 新增独立扫描编号、快照、广播及卸载取消；提供带时限 AssetDB 查询 | 查询异常不判失效；集成测试 |
| missing-scanner.js（新） | 无 | scanMissingReferences(assetsRoot, {resolveAsset,isCurrent,onProgress})，返回 groups、scanned、checked、missingCount、warnings、skipped、durationMs | 文件读取/解析/查询失败进入 warnings；专项测试 |
| missing-panel.js（新） | 无 | 展示进度和逐文件 issues；点击文件沿用 openResult；重新扫描和销毁监听 | 旧任务、迟到快照不能覆盖新结果；面板行为测试 |
| i18n/zh.js、en.js | 插件双语字典 | 新增菜单、状态和问题字段文案 | 双语键及参数一致性测试 |
| 原引用/查重/移动模块 | 既有功能 | 不改变算法与交互 | 全插件回归 |

## 判断规则

| 输入 | 处理 |
| --- | --- |
| 真实序列化 __uuid__ 引用 | 按完整 UUID（含子资源后缀）核验 AssetDB；同 UUID 复用本轮查询 |
| 有效内置资源、有效子资源 | 不因不在 assets 或只查父 UUID而误报 |
| 空值、普通 UUID 字符串、自身 Meta UUID | 不作为丢失引用 |
| 返回无目标，或明确有目标文件但磁盘已删除 | 判目标失效；有值但无法判定的响应不冒充不存在 |
| 查询抛错/超时、文件读取/解析失败 | 检查未完成，与丢失结果分开显示 |
| AssetDB 尚未就绪或正在导入 | 扫描前用 query-ready（5 秒上限）检查，未就绪直接提示待导入，不据此批量误报失效 |
| Prefab / Scene 引用 | 从组件 node、节点及其附属对象 __id__ 关联所属节点；包含根节点，跨节点/组件引用不传播归属；保留完整字段路径 |
| 无法关联节点、文件级引用 | 明确显示无法定位节点或文件级引用，不猜节点 |

识别 Cocos JSON 序列化资源（prefab、scene/fire、mtl、anim、JSON 等），Meta 只检查可识别的序列化引用，不将声明字段算引用。不推断动态加载字符串或任意二进制内部引用，界面和 README 明示覆盖范围。

## 审查重点

1. 父资源存在、子资源丢失：用完整后缀查询的用例覆盖。
2. 根节点、共享附属对象、跨组件引用：分别归属，不能遗漏或挂到错误节点。
3. 内置资源、空槽位、Meta 自身 UUID：无误报用例覆盖。
4. AssetDB 错误或永久不返回：显示未完成并允许重新扫描；取消旧任务不广播过期结果。
5. 面板请求与广播乱序、关闭后返回：不会覆盖新任务或触碰已销毁面板。

## 执行步骤

### 1. 扫描模块

- [x] 新增 scripts/missing-scanner.test.js，先运行确认失败。
- [x] 实现 missing-scanner.js，按上述接口遍历可识别资源、提取引用及节点/字段上下文、缓存查询，持续报告进度并取消旧任务。
- [x] 验证有效/失效/子资源/内置/空槽位/根及子节点/共享对象/查询异常/解析失败/取消；专项测试通过。

### 2. 菜单和最终窗口

- [x] 新增 missing-integration.test.js、missing-panel.test.js，先运行确认失败。
- [x] 接入 main.js、manifest、双语字典及 missing-panel.js；保留原功能；升级 1.0.5。
- [x] 验证菜单打开、快照重开、失败状态、进度、多个问题及节点、点击打开、刷新、过期消息和清理监听；专项测试通过。

### 3. 回归、只读实测和文档

- [x] 更新 README、设计状态及本计划结果；完整插件 smoke 和测试通过。
- [x] 文件合法性和文档布局检查通过；只读检查资源/锁文件边界，不删除已有 index.lock。
- [x] 条件允许时在确认项目的 Creator MCP 上只读核对有效/缺失 UUID，或生产扫描模块的真实引用抽样；不改用户资源，不操作 GUI。
- [x] 按设计和本计划审查最终链路；有条件时一次独立只读审查，记录剩余运行态风险。

## 执行记录

- 计划前核对：扫描模块生产 groups[{file,path,name,nodeResource,issues[{uuid,field,component,nodePath}]}]；main 透传并叠加 scanId/revision/scanning；面板消费同一结构，无共享接口冲突。
- Ruling：沿用当前工作目录直接实施，覆盖技能中的工作树/提交建议；用户明确要求常规直接改动并避免 Git 锁。
- 全插件首次回归暴露既有 resource-menu 的重载测试只等待两个 setImmediate 回合，真实 realpath I/O 在并发测试下尚未结束；改为等待明确 canceled 结果（1 秒上限），保留全部原断言，不改移动生产逻辑。
- 新增扫描 7 项测试先因模块缺失失败，再全部通过；菜单/面板 5 项先因入口及面板未实现失败，再通过；另新增“AssetDB 未就绪不扫描”的回归先失败，再通过。第一次完整回归发现新增菜单插入首位影响旧序号断言，改为追加菜单，保留既有顺序。
- `npm.cmd --prefix extensions/static-reference-finder run check`：v1.0.5 smoke 与 93/93 测试通过（独立审查前）。
- 真实只读核验：端口 3000 initialize、工具列表与 debug_system.getEditorInfo 确认 E:/Work/simulate。AssetDB 能返回有效图片及 texture 子资源信息，后者 file 为空；不存在 UUID 与不存在子资源返回 null，由现有 MCP 包装器直接读取 null.uuid 产生固定错误，已核对包装器源码。生产扫描模块通过桥接读取这些实际结果，在系统临时目录的两个序列化样本中核验 5 个唯一 UUID（包括 db://internal 的内置材质），只列出 3 处真实失效引用并得到 Root/Icon 节点路径；没有写入项目 assets 或 Meta。临时样本已清理，runner 位于忽略的 scripts/ai/live-missing-readonly.cjs。
- 运行态边界：未在 GUI 点击新菜单、打开结果窗口或执行完整项目扫描；真实核验覆盖生产扫描模块与 AssetDB，面板行为来自 VM 注册方法及模拟 DOM，不将其称为编辑器界面验收。
- 独立审查确认两项问题：assets 内普通 library/temp 目录被跳过，以及每个问题文件引起面板全量重建。两项新增回归先失败（遗漏 2 处引用；100 组创建 15150 个 DOM 元素），本轮修正目录遍历与增量追加并合并扫描进度广播。
- 独立审查修复验证：上述两项专项从失败到通过；增量窗口在 100 组场景只创建 300 个 DOM 元素，同一文件追加一条 Meta 问题只增加 1 个元素。最终全插件 smoke 与 95/95 测试通过，输出保存在忽略的 .ai-artifacts/missing-reference-finder-20261028/check.log。
- 最终合法性检查通过（81 个变更文件），文档布局检查通过。未执行 Git 写入、删除锁文件或修改项目 assets/Meta；仅修改插件及设计/计划文档。原移动生产逻辑保持不变，旧测试只修正等待异步 I/O 完成的方式。
- 最终逐项核对：已实现菜单→主进程立即应答/独立编号→只读扫描/完整 UUID→节点和字段归属→广播/重开快照→增量结果窗口→文件打开/重新扫描/销毁监听。没有未修复的独立审查问题。完整项目实际结果、菜单及窗口的 GUI 验收仍未执行，不以临时样本或 DOM 替身冒充该项。
