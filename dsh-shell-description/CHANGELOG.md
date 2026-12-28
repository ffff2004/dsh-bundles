# @ffff2004-dsh-packages/shell-description

## 2.1.0

### Minor Changes

- e383595: 新增默认开启的 `ptc-description` 插件行，隐藏 PTC `run_code` 的描述参数，缺省时用完整代码作为调用标题。可单独停用以保留原有 PTC 行为。

## 2.0.0

### Major Changes

- cf6a547: 请先升级至 DSH `>=0.4.0-alpha.1 <0.5.0-0`，旧宿主请在市场选择兼容的历史版本。仅隐藏模型参数，不再生成命令描述。

### Patch Changes

- 94bd4f1: 更新插件的中文简介，使市场中的功能说明与仓库首页一致。未改变运行时行为。

## 1.0.4

### Patch Changes

- dfde0e5: 以 `@ffff2004-dsh-packages/` scope 和不含 `dsh-` 前缀的新包名首次发布，纳入当前尚未发布的改进。新名称是独立包身份，不提供旧 `@local/dsh-*` 名称的兼容入口或自动迁移；旧用户需移除旧包及配置引用，再安装并配置新包，避免重复加载。原有版本历史不转移至新身份，后续版本独立递增。
- c1ab742: 补充主页与源码仓库元数据，便于从插件市场详情直接访问对应 bundle 的 GitHub 说明目录及源码仓库；安装来源仍固定到发布 commit。
