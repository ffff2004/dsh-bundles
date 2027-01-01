# 真实宿主验证

`pnpm verify:dsh` 把当前工作树的 bundle 安装到指定版本的真实 DSH，运行包内场景。它独立于 `pnpm check`，也不替代[对照上游源码](<bundle-maintenance.md#对照本地-dsh-源码>)：实测检查行为，源码核对检查 tag、依赖和引用依据。

## 选择包与版本

先在目标 worktree 根运行 `pnpm install --frozen-lockfile`。可先加 `--plan` 查看组合，不安装宿主、不运行场景；`--json` 为计划或实测输出机器可读结果。

```bash
pnpm verify:dsh --plan --json
pnpm verify:dsh --jobs 1  # 串行排查
pnpm verify:dsh --no-browser --bundle lean-preset --bundle shell-description --bundle skill-name-mapping
# 管道读取 JSON 时，避免 pnpm 在非零退出时向 stdout 追加生命周期错误
pnpm --reporter=silent run verify:dsh --include-min --json
pnpm verify:dsh --bundle github-link --include-min
pnpm verify:dsh --bundle github-link --bundle lean-preset --tag dsh-v0.4.0-rc.1 --tag dsh-v0.4.0-alpha.1
pnpm verify:dsh --target --include-min
```

- 默认验证全部 `active` 包，各用自己 `maintenance.yaml` 中的 `dsh.reference.tag`。重复 `--bundle` 可选多个包，同 `check:dsh` 支持短包名、完整包名或源码目录；显式选择弃用包会报错。
- `--target` 用根 `dsh.yaml` 的基线替代各包基准。也可改用一个或多个 `--tag dsh-v<精确版本>`，每个包都跑每个指定版本。两种方式互斥。
- `--no-browser` 不准备或启动 Chromium，只验证非浏览器场景。报告中的 `omitted` 列出排除的场景；`passed` 只代表本次范围，不包括被排除的 UI 行为。仅有浏览器场景的包（如 `github-link`、`codex-live`）返回 `unverified`，命令非零退出。完整回归不加此参数。
- `--jobs <正整数>` 限制同时运行的组合数，默认取可用 CPU 并行度与 5 的较小值。组合内场景仍串行执行。
- `--include-min` 在上述选择上为每个包追加自身 `engines.dsh` 下限，按包去重。下限由 SemVer 范围计算，不保证该版本已发布。

## 运行环境与隔离

实跑需要 Linux、允许创建用户命名空间的 `bwrap`（Bubblewrap）和 Git。默认提前准备浏览器，但仅在组合首次执行浏览器场景时启动（JSON 的 `browserStarted`）。Playwright 优先使用 `/usr/bin/chromium`，缺失时自动安装 Chromium。准备阶段可能联网下载宿主、依赖和浏览器；只运行可信的工作树与依赖。

验证器将当前工作树中所选包的普通文件制作成临时 Git 快照，包括未提交的修改和未被忽略的未跟踪文件。用 `git+file` 从快照的包子目录安装，不链接开发目录，也不切回历史包。安装时用 `--ignore-scripts` 禁用依赖的生命周期脚本。验证的是 Git 子目录安装，不覆盖市场索引、远程拉取或 npm tarball。

安装阶段在 `${XDG_CACHE_HOME:-$HOME/.cache}/dsh-bundles/verify/` 下复用精确版本宿主（`hosts/`）和 pnpm 下载缓存（`pnpm/`）。优先复用缓存，缺失时仍需联网；每个组合都重新安装并复制依赖，不复用已安装的 profile 或验证结果。运行阶段不挂载共享 pnpm 缓存。

每个包与版本组合使用独立的临时 profile、工作区和浏览器数据，仅传入白名单环境变量。仅运行阶段通过系统网络隔离限制访问，真实宿主、Playwright 和本地模拟模型在隔离环境内交互。使用合成数据，不接入用户实例或真实模型。

## 与常规测试的分工

常规测试负责主要的行为回归，覆盖公开契约的正常路径、边界条件、异常处理和配置组合。可以使用真实依赖做集成测试。修复缺陷时，在能可靠复现问题且成本最低的层级补回归测试，即使问题最初由实测发现。

`verify.mjs` 只做真实宿主冒烟测试。选场景时先问：**常规测试全部通过后，哪些关键行为仍可能因独立安装、宿主装配或版本差异而失效？**

- 每条独立的关键集成路径选代表性输入，断言用户或模型实际观察到的结果。只有现有场景未覆盖新的集成风险时才增加场景。
- 同一路径的输入变体留给常规测试。例如，Git remote 的各种格式由常规测试覆盖；实测用一个 SSH remote 确认页面链接正确，并用无 remote 的工作区作对照。
- 只断言 bundle 承诺的行为，避免依赖无关的上游措辞、页面结构或实现细节。

## 编写场景

每个 `active` 包在包根提供 `verify.mjs`，默认导出异步函数。它是[测试入口](<dependency-policy.md#源码检查边界>)，无需随包发布。`pnpm new:bundle` 生成的空入口不构成验证。例如，验证轻量 PTC 预设实际送达模型的工具：

```js
import assert from 'node:assert/strict'

export default async function verify({ test, conversation }) {
  await test('轻量 PTC 模式只向模型暴露 run_code', async () => {
    const { tools } = await conversation({ preset: 'lean-ptc' })
    assert.deepEqual(tools.map(tool => tool.name), ['run_code'])
  })
}
```

- `test(name, async () => {})` 定义具名场景。等待异步操作完成，断言失败时抛错。只启动宿主、打开页面或打印观察值都不能证明功能生效。
- `conversation(options?)` 用真实 Web 宿主的 Gateway 创建新会话、发送消息并等待回合结束，确认模拟回复后返回模型收到的请求体。`preset` 使用预设 ID 而非显示名；`beforePrompt({ listSkills })` 可在发送前查询当前会话的可调用技能。此路径不验证菜单、补全或消息渲染。
- `browserTest(name, async browser => {})` 用于必须观察 UI 的行为。回调收到 Playwright `Browser`，可从验证入口另取 `url`，用 `page.goto(url)` 进入隔离宿主。`url` 含临时认证令牌，禁止写入日志、断言信息或报告。浏览器由验证器管理。失败时保留页面以便自动截图。
- `beforeBoot({ home, profile, workspace, defer })` 是 `verify.mjs` 可选的具名导出，在隔离环境中、宿主配置检查前运行一次。可写入临时 Web profile 的 `cordis.patch.yml` 或启动回环模拟服务。用 `defer(cleanup)` 登记清理函数，正常退出或启动失败时按逆序等待清理。钩子返回值通过默认验证函数的 `fixture` 参数提供。只用合成凭据，具体协议留在对应包内。
- `openWebSession()` 在 `browserTest` 内返回新会话的 `{ page, input }`，由场景自行发送消息、操作等待中的会话并验证回复。适用于自建模拟服务，见 [codex-live](../codex-live/verify.mjs)。
- `webConversation(options?)` 仅在 `browserTest` 内使用。通过页面与模拟模型交互，复用页面并新建会话；`beforeSend`、`afterReply` 回调可操作 `{ page, input }`。例如 `skill-name-mapping` 分别用 `conversation` 验证两个技能目录、用 `webConversation` 验证真实补全。
- `workspace` 是临时 Git 工作区的绝对路径。只在临时环境构造输入，例如为仓库配置合成 remote，断言会话页链接指向预期地址，无需访问外站。

## 判读结果

结果按计划顺序输出。组合内首次失败就停止该组合，不影响其他组合；隔离或清理失败时停止调度、取消运行中的任务并等待清理。失败诊断保存在 `${XDG_CACHE_HOME:-$HOME/.cache}/dsh-bundles/verify/`。

实测结果的 `timings` 以毫秒记录安装（`install`，含准备宿主及核对版本）、启动（`boot`，含配置检查及浏览器）、场景（`scenarios`）、清理（`cleanup`）和组合总耗时（`total`）。未执行的阶段可缺省。总耗时还包括隔离进程等开销。普通输出的 `Total` 为整轮墙钟时间，包含公共准备和清理；并发时不要将各组合耗时相加。

| 结果 | 证据 |
| --- | --- |
| `passed` | 实际执行了场景且全部通过。结论限于该包、该宿主版本和已覆盖行为。 |
| `failed` | 验证失败。根据诊断定位失败环节，不能仅凭失败推断版本不兼容。 |
| `unverified` | 缺乏有效实测证据，包括零场景。排除阻塞后重跑。 |

`0.4.0-alpha.1` 可能提示内置 HMR 等待 timer。验证器保留这条警告；它不阻止独立验证 bundle 行为。其他装配异常不能判通过。

有失败或未验证时命令非零退出。`--plan`、源码核对和单测通过都不构成实测记录。命令不会写入 `dsh.verified`；需要记录时，按[维护流程](<bundle-maintenance.md#更新维护记录>)手工更新并同步文档。
