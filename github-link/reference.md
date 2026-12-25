# github-link 维护参考

<!-- sync:reference -->

按 [README 兼容性](README.md#兼容性) 的实现与单测基准核对：DSH tag `dsh-v0.4.0-alpha.1`，commit `e018ed8b99eca2bef24dcd5299146e4e9ab002c4`。

<!-- /sync:reference -->

## 从会话定位工作区

`packages/client/ui-conversation/src/client/contract/slots.ts` 声明 `conversation.session.header.utilities`，`packages/client/ui-conversation/src/client/skeleton/ConversationSession.tsx` 渲染该插槽。[client.js](client.js) 的 `GithubLink` 用 `sessionId` 匹配 `useWorkspaces` 中的 `sessionIds`，只向 Host 传 `workspaceId`，不传本地路径。

## Host 授权边界

- `packages/client/connection/src/rpc-host.ts`：`registerFetchRoute` 注册精确路由，分发时拒绝非 owner。只有在此前提下，[index.js](index.js) 的 `respond` 才能用 `browserPeer.principal` 代表调用者。若上游放宽准入，须先改为取实际请求身份。
- `packages/api/remote-access/src/index.ts`：`RemoteAccessService.decide` 对指定工作区检查 `github-link/links`，仅 `allow` 继续。
- `packages/workspace/workspace/src/index.ts`：`WorkspaceRegistry.get` 解析工作区。按 `packages/workspace/workspace/src/types.ts` 的契约，用 `workspaceRegistry.environments.get(workspace.defaultEnvironmentId)` 按顺序读取 `resources` 中的目录。客户端以 `packages/api/workspace-controller/src/types.ts` 的 `WorkspaceView.updatedAt` 感知默认环境变化，重新请求链接。
