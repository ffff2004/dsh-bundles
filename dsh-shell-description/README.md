# 隐藏 Shell 描述参数

Host 挂载的 Cordis bundle，适配 DSH 的一次性 `bash` / `pwsh`。

## 动机

我想直接看到执行的命令，不需要描述，顺便省点 token。

## 行为

- 从各 agent 可见工具 schema 的 `properties`、`required` 中隐藏 `description`。
- 删除工具说明中的 `Provide description before command` 指令
- 无 `command: string` 参数的 persistent shell，以及本身不声明 description 且无残留说明的工具不受影响。

## 兼容性

<!-- sync:compatibility -->

实现和单元测试面向 DSH `0.4.0-rc.1`。已在 `0.4.0-alpha.1`、`0.4.0-rc.1` 上实测可用。

<!-- /sync:compatibility -->

## 限制

这是对工具声明的可逆适配，不包装执行或展示回调。卸载时不会覆盖其他插件后续替换的字段。

旧 lean 版本已原地删除的 schema 无法由新插件凭空还原；停用新插件后需要使用不含旧适配的新 preset revision 验证恢复。

隐藏的是模型参数定义，不是删除旧会话中的 description，也不保证模型永不生成额外参数。原 lean 适配已记录：Web 若依赖调用参数里的 description 判断 shell 类型，可能失去终态 terminal card；本插件不修改 Web renderer。

图标为本插件原创 SVG。
