import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import type { Context } from 'koishi'
import type { PetpetTemplate } from '../core/types'
import type { RepositoryStatus } from './service'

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

function getGroupLetter(id: string): string {
  const first = (id[0] ?? '#').toUpperCase()
  return /[A-Z]/.test(first) ? first : '#'
}

function estimateProportionalWidth(text: string): number {
  let width = 0
  for (const ch of text) {
    if (ch >= '\u4e00' && ch <= '\u9fff') {
      width += 2.6
    } else if ('iljftI1|!.,:;'.includes(ch)) {
      width += 0.9
    } else if ('mwMW_@#%&'.includes(ch)) {
      width += 2.4
    } else {
      width += 1.7
    }
  }
  return width
}

function padForProportionalFont(id: string, targetVisualWidth: number): string {
  const w = estimateProportionalWidth(id)
  const spaceCount = Math.max(2, Math.round(targetVisualWidth - w))
  return `${id}${' '.repeat(spaceCount)}`
}

export function formatTemplateListText(
  templates: PetpetTemplate[],
  disabledIds?: Set<string>,
  header?: string,
): string[] {
  const visible = templates
    .filter((t) => !t.metadata.hidden)
    .sort((a, b) => a.id.localeCompare(b.id))

  if (visible.length === 0) {
    const emptyMsg = '暂无可用模板，请先执行 pet.update 下载模板或配置本地模板目录。'
    return [header ? `${header}\n${emptyMsg}` : emptyMsg]
  }

  const MAX_ITEMS_PER_PAGE = 35
  const MAX_CHARS_PER_PAGE = 1200

  // Split visible templates into balanced pages
  const chunks: PetpetTemplate[][] = []
  let currChunk: PetpetTemplate[] = []
  let currChars = 0

  for (const tpl of visible) {
    const estLineLen = tpl.id.length + (tpl.metadata.alias?.join(', ').length ?? 0) + 18
    if (
      currChunk.length > 0 &&
      (currChunk.length >= MAX_ITEMS_PER_PAGE || currChars + estLineLen > MAX_CHARS_PER_PAGE)
    ) {
      chunks.push(currChunk)
      currChunk = []
      currChars = 0
    }
    currChunk.push(tpl)
    currChars += estLineLen
  }
  if (currChunk.length > 0) {
    chunks.push(currChunk)
  }

  return chunks.map((chunk, pageIdx) => {
    // Cap alignment width so unusually long IDs don't push short IDs too far right
    const widths = chunk.map((t) => estimateProportionalWidth(t.id))
    const targetVisualWidth = Math.min(26, Math.max(16, ...widths.map((w) => (w <= 22 ? w + 2 : 0))))
    const firstLetter = getGroupLetter(chunk[0].id)
    const lastLetter = getGroupLetter(chunk[chunk.length - 1].id)
    const rangeLabel = firstLetter === lastLetter ? firstLetter : `${firstLetter} - ${lastLetter}`

    const lines = chunk.map((tpl) => {
      const paddedId = padForProportionalFont(tpl.id, targetVisualWidth)
      const aliases = tpl.metadata.alias?.length ? tpl.metadata.alias.join(', ') : ''
      const mark = disabledIds?.has(tpl.id) ? ' [已禁用]' : ''
      return `> ${paddedId}${aliases}${mark}`.trimEnd()
    })

    const body = `模板范围 ${rangeLabel}:\n${lines.join('\n')}`
    if (pageIdx === 0) {
      const prefix = header ? `${header}\n共 ${visible.length} 个模板：` : `共 ${visible.length} 个模板：`
      return `${prefix}\n\n${body}`
    }
    return body
  })
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function buildTemplateListHtml(
  templates: PetpetTemplate[],
  repoStatus: RepositoryStatus,
  disabledIds?: Set<string>,
): string {
  const visible = templates
    .filter((t) => !t.metadata.hidden)
    .sort((a, b) => a.id.localeCompare(b.id))

  const groups = new Map<string, PetpetTemplate[]>()
  for (const tpl of visible) {
    const letter = getGroupLetter(tpl.id)
    if (!groups.has(letter)) groups.set(letter, [])
    groups.get(letter)!.push(tpl)
  }

  const modeConfig =
    repoStatus.mode === 'hybrid'
      ? { label: '混合模式（远程 + 本地）', cls: 'badge-hybrid' }
      : repoStatus.mode === 'remote'
        ? { label: '远程模式', cls: 'badge-remote' }
        : { label: '本地模式', cls: 'badge-local' }

  const metaParts: string[] = []
  if (repoStatus.mode !== 'local') {
    const url = repoStatus.lastSyncUrl || repoStatus.repositoryUrls[0]
    if (url) metaParts.push(`远程源: ${url}`)
  }
  if (repoStatus.extraTemplateDirs.length > 0) {
    metaParts.push(`本地额外目录: ${repoStatus.extraTemplateDirs.length} 个`)
  }
  if (repoStatus.lastSyncError) {
    metaParts.push(`最近同步异常: ${repoStatus.lastSyncError}`)
  }
  const disabledCount = visible.filter((t) => disabledIds?.has(t.id)).length
  const subtitle = `共 ${visible.length} 个模板${disabledCount > 0 ? ` · 本群已禁用 ${disabledCount} 个` : ''}`

  const sectionsHtml = [...groups.entries()]
    .map(([letter, items]) => {
      const cardsHtml = items
        .map((tpl) => {
          const isDisabled = Boolean(disabledIds?.has(tpl.id))
          const aliases = tpl.metadata.alias?.length
            ? tpl.metadata.alias.map((a) => escapeHtml(a)).join(' · ')
            : '无别名'
          const typeBadge = tpl.type === 'gif' ? '<span class="tag tag-gif">GIF</span>' : ''
          const disabledBadge = isDisabled ? '<span class="tag tag-off">已禁用</span>' : ''
          return `
            <div class="card${isDisabled ? ' card-disabled' : ''}">
              <div class="card-top">
                <span class="tpl-id">${escapeHtml(tpl.id)}</span>
                <span class="tags">${typeBadge}${disabledBadge}</span>
              </div>
              <div class="tpl-alias">${aliases}</div>
            </div>
          `
        })
        .join('')

      return `
        <section class="group">
          <div class="group-header">
            <span class="group-letter">${escapeHtml(letter)}</span>
            <span class="group-count">${items.length}</span>
          </div>
          <div class="grid">${cardsHtml}</div>
        </section>
      `
    })
    .join('')

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 1080px;
    background: #f3f5f8;
    color: #1f2329;
    font-family: "MiSans", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", -apple-system, sans-serif;
    padding: 28px;
  }
  .header {
    background: #ffffff;
    border: 1px solid #e5e7eb;
    border-radius: 16px;
    padding: 22px 26px;
    margin-bottom: 20px;
    box-shadow: 0 2px 10px rgba(15, 23, 42, 0.04);
  }
  .header-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 16px;
  }
  .title {
    font-size: 26px;
    font-weight: 700;
    letter-spacing: -0.01em;
    color: #111827;
  }
  .subtitle {
    margin-top: 6px;
    font-size: 14px;
    color: #6b7280;
  }
  .repo-badge {
    display: inline-flex;
    align-items: center;
    padding: 6px 14px;
    border-radius: 999px;
    font-size: 13px;
    font-weight: 600;
    white-space: nowrap;
  }
  .badge-remote { background: #e8f3ff; color: #1677ff; }
  .badge-local { background: #fff7e6; color: #d46b08; }
  .badge-hybrid { background: #f5edff; color: #722ed1; }
  .header-meta {
    margin-top: 12px;
    padding-top: 12px;
    border-top: 1px dashed #e5e7eb;
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    font-size: 12.5px;
    color: #6b7280;
  }
  .hint code {
    background: #f3f4f6;
    color: #374151;
    padding: 2px 6px;
    border-radius: 5px;
    font-family: "JetBrains Mono", "Cascadia Mono", Consolas, monospace;
    font-size: 12px;
  }
  .group { margin-bottom: 18px; }
  .group-header {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 10px;
    padding-left: 4px;
  }
  .group-letter {
    font-size: 16px;
    font-weight: 700;
    color: #1f2329;
  }
  .group-count {
    font-size: 12px;
    font-weight: 600;
    color: #6b7280;
    background: #e5e7eb;
    padding: 1px 8px;
    border-radius: 999px;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px;
  }
  .card {
    background: #ffffff;
    border: 1px solid #e5e7eb;
    border-radius: 12px;
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .card-disabled {
    background: #f9fafb;
    opacity: 0.65;
  }
  .card-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
  }
  .tpl-id {
    font-family: "JetBrains Mono", "Cascadia Mono", Consolas, monospace;
    font-size: 14px;
    font-weight: 700;
    color: #111827;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tags {
    display: inline-flex;
    gap: 4px;
    flex-shrink: 0;
  }
  .tag {
    font-size: 10.5px;
    font-weight: 600;
    padding: 1px 6px;
    border-radius: 5px;
  }
  .tag-gif { background: #eef2ff; color: #4f46e5; }
  .tag-off { background: #fee2e2; color: #dc2626; }
  .tpl-alias {
    font-size: 12.5px;
    color: #4b5563;
    line-height: 1.45;
    word-break: break-word;
  }
  .empty {
    background: #ffffff;
    border-radius: 14px;
    padding: 40px;
    text-align: center;
    color: #6b7280;
    font-size: 15px;
  }
  .footer {
    margin-top: 8px;
    text-align: right;
    font-size: 12px;
    color: #9ca3af;
  }
</style>
</head>
<body>
  <header class="header">
    <div class="header-top">
      <div>
        <div class="title">Petpet 模板列表</div>
        <div class="subtitle">${escapeHtml(subtitle)}</div>
      </div>
      <span class="repo-badge ${modeConfig.cls}">${escapeHtml(modeConfig.label)}</span>
    </div>
    <div class="header-meta">
      <div class="hint">发送 <code>pet &lt;模板名&gt; [@目标]</code> 生成 · <code>pet info &lt;模板名&gt;</code> 查看收图与文本要求</div>
      ${metaParts.length ? `<div>${escapeHtml(metaParts.join(' · '))}</div>` : ''}
    </div>
  </header>
  ${visible.length > 0 ? sectionsHtml : '<div class="empty">暂无可用模板，请执行 pet.update 或配置本地模板目录。</div>'}
  <footer class="footer">petpet-reko · Puppeteer 渲染</footer>
</body>
</html>`
}

interface PuppeteerPageLike {
  setViewport(opts: { width: number; height: number; deviceScaleFactor?: number }): Promise<void>
  setContent(html: string, opts?: { waitUntil?: string }): Promise<void>
  screenshot(opts?: { type?: 'png'; fullPage?: boolean }): Promise<Buffer | Uint8Array>
  close(): Promise<void>
}

interface PuppeteerLike {
  page?: () => Promise<PuppeteerPageLike>
}

export async function renderTemplateListWithPuppeteer(
  ctx: Context,
  templates: PetpetTemplate[],
  repoStatus: RepositoryStatus,
  disabledIds?: Set<string>,
): Promise<Buffer | null> {
  const puppeteer = (ctx as unknown as { puppeteer?: PuppeteerLike }).puppeteer
  if (!puppeteer || typeof puppeteer.page !== 'function') {
    return null
  }

  const html = buildTemplateListHtml(templates, repoStatus, disabledIds)
  const page = await puppeteer.page()
  try {
    await page.setViewport({ width: 1080, height: 800, deviceScaleFactor: 2 })
    await page.setContent(html, { waitUntil: 'load' })
    const raw = await page.screenshot({ type: 'png', fullPage: true })
    return Buffer.from(raw)
  } finally {
    await page.close().catch(() => {})
  }
}
