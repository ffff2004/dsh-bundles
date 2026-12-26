# Codex Apps 维护参考

<!-- sync:reference -->

按 [README 兼容性](README.md#兼容性) 的实现与单测基准核对：DSH tag `dsh-v0.4.0-alpha.1`，commit `e018ed8b99eca2bef24dcd5299146e4e9ab002c4`。

<!-- /sync:reference -->

- `packages/core/tools/src/contracts.ts` 的 `ToolDefinition` 使用原始 JSON Schema。通过 codex_apps_list 按需返回完整上游 Schema，调用工具本身只接受连接器、工具名和 JSON 参数。避免让 DSH 的 Schema 子集校验上游的任意引用。
- `packages/core/session/src/session.ts` 的 `readEvents` 读取继承及恢复后的会话。检查 `packages/core/agent-loop/src/inbox.ts` 写入的 agent/inbox/spliced，包括重试和后续指令。Agent 没有独立的 HTTP 调用者身份，接入新输入源前必须核对其 principal 标记。
- `packages/attachment/attachment/src/index.ts` 的 `saveFile` 与 `saveImage` 持久化媒体。语音通过可选 codexLive.queueAudio 转交，原始二进制和签名下载地址不写入工具输出。PTC 下模型应打印音频标记，并根据附件路径读取画面。
- [Codex 0.180.0 MCP 协议](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/app-server-protocol/src/protocol/v2/mcp.rs) 提供 mcpServerStatus/list 和 mcpServer/tool/call。使用独立临时线程，不提交模型请求。直接调用没有模型路径的审批与本地路径改写，故须在本包校验允许列表、文件字段、会话及审批。仅已知的内置操作可免额外审批。
- [文件上传实现](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/codex-api/src/files.rs) 使用三阶段上传。仅向 ChatGPT 文件接口附加登录凭据，存储服务使用独立签名 URL。上传和下载依赖内部接口，需在升级时复测。
- 开发验证用 1 秒非音乐音效及自行生成的纯色 MP4。核对返回的 WAV 和 DAT 字节数、get_metadata 的 source_ref 及 video_view 帧类型。不要提交真实任务 ID、媒体或带签名的链接。
