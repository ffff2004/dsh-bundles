# Lean agent presets

四个预设均设置 `complete: true`，仅用 `prefix` 作为系统提示。两种 PTC 模式的前缀额外包含官方 PTC 指导和工具 SDK 声明。Skills 目录和 `AGENTS.md` 仍通过独立消息注入。

| ID | 显示名称 | 能力 |
| --- | --- | --- |
| `lean` | 轻量模式 | 基础轻量工具集 |
| `lean-cordis` | 轻量创造模式 | 与 lean 相同的基础能力，外加 Cordis 插件开发与管理 |
| `lean-ptc` | 轻量 PTC 模式 | 与 lean 相同的基础能力，通过 `run_code` 与工具 SDK 进行程序化工具调用 |
| `lean-cordis-ptc` | 轻量创造 PTC 模式 | 与 lean-cordis 相同的能力，通过 `run_code` 与工具 SDK 调用工具 |

## 共同能力
- 支持 `glob` 和 `grep` 搜索。默认至少间隔 10 分钟向会话历史注入一次时间读数，包含当前时间和请求时区信息。

- 挂载 `@deepseek-ai/dsh-tool-document`，加载 `office` Skill 后可使用文档渲染、转换和重算工具。
- 提供一次性 Shell、文件读写（含多文件 `apply_patch`）、结构化提问（`ask_user_question`）、Skills、Web、后台任务、定时任务与 subagent 工具。
- 加载用户全局及项目目录链中的 `AGENTS.md` 指令。

## 两种创造模式的额外能力

- `@deepseek-ai/dsh-tool-cordis`：提供 `cordis_inspect`（不传 `query` 查看目录，传入 `query` 查询具体条目），只读发现 Host／Client 接口、配置、工具和 UI Slots，不能直接调用业务服务或修改运行环境。
- 在现有 `skill-filesystem` 中追加 `@deepseek-ai/dsh-agent-preset/skills` 目录；保留默认项目和用户技能目录。
- 宿主提供 `profileContext` 时，还可使用以下工具：
  - `plugin_market`：查看已配置的市场索引，搜索 bundle 并查询版本。
  - `plugin_manager`：安装和移除 bundle，启停插件或整个 bundle。安装市场中的版本时，使用 `plugin_market` 返回的 `target` 和 `registry`。

四个 preset 是独立的完整声明，不存在继承。维护时应同步基础插件清单，避免基础能力漂移。

## 两种 PTC 模式

`lean-ptc` 和 `lean-cordis-ptc` 通过 `{{lean_ptc}}` 引用 DSH 根注册表在本次组装时生成的 `tools:ptc-only` 和 `tools:sdk`，不引入其他提示章节。任一章节缺失或为空时，提示组装会报错并指出章节名。

- 模型通过 `run_code` 中的 `await tools.read(...)` 等 SDK 绑定调用工具，不能直接调用 SDK 工具名。
- 宿主必须已挂载 `@deepseek-ai/dsh-ptc-runtime-node` 提供 `ptcRuntime`；缺失时不会进入 PTC 模式。工具注册表和运行时仍由 Host 提供。

## 使用

通过 Harness Plugin Manager 安装本目录，然后在新会话中选择“轻量模式”“轻量创造模式”、“轻量 PTC 模式”或“轻量创造 PTC 模式”。包名为 `@ffff2004-dsh-packages/lean-preset`。跨 DSH 基线升级后请新建会话，旧预设引用的插件可能已被移除。

此 bundle 依赖宿主提供工具注册表、Shell 根注册表、文件系统及权限等服务。升级 DSH 后，应重新验证系统提示与工具装配。

## 兼容性

<!-- sync:compatibility -->

实现和单元测试面向 DSH `0.4.0-rc.1`。已在 `0.4.0-alpha.1`、`0.4.0-rc.1` 上实测可用。

<!-- /sync:compatibility -->
