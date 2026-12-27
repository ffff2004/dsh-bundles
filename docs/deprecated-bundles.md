# 已弃用的 Bundle

本页列出已停止维护的 bundle，以及弃用与恢复维护的操作流程。弃用是软弃用：源码、历史版本和 release tags 保留，现有安装继续可用；不再计划兼容性修复或功能更新。

## 清单

<!-- sync:deprecated -->

- [background-wait-guidance](<../background-wait-guidance/README.md>)
- [preview-download](<../preview-download/README.md>)
- [preview-path](<../preview-path/README.md>)
- [shell-timeout-guidance](<../shell-timeout-guidance/README.md>)
- [zotero-select](<../zotero-select/README.md>)

<!-- /sync:deprecated -->

这些 bundle 仍会出现在插件市场，历史版本仍可安装。市场条目和已安装列表中的标题以 `【已弃用】` / `[Deprecated]` 开头；标题前缀只随新版本发布进入市场和已安装副本，旧版本仍显示旧标题，也不会收到运行时警告。

## 弃用流程

1. 将 [维护记录](<bundle-maintenance.md>) 切换为 `deprecated`，保留 `dsh.reference` 和 `dsh.verified`，填写 `deprecation.replacement`。给 `locale` 中的 bundle 标题及所有子条目标题加 `【已弃用】` / `[Deprecated]` 前缀；若 manifest 有 `meta.title`，也加前缀。`meta.description` 不变。子条目不会继承 bundle 级标题。
2. 在 bundle README 的 H1 下加弃用说明：停止维护、最后验证的 DSH 版本（`dsh.verified` 末项；空列表写“未实测 DSH”或“Not verified on DSH”）、替代 bundle（没有则明确写“无”）、历史版本与 tags 保留，并链接本页。
3. 运行 `pnpm sync:docs`，由状态更新根 [README](<../README.md>) 和本页清单。`pnpm lint` 校验清单、标题与 README 声明；不强制弃用包补写 `reference.md`。
4. 提交 patch changeset：插件市场元数据更新需要发布新版本。合并后由 Release PR 发布最后一个版本。
5. 此后不再为该 bundle 提交 changeset 或发版；不删除源码目录，不移动或复用历史 tags。
6. 弃用 bundle 按冻结的实现基准继续参与 `pnpm lint`、`pnpm check:dsh` 与 `pnpm -r test`；若因工具链升级失败，再单独决定是否移除。
7. 只有安全或数据损坏问题时才考虑运行时停用、市场过滤等硬弃用；先单独评审。
8. 恢复维护时反向执行：改回 `active` 并重新核对基准与实测记录，补齐维护文档，移除标题前缀与 README 弃用说明，运行 `pnpm sync:docs` 并发布新版本。

是否停止维护、替代方案是否适当、是否应发布最后一个版本或恢复发布，由维护者评审；只读 lint 不比较 Git 历史或推断本次状态变化。
