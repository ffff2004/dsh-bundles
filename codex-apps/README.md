# Codex Apps

让 DSH 预设通过本机 Codex CLI 调用 Sound 和 Video Understanding。适合生成音效、语音和原创配乐，或检查录屏中的画面和声音。此桥接为实验性功能，依赖当前账号已连接的 Apps 和可用额度。

## 兼容性

<!-- sync:compatibility -->

实现和单元测试面向 DSH `0.4.0-alpha.1`。已在 `0.4.0-alpha.1` 上实测可用。

<!-- /sync:compatibility -->

使用已通过 ChatGPT 登录的 Codex CLI，开发时对照 0.180.0。远程工具需要网络。若本机通过环境变量设置代理，请确保运行 DSH 的 Node.js 也启用了环境代理，例如启动时设置 `NODE_USE_ENV_PROXY=1`。本地视频预处理独立使用 PATH 中的 FFmpeg。

## 使用

安装本包后，[Codex 模式](../codex-live/README.md)自动挂载工具。其他预设也可以在 `plugins` 中加入以下条目，不要求安装 codex-live。

```yaml
- id: codex-apps-tools
  name: '@ffff2004-dsh-packages/codex-apps/tools'
```

- 让 Agent 生成一秒开关音效，或列出可用声线。Sound 任务可能需要等待，保留任务 ID 可以查询结果，避免重复消耗额度。音频与延续用的 DAT 文件保存在 DSH 附件存储，工具返回本机文件路径（存储后端支持时）。可让 Agent 通过预设的文件交付工具提供下载或复制到指定位置。
- 附加视频后，让 Agent 通过 Video Understanding 检查某一段内容。远程处理会把选中的文件上传至 OpenAI。一次上传最大 512 MiB，同一 Agent 在同一连接下可短暂复用上传结果。
- 只需本地预处理时，明确要求使用 `local_video`。一次截取不超过 120 秒的片段，提取 1 至 12 帧和可选的 WAV 音轨。此工具不调用 Apps，后续模型请求仍可能包含提取的图片和声音。本机预处理不等于离线推理。
- 模型必须能接收相应媒体。原生音频输入需要 codex-live 和声明音频能力的模型。其他模型仍可获得保存的音频路径。

## 权限和配置

桥接仅供本机宿主上的所有者会话使用。含有其他参与者输入的会话会被拒绝。上传当前用户附件以外的文件需要单次审批。生成会消耗账号额度，仅在用户要求时使用。自定义连接器操作及创建声音需逐次审批。需要额外登录、授权或交互的服务请先在 Codex 中完成连接。

在本包的 `cordis.patch.yml` 条目中配置以下选项。

| 选项 | 默认值和作用 |
|---|---|
| `codex` | 可执行文件 `codex` |
| `codexHome` | 跟随 codex-live、环境变量 `CODEX_HOME` 或 `~/.codex`，按此顺序取值 |
| `idleMs` | 空闲 300000 毫秒后退出 app-server |
| `localVideo` | 默认为 `true`，关闭后隐藏本地 FFmpeg 工具 |
| `connectors` | 默认开放 Sound 和视频理解已适配工具。配置后整个列表被替换，空数组关闭远程调用 |

例如只允许查询 Sound 声线，不允许生成。

```yaml
config:
  connectors:
    - connectorId: connector_openai_audiogen
      tools: [sound.list_voices]
```

其他连接器可按完整 ID 和精确工具名显式开放。通用桥接仅适用于可直接调用的 MCP 工具。需要专用登录交互、资源渲染或文件协议的应用可能无法完成操作。断线和超时不会自动重发，已提交的远端任务仍可能继续运行。
