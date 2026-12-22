place local DSH (DeepSeek Harness) bundles here.

如有需要，可以参考本地 DSH 源码 checkout。

use conventional commit `<type>[(<bundle-name>)]: ...`.

## 包名 scope

bundle 的 `package.json` `name` 使用 `@ffff2004-dsh-packages/<名称>`；源码目录不必同名。`pnpm lint` 会拒绝 scope 不符的名称，发布脚本在创建 tag 前也会校验。

## 本地开发

仓库使用一个 pnpm workspace 共享安装和锁文件；每个 bundle 仍是可独立安装的包，`package.json` 中的声明才是发布后真正生效的内容。

```bash
pnpm install --frozen-lockfile
pnpm lint       # 只读检查
pnpm test:lint  # 根 linter 行为测试
pnpm test:release # 根版本与市场发布测试
pnpm -r test    # 全部 bundle 行为测试（不会运行根测试）
```

所有 bundle 的测试入口统一为 `node --test`；只跑一个 bundle：`pnpm --filter @ffff2004-dsh-packages/shell-description test`。

修改现有 bundle 时，在新 git worktree 中进行，以免破坏正在运行的实例。

## 文档

当文档（包括本文件、根/子 `README.md` 等）过时时，及时更新。

[README](<README.md>) 是面向用户的入口，其中包含 bundle 列表。

维护者参考文档放在 `docs/`；根目录保留本文件作为入口。

bundle README 面向用户，在其中包括“兼容性”小节，说明实现和单元测试面向的 DSH 版本。

新增 bundle 时创建 `reference.md`，为维护者提供上下文，列出依赖的关键 DSH 代码路径和关键符号，并注明 DSH 版本 tag 和 commit。DSH 源码路径相对 DSH 仓库根目录。其他关键外部参考资料（优先官方/一手来源）也可以列出。

修改 bundle 用户可见行为或编写 changeset/changelog 时，先读[Changesets 约定](<.changeset/README.md>)。

维护版本发布、CI/Pages 或本地生成市场索引时，先读[发布说明](<docs/plugin-market-publishing.md>)。

新增或修改 browser half（`client.js`、`dsh.client` 声明）时，先读[client bundle 约束](<docs/client-bundle-constraints.md>)。

新增 bundle 及测试，或修改依赖、兼容声明（如 `engines.dsh`）、源码加载方式时，先读[依赖检查策略与边界](<docs/dependency-policy.md>)。

弃用或恢复维护 bundle 时，先读[已弃用的 Bundle](<docs/deprecated-bundles.md>)。新的 bundle 不要参考已弃用 bundle 的源码，因为可能过时。
