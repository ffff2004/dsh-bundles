# @ffff2004-dsh-packages/lean-preset

## 4.0.0

### Major Changes

- d8dbc28: 请先升级至 DSH `>=0.4.0-alpha.1 <0.5.0-0`，再新建会话；旧宿主请保留 3.x。三个预设新增时间上下文和 glob、grep 搜索，Office 工具改用 `document_*`，lean-ptc 改用新版 PTC 根注册表。

### Minor Changes

- a631864: 新增轻量创造 PTC 模式（`lean-cordis-ptc`），可通过 `run_code` 调用 Cordis 接口检查、插件管理和市场工具。

### Patch Changes

- 94bd4f1: 更新插件的中文简介，使市场中的功能说明与仓库首页一致。未改变运行时行为。

## 3.0.0

### Major Changes

- e71d1dd: 三个 Lean 预设仅使用 persona 前缀作为系统提示。`lean-ptc` 另在前缀中保留官方 PTC 指导和动态 SDK 声明。如需恢复标准拼装，将 `persona.config.complete` 改为 `false`；`lean-ptc` 还需移除 `{{lean_ptc}}` 和 `ptc-prompt` 插件，避免重复注入。

### Minor Changes

- d96c3b4: 三个 Lean 预设均挂载 Office 工具，加载 `office` Skill 后可渲染、转换文档和重算电子表格。

## 2.1.0

### Minor Changes

- b723fff: 三个 preset 的 `tool-fs` 默认启用 `apply_patch`：可在一次调用中创建、更新、删除或移动多个文件，适合跨文件或分散区域的改动；它与其他写入工具共用宿主沙箱和审批流程，`edit` 仍然保留。
- fb9b209: 三个 preset 挂载 `@deepseek-ai/dsh-tool-ask-user`，提供 `ask_user_question`：在需要确认、选择或补充信息时向用户发起结构化提问，答案作为普通工具结果返回。它使用宿主的 `userQuestions` 服务，需要可交互的 UI 回答者；此前本 bundle 明确不挂载该工具，需要提问只能写在普通回复里。
- 86acd28: 三个 preset 的系统提示开场白改为 `You are a helpful assistant powered by the {{model}} model.`：`{{model}}` 由宿主的系统提示模板解析为当前会话选择的模型 ID，模型能在提示中看到自己正在使用的模型。占位符语法要求 DSH 提供 `model` 模板变量，`0.2.2-rc.1` 起已提供，与 `engines.dsh` 一致。

## 2.0.0

### Major Changes

- a52948e: 支持 DSH 0.2.2，放弃 0.2.1。0.2.1 宿主继续使用 1.1.4，市场按 `engines.dsh` 分流。
  
  - `engines.dsh` 收紧为 `>=0.2.2-rc.1 <0.3.0-0`。
  - 删除 `@deepseek-ai/dsh-tool-subagent-control/list-agents` 行：该子路径在 0.2.2 已移除，保留会让三个 preset 全部挂载失败；`list_agents` 由主 control 行提供。
  - 子代理显式模型选择改用 `modelSelection: true` 与 `modelDiscovery: true`；旧的 `modelSelectionSettings` 键在新宿主上会被静默忽略。
  - 删除 `tool-order` 插件及 `./tool-order` 导出：0.2.2 的 `system-prompt/assemble` 不再携带工具列表，lean-cordis 的工具排序随之移除，工具按名称排序。
  - `lean-ptc` 改挂 `@deepseek-ai/dsh-tool-executor-ptc`，替代已弃用的 `@deepseek-ai/dsh-agent-tool-presentation`。
  - `agent-instructions.maxBytes` 改为每条指令链各自计算（用户全局链与项目链各 65536），最坏情况约为旧版的两倍。

## 1.1.4

### Patch Changes

- dfde0e5: 以 `@ffff2004-dsh-packages/` scope 和不含 `dsh-` 前缀的新包名首次发布，纳入当前尚未发布的改进。新名称是独立包身份，不提供旧 `@local/dsh-*` 名称的兼容入口或自动迁移；旧用户需移除旧包及配置引用，再安装并配置新包，避免重复加载。原有版本历史不转移至新身份，后续版本独立递增。
- c1ab742: 补充主页与源码仓库元数据，便于从插件市场详情直接访问对应 bundle 的 GitHub 说明目录及源码仓库；安装来源仍固定到发布 commit。
