# code-server

在 DSH Web 右侧栏的起始页选择 **Code**，即可打开当前工作区的编辑器。切换到同一工作区的另一个会话后，如果看不到编辑器，在该会话也打开 Code 即可。每个会话保留自己的侧栏布局。

## 准备

1. 在运行 DSH 的 Linux 主机上安装 [code-server 官方发行版](https://github.com/coder/code-server/releases)。无需自行启动服务，也不用在浏览器所在设备安装软件。
2. 确保 **DSH 进程**的 `PATH` 能找到 `code-server`。如果用 systemd 启动 DSH，服务的 `PATH` 可能不同于交互式终端。可在当前 profile 的 `cordis.patch.yml`（默认 `$DSH_HOME/profiles/web/cordis.patch.yml`）指定绝对路径：

   ```yaml
   - id: code-server
     config:
       executable: /opt/code-server/bin/code-server
   ```

首次打开时，插件启动一个由 DSH Host 管理的服务。所有工作区和浏览器共享它；关闭标签页不会停服。设置和扩展保存在当前 profile 的 `code-server/` 下，不使用单独安装的 code-server 的默认配置，卸载插件时不删除这些数据。

## 编辑器状态

- 每个浏览器页面按 DSH 工作区各保留一个工作台。切换会话、收起侧栏或关闭 Code 标签都不会销毁它。两个分栏同时打开时，点击「在此显示」可接管工作台。
- 首次打开使用默认环境的第一个目录，不跟随会话的工作目录或 worktree。可以在 IDE 内自行切换目录。未分组的会话需先加入工作区。
- 右键点击 Code 标签可重试启动服务、重新加载或销毁实例。需要释放资源时请先保存再销毁。页面刷新、删除工作区、卸载插件也会结束对应的前端实例。
- 不同页面、设备不会镜像未保存的编辑或终端。指向同一目录的工作区可能共用 VS Code 的恢复数据，避免同时编辑同一文件。

## 远程访问与权限

通过 DSH 登录或配对后访问，无需单独开放端口或再登录 IDE。使用外部反向代理时，按 [DSH 部署说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/docs/user/guide/public-deployments.zh.md) 保留外部 Host 并转发 WebSocket。插件不提供开发端口转发。

**只适合可信的单用户环境。** 仅 DSH `owner` 可访问。IDE 与 DSH 同源，终端和扩展拥有运行 DSH 的系统用户权限。工作区不是沙箱，DSH 的 Agent 文件访问限制不会约束 IDE。

## 兼容性

<!-- sync:compatibility -->

实现和单元测试面向 DSH `0.4.0-rc.1`。已在 `0.4.0-rc.1` 上实测可用。

<!-- /sync:compatibility -->

面向 Linux Host 和支持 `Element.moveBefore()` 的 DSH Web 浏览器。本机使用 localhost，远程使用 HTTPS。不支持缺少该能力的浏览器；未验证 Desktop、实验性脚本隔离或第三方定制发行版。
