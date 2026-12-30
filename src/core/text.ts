import type { SKRSContext2D } from '@napi-rs/canvas'
import type { TextAlign, TextBaseline, TextStyle, TextWrap } from './types'

/**
 * Expand template strings like "誓死效忠${0:-${to:-ta}}" or "$from"
 * Supports nested ${var:-default}, ${var:default}, $var, and backslash escapes.
 */
export function expandTextTemplate(source: string, vars: Record<string, string>): string {
  let out = ''
  let i = 0
  const n = source.length

  while (i < n) {
    const ch = source[i]
    if (ch === '\\') {
      if (i + 1 < n) {
        out += source[i + 1]
        i += 2
      } else {
        i++
      }
      continue
    }
    if (ch === '$') {
      if (i + 1 < n && source[i + 1] === '{') {
        const closeIdx = findClosingBrace(source, i + 2)
        if (closeIdx === -1) {
          out += '$'
          i++
          continue
        }
        const content = source.slice(i + 2, closeIdx)
        const colonIdx = content.indexOf(':')
        let name = content
        let defRaw: string | null = null
        if (colonIdx !== -1) {
          name = content.slice(0, colonIdx)
          defRaw = content.slice(colonIdx + 1)
          if (defRaw.startsWith('-') || defRaw.startsWith('=') || defRaw.startsWith('+')) {
            defRaw = defRaw.slice(1)
          }
        }
        const val = vars[name]
        if (val !== undefined && val !== '') {
          out += val
        } else if (defRaw !== null) {
          out += expandTextTemplate(defRaw, vars)
        }
        i = closeIdx + 1
        continue
      } else {
        let end = i + 1
        while (end < n && /[a-zA-Z0-9_]/.test(source[end])) end++
        if (end > i + 1) {
          const name = source.slice(i + 1, end)
          out += vars[name] ?? ''
          i = end
          continue
        }
      }
    }
    out += ch
    i++
  }

  return out
}

function findClosingBrace(source: string, start: number): number {
  let nesting = 0
  for (let i = start; i < source.length; i++) {
    if (source[i] === '{') nesting++
    else if (source[i] === '}') {
      if (nesting === 0) return i
      nesting--
    }
  }
  return -1
}

export interface TextLayoutOptions {
  text: string
  maxWidth?: number
  fontFamily: string
  fontFallbackChain: string
  size: number
  minSize?: number
  maxSize: number
  wrap: TextWrap
  style: TextStyle
}

export interface TextLayoutResult {
  fontSize: number
  lines: string[]
  lineHeight: number
  width: number
  height: number
}

export interface DrawTextOptions extends TextLayoutOptions {
  x: number
  y: number
  minSize: number
  color: string
  strokeColor: string
  strokeSize: number
  align: TextAlign
  baseline: TextBaseline
  angle: number
  originX: number // 0..1
  originY: number // 0..1
  opacity: number
}

export function normalizeTextAlign(align?: string): 'left' | 'center' | 'right' {
  const low = (align ?? 'left').toLowerCase()
  if (low === 'middle' || low === 'center') return 'center'
  if (low === 'right') return 'right'
  return 'left'
}

export function normalizeTextBaseline(baseline?: string): 'top' | 'middle' | 'alphabetic' | 'bottom' {
  const low = (baseline ?? 'top').toLowerCase()
  if (low === 'center' || low === 'middle') return 'middle'
  if (low === 'bottom') return 'bottom'
  if (low === 'alphabetic') return 'alphabetic'
  return 'top'
}

function buildFontString(size: number, style: TextStyle, family: string, fallbackChain: string): string {
  const weight = style === 'bold' || style === 'bold_italic' ? 'bold' : 'normal'
  const slant = style === 'italic' || style === 'bold_italic' ? 'italic' : 'normal'
  const families = family ? `"${family}", ${fallbackChain}` : fallbackChain
  return `${slant} ${weight} ${size}px ${families}`
}

