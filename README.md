# DSH Bundles

个人自用的 DeepSeek Harness（DSH）bundles。

## Bundle 列表

<!-- sync:catalog -->

| Bundle | 简介 |
| --- | --- |
| [codex-apps](<codex-apps/README.md>) | 通过本机 Codex CLI 在 DSH 中使用 Sound 音频生成和视频理解工具。 |
| [codex-live](<codex-live/README.md>) | 复用本机 Codex CLI 的登录状态和模型缓存，自动更新模型列表并补充能力模板。在「设置 → Codex 额度」查看用量窗口和重置券。 |
| [shell-description](<dsh-shell-description/README.md>) | 隐藏一次性 bash、pwsh 和 PTC run_code 的 description 参数，默认用完整代码作为 PTC 调用标题。 |
| [github-link](<github-link/README.md>) | 从 Web 会话右上角打开当前工作区的 GitHub 仓库。有多个仓库时，从下拉菜单选择。 |
| [lean-preset](<lean-preset/README.md>) | 提供四种轻量预设，精简工具以节省 token。Cordis 插件开发与程序化工具调用（PTC）可单独或同时启用。 |
| [skill-name-mapping](<skill-name-mapping/README.md>) | 自动发现本地技能，将名称中的 ASCII 大写字母映射为小写，检查非法名称与命名冲突，保留原文件、资源目录和调用权限。 |

<!-- /sync:catalog -->

[已弃用的 Bundle](<docs/deprecated-bundles.md>)

## 使用

bundle 以 `@ffff2004-dsh-packages/` scope 发布。若已安装旧 scope 的同名 bundle，请先通过 Plugin Manager 移除旧包，再安装新包，避免重复加载。

DSH Agent 可通过 Plugin Manager 工具将对应子目录安装为 bundle，人工安装方法如下：

### 从插件市场安装（推荐）

在 **插件** 页的 **实验性插件** 中启用 **自定义插件索引**（**Custom plugin indexes**），再进入 **发现（Discover）** 添加索引源：

```text
https://ffff2004.github.io/dsh-bundles/index.json
```

选择 bundle 和版本，确认来源后安装。索引中的 Git 来源固定到 commit，不会在安装时漂移到新的 `HEAD`。

### 从 GitHub 安装（GUI）

以 [lean-preset](<lean-preset/README.md>) 为例，仓库发布到 GitHub 后：

1. 在 Web GUI 侧栏打开 **插件 → 添加插件**。
2. 在“包名或地址”中输入以下 Git 地址：
   ```text
   git+https://github.com/ffff2004/dsh-bundles.git#HEAD&path:/lean-preset
   ```
3. 点击 **安装**，按界面提示完成启用。

### 从 GitHub 安装（命令行）

在 `web` profile 中安装同一个 bundle：

```bash
dsh plugin --profile web add 'git+https://github.com/ffff2004/dsh-bundles.git#HEAD&path:/lean-preset'
```

如使用其他 profile，将 `web` 替换为对应名称。整段地址需加引号，避免 shell 将 `&` 解释为后台运行符。

本仓库包含多个 bundle，必须通过 `path:/子目录` 指定要安装的那个，不能直接安装仓库根目录。`HEAD` 跟随仓库默认分支；如需固定版本，可替换为 tag 或 commit。

## 本地开发

安装与统一 gates 见 [AGENTS.md](<AGENTS.md>)。

## 发布维护

一次性配置、版本发布及本地生成步骤见 [插件市场发布说明](<docs/plugin-market-publishing.md>)。
