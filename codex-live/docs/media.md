# Codex 媒体工具

Codex 模式挂载 `@ffff2004-dsh-packages/codex-live/media`。其他预设也能挂载这个插件，需同时启用 codex-live、DSH 附件与本地文件服务。两个工具只接受本机 owner 会话。请求使用 codex-live 配置的服务地址，可能消耗账号额度。

## 生成和编辑图片

明确描述要生成的图片，或上传参考图并要求修改。`imagegen` 调用 Codex 的 `gpt-image-2`，默认保存为 DSH 附件。支持图片输入的当前模型能收到预览，其他模型可取得保存位置或附件 ID。如需在项目中使用图片，请要求 Agent 将结果复制到指定路径。

编辑时可选择最近 1 至 5 张会话图片（`num_last_images_to_include`），或提供最多 5 个本地路径（`referenced_image_paths`）。两者不能同时使用。支持 PNG、JPEG、WebP，透明背景使用 `transparent_background`。DSH 可能按照附件限制缩放或重新编码图片。

## 听取音频

上传 WAV 或 MP3 文件并要求 Agent 听取。当前 codex-live 模型必须在本地模型缓存的 `input_modalities` 中声明 `audio`。不支持时，`read_audio` 返回错误，不切换模型或调用转录服务。单个本地媒体文件上限为 12 MiB。

DSH 将普通文件附件呈现为路径。工具读取音频后返回会话专用标记。在 PTC 中使用 `inspect(await tools.read_audio({ file_path }))` 输出标记（实际函数名以当前工具 SDK 为准）。只有标记仍在工具结果里，适配器才会为同一会话、路由和模型的请求附加原生 `input_audio`。会话历史不写入音频字节。

每个运行中的 Agent 仅保留最新一段音频。压缩或截断移除标记、Agent 重载或切换到另一段音频后，如需重新听取，请再次读取。先前音频仍可从原附件取回。媒体读取不会自动删除 DSH 保存的附件。

## 上传权限

会话中用户附加的媒体及选中的近期图片可以直接发往 Codex。其他本地文件通过 DSH 一次性审批后上传，未获准时停止。生成图片的提示词和编辑所用的图片会发送到图片服务。只在信任当前服务地址时启用。

图片请求使用 Node.js 的 fetch。需要环境代理的部署可在启动 DSH 时设置 `NODE_USE_ENV_PROXY=1`。
