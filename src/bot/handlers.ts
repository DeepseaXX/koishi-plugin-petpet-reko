import { h, type Context, type Session } from 'koishi'
import type { PetpetConfig } from '../config'
import type { PetpetService } from '../service/service'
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

    texts.from = await resolver.resolveUserName(session, senderId, session.author?.nick || session.author?.name)
    texts.bot = await resolver.resolveUserName(session, botId, session.bot.user?.nick || session.bot.user?.name)
    texts.group = ''

    // Resolve target images ('to', '0', '1', ...)
    const allImageUrls = [...opts.imageUrls, ...opts.quoteImageUrls]
    const targetBuffers: Buffer[] = []

    if (allImageUrls.length > 0 && chCfg.imageEnabled) {
      for (const u of allImageUrls.slice(0, 4)) {
        const buf = await resolver.downloadImage(u).catch((err) => {
          ctx.logger('petpet-reko').warn('Failed to download target image (%s): %s', u.slice(0, 120), (err as Error).message)
          return undefined
        })
        if (buf) targetBuffers.push(buf)
      }
    }

    if (targetBuffers.length > 0 && opts.atTargets.length === 0 && opts.quoteImageUrls.length > 0 && opts.quoteAuthorId) {
      texts.to = await resolver.resolveUserName(session, opts.quoteAuthorId, opts.quoteAuthorName)
    }

    if (targetBuffers.length === 0 && opts.atTargets.length > 0 && chCfg.atEnabled) {
      for (const t of opts.atTargets.slice(0, 4)) {
        const url = await resolver.resolveUserAvatarUrl(session, t.id)
        if (url) {
          const buf = await resolver.downloadImage(url).catch(() => undefined)
          if (buf) targetBuffers.push(buf)
        }
      }
      const firstTarget = opts.atTargets[0]
      if (firstTarget) {
        texts.to = await resolver.resolveUserName(session, firstTarget.id, firstTarget.name)
      }
    }

    if (
      targetBuffers.length === 0 &&
      config.quotePlainTextAsTarget &&
      opts.quoteAuthorId
    ) {
      const url = await resolver.resolveUserAvatarUrl(session, opts.quoteAuthorId)
      if (url) {
        const buf = await resolver.downloadImage(url).catch(() => undefined)
        if (buf) targetBuffers.push(buf)
      }
      texts.to = await resolver.resolveUserName(session, opts.quoteAuthorId, opts.quoteAuthorName)
    }

    // Default target: sender's own avatar if nothing else specified
    if (targetBuffers.length === 0) {
      if (fromBuf) targetBuffers.push(fromBuf)
      if (!texts.to) texts.to = texts.from
    }

    if (targetBuffers[0]) images.to = targetBuffers[0]
    targetBuffers.forEach((b, i) => {
      images[String(i)] = b
    })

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
    if (replyType === 'FORWARD_TEXT') {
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

  // Main command: pet
  const cmd = ctx
    .command(`${config.commandName} [template:string] [...args:string]`)
    .alias('表情', 'petpet')
    .option('text', '-t <text:string> 指定模板文本（含空格请加引号，多段用 | 分隔）')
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
      if (typeof options?.text === 'string' && options.text.trim()) {
        const parsedText = parseTextOption(options.text)
        targets.extraTokens = parsedText.tokens
        targets.rawExtraText = parsedText.raw
      }
      await executeRenderAndSend(session, resolvedTemplateId, targets)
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
