# @ffff2004-dsh-packages/codex-live

复用本地 Codex 的登录状态（`auth.json`）和模型缓存（`models_cache.json`），为 DSH 提供 Codex GPT 模型。

![模型选择器里的 OpenAI Codex (live) 分组](docs/model-picker.png)

## 兼容性

<!-- sync:compatibility -->

实现和单元测试面向 DSH `0.4.0-rc.1`。已在 `0.4.0-rc.1` 上实测可用。

<!-- /sync:compatibility -->

## 行为

- 挂载时读一次缓存并注册 route；`llm/adapters-updated` 会让已打开的模型选择器刷新，无需重启。
- codex 刷新缓存或 token 后，插件重建 catalog；**只有** id/名称/窗口/模态/reasoning 这一组签名变化时才重新注册，避免无谓 reload。
- 日志（`codex-live:` 前缀）会逐条说明哪些模型是合成的、用了哪个模板、窗口与档位是什么，以及 token 是否临近过期。
- 两条请求路径（`stream` / `streamSimple`）都通过 `onPayload` 在原回调执行后删除最终请求体的 `prompt_cache_key`；保留 `sessionId` 的传输层用途和原有 retention 设置，不关闭自动缓存。此策略面向仅使用 GPT-5.6+、无需按用户或会话隔离缓存核算的场景，对所有模型统一生效。[OpenAI API 文档](https://developers.openai.com/api/docs/guides/prompt-caching.md#prompt-cache-keys)说明这些模型无需 key 来优化路由；ChatGPT 后端的实际行为仍需以观测为准。

## 缓存复用动机与限制

pi-ai 原本将请求的 `sessionId` 用作 `prompt_cache_key`，相当于按会话分组。根据上述 OpenAI API 文档，GPT-5.6+ 自动处理缓存路由，key 主要用于分开缓存核算；本部署没有这种隔离需求，因此省略 key，避免不必要的会话级分组，可能有利于跨 session 复用相同前缀。

## Codex 云端搜索

每次云端搜索、打开网页或页内查找各显示一张 Codex 工具卡片。同次搜索的多个关键词保留在一张卡片中，折叠由 DSH 的「工作详情」设置控制。启用后会请求并随会话完整保存服务端返回的结果，包括网址、标题和正文片段，可能增加会话占用的存储空间。展开卡片可按原顺序查看结果。卡片只展示云端操作，不会再执行本地工具，也不代表一定实时联网。

在「插件 → 已安装 → OpenAI Codex (live) → 设置」选择**关闭**（默认）、**缓存搜索**（仅搜索 OpenAI 的缓存）或**实时搜索**（允许联网）。保存后对已有会话的下一次请求生效，不读取 Codex CLI 的 `config.toml`。

只有 `models_cache.json` 中声明了 `web_search_tool_type` 的模型才会获得托管搜索工具。模型自行决定是否搜索。此选项不限制 DSH 的 `web_search`、`web_fetch` 或其他组件已提供的托管搜索工具。

## 输入栏与设置页：Codex 额度

选中本插件的模型时，模型选择器左侧显示各窗口的**剩余额度**（例如 `5h 80%, 7d 65%`）。输入栏和设置页按显示的剩余百分比提醒：16%–30% 显示橙色，≤15% 显示红色。悬停查看距离重置的时间，点击数字打开「设置 → Codex 额度」，点击刷新图标立即获取最新数据。`…` 表示加载中，`--` 表示暂无数据或读取失败。

输入栏和设置页共享数据。切入本提供商或正常回复结束时会读取额度，复用当前账号 60 秒内的缓存，不定时轮询上游额度。额度对应 Codex CLI 登录账号，不随同一提供商内的模型切换，也不取自 `tokenRef`。


Browser half 注册 `settings.section`（`id: codex-quota`、`order: -5`，紧邻「账号与余额」），展示 `auth.json` 指向的**当前账号**：plan、email、额度窗口（按 `limit_window_seconds` 折算成小时/天）、重置券，以及手动「刷新」。

![设置 → Codex 额度：plan 与 email、两条额度窗口（进度条按已用填充、文字按剩余）、折叠的重置券](docs/quota-page.png)

![使用重置券的二次确认对话框：当前各窗口的剩余百分比、券到期时间、不可撤销](docs/reset-credit-confirm.png)

远程：这些路由只对 owner principal 开放，非 owner 一律 403；页面会显示 email 与（仅在错误态的）本机凭据路径，这是「用户可信」前提下的有意选择。

### 额度保护

在「插件 → OpenAI Codex (live)」设置额度阈值（默认 **10%**，整数 0–100，`0` 关闭）。任一用量窗口剩余**低于**阈值时，下一次本提供商的会话模型请求会等待；恰好 10% 不触发默认保护。已发出的请求、生成标题等辅助请求不受影响。等待时可以停止本轮，修改阈值也会立即生效。

点击输入栏刷新图标左侧的警告色 **▷**，可放行当前会话本轮及其所有子会话，包括之后创建的子会话。该轮结束即失效，不影响父会话或兄弟会话。父会话空闲时点击，则分别放行正在等待的子会话各自的本轮。即使父会话使用其他模型，也能在这里放行。放行不兑换重置券、不绕过上游限额，切换账号或重启宿主后失效。

额度检查共享 60 秒缓存，可能稍晚发现额度下降。等待时，到不足窗口中最晚的重置时间再刷新确认；也可以随时手动刷新。若没有可用的重置时间、到点后数据仍过期或查询失败，每 60 秒重试。首次查询失败且没有已知不足记录时不阻塞。

## 为什么不是改 `llm-pi-ai` 配置

`llm-pi-ai` 的 profile 可以新增 catalog 尚未收录的模型，但该协议的能力开关（`supportsToolSearch`、`supportsAdditionalTools`、`supportsOpenAIGrammarTools`、`supportsMidConvoSystemMessages`）在配置层是 **withhold** 的——写了会被 `assertOfferedCompatFields` 直接拒绝，因为它们只由已安装的 catalog 提供。本插件把 `Model` 对象本身交给 pi-ai，因此：

- catalog 已收录的 id → 原样透传（只改 `provider`），compat / cost / 容量 / inputLimits 全部继承；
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
| `quotaThreshold` | `10` | 额度保护阈值（百分比整数，`0` 禁用） |
| `webSearch` | `disabled` | 云端搜索：`disabled`、`cached` 或 `live` |
| `route` | `codex-live` | route key；不能与其它 adapter 冲突（`openai-codex` 属于 `llm-pi-ai`） |
| `displayName` | `OpenAI Codex (live)` | 选择器与 Models 页显示名 |
| `codexHome` | `$CODEX_HOME` → `~/.codex` | codex 状态目录 |
| `baseUrl` | `https://chatgpt.com/backend-api` | 额度和模型请求共用的后端；仅填写可信地址，它将收到凭据和对话内容 |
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
- **上下文窗口优先采用 Codex 模型缓存中的数值。**
- **`ultra` 档不可达。** pi-ai 的 thinking level 只有 off/minimal/low/medium/high/xhigh/max，codex 的 `ultra` 没有对应档位，按上游做法 `max` → `max`。
- **合成模型不显示 "off" 档。** pi-ai 的 codex 请求构造器在未指定 effort 时发送 `thinkingLevelMap.off ?? "none"`，而只接受 `low`..`max` 的模型（如 `gpt-6.1-sol`）会拒绝 `"none"`；因此 `off` 必须显式写成 `null`（不发 reasoning 块），代价是 DSH 的档位选择器把 null 视为不支持、隐藏该档。上游 catalog 对同一模型也是这么写的。
- **错误码与宿主一致。** 插件不再自带 `@deepseek-ai/dsh-llm` 副本，`LlmError` 就是宿主使用的同一个类实例，`HarnessError` 判定正常；此前的 UNKNOWN 降级不再出现。
