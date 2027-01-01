# codex-live 维护参考

<!-- sync:reference -->

按 [README 兼容性](README.md#兼容性) 的实现与单测基准核对：DSH tag `dsh-v0.4.0-rc.1`，commit `a27af8b2726eccfcbdbffc1c79b5100248bb81bc`。

<!-- /sync:reference -->

## 云端搜索

通过 `plugins.bundle.config` 接入插件设置页。`packages/client/ui-settings/src/client/config-form.ts` 提供 `configForms`，按 Host 行 id 保存并校验修订号；`packages/settings/settings/src/schema.ts` 只投影 `.volatile()` 字段。请求发出前读取当前模式，模型能力单独更新，不依赖选择器签名。

[search-observer.js](search-observer.js) 在 pi-ai `onProviderStreamEvent` 上按请求内的 `item.id` / `item_id` 关联调用。实测 `response.web_search_call.completed` 先于含查询的 `response.output_item.done`，所以等待后者再结算。启用搜索时向 `include` 追加 `web_search_call.results`，保留 `item.results` 原始数组，仅在客户端展示时清理片段中的内部引用和字数限制标记。旧记录回退到 `sources`，不要从回答引用反推搜索来源。

展示用 `plugin:codex-live/search` 会话记录，每条都是可独立回放的快照，不产生模型 `tool-call`。升级宿主时核对 `packages/client/ui-chat/src/client/conversation-nodes/tool.ts` 的 `tool-call` 节点、`ui-tool` 对只读参数的访问及原生折叠行为。

## 模型路由（[index.js](index.js)）

- `packages/llm/llm-pi-ai/src/adapter.ts` → `PiAiAdapter`：通过 `profiles` 读取动态模型表，调用 `resolveApiKey` 获取当前凭据。升级时核对 `streamSimple` 的调用链：删除 `prompt_cache_key` 依赖包装后的 pi-ai `onPayload`，不是 DSH 配置项。
- `packages/llm/llm/src/index.ts` → `LlmRuntime.registerAdapter`：首次注册后保留返回的 `AdapterRegistrationHandle`；模型签名变化时调用 `replace([route])`，触发 `llm/adapters-updated`。错误使用同一宿主模块的 `LlmError`，避免重复安装破坏 `HarnessError` 实例判定。
- `packages/util/launch-environment/src/index.ts` → `launchEnvironmentOf` 提供启动环境快照；`packages/llm/llm/src/content.ts` → `resolveImageAttachmentAccess` 结合 `attachments` 和 `fs.processPathFromHostPath` 解析图片访问方式。

## 额度保护（[guard.js](guard.js)、[turns.js](turns.js)）

- `packages/core/agent-loop/src/agent.ts` 标记请求；`packages/llm/llm/src/call-config.ts` 用模块内的 WeakSet 检查对象身份，必须与宿主共享实例。在 `llm/stream` 的 `next()` 之前等待，避免启动适配器的空闲超时。
- 额度页与请求共用 [quota.js](quota.js) 的用量缓存，模型请求不查重置券。宿主维护等待队列与重置计时器，浏览器只轮询本地会话阻塞状态。
- `session/event` 界定活跃轮次，`subagent/start` 与会话头记录创建关系。放行凭据只对当前阻塞状态有效；权限保存在宿主内存，不写入会话历史。

## 输入栏与额度页（[routes.js](routes.js)、[client.js](client.js)）

- `packages/client/connection/src/rpc.ts` → `ConnectionFetchRoute`：仅在 `connection` 可用时经 `connection.fetch.register` 注册查询、消费与放行路由。远程访问依赖 `packages/client/connection/src/rpc-host.ts` 的 `HostConnectionService` 拒绝非 owner 请求（403），并非由页面控制权限。
- `packages/client/ui-settings-general/src/client/index.ts` 声明 `settings.section` 列表插槽；浏览器端在此注册 `codex-quota`，并通过 `settingsNavigation.open` 跳转。
- `packages/client/ui-conversation/src/client/contract/slots.ts` → `conversation.input.right`：按会话订阅 `modelDirectories` 的当前提供商，与 `?routeOnly=1` 返回的路由匹配才读取额度。参照 `packages/client/ui-chat/src/client/apply.ts`，只处理会话事件流新追加的正常 `turn/end`，不回放历史。
