import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Context } from 'koishi'

export interface UpdateIndexFontElement {
  md5: string
  size?: number
  name?: string[]
}

export interface UpdateIndexTemplateElement {
  type: 'template' | 'script'
  metadata?: Record<string, unknown>
  resource?: Record<string, string>
  dependentFonts?: string[]
  size?: number
}

export interface UpdateIndex {
  templatesPath?: string
  templates?: Record<string, UpdateIndexTemplateElement>
  fontsPath?: string
  fonts?: Record<string, UpdateIndexFontElement>
}

export type UpdateMode = 'full_update' | 'full_check' | 'new_only_update'

export interface UpdaterOptions {
  repositoryUrls: string[]
  templatesDir: string
  fontsDir: string
  updateMode: UpdateMode
  excludeTemplates?: Set<string>
  concurrency?: number
}

export interface UpdateSummary {
  sourceUrl: string
  downloadedTemplates: string[]
  updatedTemplates: string[]
  availableUpdates: string[]
  downloadedFonts: string[]
  errors: string[]
}

function md5File(filePath: string): string {
  const buf = fs.readFileSync(filePath)
  return crypto.createHash('md5').update(buf).digest('hex').toLowerCase()
}

function joinUrl(base: string, ...parts: string[]): string {
  let curr = base.endsWith('/') ? base : `${base}/`
  const segments = parts
    .flatMap((p) => p.split('/'))
    .map((s) => s.trim())
    .filter((s) => s && s !== '.')
  for (let i = 0; i < segments.length; i++) {
    const seg = encodeURIComponent(segments[i])
    curr = new URL(seg, curr).toString()
    if (!curr.endsWith('/') && i < segments.length - 1) {
      curr += '/'
    }
  }
  return curr
}

function resolveSafePath(rootDir: string, relPath: string): string {
  const root = path.resolve(rootDir)
  const target = path.resolve(root, relPath)
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error(`Unsafe path traversal detected: ${relPath}`)
  }
  return target
}

async function runPool<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>): Promise<void> {
  const limit = Math.max(1, concurrency)
  let idx = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const current = items[idx++]
      await worker(current)
    }
  })
  await Promise.all(runners)
}

export class TemplateUpdater {
  constructor(private ctx: Context) {}

  async update(opts: UpdaterOptions): Promise<UpdateSummary> {
    const summary: UpdateSummary = {
      sourceUrl: '',
      downloadedTemplates: [],
      updatedTemplates: [],
      availableUpdates: [],
      downloadedFonts: [],
      errors: [],
    }

    let index: UpdateIndex | null = null
    let activeBase = ''

    for (const repoUrl of opts.repositoryUrls) {
      const trimmed = repoUrl.trim()
      if (!trimmed) continue
      const indexUrl = joinUrl(trimmed, 'petpet-index.json')
      try {
        const raw = await this.ctx.http.get<UpdateIndex | string>(indexUrl, { timeout: 15000 })
        const res = typeof raw === 'string' ? (JSON.parse(raw) as UpdateIndex) : raw
        if (res && typeof res === 'object' && res.templates) {
          index = res
          activeBase = trimmed.endsWith('/') ? trimmed : `${trimmed}/`
          summary.sourceUrl = activeBase
          break
        }
        summary.errors.push(`Invalid index format (${indexUrl}): missing templates field`)
      } catch (err) {
        summary.errors.push(`Index fetch failed (${indexUrl}): ${(err as Error).message}`)
      }
    }

    if (!index || !index.templates) {
      throw new Error(`Failed to fetch petpet-index.json from any repository URL: ${summary.errors.join('; ')}`)
    }

    fs.mkdirSync(opts.templatesDir, { recursive: true })
    fs.mkdirSync(opts.fontsDir, { recursive: true })

    const concurrency = opts.concurrency ?? 8
    const templatesRelBase = index.templatesPath ?? './templates'
    const fontsRelBase = index.fontsPath ?? './templates/fonts'
    const neededFonts = new Set<string>()

    const templateEntries = Object.entries(index.templates)
    const tasks: (() => Promise<void>)[] = []

    for (const [id, tpl] of templateEntries) {
      if (opts.excludeTemplates?.has(id)) continue
      const tplDir = path.join(opts.templatesDir, id)
      const exists = fs.existsSync(tplDir)
      if (exists && opts.updateMode === 'new_only_update') continue

      const resources = Object.entries(tpl.resource ?? {})
      if (resources.length === 0) continue

      let hasDiff = false
      for (const [fileName, expectedMd5] of resources) {
        const targetFile = resolveSafePath(tplDir, fileName)
        if (!fs.existsSync(targetFile)) {
          hasDiff = true
        } else if (opts.updateMode !== 'new_only_update') {
          const localMd5 = md5File(targetFile)
          if (localMd5 !== expectedMd5.toLowerCase()) {
            hasDiff = true
          }
        }
      }

      if (!hasDiff) continue

      if (exists && opts.updateMode === 'full_check') {
        summary.availableUpdates.push(id)
        continue
      }

      for (const fontName of tpl.dependentFonts ?? []) {
        neededFonts.add(fontName)
      }

      tasks.push(async () => {
        fs.mkdirSync(tplDir, { recursive: true })
        for (const [fileName, expectedMd5] of resources) {
          const targetFile = resolveSafePath(tplDir, fileName)
          if (fs.existsSync(targetFile) && md5File(targetFile) === expectedMd5.toLowerCase()) {
            continue
          }
          const url = joinUrl(activeBase, templatesRelBase, id, fileName)
          try {
            const arrBuf = await this.ctx.http.get<ArrayBuffer>(url, {
              responseType: 'arraybuffer',
              timeout: 20000,
            })
            fs.mkdirSync(path.dirname(targetFile), { recursive: true })
            fs.writeFileSync(targetFile, Buffer.from(arrBuf))
          } catch (err) {
            summary.errors.push(`Download ${id}/${fileName}: ${(err as Error).message}`)
          }
        }
        if (exists) summary.updatedTemplates.push(id)
        else summary.downloadedTemplates.push(id)
      })
    }

    await runPool(tasks, concurrency, (fn) => fn())

    // Download missing fonts
    if (index.fonts) {
      const fontTasks: (() => Promise<void>)[] = []
      for (const [fontFile, fontMeta] of Object.entries(index.fonts)) {
        const targetFont = resolveSafePath(opts.fontsDir, fontFile)
        const need =
          neededFonts.size === 0 ||
          neededFonts.has(fontFile) ||
          (fontMeta.name ?? []).some((n) => neededFonts.has(n))
        if (!need && fs.existsSync(targetFont)) continue
        if (fs.existsSync(targetFont) && md5File(targetFont) === fontMeta.md5.toLowerCase()) {
          continue
        }
        fontTasks.push(async () => {
          const url = joinUrl(activeBase, fontsRelBase, fontFile)
          try {
            const arrBuf = await this.ctx.http.get<ArrayBuffer>(url, {
              responseType: 'arraybuffer',
              timeout: 30000,
            })
            fs.mkdirSync(path.dirname(targetFont), { recursive: true })
            fs.writeFileSync(targetFont, Buffer.from(arrBuf))
            summary.downloadedFonts.push(fontFile)
          } catch (err) {
            summary.errors.push(`Download font ${fontFile}: ${(err as Error).message}`)
          }
        })
      }
      await runPool(fontTasks, Math.min(4, concurrency), (fn) => fn())
    }

    return summary
  }
}
