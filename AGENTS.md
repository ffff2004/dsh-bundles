place local DSH (DeepSeek Harness) bundles here.

如有需要，可以参考本地 DSH 源码 checkout。

use conventional commit `<type>[(<bundle-name>)]: ...`.

## 包名 scope

bundle 的 `package.json` `name` 使用 `@ffff2004-dsh-packages/<名称>`；源码目录不必同名。`pnpm lint` 会拒绝 scope 不符的名称，发布脚本在创建 tag 前也会校验。

## 本地开发

仓库使用一个 pnpm workspace 共享安装和锁文件；每个 bundle 仍是可独立安装的包，`package.json` 中的声明才是发布后真正生效的内容。

```bash
pnpm install --frozen-lockfile
pnpm check  # 与 CI test job 一致：只读 lint、根检查器与发布测试、全部 bundle 测试
```

局部验证用 `pnpm lint`、`pnpm test:lint`、`pnpm test:release` 或 `pnpm -r test`（不含根测试）。只跑一个 bundle：`pnpm --filter @ffff2004-dsh-packages/shell-description test`。

常规测试负责主要行为回归，包根 `verify.mjs` 只做真实宿主冒烟验证。划分测试范围、编写实测场景或验证跨版本兼容性时，先读[真实宿主验证](<docs/bundle-verification.md>)。`pnpm verify:dsh` 独立于 `pnpm check`。

修改现有 bundle 时，在新 git worktree 中进行，以免破坏正在运行的实例。仓库内的 worktree 放在 `.agents/worktrees/`，检查时在目标 worktree 根目录运行命令。

## Review

以对应变更的 `pnpm lint` 通过结果为准，无需手工重复核对已覆盖的文件、声明、浏览器注册和文档同步契约。聚焦用户行为、运行时装配、兼容性证据、文案准确性和测试缺口。若改动涉及检查器、策略、扫描范围或疑似绕过，审查覆盖边界和正反例；未运行或失败的检查不能视为通过。

## 文档

当文档（包括本文件、根/子 `README.md` 等）过时时，及时更新。

[README](<README.md>) 是面向用户的入口，其中包含 bundle 列表。

维护者参考文档放在 `docs/`；根目录保留本文件作为入口。

升级仓库 DSH 开发基线时，先读[开发基线](<docs/bundle-maintenance.md#开发基线>)。新增 bundle、更新简介、兼容性或上游依据时，先读[维护记录与文档同步](<docs/bundle-maintenance.md>)。维护中的包提供 `maintenance.yaml`、用户 `README.md`、维护者 `reference.md` 和 `locale/zh.json`。`dsh.reference.tag` 就是实现与单测基准；中文简介以 locale 的 `meta.description` 为准。改源数据后运行 `pnpm sync:docs`，不要手改生成区块。

修改 bundle 用户可见行为或编写 changeset/changelog 时，先读[Changesets 约定](<.changeset/README.md>)。

维护版本发布、CI/Pages 或本地生成市场索引时，先读[发布说明](<docs/plugin-market-publishing.md>)。

新增或修改 browser half（`client.js`、`dsh.client` 声明）时，先读[client bundle 约束](<docs/client-bundle-constraints.md>)。

新增 bundle 及测试，或修改依赖、兼容声明（如 `engines.dsh`）、源码加载方式时，先读[依赖检查策略与边界](<docs/dependency-policy.md>)。

弃用或恢复维护 bundle 时，先读[已弃用的 Bundle](<docs/deprecated-bundles.md>)。新的 bundle 不要参考已弃用 bundle 的源码，因为可能过时。
