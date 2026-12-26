import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import z from '@deepseek-ai/schemastery'
import { Bridge } from './bridge.js'
import { register } from './tools.js'

const sound = 'connector_openai_audiogen'
const video = 'connector_openai_video_tool'
const builtins = [
  { connectorId: sound, tools: ['sound.generate_audio', 'sound.extend_audio', 'sound.get_audio_result',
    'sound.list_generations', 'sound.list_voices', 'sound.get_voice', 'sound.create_voice'] },
  { connectorId: video, tools: ['video_understanding.get_metadata', 'video_understanding.video_view',
    'video_understanding.video_tool_info'] },
]

export const Config = z.object({
  codex: z.string().default('codex'),
  codexHome: z.string().default(''),
  idleMs: z.number().min(1000).max(2147483647).default(300000),
  connectors: z.array(z.object({ connectorId: z.string().required(), tools: z.array(z.string()).required() })).default(builtins),
  localVideo: z.boolean().default(true),
})

export function apply(ctx, config) {
  const allowed = new Map()
  for (const { connectorId, tools } of config.connectors) {
    if (!connectorId || allowed.has(connectorId)) throw new Error('Expected distinct Codex connector IDs')
    allowed.set(connectorId, new Set(tools))
  }
  let bridge
  const service = {
    register(scope) {
      register(scope, {
        allowed, localVideo: config.localVideo,
        connect() {
          const codexHome = resolve(config.codexHome || ctx.get('codexLive')?.codexHome || process.env.CODEX_HOME || join(homedir(), '.codex'))
          if (bridge?.config.codexHome !== codexHome) {
            bridge?.close()
            bridge = new Bridge({ ...config, codexHome })
          }
          return bridge
        },
      })
    },
  }
  ctx.on('agent/disposed', ({ agent }) => {
    bridge?.release(agent)?.catch(() => ctx.logger.warn('Codex thread cleanup failed'))
  })
  ctx.effect(() => () => bridge?.close(), 'codex-apps.close')
  ctx.provide('codexApps', service)
}
