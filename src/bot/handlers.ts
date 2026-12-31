import { h, type Context, type Session } from 'koishi'
import type { PetpetConfig } from '../config'
import { inspectTemplateRequirements } from '../core/inspect'
import type { PetpetService, RepositoryStatus } from '../service/service'
import { AvatarResolver, LruImagePool } from './avatar-resolver'
import { extractImagesFromElements, extractTargetsFromSession, parseSessionForPet, parseTextOption, sanitizeTemplateToken } from './parser'
import { isChannelAdmin, PermissionStore } from './permission-store'

export function registerPetpetHandlers(
  ctx: Context,
  service: PetpetService,
  config: PetpetConfig,
): void {
  const imagePool = new LruImagePool(config.imageCachePoolSize)
  const resolver = new AvatarResolver(ctx, imagePool)
  const perms = new PermissionStore(ctx, service.cacheDir.replace(/[\\/]cache$/, ''))

  // Cache incoming message images for quote fallback
  ctx.on('message', (session) => {
    if (!session.messageId || !session.elements?.length) return
    const urls = extractImagesFromElements(session.elements)
    if (urls.length > 0) {
      imagePool.set(session.messageId, urls)
    }
  })

  async function executeRenderAndSend(
    session: Session,
    templateName: string,
    opts: {
      atTargets: { id: string; name?: string }[]
      imageUrls: string[]
      quoteImageUrls: string[]
      quoteAuthorId?: string
      quoteAuthorName?: string
      extraTokens: string[]
      rawExtraText: string
    },
  ): Promise<boolean> {
    const tpl = service.getTemplate(templateName)
    if (!tpl) return false

    const chCfg = await perms.getChannelConfig(session)
    if (chCfg.disabledTemplates.includes(tpl.id) || config.disabledTemplates.includes(tpl.id)) {
      return false
    }

    const effectiveCooldown = chCfg.cooldownMs >= 0 ? chCfg.cooldownMs : config.userCooldownTime
    const cdRemain = perms.checkAndConsumeCooldown(session, effectiveCooldown, config.groupCooldownTime)
    if (cdRemain > 0) {
      if (config.inCoolDownMessage) {
        await session.send(config.inCoolDownMessage.replace('{sec}', String(Math.ceil(cdRemain / 1000))))
      }
      return true
    }

    const images: Record<string, Buffer> = {}
    const texts: Record<string, string> = {}

    const senderId = session.userId || ''
    const botId = session.selfId || ''

    // Resolve sender ('from') and bot ('bot')
    const [fromUrl, botUrl, groupUrl] = await Promise.all([
      senderId ? resolver.resolveUserAvatarUrl(session, senderId) : Promise.resolve(undefined),
      botId ? resolver.resolveUserAvatarUrl(session, botId) : Promise.resolve(undefined),
      resolver.resolveGroupAvatarUrl(session),
    ])

    const [fromBuf, botBuf, groupBuf] = await Promise.all([
      fromUrl ? resolver.downloadImage(fromUrl).catch(() => undefined) : Promise.resolve(undefined),
      botUrl ? resolver.downloadImage(botUrl).catch(() => undefined) : Promise.resolve(undefined),
      groupUrl ? resolver.downloadImage(groupUrl).catch(() => undefined) : Promise.resolve(undefined),
    ])

    if (fromBuf) images.from = fromBuf
    if (botBuf) images.bot = botBuf
    if (groupBuf) images.group = groupBuf

    const senderName = await resolver.resolveUserName(session, senderId, session.author?.nick || session.author?.name)
    const botName = await resolver.resolveUserName(session, botId, session.bot.user?.nick || session.bot.user?.name)
    texts.from = senderName
    texts.bot = botName
    texts.group = ''

    // Resolve explicit target images ('to', 'from' when >=2 targets, '0', '1', ...)
    const allImageUrls = [...opts.imageUrls, ...opts.quoteImageUrls]
    const resolvedTargets: { buf: Buffer; name?: string }[] = []

    if (allImageUrls.length > 0 && chCfg.imageEnabled) {
      const quoteName =
        opts.atTargets.length === 0 && opts.quoteImageUrls.length > 0 && opts.quoteAuthorId
          ? await resolver.resolveUserName(session, opts.quoteAuthorId, opts.quoteAuthorName)
          : undefined

      for (let i = 0; i < Math.min(allImageUrls.length, 4); i++) {
        const u = allImageUrls[i]
        const buf = await resolver.downloadImage(u).catch((err) => {
          ctx.logger('petpet-reko').warn('Failed to download target image (%s): %s', u.slice(0, 120), (err as Error).message)
          return undefined
        })
        if (buf) {
          resolvedTargets.push({ buf, name: i === 0 ? quoteName : undefined })
        }
      }
    }

    if (resolvedTargets.length === 0 && opts.atTargets.length > 0 && chCfg.atEnabled) {
      for (const t of opts.atTargets.slice(0, 4)) {
        const [url, name] = await Promise.all([
          resolver.resolveUserAvatarUrl(session, t.id),
          resolver.resolveUserName(session, t.id, t.name),
        ])
        if (url) {
          const buf = await resolver.downloadImage(url).catch(() => undefined)
          if (buf) resolvedTargets.push({ buf, name })
        }
      }
    }

    if (
      resolvedTargets.length === 0 &&
      config.quotePlainTextAsTarget &&
      opts.quoteAuthorId
    ) {
      const [url, name] = await Promise.all([
        resolver.resolveUserAvatarUrl(session, opts.quoteAuthorId),
        resolver.resolveUserName(session, opts.quoteAuthorId, opts.quoteAuthorName),
      ])
      if (url) {
        const buf = await resolver.downloadImage(url).catch(() => undefined)
        if (buf) resolvedTargets.push({ buf, name })
      }
    }

    if (resolvedTargets.length >= 2) {
      const fromTarget = resolvedTargets[resolvedTargets.length - 2]
      const toTarget = resolvedTargets[resolvedTargets.length - 1]
      images.from = fromTarget.buf
      images.to = toTarget.buf
      if (fromTarget.name) texts.from = fromTarget.name
      texts.to = toTarget.name || senderName
      resolvedTargets.forEach((t, i) => {
        images[String(i)] = t.buf
      })
    } else if (resolvedTargets.length === 1) {
      const toTarget = resolvedTargets[0]
      images.to = toTarget.buf
      images['0'] = toTarget.buf
      texts.to = toTarget.name || senderName
    } else {
      // No explicit target: bot interacts with sender (fallback to sender if bot avatar unavailable)
      if (botBuf) {
        images.from = botBuf
        texts.from = botName || senderName
      }
      if (fromBuf) {
        images.to = fromBuf
        images['0'] = fromBuf
      }
      texts.to = senderName
    }

    // Map extra text tokens: 0, 1, 2... and raw
    opts.extraTokens.forEach((tok, idx) => {
      texts[String(idx)] = tok
    })
    if (opts.rawExtraText) {
      texts.raw = opts.rawExtraText
    }

    try {
      const result = await service.render(tpl.id, { images, texts })
      await session.send(h.image(result.buffer, result.mimeType))
      return true
    } catch (err) {
      ctx.logger('petpet-reko').error('Render failed for %s: %s', tpl.id, (err as Error).message)
      await session.send(session.text('commands.pet.messages.render-failed', [tpl.id]))
      return true
    }
  }

  function formatRepoStatusLine(status: RepositoryStatus): string {
    const modeLabel =
      status.mode === 'hybrid'
        ? '混合（远程同步 + 本地额外目录）'
        : status.mode === 'remote'
          ? '远程'
          : '本地'

    const parts: string[] = [`仓库模式：${modeLabel}`]
    if (status.mode !== 'local') {
      const activeUrl = status.lastSyncUrl || status.repositoryUrls[0]
      if (activeUrl) parts.push(`远程源：${activeUrl}`)
    }
    if (status.extraTemplateDirs.length > 0) {
      parts.push(`本地额外目录：${status.extraTemplateDirs.length} 个（模板 ${status.extraDirTemplatesCount} 个）`)
    }
    if (status.lastSyncError) {
      parts.push(`最近同步异常：${status.lastSyncError}`)
    }
    return parts.join(' | ')
  }

  async function sendPagedText(session: Session, pages: string[], allowForward: boolean): Promise<void> {
    if (allowForward && session.platform !== 'qq' && session.platform !== 'qqguild') {
      try {
        const nodes = pages.map((p) => h('message', {}, p))
        await session.send(h('message', { forward: true }, nodes))
        return
      } catch {
        // Fallback to plain text if adapter fails forward
      }
    }

    for (const page of pages) {
      await session.send(page)
    }
  }

  async function sendTemplateList(session: Session): Promise<void> {
    const chCfg = await perms.getChannelConfig(session)
    const disabled = new Set([...config.disabledTemplates, ...chCfg.disabledTemplates])
    let replyType = config.defaultReplyType

    // Downgrade FORWARD_TEXT on platforms that do not support merged forward (e.g. qq / qqguild)
    if (replyType === 'FORWARD_TEXT' && (session.platform === 'qq' || session.platform === 'qqguild')) {
      replyType = 'TEMPLATE'
    }

    if (replyType === 'RANDOM') {
      const rnd = service.getRandomTemplate(disabled)
      if (!rnd) {
        await session.send(session.text('commands.pet.messages.no-templates'))
        return
      }
      await executeRenderAndSend(session, rnd.id, {
        atTargets: [],
        imageUrls: [],
        quoteImageUrls: [],
        extraTokens: [],
        rawExtraText: '',
      })
      return
    }

    if (replyType === 'TEMPLATE') {
      const templates = service.listTemplates()
      if (templates.length === 0) {
        await session.send(session.text('commands.pet.messages.no-templates'))
        return
      }
      const buf = await service.getPreviewImage()
      await session.send(h.image(buf, 'image/png'))
      return
    }

    const pages = service.getListText(disabled)
    await sendPagedText(session, pages, replyType === 'FORWARD_TEXT')
  }

  async function handleTemplateRenderCommand(
    session: Session,
    cleanTemplate: string,
    args: string[],
    textOption?: string,
  ): Promise<string | void> {
    let resolvedTemplateId = service.getTemplate(cleanTemplate)?.id
    let prefixRestText = ''
    if (!resolvedTemplateId) {
      const prefixMatch = service.matchTemplatePrefix(cleanTemplate)
      if (prefixMatch) {
        resolvedTemplateId = prefixMatch.template.id
        prefixRestText = prefixMatch.rest
      }
    }

    if (!resolvedTemplateId) {
      return session.text('commands.pet.messages.not-found', [cleanTemplate])
    }

    const targets = extractTargetsFromSession(session, args, (id) => imagePool.get(id))
    if (prefixRestText) {
      targets.extraTokens = [prefixRestText, ...targets.extraTokens]
      targets.rawExtraText = targets.extraTokens.join(' ')
    }
    if (typeof textOption === 'string' && textOption.trim()) {
      const parsedText = parseTextOption(textOption)
      targets.extraTokens = parsedText.tokens
      targets.rawExtraText = parsedText.raw
    }
    await executeRenderAndSend(session, resolvedTemplateId, targets)
  }

  // Main command: pet
  const cmd = ctx
    .command(`${config.commandName} [template:string] [...args:string]`)
    .alias('表情', 'petpet')
    .option('text', '-t <text:string> 指定模板文本（含空格请加引号，多段用 | 分隔）')
    .option('image', '-i 使用 Puppeteer 渲染列表图片（配合 pet list）')
    .option('word', '-w 使用纯文本列表（配合 pet list）')
    .action(async ({ session, options }, template, ...args) => {
      if (!session) return
      const chCfg = await perms.getChannelConfig(session)
      if (!chCfg.commandEnabled) return

      const cleanTemplate = template ? sanitizeTemplateToken(template) : ''

      if (!cleanTemplate) {
        if (config.defaultTemplate && service.getTemplate(config.defaultTemplate)) {
          await executeRenderAndSend(session, config.defaultTemplate, {
            atTargets: [],
            imageUrls: [],
            quoteImageUrls: [],
            extraTokens: [],
            rawExtraText: '',
          })
          return
        }
        await sendTemplateList(session)
        return
      }

      if (!service.getTemplate(cleanTemplate)) {
        const subNameMap: Record<string, string> = {
          on: 'on',
          开启: 'on',
          off: 'off',
          关闭: 'off',
          禁用: 'off',
          prob: 'prob',
          概率: 'prob',
          cooldown: 'cooldown',
          冷却: 'cooldown',
          reload: 'reload',
          重载: 'reload',
          update: 'update',
          更新: 'update',
          list: 'list',
          模板列表: 'list',
          info: 'info',
          模板信息: 'info',
          模板详情: 'info',
          use: 'use',
          模板: 'use',
        }
        const sub = subNameMap[cleanTemplate.toLowerCase()]
        if (sub) {
          const quotedArgs = args
            .map((a) => (/[\s"']/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a))
            .join(' ')
          const extraFlags: string[] = []
          if (typeof options?.text === 'string' && options.text.trim()) {
            extraFlags.push(`-t "${options.text.replace(/"/g, '\\"')}"`)
          }
          if (sub === 'list') {
            if (options?.image) extraFlags.push('-i')
            if (options?.word) extraFlags.push('-w')
          }
          const flagsStr = extraFlags.length > 0 ? ` ${extraFlags.join(' ')}` : ''
          return session.execute(`${config.commandName}.${sub}${quotedArgs ? ` ${quotedArgs}` : ''}${flagsStr}`)
        }
      }

      return handleTemplateRenderCommand(session, cleanTemplate, args, options?.text)
    })

  cmd.subcommand('.use <template:string> [...args:string]')
    .alias('模板')
    .option('text', '-t <text:string> 指定模板文本（含空格请加引号，多段用 | 分隔）')
    .action(async ({ session, options }, template, ...args) => {
      if (!session) return
      const chCfg = await perms.getChannelConfig(session)
      if (!chCfg.commandEnabled) return

      const cleanTemplate = template ? sanitizeTemplateToken(template) : ''
      if (!cleanTemplate) {
        return session.text('commands.pet.messages.missing-template')
      }
      return handleTemplateRenderCommand(session, cleanTemplate, args, options?.text)
    })

  // Subcommands: on / off
  cmd.subcommand('.on <target:string>')
    .alias('开启')
    .action(async ({ session }, target) => {
      if (!session) return
      if (!isChannelAdmin(session)) return session.text('commands.pet.messages.no-permission')
      if (!target) return session.text('commands.pet.messages.missing-target')

      const low = target.toLowerCase()
      await perms.updateChannelConfig(session, (curr) => {
        if (low === 'all') curr.disabledTemplates = []
        else if (low === 'at') curr.atEnabled = true
        else if (low === 'image') curr.imageEnabled = true
        else if (low === 'command') curr.commandEnabled = true
        else if (low === 'command_head') curr.commandHeadEnabled = true
        else {
          const tpl = service.getTemplate(target)
          const id = tpl ? tpl.id : target
          curr.disabledTemplates = curr.disabledTemplates.filter((x) => x !== id)
        }
        return curr
      })
      return session.text('commands.pet.messages.enabled', [target])
    })

  cmd.subcommand('.off <target:string>')
    .alias('关闭', '禁用')
    .action(async ({ session }, target) => {
      if (!session) return
      if (!isChannelAdmin(session)) return session.text('commands.pet.messages.no-permission')
      if (!target) return session.text('commands.pet.messages.missing-target')

      const low = target.toLowerCase()
      await perms.updateChannelConfig(session, (curr) => {
        if (low === 'all') curr.disabledTemplates = service.listTemplates().map((t) => t.id)
        else if (low === 'at') curr.atEnabled = false
        else if (low === 'image') curr.imageEnabled = false
        else if (low === 'command') curr.commandEnabled = false
        else if (low === 'command_head') curr.commandHeadEnabled = false
        else {
          const tpl = service.getTemplate(target)
          const id = tpl ? tpl.id : target
          if (!curr.disabledTemplates.includes(id)) curr.disabledTemplates.push(id)
        }
        return curr
      })
      return session.text('commands.pet.messages.disabled', [target])
    })

  cmd.subcommand('.prob <value:string>', { authority: 1 })
    .alias('概率')
    .action(async ({ session }, value) => {
      if (!session) return
      if (!isChannelAdmin(session)) return session.text('commands.pet.messages.no-permission')
      if (!value) return session.text('commands.pet.messages.invalid-number')
      const isPercent = value.endsWith('%')
      const num = Number.parseFloat(isPercent ? value.slice(0, -1) : value)
      if (!Number.isFinite(num) || num < 0) return session.text('commands.pet.messages.invalid-number')
      const prob = Math.max(0, Math.min(1, isPercent || num > 1 ? num / 100 : num))
      await perms.updateChannelConfig(session, (curr) => ({ ...curr, nudgeProbability: prob }))
      return session.text('commands.pet.messages.prob-updated', [Math.round(prob * 100)])
    })

  cmd.subcommand('.cooldown <ms:number>', { authority: 1 })
    .alias('冷却')
    .action(async ({ session }, ms) => {
      if (!session) return
      if (!isChannelAdmin(session)) return session.text('commands.pet.messages.no-permission')
      if (ms === undefined || !Number.isFinite(ms) || ms < 0) return session.text('commands.pet.messages.invalid-number')
      await perms.updateChannelConfig(session, (curr) => ({ ...curr, cooldownMs: Math.round(ms) }))
      return session.text('commands.pet.messages.cooldown-updated', [Math.round(ms)])
    })

  cmd.subcommand('.reload', { authority: 3 })
    .alias('重载')
    .action(async ({ session }) => {
      const { templateCount, fontCount } = service.reload()
      return session?.text('commands.pet.messages.reloaded', [templateCount, fontCount])
    })

  cmd.subcommand('.update', { authority: 3 })
    .alias('更新')
    .option('force', '-f 强制按 MD5 校验并覆盖重新拉取')
    .action(async ({ session, options }) => {
      await session?.send(session.text('commands.pet.messages.updating'))
      try {
        const summary = await service.updateFromRemote(Boolean(options?.force))
        const msg = session?.text('commands.pet.messages.updated', [
          summary.downloadedTemplates.length,
          summary.updatedTemplates.length,
          summary.downloadedFonts.length,
          summary.errors.length,
        ])
        if (summary.errors.length > 0 && msg) {
          return `${msg}\n首条错误：${summary.errors[0]}`
        }
        return msg
      } catch (err) {
        return session?.text('commands.pet.messages.update-failed', [(err as Error).message])
      }
    })

  cmd.subcommand('.list')
    .alias('模板列表')
    .option('image', '-i 使用 Puppeteer 渲染图片发送')
    .option('word', '-w 使用纯文本列表发送')
    .action(async ({ session, options }) => {
      if (!session) return
      const chCfg = await perms.getChannelConfig(session)
      if (!chCfg.commandEnabled) return

      const disabled = new Set([...config.disabledTemplates, ...chCfg.disabledTemplates])
      const useImage = options?.word ? false : options?.image ? true : config.listDefaultReplyType === 'IMAGE'

      if (useImage) {
        try {
          const buf = await service.getListImage(disabled)
          if (buf) {
            await session.send(h.image(buf, 'image/png'))
            return
          }
          if (options?.image) {
            await session.send(session.text('commands.pet.messages.puppeteer-unavailable'))
          }
        } catch (err) {
          ctx.logger('petpet-reko').warn('Puppeteer list render failed, falling back to text: %s', (err as Error).message)
        }
      }

      const header = formatRepoStatusLine(service.getRepositoryStatus())
      const pages = service.getListText(disabled, header)
      const shouldForward = pages.length > 1 || (pages[0]?.length ?? 0) > 400
      await sendPagedText(session, pages, shouldForward)
    })

  cmd.subcommand('.info <template:string>')
    .alias('模板信息', '模板详情')
    .action(async ({ session }, template) => {
      if (!session) return
      const chCfg = await perms.getChannelConfig(session)
      if (!chCfg.commandEnabled) return

      const clean = template ? sanitizeTemplateToken(template) : ''
      if (!clean) {
        return session.text('commands.pet.messages.missing-template')
      }

      const tpl = service.getTemplate(clean)
      if (!tpl) {
        return session.text('commands.pet.messages.not-found', [clean])
      }

      const req = inspectTemplateRequirements(tpl)
      const repoStatus = service.getRepositoryStatus()
      const tplSource = service.getTemplateSource(tpl.id)
      const disabled = new Set([...config.disabledTemplates, ...chCfg.disabledTemplates])

      const aliases = tpl.metadata.alias?.length ? tpl.metadata.alias.join('、') : '无'
      const autoParts: string[] = []
      if (req.usesSenderAvatar) autoParts.push('发送者头像')
      if (req.usesBotAvatar) autoParts.push('机器人头像')
      if (req.usesGroupAvatar) autoParts.push('群头像')
      const autoNote = autoParts.length > 0 ? `（另自动使用：${autoParts.join('、')}）` : ''
      const imageDesc =
        req.imageCount > 0 ? `${req.imageCount} 张${autoNote}` : `0 张（无需额外传图${autoParts.length ? `，自动使用：${autoParts.join('、')}` : ''}）`

      let textDesc = '否'
      if (req.acceptsText) {
        if (req.acceptsRawText && req.textSlotCount <= 1) {
          textDesc = '是（支持整句文本，可用 -t "文本"）'
        } else {
          textDesc = `是（支持 ${req.textSlotCount} 段文本，多段可用 -t "a|b"）`
        }
      }

      const sourceLabel = tplSource === 'extra-dir' ? '本地额外目录' : '数据目录'
      const repoLabel =
        repoStatus.mode === 'hybrid'
          ? '混合（远程同步 + 本地额外目录）'
          : repoStatus.mode === 'remote'
            ? '远程'
            : '本地'

      const lines = [
        `模板名称：${tpl.id}`,
        `模板别名：${aliases}`,
        `模板类型：${tpl.type === 'gif' ? 'GIF 动图' : '静态图片'}`,
        `需要图片：${imageDesc}`,
        `接受文本：${textDesc}`,
        `模板来源：${sourceLabel}（当前仓库：${repoLabel}）`,
        `本群状态：${disabled.has(tpl.id) ? '已禁用' : '已启用'}`,
      ]
      if (tpl.metadata.desc) {
        lines.splice(2, 0, `模板说明：${tpl.metadata.desc}`)
      }
      return lines.join('\n')
    })

  // Prefixless keyword middleware
  if (config.enableKeywordTrigger) {
    ctx.middleware(async (session, next) => {
      const chCfg = await perms.getChannelConfig(session)
      if (!chCfg.commandEnabled) return next()

      const head = chCfg.commandHeadEnabled ? config.keyCommandHead : ''
      const parsed = parseSessionForPet(session, {
        hasTemplate: (t) => Boolean(service.getTemplate(t)),
        matchTemplatePrefix: (input) => {
          const m = service.matchTemplatePrefix(input, 2)
          return m ? { templateId: m.template.id, rest: m.rest } : undefined
        },
        commandHead: head || undefined,
        quotePoolLookup: (id) => imagePool.get(id),
      })

      if (!parsed) return next()

      const handled = await executeRenderAndSend(session, parsed.templateToken, {
        atTargets: parsed.atTargets,
        imageUrls: parsed.imageUrls,
        quoteImageUrls: parsed.quoteImageUrls,
        quoteAuthorId: parsed.quoteAuthorId,
        quoteAuthorName: parsed.quoteAuthorName,
        extraTokens: parsed.extraTokens,
        rawExtraText: parsed.rawExtraText,
      })
      if (!handled) return next()
    })
  }

  // Nudge / Poke event listener
  ;(ctx as unknown as { on: (event: string, cb: (session: Session) => void) => void }).on('notice/poke', async (session: Session) => {
    const chCfg = await perms.getChannelConfig(session)
    if (!chCfg.commandEnabled) return

    const prob = chCfg.nudgeProbability >= 0 ? chCfg.nudgeProbability : config.nudgeProbability
    if (prob <= 0 || Math.random() > prob) return

    const targetId = (session as unknown as { targetId?: string }).targetId
    if (!config.respondSelfNudge && session.userId === session.selfId) return

    const disabled = new Set([...config.disabledTemplates, ...chCfg.disabledTemplates])
    const tpl = service.getRandomTemplate(disabled)
    if (!tpl) return

    await executeRenderAndSend(session, tpl.id, {
      atTargets: targetId ? [{ id: targetId }] : [],
      imageUrls: [],
      quoteImageUrls: [],
      extraTokens: [],
      rawExtraText: '',
    })
  })
}
