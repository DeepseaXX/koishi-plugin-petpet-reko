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
>
> **QQ 官方机器人提示**：若在群设置「机器人可获取的群聊消息范围」中未设为「获取群内全部消息」（即仅通过 \`@机器人\` 触发），QQ 官方网关不会下发后续 \`@其他用户\` 的信息，此时 \`@其他人\` 会回退为发送者自己的头像；请开启「获取群内全部消息」后不带 \`@机器人\` 直接发送指令，或改用直接发图 / 引用带图消息。

### 指令说明

| 指令 | 别名 | 权限 | 说明 |
| --- | --- | --- | --- |
| \`pet [模板] [...目标]\` | \`表情\`、\`petpet\` | 所有人 | 生成表情包；不带参数时按配置发送模板列表/预览图/随机表情；可用 \`-t "文本"\` 指定文字（多段用 \`\\|\` 分隔） |
| \`pet.on <目标>\` | \`开启\` | 群管 / 管理员 | 在本群开启指定模板，或开关 \`all\` / \`at\` / \`image\` / \`command\` / \`command_head\` |
| \`pet.off <目标>\` | \`关闭\`、\`禁用\` | 群管 / 管理员 | 在本群禁用指定模板，或开关 \`all\` / \`at\` / \`image\` / \`command\` / \`command_head\` |
| \`pet.prob <概率>\` | \`概率\` | 群管 / 管理员 | 设置本群「戳一戳」随机触发表情的概率（支持 \`0~1\` 或 \`0%~100%\`） |
| \`pet.cooldown <毫秒>\` | \`冷却\` | 群管 / 管理员 | 设置本群触发冷却时间（单位：毫秒） |
| \`pet.reload\` | \`重载\` | 3 级权限 | 热重载本地与缓存目录中的模板与字体 |
| \`pet.update [-f]\` | \`更新\` | 3 级权限 | 从远程仓库增量同步模板与字体；加 \`-f\` 强制按 MD5 校验并覆盖拉取 |
| \`pet.list [-i|-w]\` | \`模板列表\` | 所有人 | 查看当前仓库状态（本地/远程/混合）及模板与别名列表；\`-i\` 图片渲染（需 puppeteer），\`-w\` 纯文本 |
| \`pet.info <模板>\` | \`模板信息\`、\`模板详情\` | 所有人 | 查看指定模板的别名、收图数量、是否接受文本及来源信息 |
| \`pet.use <模板> [...目标]\` | \`模板\` | 所有人 | 强制按模板名匹配并生成表情（避免与 \`list\` / \`info\` 等子命令重名冲突） |
`.trim()

export const inject = {
  optional: ['database', 'puppeteer'],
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
