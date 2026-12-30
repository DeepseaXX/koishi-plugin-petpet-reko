import fs from 'node:fs'
import path from 'node:path'
import { Context, Service } from 'koishi'
import { loadTemplateFromDir } from '../core/old-converter'
import { renderTemplate } from '../core/renderer'
import type { PetpetTemplate, RenderInput, RenderResult, TemplateMetadata } from '../core/types'
import { FontManager } from './font-manager'
import { formatTemplateListText, renderTemplatePreviewGrid } from './preview'
import { TemplateUpdater, type UpdateMode, type UpdateSummary } from './updater'

declare module 'koishi' {
  interface Context {
    petpet: PetpetService
  }
}

export interface PetpetServiceOptions {
  dataDir: string
  extraTemplateDirs: string[]
  repositoryUrls: string[]
  autoUpdate: boolean
  updateIntervalMinutes?: number
  updateMode: UpdateMode
  downloadConcurrency: number
  disabledTemplates: string[]
  defaultFontFamily: string
  gifQuality: number
  gifMaxSize: number
  metadataOverrides: Record<string, Partial<TemplateMetadata>>
}

export class PetpetService extends Service {
  private templates = new Map<string, PetpetTemplate>()
  private aliasIndex = new Map<string, string>() // lowercase key/alias -> template id
  private fontManager = new FontManager()
  private updater: TemplateUpdater
  private updatingPromise: Promise<UpdateSummary> | null = null

  constructor(
    ctx: Context,
    private options: PetpetServiceOptions,
  ) {
    super(ctx, 'petpet', true)
    this.updater = new TemplateUpdater(ctx)
  }

  get templatesDir(): string {
    return path.join(this.options.dataDir, 'templates')
  }

  get fontsDir(): string {
    return path.join(this.options.dataDir, 'fonts')
  }

  get cacheDir(): string {
    return path.join(this.options.dataDir, 'cache')
  }

  async start(): Promise<void> {
    fs.mkdirSync(this.options.dataDir, { recursive: true })
    fs.mkdirSync(this.templatesDir, { recursive: true })
    fs.mkdirSync(this.fontsDir, { recursive: true })
    fs.mkdirSync(this.cacheDir, { recursive: true })

    this.reload()

    if (this.options.autoUpdate) {
      const runAutoUpdate = () => {
        this.updateFromRemote()
          .then((summary) => {
            if (this.templates.size === 0 && summary.errors.length > 0) {
              this.ctx.logger('petpet-reko').warn(
                '当前未加载到任何模板且远程同步失败。若网络无法直连 GitHub，可配置 Koishi proxy-agent 代理，或手动下载模板包解压至 %s（或填入 extraTemplateDirs）后执行 pet.reload。',
                this.options.dataDir,
              )
            }
          })
          .catch((err) => {
            this.ctx.logger('petpet-reko').warn('Auto-update failed: %s', (err as Error).message)
            if (this.templates.size === 0) {
              this.ctx.logger('petpet-reko').warn(
                '当前未加载到任何模板。若网络不通，请手动下载模板包解压至 %s（或填入 extraTemplateDirs）后执行 pet.reload。',
                this.options.dataDir,
              )
            }
          })
      }

      this.ctx.setTimeout(runAutoUpdate, 1000)

      const intervalMin = this.options.updateIntervalMinutes ?? 0
      if (intervalMin > 0) {
        this.ctx.setInterval(runAutoUpdate, intervalMin * 60 * 1000)
      }
    }
  }

