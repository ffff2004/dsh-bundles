# GitHub 仓库链接

点击 DSH Web 会话右上角的 GitHub 图标，打开当前 workspace 的 GitHub 仓库。

- 没有 `github.com` remote 时不显示入口；只有一个不同的 GitHub 仓库时直接打开。
- 有多个仓库时显示下拉菜单，按 `owner/repo` 列出，并附上 remote 名。按工作区的目录顺序排列，每个目录内 `origin` 优先，跨目录合并指向同一仓库的 remote。
- 增删或调整工作区目录顺序后自动刷新。只检查各目录本身，不递归搜索子目录。
- 链接在浏览器新标签页打开。插件只读取本地 Git 配置，不访问 GitHub API，也不读取 GitHub 登录凭据。

## 兼容性

<!-- sync:compatibility -->

实现和单元测试面向 DSH `0.4.0-rc.1`。已在 `0.4.0-alpha.1`、`0.4.0-rc.1` 上实测可用。

<!-- /sync:compatibility -->

在 DSH Web 上手工验证。Host 需要可执行 `git`，浏览器需支持 HTML Popover API 才能展开下拉菜单。
