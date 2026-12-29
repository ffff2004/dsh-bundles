---
name: verify-dsh-bundles
description: 在隔离的真实 DSH 宿主中实测本仓库的 bundle，验证安装装配、浏览器交互或跨版本兼容性。可独立调用，也用于基线迁移后的实机验证。
---

# 隔离实测 DSH bundle

验证指定 worktree 的当前实现。独立调用默认只返回证据；迁移时由调用方按维护规范更新 `dsh.verified`。

1. 读目标仓库 `AGENTS.md` 和[真实宿主验证](<../../../docs/bundle-verification.md>)。在该 worktree 根运行 `pnpm verify:dsh --plan`，带上调用方限定的包和版本。核对每个组合；回兼用 `--include-min` 逐包追加下限。只有自定义的 tag 集合因包而异时才分次运行。
2. 对照每包的 `maintenance.yaml`、manifest、README、`reference.md` 和 `verify.mjs`，确认场景能区分功能生效与仅加载成功。缺场景或关键对照时，在任务允许修改的范围内补齐；否则列出缺口。跨版本使用同一份待发布代码与场景。
3. 去掉 `--plan`，保留相同选择参数并加 `--json` 执行。核对每个组合的实际宿主版本、安装装配和场景结果。隔离或清理失败立即停止，报告残留资源与诊断位置；不得改用用户 profile、现用服务、真实凭据或外部模型。
4. 按计划逐包、逐版本报告操作、预期与观察、结论、未覆盖项和阻塞原因，隐去认证 URL 和令牌。区分 `passed`、`failed`、`unverified`，单列未执行的组合；环境故障不能证明不兼容。只对实际触发的行为下结论，例如无凭据状态通过不代表登录或额度查询通过。
