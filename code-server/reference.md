# code-server 维护参考

<!-- sync:reference -->

按 [README 兼容性](README.md#兼容性) 的实现与单测基准核对：DSH tag `dsh-v0.4.0-rc.1`，commit `a27af8b2726eccfcbdbffc1c79b5100248bb81bc`。

<!-- /sync:reference -->

## 宿主装配

`packages/boot/app-boot/src/profile.ts` 的 `bundlePatchFiles` 读取 `dsh.bundle.patch`，本包通过 `cordis.patch.yml` 注册 Host 插件。

- `packages/boot/app-boot/src/profile-context.ts` 的 `ProfileContext.dir` 是设置和扩展的持久化边界。`packages/subprocess/subprocess/src/types.ts` 的 `done` 只描述直接子进程；退出或卸载时还需 `terminate`、`waitForExit` 等待进程树退出，才能清理私有 socket 目录。
- `packages/host/webserver/src/index.ts` 的 `register` 支持前缀，`registerUpgrade` 只接受精确路径。`required` 不等于 owner；HTTP 与 Upgrade 各自检查调用身份。`packages/client/connection/src/api-request-trust.ts` 的 `isTrustedApiRequest` 在上游校验 Host 和来源。不要把 DSH Cookie、Authorization 或转发头透传给 IDE。
- [code-server 4.151.0](https://github.com/coder/code-server/tree/v4.151.0) 的 `patches/base-path.diff` 与 `ci/build/build-vscode.sh` 决定相对资源地址和构建标识。在官方发行版上核对 `--version --json` 的 `commit` 与浏览器请求的 `stable-<commit>`，不能拿版本号或 VS Code 子模块的 SHA 代替。升级时复测扩展宿主与终端，不要只看 `/healthz`。

## 编辑器生命周期

`packages/client/ui-sidebar-right/src/client/tab-registry.ts` 中 `keepMounted` 的边界是会话内的标签页，不是工作区。`packages/client/ui-workspace/src/client/index.ts` 提供 `useWorkspaces`；按正文所属 `sessionId` 查 `workspaceId`，不要按目录或全局选中的会话查。`packages/client/ui-sidebar-right/src/client/contract/slots.ts` 定义正文和标签菜单贡献。

可见正文借用工作台；所有展示位置消失前，布局副作用的清理函数把 iframe 移到 `shell.overlay` 中隐藏的容器。依赖原生 `moveBefore` 和新旧祖先仍连接的时序。不要用先卸载再插入代替。升级时重点核对 `packages/client/ui-sidebar-right/src/client/shell/RightbarRoot.tsx` 与 `packages/client/ui-dockkit/src/client/components/TabLayout.tsx`。

## 验证边界

`pnpm verify:dsh --bundle code-server` 检查真实安装、未登录拒绝和从右栏触发服务；隔离环境通常没有可执行文件，此时验证错误与重试入口，不代表 IDE 启动成功。

另用临时 profile、独立网络命名空间和官方 Linux x86_64 standalone 4.151.0 运行 Chromium 联调。复测时分别走 localhost 和带路径前缀的 HTTPS 反代：并发打开时只启动一个服务，在临时 IDE 设置中关闭自动保存，编辑长文件、选中文字并执行终端命令，关闭 Code 再到同工作区另一会话打开，检查选区和未写入磁盘的编辑内容仍在、终端命令正常完成，再从右键菜单销毁。额外测试浮动、停靠、收起和多次往返时均不重新加载。
