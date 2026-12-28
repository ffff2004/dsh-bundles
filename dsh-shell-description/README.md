# 隐藏 Shell 和 PTC 描述参数

安装后默认开启两行插件，可分别停用。两者都从模型可见的工具参数和说明中移除 `description`，无需模型重复概括命令或代码。

- `shell-description`：适配一次性 `bash` / `pwsh`，不改变执行或展示回调，不影响 persistent shell。
- `ptc-description`：适配 PTC `run_code`，同步清理 SDK 提示和示例。缺少 `description` 时，执行和展示都使用完整 `code` 原文，不截断、不改写原始调用参数。已有描述仍按原样使用。

代码中的敏感信息也可能出现在调用标题中。若只想隐藏 Shell 描述，停用 `ptc-description` 即可。

## 兼容性

<!-- sync:compatibility -->

实现和单元测试面向 DSH `0.4.0-rc.1`。已在 `0.4.0-alpha.1`、`0.4.0-rc.1` 上实测可用。

<!-- /sync:compatibility -->

## 限制

以上实测记录针对 Shell。PTC 适配在基准版注册表上进行了自动化测试。卸载时不会覆盖其他插件后续替换的字段。

旧 lean 版本已原地删除的 schema 无法由新插件凭空还原；停用新插件后需要使用不含旧适配的新 preset revision 验证恢复。

隐藏的是模型参数定义，不是删除旧会话中的 description，也不保证模型永不生成额外参数。原 lean 适配已记录：Web 若依赖调用参数里的 description 判断 shell 类型，可能失去终态 terminal card；本插件不修改 Web renderer。

图标为本插件原创 SVG。
