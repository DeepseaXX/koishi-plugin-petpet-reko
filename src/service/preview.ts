import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import type { PetpetTemplate } from '../core/types'

const FALLBACK_FONT = '"MiSans", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif'

function findPreviewImagePath(tpl: PetpetTemplate): string | null {
  const preview = tpl.metadata.preview
  if (preview) {
    const p = path.resolve(tpl.basePath, preview)
    if (fs.existsSync(p) && fs.statSync(p).isFile()) return p
  }
  const candidates = ['0.png', 'preview.png', '0.jpg', '0.webp']
  for (const name of candidates) {
    const p = path.join(tpl.basePath, name)
    if (fs.existsSync(p)) return p
  }
  try {
    const files = fs.readdirSync(tpl.basePath)
    const img = files.find((f) => /\.(png|jpg|jpeg|webp)$/i.test(f))
    if (img) return path.join(tpl.basePath, img)
  } catch {
    // ignore
  }
  return null
}

export async function renderTemplatePreviewGrid(
  templates: PetpetTemplate[],
  cacheDir: string,
  title = 'Petpet 模板列表',
): Promise<Buffer> {
  const visible = templates
    .filter((t) => !t.metadata.hidden)
    .sort((a, b) => a.id.localeCompare(b.id))

  const hash = crypto
    .createHash('md5')
    .update(visible.map((t) => `${t.id}:${(t.metadata.alias ?? []).join(',')}`).join('|'))
    .digest('hex')

  fs.mkdirSync(cacheDir, { recursive: true })
  const cacheFile = path.join(cacheDir, `preview-${hash}.png`)
  if (fs.existsSync(cacheFile)) {
    return fs.readFileSync(cacheFile)
  }

  const cols = 3
  const cardW = 300
  const cardH = 88
  const gap = 14
  const pad = 24
  const headerH = 64

  const rows = Math.max(1, Math.ceil(visible.length / cols))
  const width = pad * 2 + cols * cardW + (cols - 1) * gap
  const height = headerH + pad + rows * (cardH + gap) + pad

  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d')

  // Background
  ctx.fillStyle = '#f5f6f8'
  ctx.fillRect(0, 0, width, height)

  // Header
  ctx.fillStyle = '#1f2329'
  ctx.font = `bold 26px ${FALLBACK_FONT}`
  ctx.textBaseline = 'middle'
  ctx.fillText(`${title} (${visible.length})`, pad, headerH / 2 + 4)

  ctx.fillStyle = '#646a73'
  ctx.font = `14px ${FALLBACK_FONT}`
  ctx.textAlign = 'right'
  ctx.fillText('使用 "摸" / "pet <模板名> [@目标]" 生成', width - pad, headerH / 2 + 4)
  ctx.textAlign = 'left'

  for (let i = 0; i < visible.length; i++) {
    const tpl = visible[i]
    const col = i % cols
    const row = Math.floor(i / cols)
    const x = pad + col * (cardW + gap)
    const y = headerH + pad + row * (cardH + gap)

    // Card background
    ctx.fillStyle = '#ffffff'
    ctx.beginPath()
    ctx.roundRect(x, y, cardW, cardH, 10)
    ctx.fill()

    // Thumbnail
    const thumbSize = 68
    const thumbX = x + 10
    const thumbY = y + 10
    ctx.fillStyle = '#eef0f3'
    ctx.beginPath()
    ctx.roundRect(thumbX, thumbY, thumbSize, thumbSize, 8)
    ctx.fill()

    const imgPath = findPreviewImagePath(tpl)
    if (imgPath) {
      try {
        const img = await loadImage(fs.readFileSync(imgPath))
        const scale = Math.min(thumbSize / img.width, thumbSize / img.height)
        const dw = img.width * scale
        const dh = img.height * scale
        ctx.drawImage(img, thumbX + (thumbSize - dw) / 2, thumbY + (thumbSize - dh) / 2, dw, dh)
      } catch {
        // ignore broken thumbnail
      }
    }

    // Text info
    const textX = thumbX + thumbSize + 12
    const maxTextW = cardW - thumbSize - 32
    ctx.fillStyle = '#1f2329'
    ctx.font = `bold 16px ${FALLBACK_FONT}`
    ctx.fillText(tpl.id, textX, y + 30, maxTextW)

    const aliases = (tpl.metadata.alias ?? []).slice(0, 3).join(' / ')
    ctx.fillStyle = '#646a73'
    ctx.font = `13px ${FALLBACK_FONT}`
    ctx.fillText(aliases || (tpl.type === 'gif' ? 'GIF 模板' : '静态模板'), textX, y + 58, maxTextW)
  }

  const buf = await canvas.encode('png')
  try {
    // Clean old cache files
    for (const f of fs.readdirSync(cacheDir)) {
      if (f.startsWith('preview-') && f.endsWith('.png')) {
        fs.unlinkSync(path.join(cacheDir, f))
      }
    }
    fs.writeFileSync(cacheFile, buf)
  } catch {
    // ignore cache write error
  }
  return buf
}

export function formatTemplateListText(templates: PetpetTemplate[], disabledIds?: Set<string>): string[] {
  const visible = templates
    .filter((t) => !t.metadata.hidden)
    .sort((a, b) => a.id.localeCompare(b.id))

  if (visible.length === 0) return ['暂无可用模板，请先执行 pet.update 下载模板或配置本地模板目录。']

  const groups = new Map<string, string[]>()
  for (const tpl of visible) {
    const first = (tpl.id[0] ?? '#').toUpperCase()
    const key = /[A-Z]/.test(first) ? first : '#'
    if (!groups.has(key)) groups.set(key, [])
    const aliases = tpl.metadata.alias?.length ? ` (${tpl.metadata.alias.join('、')})` : ''
    const mark = disabledIds?.has(tpl.id) ? ' [已禁用]' : ''
    groups.get(key)!.push(`${tpl.id}${aliases}${mark}`)
  }

  const pages: string[] = []
  let curr = `共 ${visible.length} 个模板：\n`
  for (const [letter, items] of groups.entries()) {
    const section = `\n[${letter}] ${items.join(' | ')}`
    if (curr.length + section.length > 1400) {
      pages.push(curr.trim())
      curr = section.trimStart()
    } else {
      curr += section
    }
  }
  if (curr.trim()) pages.push(curr.trim())
  return pages
}
