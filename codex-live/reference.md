# codex-live 维护参考

<!-- sync:reference -->

按 [README 兼容性](README.md#兼容性) 的实现与单测基准核对：DSH tag `dsh-v0.4.0-rc.1`，commit `a27af8b2726eccfcbdbffc1c79b5100248bb81bc`。

<!-- /sync:reference -->

## 模型路由（[index.js](index.js)）

- `packages/llm/llm-pi-ai/src/adapter.ts` → `PiAiAdapter`：通过 `profiles` 读取动态模型表，调用 `resolveApiKey` 获取当前凭据。升级时核对 `streamSimple` 的调用链：删除 `prompt_cache_key` 依赖包装后的 pi-ai `onPayload`，不是 DSH 配置项。
- `packages/llm/llm/src/index.ts` → `LlmRuntime.registerAdapter`：首次注册后保留返回的 `AdapterRegistrationHandle`；模型签名变化时调用 `replace([route])`，触发 `llm/adapters-updated`。错误使用同一宿主模块的 `LlmError`，避免重复安装破坏 `HarnessError` 实例判定。
- `packages/util/launch-environment/src/index.ts` → `launchEnvironmentOf` 提供启动环境快照；`packages/llm/llm/src/content.ts` → `resolveImageAttachmentAccess` 结合 `attachments` 和 `fs.processPathFromHostPath` 解析图片访问方式。

## 额度页（[routes.js](routes.js)、[client.js](client.js)）

- `packages/client/connection/src/rpc.ts` → `ConnectionFetchRoute`：仅在 `connection` 可用时经 `connection.fetch.register` 注册查询与消费路由。远程访问依赖 `packages/client/connection/src/rpc-host.ts` 的 `HostConnectionService` 拒绝非 owner 请求（403），并非由页面控制权限。
- `packages/client/ui-settings-general/src/client/index.ts` 声明 `settings.section` 列表插槽；浏览器端在此注册 `codex-quota`，不参与模型路由注册。

## Codex 模式

- `packages/preset/agent-preset-registry/src/display.ts` 的 `presetDisplayText` 只为内置预设选择词条，外部预设使用双语名。配置行由 `packages/preset/agent-preset/src/index.ts` 的 `AgentPreset` 注册。
- `packages/core/agent-loop/src/agent.ts` 的 `preStep` 带入捕获的模型和工具集。在 `system-prompt/assemble` 的下游返回后填充变量，借用 `packages/core/tool-registry-ptc/src/index.ts` 的 `tools:ptc-only` 和 `tools:sdk`。完整章节只插值一次，项目文件单独进入运行时上下文。升级时核对 `packages/core/system-prompt/src/index.ts` 的 `assemble` 和 `refreshContext`。
- [Codex 模型消息](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/protocol/src/openai_models.rs) 的 `instructions_template` 按字面读取。只把静态指令带入模型，权限、持久模式、多 Agent 等条件消息交给 DSH。新标题会保留并告警，需检查新版本是否引用了不可用的工具。
- `packages/core/agent-loop/src/assistant-stream.ts` 和 `packages/llm/llm-pi-ai/src/adapter.ts` 将会话 ID 传至 pi-ai。按 ID 和模型隔离请求参数，保留已有的 `onPayload` 链。音频只注入仍有本次随机标记的工具输出。注意 PTC 必须打印标记。
- `packages/api/session-controller/src/index.ts` 在非所有者的输入来源中写入 principal。检查 `packages/core/agent-loop/src/inbox.ts` 的 `agent/inbox/spliced` 记录，包括重试、引导和父 Agent。新接入的身份源必须保留这一归属。
- Linux 验证使用隔离的 DSH SDK profile、模拟 Responses 服务和测试凭据。确认项目指令、PTC SDK、工具结果回传、请求地址和参数。实际 Codex CLI 基线使用带 AGENTS.md 的目录，执行 `sleep 2 && cat value.txt`，文件内容为 17，要求加 5 并带指定前缀。真实 DSH 模型对照、长会话压缩和额度对比尚待验证。

## Codex Apps

- `packages/core/tools/src/contracts.ts` 的 `ToolDefinition` 使用原始 JSON Schema。通过 codex_apps_list 按需返回完整上游 Schema，调用工具本身只接受连接器、工具名和 JSON 参数。避免让 DSH 的 Schema 子集校验上游的任意引用。
- `packages/core/session/src/session.ts` 的 `readEvents` 读取继承及恢复后的会话。检查 `packages/core/agent-loop/src/inbox.ts` 写入的 agent/inbox/spliced，包括重试和后续指令。Agent 没有独立的 HTTP 调用者身份，接入新输入源前必须核对其 principal 标记。
- `packages/attachment/attachment/src/index.ts` 的 `saveFile` 与 `saveImage` 持久化媒体。语音通过可选 codexLive.queueAudio 转交，原始二进制和签名下载地址不写入工具输出。PTC 下模型应打印音频标记，并根据附件路径读取画面。
- [Codex 0.180.0 MCP 协议](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/app-server-protocol/src/protocol/v2/mcp.rs) 提供 mcpServerStatus/list 和 mcpServer/tool/call。使用独立临时线程，不提交模型请求。直接调用没有模型路径的审批与本地路径改写，故须在本包校验允许列表、文件字段、会话及审批。仅已知的内置操作可免额外审批。
- [文件上传实现](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/codex-api/src/files.rs) 使用三阶段上传。仅向 ChatGPT 文件接口附加登录凭据，存储服务使用独立签名 URL。上传和下载依赖内部接口，需在升级时复测。
- 开发验证用 1 秒非音乐音效及自行生成的纯色 MP4。核对返回的 WAV 和 DAT 字节数、get_metadata 的 source_ref 及 video_view 帧类型。不要提交真实任务 ID、媒体或带签名的链接。
