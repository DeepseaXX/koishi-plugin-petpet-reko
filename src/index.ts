import path from 'node:path'
import type { Context } from 'koishi'
import { registerPetpetHandlers } from './bot/handlers'
import { Config, type PetpetConfig } from './config'
import zhCN from './locales/zh-CN'
import { PetpetService } from './service/service'

export const name = 'petpet-reko'

export const inject = {
  optional: ['database'],
}

export * from './config'
export * from './core/types'
export { PetpetService } from './service/service'

export function apply(ctx: Context, config: PetpetConfig): void {
  ctx.i18n.define('zh-CN', zhCN)
  ctx.i18n.define('zh', zhCN)

  const dataDir = path.isAbsolute(config.dataDir)
    ? config.dataDir
    : path.resolve(ctx.baseDir, config.dataDir)

  const service = new PetpetService(ctx, {
    dataDir,
    extraTemplateDirs: config.extraTemplateDirs,
    repositoryUrls: config.repositoryUrls,
    autoUpdate: config.autoUpdate,
    updateMode: config.updateMode,
    downloadConcurrency: config.downloadConcurrency,
    disabledTemplates: config.disabledTemplates,
    defaultFontFamily: config.defaultFontFamily,
    gifQuality: config.gifQuality,
    gifMaxSize: config.gifMaxSize,
    metadataOverrides: config.metadataOverrides,
  })

  registerPetpetHandlers(ctx, service, config)
}
