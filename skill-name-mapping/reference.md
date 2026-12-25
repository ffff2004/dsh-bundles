# skill-name-mapping 维护参考

<!-- sync:reference -->

按 [README 兼容性](README.md#兼容性) 的实现与单测基准核对：DSH tag `dsh-v0.4.0-alpha.1`，commit `e018ed8b99eca2bef24dcd5299146e4e9ab002c4`。

<!-- /sync:reference -->

## 与原生发现的分工

`packages/skill/skill-filesystem/src/index.ts` 的 `FileSystemSkillProvider` 是对照实现，不是本插件替换的对象。升级时对照其发现范围和 `SkillWatchManager` 的监听规则，检查 [discovery.js](discovery.js) 的 `resolveRoots` 和 `createAutoProvider`。[index.js](index.js) 的 `parseMappedSkill` 只补充需要 ASCII 大小写转换的技能，原本合法的小写名称留给原生 provider。

## 注册、发现与缓存

以下符号均在 `packages/skill/skill/src/index.ts`：

- `SkillRegistry.registerProvider` 在 `apply` 中同步注册；异步发现放在 `SkillProvider.list`。扫描不完整时用 `SkillProviderObservation.complete: false` 区别于完整的空结果。
- `SkillProvider.get` 接收先前列出的获选 `SkillCandidate`。重新读取时若元数据发生变化，通知宿主刷新目录，而不是沿用旧候选信息。
- `SkillProviderControl.invalidate` 使已完成的目录缓存失效；`control.signal` 对应整次注册的生命周期，与单次查询的 `SkillLookupOptions.signal` 不同。[discovery.js](discovery.js) 合并两者处理取消。
