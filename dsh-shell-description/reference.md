# shell-description 维护参考

<!-- sync:reference -->

按 [README 兼容性](README.md#兼容性) 的实现与单测基准核对：DSH tag `dsh-v0.2.1-rc.3`，commit `1f81c047fc48fa190a683e469daa699857e9afe8`。

<!-- /sync:reference -->

## 参数与执行

- `packages/shell/tool-bash/src/index.ts` 的 `bashDescription` 和 `packages/shell/tool-pwsh/src/index.ts` 的 `pwshDescription` 都包含要求先写 `description` 的提示。[index.js](index.js) 的 `adapt` 按原文移除提示；上游改文案时要同时核对两处及各自 `apply` 注册的参数。
- `packages/core/tools/src/schema.ts` 的 `defineTool` 负责参数校验。对模型隐藏字段不等于取消执行时的校验，因此 `adapt` 替换对外参数对象，保留原对象，并在调用原 `execute` 前用 `withDescription` 补值。

## 定义的生命周期

`packages/core/tools/src/index.ts` 的 `ToolRuntime.get` 按作用域查找定义。适配依赖返回的是可原地修改的定义，而不是副本。`reconcile` 通过 `packages/core/agent/src/index.ts` 的 `AgentRegistry.list` 枚举 agent，连同默认作用域一起检查。升级时核对 `tools/change`、`agent/created`、`agent/disposed` 及 `packages/preset/agent-preset-registry/src/index.ts` 的 `agent-preset/selected` 是否仍覆盖定义切换。
