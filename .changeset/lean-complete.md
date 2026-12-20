---
"@ffff2004-dsh-packages/lean-preset": major
---

三个 Lean 预设仅使用 persona 前缀作为系统提示。`lean-ptc` 另在前缀中保留官方 PTC 指导和动态 SDK 声明。如需恢复标准拼装，将 `persona.config.complete` 改为 `false`；`lean-ptc` 还需移除 `{{lean_ptc}}` 和 `ptc-prompt` 插件，避免重复注入。
