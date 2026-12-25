# Lean 预设维护参考

<!-- sync:reference -->

按 [README 兼容性](README.md#兼容性) 的实现与单测基准核对：DSH tag `dsh-v0.4.0-alpha.1`，commit `e018ed8b99eca2bef24dcd5299146e4e9ab002c4`。

<!-- /sync:reference -->

## 预设装配

- `packages/bundle/web-app/presets/`：对照内置 `standard.patch.yml` 与 `minimal.patch.yml` 的 `config.plugins` 取舍基础能力；`lean-ptc` 参考 `ptc.patch.yml` 的 `tool-registry-ptc`，`lean-cordis` 参考 `cordis.patch.yml` 的 `customSkillDirs`。
- `packages/preset/agent-preset/src/index.ts`：`AgentPreset` 通过 `agentPresets.register` 注册单份配置。[cordis.patch.yml](cordis.patch.yml) 的三个预设各自声明 `plugins`，调整基础能力时须同步三份清单。
- `packages/skill/skill-filesystem/src/index.ts`：`FileSystemSkillProvider` 负责技能发现。`lean-cordis` 用 `customSkillDirs` 追加官方技能，依赖 `@deepseek-ai/dsh-agent-preset/package.json` 可解析且包内保留 `skills/`。
- `packages/context/agent-instructions/src/index.ts` 和 `packages/skill/tool-skill/src/index.ts`：各自的 `apply` 监听 `agent/pre-step`，分别注入工作区指令和技能目录，不受完整系统提示覆盖。

## PTC 提示的组装顺序

1. `packages/preset/persona/src/index.ts` 的 `apply` 将 `prefix` 注册为 `complete: true` 的章节。`lean-ptc` 在其中预留 `{{lean_ptc}}`。
2. `packages/core/tool-registry-ptc/src/index.ts` 的 `inject` 要求宿主提供 `tools`、`systemPrompt` 和 `ptcRuntime`。`mountRoot` 提供 `tools:ptc-only` 和按当前 toolStep 的工具声明生成的 `tools:sdk`。
3. `packages/core/system-prompt/src/index.ts` 的 `SystemPrompt.assemble` 在 `system-prompt/assemble` 结束后只保留完整章节，`renderPrompt` 随后才插值。因此 [ptc-prompt.js](ptc-prompt.js) 在 `await next()` 后读取这两个章节，写入 `variables.lean_ptc`，而非追加章节。升级时须核对事件顺序和章节名；任一章节缺失或为空都会导致组装失败。
