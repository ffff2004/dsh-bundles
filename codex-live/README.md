# @ffff2004-dsh-packages/codex-live

复用本地 Codex 的登录状态（`auth.json`）和模型缓存（`models_cache.json`），为 DSH 提供 Codex GPT 模型。

![模型选择器里的 OpenAI Codex (live) 分组](docs/model-picker.png)

## 兼容性

<!-- sync:compatibility -->

实现和单元测试面向 DSH `0.4.0-rc.1`。已在 `0.4.0-rc.1` 上实测可用。

<!-- /sync:compatibility -->

## Codex 模式 / Codex mode

新建会话时选择 **Codex 模式 / Codex mode**（`codex`），再从 OpenAI Codex (live) 分组选择模型。其他预设仍可使用原来的模型服务。这个实验性预设需要本机执行环境、DSH 的 PTC 运行时和 Codex CLI 生成的模型缓存。若模型或基础指令缺失，请先用 Codex CLI 刷新缓存。外部预设名称不随浏览器语言切换。

- **指令与偏好**　按选中模型读取官方指令，适配 DSH 的消息、工具和 Skills。模型指令在当前 Agent 存活期间保持稳定，切换模型或重新加载 Agent 后重新读取。显式选择的 DSH 推理档位优先，其次是本机 `config.toml` 中适用于该模型的 `model_reasoning_effort`，最后是模型默认值。支持 `model_verbosity`、`personality` 和 `developer_instructions`，只读取顶层配置。
- **项目指令**　从 Codex 主目录和项目根目录到当前目录逐层读取。每层优先选择 `AGENTS.override.md`，其次是 `AGENTS.md`。项目还会尝试 `project_doc_fallback_filenames`。默认以最近的 `.git` 标记为根，项目总预算 32 KiB，可用 `project_root_markers` 和 `project_doc_max_bytes` 调整。工作目录变化时重新发现，进入更深的子目录靠 Agent 主动检查。
- **Skills**　叠加 DSH 文件系统技能、Codex 主目录下的技能和显式启用的独立插件技能。Codex 来源遵循禁用列表，跳过声明外部服务依赖的技能。预设不导入 Codex Hooks、MCP 服务器、沙箱或审批规则。
- **编码**　通过 DSH 的 `run_code` 和当前工具 SDK 执行程序。Unix 提供 [exec_command 和 write_stdin](docs/exec.md)，Windows 回退到 PowerShell。使用 `apply_patch` 编辑，可读取文本和图片。子 Agent 默认继承预设，使用其他 provider 时应同时指定其他兼容预设。
- **搜索**　模型声明支持搜索且 SDK 中没有 DSH 搜索工具时，启用托管搜索。默认使用缓存，`web_search = "live"` 允许联网，`"disabled"` 关闭托管搜索。DSH 自身的 Web 工具由宿主配置管理。
- **媒体**　[生成、编辑图片和读取音频](docs/media.md)不依赖 Apps。内置的 [codex-apps 插件行](docs/apps.md) 默认启用，可独立关闭，提供 Sound、视频理解和本地 FFmpeg。请留意上传范围及账号额度。

在 `preset-codex` 的 `plugins` 中，`codex-core` 组隔离每个预设的配置。组内 `codex-mode` 负责会话校验和请求参数，是模型指令、工作区和技能插件的依赖。`codex-prompt` 加载模型指令，`codex-ptc` 将指令中的 `functions.exec` 适配为 `run_code` 并附加工具 SDK。关闭适配行会保留原始工具引用，不会关闭上游 `tool-registry-ptc`，使用默认工具集时建议保持开启。

`codex-context` 添加工作目录与 AGENTS.md，`codex-skills` 添加 Codex 技能来源。关闭后两行不影响 DSH 自带的上下文和技能来源。

组外的 `codex-apps-tools` 只控制本预设的 Apps 工具。要对所有预设关闭桥接，请禁用顶层 `codex-apps`。

仅允许所有者在本机使用此预设。包含非所有者输入的会话须另开新会话。项目指令、技能说明和执行结果会作为请求上下文发给模型服务。**自定义 `baseUrl` 会收到登录凭据及请求内容，请只配置可信地址。**

当前支持默认协作模式。进度、提问、子 Agent 和上下文压缩沿用 DSH 的机制，缺少 Codex 独立消息通道、异步提问和原生压缩协议。Linux 上用隔离的 DSH SDK 会话验证了实际命令执行和模拟模型响应。尚未完成真实模型下的整轮对照及 Windows 验证。

## 模型服务

