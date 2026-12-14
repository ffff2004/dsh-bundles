---
"@ffff2004-dsh-packages/lean-preset": major
---

`lean` 和 `lean-cordis` 仅使用 persona 前缀作为系统提示，不再拼接工具指导等章节。如需恢复标准拼装，请在对应预设中将 `persona.config.complete` 改为 `false`。`lean-ptc` 保留标准拼装。
