import type { PptxExportCommand } from './pptxExportCommands'

function decodeSvgDataUrl(source: string): string | null {
  const match = source.match(/^data:image\/svg\+xml([^,]*),(.*)$/is)
  if (!match) return null
  const [, meta, payload] = match
  try {
    if (/;base64/i.test(meta)) {
      if (typeof atob === 'function') return atob(payload.replace(/\s+/g, ''))
      if (typeof Buffer !== 'undefined') return Buffer.from(payload, 'base64').toString('utf8')
      return null
    }
    return decodeURIComponent(payload)
  } catch {
    return null
  }
}

function parseSvgLengthAttr(raw?: string): number | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.endsWith('%')) return null
  const m = trimmed.match(/^([+-]?(?:\d+\.?\d*|\.\d+))(px|pt|pc|mm|cm|in)?$/i)
  if (!m) return null
  const val = parseFloat(m[1])
  if (!Number.isFinite(val) || val <= 0) return null
  switch ((m[2] || 'px').toLowerCase()) {
    case 'pt': return val * (96 / 72)
    case 'pc': return val * 16
    case 'in': return val * 96
    case 'cm': return val * (96 / 2.54)
    case 'mm': return val * (96 / 25.4)
    default: return val
  }
}

/**
 * Parse intrinsic SVG dimensions from explicit `width`/`height` attributes or `viewBox`
 * so `renderSvgPngPreview` preserves aspect ratio when `width`/`height` are omitted
 * (otherwise Chromium reports `naturalWidth = 300, naturalHeight = 150`).
 */
export function parseSvgIntrinsicDimensions(source: string): { width: number; height: number } | null {
  const svgText = decodeSvgDataUrl(source) ?? (/<svg\b/i.test(source) ? source : null)
  if (!svgText) return null
  const tagMatch = svgText.match(/<svg\b[^>]*>/i)
  if (!tagMatch) return null
  const tag = tagMatch[0]

  const attrWidth = parseSvgLengthAttr(tag.match(/\bwidth\s*=\s*["']([^"']+)["']/i)?.[1])
  const attrHeight = parseSvgLengthAttr(tag.match(/\bheight\s*=\s*["']([^"']+)["']/i)?.[1])
  if (attrWidth && attrHeight) return { width: attrWidth, height: attrHeight }

  const vbMatch = tag.match(/\bviewBox\s*=\s*["']([^"']+)["']/i)
  if (vbMatch) {
    const parts = vbMatch[1].trim().split(/[\s,]+/).map(Number)
    if (parts.length === 4 && Number.isFinite(parts[2]) && Number.isFinite(parts[3]) && parts[2] > 0 && parts[3] > 0) {
      const [, , vbW, vbH] = parts
      if (attrWidth) return { width: attrWidth, height: attrWidth * (vbH / vbW) }
      if (attrHeight) return { width: attrHeight * (vbW / vbH), height: attrHeight }
      return { width: vbW, height: vbH }
    }
  }
  return null
}

/** SVG decoding needs the DOM: Chromium cannot decode SVG through createImageBitmap in a worker. */
export function renderSvgPngPreview(source: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const intrinsic = parseSvgIntrinsicDimensions(source)
    const image = new Image()
    const finish = (error?: Error, data?: string) => {
      clearTimeout(timer)
      image.onload = null
      image.onerror = null
      image.src = ''
      if (error) reject(error)
      else resolve(data!)
    }
    const timer = setTimeout(() => finish(new Error('SVG preview timed out')), 30_000)
    image.onload = () => {
      let canvas: HTMLCanvasElement | undefined
      try {
        const width = intrinsic?.width || image.naturalWidth
        const height = intrinsic?.height || image.naturalHeight
        if (!width || !height) throw new Error('SVG preview has no dimensions')
        // Keep preview memory bounded; the full vector source is embedded separately.
        const scale = Math.min(2, 4096 / Math.max(width, height))
        canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.ceil(width * scale))
        canvas.height = Math.max(1, Math.ceil(height * scale))
        const context = canvas.getContext('2d')
        if (!context) throw new Error('SVG preview canvas is unavailable')
        context.drawImage(image, 0, 0, canvas.width, canvas.height)
        finish(undefined, canvas.toDataURL('image/png'))
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)))
      } finally {
        if (canvas) { canvas.width = 0; canvas.height = 0 }
      }
    }
    image.onerror = () => finish(new Error('Could not render SVG preview'))
    image.src = source
  })
}

/** Attach compatibility previews to the recorded options, never to the saved/editor document. */
export async function preparePptxSvgPreviews(
  commands: PptxExportCommand[],
  render = renderSvgPngPreview,
): Promise<void> {
  const previews = new Map<string, string>()
  const visit = async (value: unknown): Promise<void> => {
    if (!value || typeof value !== 'object' || ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return
    const options = value as Record<string, unknown>
    if (typeof options.data === 'string' && /^data:image\/svg\+xml[;,]/i.test(options.data)) {
      if (typeof options.svgPngData === 'string') return
      let preview = previews.get(options.data)
      if (!preview) {
        preview = await render(options.data)
        previews.set(options.data, preview)
      }
      options.svgPngData = preview
      return
    }
    for (const child of Object.values(value)) await visit(child)
  }
  for (const command of commands) await visit(command.args ?? command.value)
}
