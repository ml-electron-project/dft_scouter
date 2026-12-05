import { parseStructure } from './parser'

self.onmessage = async ({ data }: MessageEvent<{file: File}>) => {
  try {
    let lastUpdate = 0
    const structure = await parseStructure(data.file, data.file.name, fraction => {
      const now = performance.now()
      if (now - lastUpdate > 80 || fraction >= 1) {
        lastUpdate = now
        self.postMessage({ type: 'progress', fraction })
      }
    })
    self.postMessage({ type: 'done', structure })
  } catch (error) {
    self.postMessage({ type: 'error', message: error instanceof Error ? error.message : '構造を読み取れませんでした。' })
  }
}
