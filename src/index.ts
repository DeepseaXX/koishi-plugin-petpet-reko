import path from 'node:path'
import type { Context } from 'koishi'
import { registerPetpetHandlers } from './bot/handlers'
import { Config, type PetpetConfig } from './config'
import zhCN from './locales/zh-CN'
import { PetpetService } from './service/service'

export const name = 'petpet-reko'

export const usage = `
基于 \`@napi-rs/canvas\` 原生渲染的零浏览器依赖摸摸头 / 表情包生成插件（重构自 Dituon/petpet）。

- **GitHub 仓库**：[DeepseaXX/koishi-plugin-petpet-reko](https://github.com/DeepseaXX/koishi-plugin-petpet-reko)
- **npm 包地址**：[@deepseaxx/koishi-plugin-petpet-reko](https://www.npmjs.com/package/@deepseaxx/koishi-plugin-petpet-reko)

> 首次启动默认会从远程仓库自动增量拉取模板与字体至 \`data/petpet-reko/\`；若服务器无法直连 GitHub，可配合 \`proxy-agent\`、填写镜像源或配置 \`extraTemplateDirs\` 挂载本地模板目录后执行 \`pet.reload\`。
`.trim()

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
    updateIntervalMinutes: config.updateIntervalMinutes,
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