- 挂载时读一次缓存并注册 route；`llm/adapters-updated` 会让已打开的模型选择器刷新，无需重启。
- codex 刷新缓存或 token 后，插件重建 catalog；**只有** id/名称/窗口/模态/reasoning 这一组签名变化时才重新注册，避免无谓 reload。
- 日志（`codex-live:` 前缀）会逐条说明哪些模型是合成的、用了哪个模板、窗口与档位是什么，以及 token 是否临近过期。
- 两条请求路径（`stream` / `streamSimple`）都通过 `onPayload` 在原回调执行后删除最终请求体的 `prompt_cache_key`；保留 `sessionId` 的传输层用途和原有 retention 设置，不关闭自动缓存。此策略面向仅使用 GPT-5.6+、无需按用户或会话隔离缓存核算的场景，对所有模型统一生效。[OpenAI API 文档](https://developers.openai.com/api/docs/guides/prompt-caching.md#prompt-cache-keys)说明这些模型无需 key 来优化路由；ChatGPT 后端的实际行为仍需以观测为准。

## 缓存复用动机与限制

pi-ai 原本将请求的 `sessionId` 用作 `prompt_cache_key`，相当于按会话分组。根据上述 OpenAI API 文档，GPT-5.6+ 自动处理缓存路由，key 主要用于分开缓存核算；本部署没有这种隔离需求，因此省略 key，避免不必要的会话级分组，可能有利于跨 session 复用相同前缀。

## 设置页：Codex 额度

Browser half 注册 `settings.section`（`id: codex-quota`、`order: -5`，紧邻「账号与余额」），展示 `auth.json` 指向的**当前账号**：plan、email、额度窗口（按 `limit_window_seconds` 折算成小时/天）、重置券，以及手动「刷新」。

![设置 → Codex 额度：plan 与 email、两条额度窗口（进度条按已用填充、文字按剩余）、折叠的重置券](docs/quota-page.png)

![使用重置券的二次确认对话框：当前各窗口的剩余百分比、券到期时间、不可撤销](docs/reset-credit-confirm.png)

远程：两条路由只对 owner principal 开放，非 owner 一律 403；页面会显示 email 与（仅在错误态的）本机凭据路径，这是「用户可信」前提下的有意选择。

## 为什么不是改 `llm-pi-ai` 配置

`llm-pi-ai` 的 profile 可以新增 catalog 尚未收录的模型，但该协议的能力开关（`supportsToolSearch`、`supportsAdditionalTools`、`supportsOpenAIGrammarTools`、`supportsMidConvoSystemMessages`）在配置层是 **withhold** 的——写了会被 `assertOfferedCompatFields` 直接拒绝，因为它们只由已安装的 catalog 提供。本插件把 `Model` 对象本身交给 pi-ai，因此：

- catalog 已收录的 id → 原样透传（改写 `provider` 和 `baseUrl`），compat / cost / 容量 / inputLimits 全部继承；
- catalog 未收录的 id → 从同族兄弟模型模板合成，compat 与 inputLimits 来自模板，name / contextWindow / modalities / reasoning levels 来自 codex 条目。

（对照：同一件事走配置写入路线时，新模型只能落到 `?? false` 的四个开关上。）

## 事实来源

| 事实 | 来源 |
|---|---|
| 模型缓存 | `<codexHome>/models_cache.json`（codex CLI 每次运行时刷新） |
| 名称、上下文窗口、模态、reasoning 档位 | 上面的 codex 条目 |
| compat、inputLimits、maxTokens 模板 | 已安装 pi-ai catalog 的同族兄弟（默认最长公共前缀 + codex priority 择优） |
| Bearer token | `<codexHome>/auth.json` 的 `tokens.access_token`（回退 `OPENAI_API_KEY`） |

两个文件都**只读不写**，插件也不主动调用 codex：它的新鲜度等于你上次运行 codex 的时刻。token 每次请求重新读取，所以 codex 的刷新会自动生效；过期时给出指明文件与刷新方式的错误，而不是一个 401。

## 配置（`cordis.patch.yml` 里该行的 `config`）

| 字段 | 默认 | 说明 |
|---|---|---|
| `route` | `codex-live` | route key；不能与其它 adapter 冲突（`openai-codex` 属于 `llm-pi-ai`） |
| `displayName` | `OpenAI Codex (live)` | 选择器与 Models 页显示名 |
| `codexHome` | `$CODEX_HOME` → `~/.codex` | codex 状态目录 |
| `baseUrl` | `https://chatgpt.com/backend-api` | codex 后端 |
| `includeHidden` | `false` | 是否也提供 codex 自己隐藏的模型（`gpt-reserve`、`gpt-5.5`、`codex-auto-review`） |
| `include` / `exclude` | `[]` | 按 id 强制纳入 / 排除 |
| `template` | `''` | 指定合成模板；空则自动择优 |
| `maxTokens` | `128000` | 合成模型的输出能力（codex 缓存不提供该字段） |
| `offEffort` | `''` | "未指定 effort" 时的 wire 拼写；空 = 不发 reasoning 块（= 模型默认）。只有确认该模型接受某个值（如 `none`）时才填 |
| `useEffectiveContextPercent` | `true` | 用条目的 `effective_context_window_percent` 折算上下文窗口（codex CLI 自己的算法） |
| `contextWindow` | `{}` | 按 id 覆盖上下文窗口 |
| `tokenRef` | `''` | codex home 里没有 token 时回退的 credentials 引用 |
| `watch` | `true` | codex 重写状态后自动重建（1.5s 合并窗口，内容未变不重注册） |

## 已知取舍

- **capability 保真靠模板。** catalog 未收录的模型从同族兄弟继承 compat；若未来某个新模型真的需要不同开关，把 `template` 指到该家族的其它 id，或升级 `@earendil-works/pi-ai`（升级后这些 id 进入 catalog，插件会自动改为原样透传）。
- **合成模型**优先采用 Codex 模型缓存中的上下文窗口，已收录的模型沿用 pi-ai 的数值。
- **`ultra` 档不可达。** pi-ai 的 thinking level 只有 off/minimal/low/medium/high/xhigh/max，codex 的 `ultra` 没有对应档位，按上游做法 `max` → `max`。
- **合成模型不显示 "off" 档。** pi-ai 的 codex 请求构造器在未指定 effort 时发送 `thinkingLevelMap.off ?? "none"`，而只接受 `low`..`max` 的模型（如 `gpt-6.1-sol`）会拒绝 `"none"`；因此 `off` 必须显式写成 `null`（不发 reasoning 块），代价是 DSH 的档位选择器把 null 视为不支持、隐藏该档。上游 catalog 对同一模型也是这么写的。
- **错误码与宿主一致。** 插件不再自带 `@deepseek-ai/dsh-llm` 副本，`LlmError` 就是宿主使用的同一个类实例，`HarnessError` 判定正常；此前的 UNKNOWN 降级不再出现。
