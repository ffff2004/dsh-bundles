# shell-description 维护参考

<!-- sync:reference -->

按 [README 兼容性](README.md#兼容性) 的实现与单测基准核对：DSH tag `dsh-v0.4.0-rc.1`，commit `a27af8b2726eccfcbdbffc1c79b5100248bb81bc`。

<!-- /sync:reference -->

## 参数与执行

- `packages/shell/tool-bash/src/index.ts` 的 `bashDescription` 和 `packages/shell/tool-pwsh/src/index.ts` 的 `pwshDescription` 都包含要求先写 `description` 的提示。[index.js](index.js) 的 `adapt` 按原文移除提示；上游改文案时要同时核对两处及各自 `apply` 注册的参数。
- 新版一次性 Shell 仅在模型声明中要求描述，执行时可省略。只替换参数声明和提示，保留原始执行与展示回调。

## 定义的生命周期

`packages/core/tools/src/index.ts` 的 `ToolRuntime.getRegistration` 按作用域查找定义。适配依赖返回的是可原地修改的定义，而不是副本。`reconcile` 通过 `packages/core/agent/src/index.ts` 的 `AgentRegistry.list` 枚举 agent，连同默认作用域一起检查。升级时核对 `tools/change`、`agent/created`、`agent/disposed` 及 `packages/preset/agent-preset-registry/src/index.ts` 的 `agent-preset/selected` 是否仍覆盖定义切换。

## PTC 入口

`packages/core/tool-registry-ptc/src/index.ts` 的 `PtcToolRegistry.get` 返回根入口而非 SDK binding，因此用 `ctx.tools.get`，未选择根时跳过。`packages/core/tool-registry-ptc/src/ptc.ts` 的 `createRunCodeTransport` 动态生成说明和参数；保留 getter，每次读取时投影。`packages/core/tools/src/schema.ts` 的 `defineTool` 在执行和展示前分别校验原始 schema，因此两个回调都需要回填。

升级时核对 `packages/core/tool-registry-ptc/src/ts-types.ts` 的 SDK 参数指令和示例。`packages/core/system-prompt/src/index.ts` 在 waterfall 中共享本轮组装对象；在调用 `next()` 前修改 `tools:sdk`，使返回阶段复制 SDK 的监听器无论注册先后都能读到更新后的文本。
