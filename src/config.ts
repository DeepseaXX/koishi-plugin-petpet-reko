import { Schema } from 'koishi'
import type { TemplateMetadata } from './core/types'
import type { UpdateMode } from './service/updater'

export type ReplyType = 'TEMPLATE' | 'RANDOM' | 'TEXT' | 'FORWARD_TEXT'

export type ListReplyType = 'TEXT' | 'IMAGE'

export interface PetpetConfig {
  // 基础与触发
  commandName: string
  enableKeywordTrigger: boolean
  keyCommandHead: string
  defaultReplyType: ReplyType
  listDefaultReplyType: ListReplyType
  defaultTemplate: string
  quotePlainTextAsTarget: boolean

  // 互动与限制
  nudgeProbability: number
  respondSelfNudge: boolean
  userCooldownTime: number
  groupCooldownTime: number
  inCoolDownMessage: string
  disabledTemplates: string[]
  imageCachePoolSize: number

  // 渲染与画质
  defaultFontFamily: string
  gifQuality: number
  gifMaxSize: number

  // 模板源与同步
  dataDir: string
  extraTemplateDirs: string[]
  autoUpdate: boolean
  updateIntervalMinutes: number
  updateMode: UpdateMode
  repositoryUrls: string[]
  downloadConcurrency: number
  metadataOverrides: Record<string, Partial<TemplateMetadata>>
}

export const Config: Schema<PetpetConfig> = Schema.intersect([
  Schema.object({
    commandName: Schema.string().default('pet').description('主指令名称（同时支持别名“表情”、“petpet”）。'),
    enableKeywordTrigger: Schema.boolean().default(true).description('是否启用免前缀关键词直发（如直接发送“摸 @某人”或“@某人 舔屏”）。'),
    keyCommandHead: Schema.string().default('').description('关键词直发时的可选触发前缀（留空表示直接匹配模板名/别名）。'),
    defaultReplyType: Schema.union([
      Schema.const('TEMPLATE' as const).description('瀑布流预览大图'),
      Schema.const('FORWARD_TEXT' as const).description('合并转发文本（官方 QQ 自动降级）'),
      Schema.const('TEXT' as const).description('分组纯文本列表'),
      Schema.const('RANDOM' as const).description('直接随机生成一张表情'),
    ]).default('TEMPLATE').description('仅输入主指令不带模板名时的默认回复方式。'),
    listDefaultReplyType: Schema.union([
      Schema.const('TEXT' as const).description('纯文本列表（支持合并转发）'),
      Schema.const('IMAGE' as const).description('Puppeteer 渲染图片（需安装 puppeteer，不可用时自动降级为文本）'),
    ]).default('TEXT').description('执行 pet list / pet.list 且未指定 -i / -w 选项时的默认回复方式。'),
    defaultTemplate: Schema.string().default('').description('仅输入主指令时直接使用的指定模板（留空则按默认回复方式处理）。'),
    quotePlainTextAsTarget: Schema.boolean().default(true).description('回复纯文本消息且未 @ 他人时，自动将被回复者作为目标头像。'),
  }).description('基础与触发（QQ 官方机器人需在群设置开启「获取群内全部消息」且不 @机器人 直接发送，才能稳定获取 @其他用户 的头像）'),

  Schema.object({
    nudgeProbability: Schema.number().min(0).max(1).step(0.05).default(0.3).description('戳一戳触发随机表情的默认概率（0~1）。'),
    respondSelfNudge: Schema.boolean().default(false).description('是否响应机器人自身发出的戳一戳事件。'),
    userCooldownTime: Schema.number().min(0).default(1000).description('单用户触发冷却时间（毫秒）。'),
    groupCooldownTime: Schema.number().min(0).default(0).description('单群/频道全局冷却时间（毫秒）。'),
    inCoolDownMessage: Schema.string().default('').description('冷却中提示文案（支持 {sec} 占位符，留空则静默忽略）。'),
    disabledTemplates: Schema.array(Schema.string()).default([]).description('全局禁用的模板 ID 列表。'),
    imageCachePoolSize: Schema.number().min(64).max(10000).default(2048).description('最近消息图片 URL 的 LRU 缓存池容量（用于引用回复取图）。'),
  }).description('互动与限制'),

  Schema.object({
    defaultFontFamily: Schema.string().default('MiSans').description('默认字体族名称（需位于字体目录或系统已安装）。'),
    gifQuality: Schema.number().min(1).max(30).default(10).description('GIF 编码质量参数（1-30）。'),
    gifMaxSize: Schema.number().min(0).default(480).description('GIF 输出最大宽高限制（像素，超过则等比缩放；0 表示不限制）。'),
  }).description('渲染与画质'),

  Schema.object({
    dataDir: Schema.string()
      .default('data/petpet-reko')
      .description('模板、字体与预览缓存的数据根目录（相对 Koishi baseDir 或绝对路径）。若网络无法直连 GitHub，可手动下载模板压缩包，将里面的 templates/ 与 fonts/ 解压到此目录下。'),
    extraTemplateDirs: Schema.array(Schema.string())
      .default([])
      .description('额外本地模板目录列表（优先级高于远程缓存）。网络不通时也可将手动下载解压后的模板目录（支持直接填写仓库根目录或其中的 templates 目录）填在这里，保存并发送 pet.reload 即可加载。'),
    autoUpdate: Schema.boolean()
      .default(true)
      .description('网络通畅时在插件启动后自动从远程仓库检查并增量下载模板与字体，无需手动干预；如完全使用离线本地模板可关闭此项。'),
    updateIntervalMinutes: Schema.number()
      .min(0)
      .step(10)
      .default(360)
      .description('定时检查并拉取远程新模板的间隔（单位：分钟，0 表示仅启动时与手动 pet.update 时拉取）。'),
    updateMode: Schema.union([
      Schema.const('full_check' as const).description('full_check（下载新增模板并检查已有更新）'),
      Schema.const('full_update' as const).description('full_update（自动覆盖更新所有有变动的模板）'),
      Schema.const('new_only_update' as const).description('new_only_update（仅下载本地缺失的新模板）'),
    ]).default('full_check').description('远程模板同步模式。'),
    repositoryUrls: Schema.array(Schema.string())
      .default([
        'https://raw.githubusercontent.com/DeepseaXX/petpet-templates/main/',
        'https://raw.githubusercontent.com/Dituon/petpet-templates/main/',
      ])
      .description('远程模板仓库基础 URL 列表（按顺序优先尝试；若拉取失败可配合 Koishi 的 proxy-agent 插件或在此填入可访问的镜像地址）。'),
    downloadConcurrency: Schema.number().min(1).max(16).default(8).description('远程同步文件时的并发下载数。'),
    metadataOverrides: Schema.dict(Schema.any()).default({}).description('按模板 ID 覆盖元数据（如 alias、inRandomList、hidden）。'),
  }).description('模板源与同步（网络通畅会自动拉取；网络不通请参考下方目录配置手动导入）'),
])
