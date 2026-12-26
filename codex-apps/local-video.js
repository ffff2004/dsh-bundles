import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

// No shell, URLs or playlists. FFmpeg sees a private copy of the approved bytes.
export async function extract(bytes, { start = 0, seconds = 10, frames = 6, audio = false }, signal) {
  if (!Number.isFinite(start) || start < 0 || !Number.isFinite(seconds) || seconds <= 0 || seconds > 120 ||
      !Number.isInteger(frames) || frames < 1 || frames > 12) {
    throw new Error('Use start >= 0, seconds up to 120 and 1–12 frames')
  }
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-video-'))
  try {
    await writeFile(join(cwd, 'input'), bytes, { signal })
    const options = { cwd, signal, timeout: 90000, killSignal: 'SIGKILL' }
    const input = ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file',
      '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpegts,mpeg,ogg',
      '-ss', String(start), '-t', String(seconds), '-i', 'input']
    await run('ffmpeg', [...input, '-an', '-vf', `fps=${frames / seconds}:round=up,scale=1024:1024:force_original_aspect_ratio=decrease`,
      '-frames:v', String(frames), 'frame-%02d.jpg'], options)
    const content = []
    for (const name of (await readdir(cwd)).filter(file => file.endsWith('.jpg')).sort()) {
      const time = start + (Number(name.slice(6, 8)) - 1) * seconds / frames
      content.push({ type: 'text', text: `Sample near ${time.toFixed(2)} s` },
        { type: 'image', data: await readFile(join(cwd, name), 'base64'), mimeType: 'image/jpeg' })
    }
    if (!content.length) throw new Error('No frames in this interval')
    if (audio) {
      await run('ffmpeg', [...input, '-vn', '-ar', '24000', '-ac', '1', 'clip.wav'], options)
      content.push({ type: 'audio', data: await readFile(join(cwd, 'clip.wav'), 'base64'), mimeType: 'audio/wav' })
    }
    return { content }
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}