function wrapLines(ctx: SKRSContext2D, text: string, maxWidth: number): string[] {
  const paragraphs = text.split(/\r?\n/)
  const lines: string[] = []

  for (const para of paragraphs) {
    if (!para) {
      lines.push('')
      continue
    }
    let current = ''
    for (const ch of para) {
      const test = current + ch
      if (current && ctx.measureText(test).width > maxWidth) {
        lines.push(current)
        current = ch
      } else {
        current = test
      }
    }
    if (current) lines.push(current)
  }

  return lines
}

export function layoutTextElement(ctx: SKRSContext2D, opts: TextLayoutOptions): TextLayoutResult {
  if (!opts.text) {
    return { fontSize: Math.max(1, opts.size), lines: [], lineHeight: 0, width: 0, height: 0 }
  }

  ctx.save()
  let fontSize = Math.max(1, opts.size)
  let lines = opts.text.split(/\r?\n/)

  if (opts.wrap === 'zoom' && opts.maxWidth && opts.maxWidth > 0) {
    const lo = Math.max(1, opts.minSize ?? opts.size)
    const hi = Math.max(lo, opts.maxSize)
    fontSize = lo
    for (let s = hi; s >= lo; s -= 1) {
      ctx.font = buildFontString(s, opts.style, opts.fontFamily, opts.fontFallbackChain)
      const w = Math.max(...lines.map((l) => ctx.measureText(l).width))
      if (w <= opts.maxWidth) {
        fontSize = s
        break
      }
    }
  } else if (opts.wrap === 'break' && opts.maxWidth && opts.maxWidth > 0) {
    ctx.font = buildFontString(fontSize, opts.style, opts.fontFamily, opts.fontFallbackChain)
    lines = wrapLines(ctx, opts.text, opts.maxWidth)
  }

  ctx.font = buildFontString(fontSize, opts.style, opts.fontFamily, opts.fontFallbackChain)
  const lineHeight = fontSize * 1.25
  const width = lines.length > 0 ? Math.max(...lines.map((l) => ctx.measureText(l).width)) : 0
  const height = lines.length * lineHeight
  ctx.restore()

  return { fontSize, lines, lineHeight, width, height }
}

export function drawTextElement(ctx: SKRSContext2D, opts: DrawTextOptions): void {
  if (!opts.text) return
  ctx.save()
  ctx.globalAlpha = Math.max(0, Math.min(1, opts.opacity))

  const { fontSize, lines, lineHeight } = layoutTextElement(ctx, opts)
  const align = normalizeTextAlign(opts.align)
  const baseline = normalizeTextBaseline(opts.baseline)

  ctx.font = buildFontString(fontSize, opts.style, opts.fontFamily, opts.fontFallbackChain)
  ctx.textAlign = align
  ctx.textBaseline = baseline
  ctx.fillStyle = opts.color

  if (opts.angle !== 0) {
    const rx = opts.x + opts.originX
    const ry = opts.y + opts.originY
    ctx.translate(rx, ry)
    ctx.rotate((opts.angle * Math.PI) / 180)
    ctx.translate(-rx, -ry)
  }

  let startY = opts.y
  if (baseline === 'middle' && lines.length > 1) {
    startY = opts.y - ((lines.length - 1) * lineHeight) / 2
  } else if (baseline === 'bottom' && lines.length > 1) {
    startY = opts.y - (lines.length - 1) * lineHeight
  }

  for (let i = 0; i < lines.length; i++) {
    const ly = startY + i * lineHeight
    if (opts.strokeSize > 0) {
      ctx.lineWidth = opts.strokeSize
      ctx.strokeStyle = opts.strokeColor
      ctx.lineJoin = 'round'
      ctx.strokeText(lines[i], opts.x, ly)
    }
    ctx.fillText(lines[i], opts.x, ly)
  }

  ctx.restore()
}
