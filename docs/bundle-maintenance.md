# 维护记录与文档同步

每个包在自己的目录中维护事实。包名、加载范围和依赖仍由 `package.json` 声明，不在维护记录中重复。

## 开发基线

<!-- sync:baseline -->

当前基线为 DSH `dsh-v0.4.0-rc.1`（`a27af8b2726eccfcbdbffc1c79b5100248bb81bc`），新包默认使用 `engines.dsh` 范围 `>=0.4.0-rc.1 <0.5.0-0`。

<!-- /sync:baseline -->

根 [dsh.yaml](<../dsh.yaml>) 的 `reference` 指定规范依据和新包默认基准，`defaults.engines` 指定新包默认兼容范围。脚手架只在创建时复制这些值。已有包独立迁移，市场生成器由[发布流程](<plugin-market-publishing.md>)单独固定。

升级时在同一 PR 完成以下步骤。

1. 在 DSH checkout 用 `git rev-parse 'refs/tags/<tag>^{commit}'` 核对提交，更新根记录和默认范围。
2. 对照目标源码复核[依赖策略](<dependency-policy.md>)和[浏览器约束](<client-bundle-constraints.md>)，将 tag、SHA 及核对内容写入各自「核对记录」的第一条（格式：``- `dsh-v<版本>` @ `<commit>`：核对说明``），保留历史。确认脚手架生成的入口、patch 和引用仍有效。
3. 运行 `pnpm sync:dsh-policy` [同步依赖策略](<dependency-policy.md#同步策略>)，再执行 `pnpm sync:docs`、`pnpm check:dsh` 和 `pnpm check`。文档同步和 lint 拒绝缺失或过时的核对记录，源码复核由维护者完成。

## 对照本地 DSH 源码

```bash
pnpm check:dsh                                  # 全部包各自的实现基准
pnpm check:dsh --target                         # 根开发基线
pnpm check:dsh --target --bundle lean-preset    # 也可将 --target 换为 --tag dsh-v<版本>
```

默认从 `~/repos/deepseek-harness` 读取 Git 对象，可用 `--dsh-repo` 指定目录。命令不联网、不切换工作树，缺少 tag 或对象会报错。`--bundle` 可用短包名、完整包名或源码目录。弃用包也按冻结基准检查，但不核对历史 `reference.md` 的源码路径。`--target` 和 `--tag` 只评估目标版本，不更新基准。批量迁移评估跳过弃用包并报告数量；显式指定 `--bundle` 时仍可评估弃用包。`pnpm check` 只运行临时仓库测试，不要求上游 checkout。

[检查器](<../scripts/check-dsh.mjs>)比对已记录 tag 的提交、依赖策略快照和运行时导出分类、宿主范围、DSH 和 Cordis 依赖版本、patch 中静态 DSH 插件的包名，以及 `reference.md` 行内代码中以 `packages/`、`apps/`、`scripts/` 或 `vendor/` 开头的路径。诊断汇总后以非零状态退出。迁移评估也会报告旧版本声明，需结合缺包和路径变化判断工作量。子路径导出和符号语义仍需人工核对。验证动态装配和实际行为时，按[真实宿主验证](<bundle-verification.md>)运行 `pnpm verify:dsh`；迁移后用 `--target --include-min` 检查根基线与各包保留的下限。

## 新建 bundle

在工作树根目录运行 `pnpm new:bundle` 交互创建，或用 `pnpm new:bundle --help` 查看非交互参数。例如：

```bash
pnpm new:bundle example --dir example-source --client \
  --zh-title '示例' --zh-description '在会话里显示当前工作区。' \
  --en-title 'Example' --en-description 'Show the current workspace in the conversation.'
```

默认目录名与短包名相同，省略 `--client` 只生成 Host 入口。默认无需 DSH checkout。可用 `--tag` 和 `--engines` 分别覆盖基准和范围，范围须包含所选版本。其他 tag 从 `~/repos/deepseek-harness` 解析。显式传入 `--dsh-repo` 时始终核对本地 tag。若选用尚无策略快照的 tag，创建后需运行 `pnpm sync:dsh-policy`。已有目录或重名包不会被覆盖。

脚手架生成初始版本 `0.0.0`、空实测记录、入口、patch、locale、测试和文档，并执行文档同步。它不安装依赖或创建 changeset。实现功能后补齐行为测试、[实测场景](<bundle-verification.md#编写场景>)、用户说明和基准源码依据，运行 `pnpm install` 更新共享锁文件，再运行 `pnpm check`；发布前按 [Changesets 约定](<../.changeset/README.md>) 声明首次升级。

## 更新维护记录

1. 建立 `maintenance.yaml`。维护中示例：[github-link](<../github-link/maintenance.yaml>)。无论维护状态，`dsh.reference.tag`（`dsh-v<版本>`）就是实现与单元测试基准；`commit` 是该 tag 对应的完整 DSH 源码 SHA。`dsh.verified` 只列实际运行验证过的 DSH 版本，按实测时间从早到晚排列；重复验证同一版本时将它移到末尾，没有记录写 `[]`。升级基准或运行 `pnpm verify:dsh` 都不会自动增加记录。按[实测结果](<bundle-verification.md#判读结果>)逐包核对后，只录入通过的实际版本号（不带 `dsh-v`）。
2. 在 `locale/zh.json` 的 `meta.description` 写面向用户的单行纯文本简介，不使用 Markdown 或表格分隔符。用 `exports["./locale/*.json"]` 导出语言文件。[市场生成器](https://github.com/deepseek-ai/deepseek-harness/blob/687f282e8625c6b8d11ff58211a90524be2e4317/apps/plugin-market-generator/src/metadata.ts) 通过 `locale/en.json` 定位语言目录，英文简介由该文件或 `package.json` 的 `description` 提供。修改市场文案时按 [Changesets 约定](<../.changeset/README.md>) 提交变更说明。
3. 按下面的模板放置同步标记。执行 `pnpm sync:docs`，连同源数据提交生成结果。`pnpm lint` 只检查，不改文件。

用户 `README.md` 的兼容性说明放在以下区块里，额外的系统、软件或浏览器要求写在结束标记之后：

```markdown
## 兼容性

<!-- sync:compatibility -->

<!-- /sync:compatibility -->
```

维护者 `reference.md` 在 H1 下放置基准区块：

```markdown
<!-- sync:reference -->

<!-- /sync:reference -->
```

在区块之后用行内代码标明相对 DSH 仓库根的源码路径（例如 `packages/.../index.ts`）和关键符号；解释依赖的行为、取舍与升级风险。其他外部资料优先引用一手来源。

弃用时按[弃用流程](<deprecated-bundles.md>)切换维护记录，保留 `dsh` 并冻结实现基准，只需另填 `deprecation.replacement`（[无替代品](<../zotero-select/maintenance.yaml>)写 `null`，有则提供[名称和 URL](<../preview-path/maintenance.yaml>)）。不再同步该包内的历史文档。

## Review 边界

- 自动：[记录校验](<../scripts/maintenance.mjs>)检查状态、版本格式、同一 tag 的 SHA 一致性、基准满足 `engines.dsh`、市场标题前缀和弃用声明。历史实测版本在当前范围外只警告。[文档同步](<../scripts/check-documentation.mjs>)检查维护中包的基准与实测说明、源码参考区块、根目录表格和弃用清单。
- 人工：核对上游 tag 实际指向、路径与符号的含义、测试覆盖和实测证据。lint 只检查引用形式，不访问上游，也不把历史实测解释为当前版本的兼容承诺。兼容范围是否合理见[依赖策略](<dependency-policy.md>)。