  reload(): { templateCount: number; fontCount: number } {
    this.templates.clear()
    this.aliasIndex.clear()

    let fontCount = this.fontManager.scanDirectory(this.fontsDir)

    const disabled = new Set(this.options.disabledTemplates)

    const loadSingleTemplate = (id: string, tplDir: string) => {
      try {
        const tpl = loadTemplateFromDir(id, tplDir)
        if (!tpl) return false

        const override = this.options.metadataOverrides[tpl.id]
        if (override) {
          tpl.metadata = { ...tpl.metadata, ...override }
        }
        if (disabled.has(tpl.id)) {
          tpl.metadata.hidden = true
        }

        this.templates.set(tpl.id, tpl)
        return true
      } catch (err) {
        this.ctx.logger('petpet-reko').warn('Failed to load template %s: %s', id, (err as Error).message)
        return false
      }
    }

    const scanTemplatesDir = (root: string, depth = 0) => {
      const resolvedRoot = path.resolve(root)
      if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) return

      // 兼容直接填写单个模板目录的情况
      if (loadSingleTemplate(path.basename(resolvedRoot), resolvedRoot)) {
        return
      }

      // 扫描当前目录下的 fonts 子目录
      const localFonts = path.join(resolvedRoot, 'fonts')
      if (fs.existsSync(localFonts)) {
        fontCount += this.fontManager.scanDirectory(localFonts)
      }

      // 兼容直接填写解压后的仓库根目录（如 petpet-templates-main）
      const nestedTemplates = path.join(resolvedRoot, 'templates')
      if (depth === 0 && fs.existsSync(nestedTemplates) && fs.statSync(nestedTemplates).isDirectory()) {
        scanTemplatesDir(nestedTemplates, depth + 1)
      }

      const entries = fs.readdirSync(resolvedRoot, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name === 'fonts' || entry.name === 'templates' || entry.name.startsWith('.')) {
          continue
        }
        const tplDir = path.join(resolvedRoot, entry.name)
        const loaded = loadSingleTemplate(entry.name, tplDir)
        // 兼容用户把整个仓库压缩包（如 petpet-templates-main）误放进 data/petpet-reko/templates/ 下
        if (!loaded && depth === 0) {
          const innerTemplates = path.join(tplDir, 'templates')
          if (fs.existsSync(innerTemplates) && fs.statSync(innerTemplates).isDirectory()) {
            const innerFonts = path.join(tplDir, 'fonts')
            if (fs.existsSync(innerFonts)) {
              fontCount += this.fontManager.scanDirectory(innerFonts)
            }
            scanTemplatesDir(innerTemplates, depth + 1)
          }
        }
      }
    }

    const dirsToScan: string[] = [this.templatesDir, ...this.options.extraTemplateDirs.filter(Boolean)]
    for (const dir of dirsToScan) {
      scanTemplatesDir(dir, 0)
    }

    // Build alias index
    for (const tpl of this.templates.values()) {
      this.aliasIndex.set(tpl.id.toLowerCase(), tpl.id)
      for (const al of tpl.metadata.alias ?? []) {
        const key = al.trim().toLowerCase()
        if (key && !this.aliasIndex.has(key)) {
          this.aliasIndex.set(key, tpl.id)
        }
      }
    }

    this.ctx.logger('petpet-reko').info('Loaded %d templates (%d aliases), %d fonts', this.templates.size, this.aliasIndex.size, fontCount)
    return { templateCount: this.templates.size, fontCount }
  }

  async updateFromRemote(force = false): Promise<UpdateSummary> {
    if (this.updatingPromise) {
      return this.updatingPromise
    }
    this.updatingPromise = (async () => {
      try {
        const summary = await this.updater.update({
          repositoryUrls: this.options.repositoryUrls,
          templatesDir: this.templatesDir,
          fontsDir: this.fontsDir,
          updateMode: force ? 'full_update' : this.options.updateMode,
          excludeTemplates: new Set(this.options.disabledTemplates),
          concurrency: this.options.downloadConcurrency,
        })
        this.reload()
        return summary
      } finally {
        this.updatingPromise = null
      }
    })()
    return this.updatingPromise
  }

  getTemplate(nameOrAlias: string): PetpetTemplate | undefined {
    const key = nameOrAlias.trim().toLowerCase()
    const id = this.aliasIndex.get(key)
    return id ? this.templates.get(id) : undefined
  }

  matchTemplatePrefix(
    input: string,
    minKeyLength = 1,
  ): { template: PetpetTemplate; matchedKey: string; rest: string } | undefined {
    const trimmed = input.trim()
    if (!trimmed) return undefined
    const low = trimmed.toLowerCase()

    let bestKey = ''
    let bestId = ''
    for (const [key, id] of this.aliasIndex.entries()) {
      if (key.length < minKeyLength || key.length <= bestKey.length) continue
      if (low.startsWith(key)) {
        bestKey = key
        bestId = id
      }
    }

    if (!bestId) return undefined
    const template = this.templates.get(bestId)
    if (!template) return undefined
    return {
      template,
      matchedKey: bestKey,
      rest: trimmed.slice(bestKey.length).trim(),
    }
  }

  listTemplates(): PetpetTemplate[] {
    return [...this.templates.values()]
  }

  getRandomTemplate(excludeIds?: Set<string>): PetpetTemplate | undefined {
    const pool = [...this.templates.values()].filter((t) => {
      if (t.metadata.hidden) return false
      const inRand = t.metadata.inRandomList ?? t.metadata.in_random_list ?? true
      if (!inRand) return false
      if (excludeIds?.has(t.id)) return false
      return true
    })
    if (pool.length === 0) return undefined
    return pool[Math.floor(Math.random() * pool.length)]
  }

  async render(nameOrAlias: string, input: RenderInput): Promise<RenderResult> {
    const tpl = this.getTemplate(nameOrAlias)
    if (!tpl) {
      throw new Error(`Template not found: ${nameOrAlias}`)
    }
    return renderTemplate(tpl, {
      ...input,
      defaultFontFamily: input.defaultFontFamily ?? this.options.defaultFontFamily,
      gifQuality: input.gifQuality ?? this.options.gifQuality,
      gifMaxSize: input.gifMaxSize ?? this.options.gifMaxSize,
    })
  }

  async getPreviewImage(): Promise<Buffer> {
    return renderTemplatePreviewGrid(this.listTemplates(), this.cacheDir)
  }

  getListText(disabledIds?: Set<string>): string[] {
    return formatTemplateListText(this.listTemplates(), disabledIds)
  }
}
