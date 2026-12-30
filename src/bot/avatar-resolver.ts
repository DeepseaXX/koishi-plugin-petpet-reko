import type { Context, Session } from 'koishi'

const OPENID_HEX_REGEX = /^[0-9A-Fa-f]{32}$/

export function isOpenIdLike(value: string | undefined): boolean {
  if (!value) return false
  return OPENID_HEX_REGEX.test(value.trim())
}

export function sanitizeDisplayName(name: string | undefined, userId?: string): string {
  if (!name) return ''
  const trimmed = name.trim()
  if (!trimmed) return ''
  if (isOpenIdLike(trimmed)) return ''
  if (userId && isOpenIdLike(userId) && trimmed === userId) return ''
  return trimmed
}

export class LruImagePool {
  private map = new Map<string, string[]>()

  constructor(private maxSize = 2048) {}

  set(messageId: string, urls: string[]): void {
    if (!messageId || urls.length === 0) return
    if (this.map.has(messageId)) {
      this.map.delete(messageId)
    } else if (this.map.size >= this.maxSize) {
      const oldestKey = this.map.keys().next().value
      if (oldestKey !== undefined) this.map.delete(oldestKey)
    }
    this.map.set(messageId, urls)
  }

  get(messageId: string): string[] | undefined {
    const val = this.map.get(messageId)
    if (val) {
      this.map.delete(messageId)
      this.map.set(messageId, val)
    }
    return val
  }
}

export class AvatarResolver {
  constructor(
    private ctx: Context,
    public imagePool: LruImagePool,
  ) {}

  getUserAvatarUrl(session: Session, userId: string, preferredSize = 640): string | undefined {
    const platform = session.platform
    const size = preferredSize <= 100 ? 100 : preferredSize <= 140 ? 140 : 640

    if (userId === session.userId && session.author?.avatar) {
      return session.author.avatar
    }
    if (userId === session.selfId && session.bot.user?.avatar) {
      return session.bot.user.avatar
    }

    if (platform === 'onebot' || platform === 'red' || platform === 'chronocat') {
      if (/^\d+$/.test(userId)) {
        return `https://q1.qlogo.cn/g?b=qq&nk=${userId}&s=${size}`
      }
    }

    if (platform === 'qq') {
      const appId = (session.bot.config as { id?: string } | undefined)?.id
      if (appId && isOpenIdLike(userId)) {
        return `https://q.qlogo.cn/qqapp/${appId}/${userId}/${size === 140 ? 100 : size}`
      }
      if (/^\d+$/.test(userId)) {
        return `https://q1.qlogo.cn/g?b=qq&nk=${userId}&s=${size}`
      }
    }

    return undefined
  }

  async resolveUserAvatarUrl(session: Session, userId: string, preferredSize = 640): Promise<string | undefined> {
    const direct = this.getUserAvatarUrl(session, userId, preferredSize)
    if (direct) return direct

    try {
      if (session.guildId && typeof session.bot.getGuildMember === 'function') {
        const member = await session.bot.getGuildMember(session.guildId, userId)
        if (member?.avatar) return member.avatar
        if (member?.user?.avatar) return member.user.avatar
      }
    } catch {
      // ignore
    }

    try {
      if (typeof session.bot.getUser === 'function') {
        const user = await session.bot.getUser(userId, session.guildId)
        if (user?.avatar) return user.avatar
      }
    } catch {
      // ignore
    }

    return undefined
  }

  async resolveUserName(session: Session, userId: string, hintName?: string): Promise<string> {
    const cleanHint = sanitizeDisplayName(hintName, userId)
    if (cleanHint) return cleanHint

    if (userId === session.userId) {
      const authorName = sanitizeDisplayName(session.author?.nick || session.author?.name, userId)
      if (authorName) return authorName
    }
    if (userId === session.selfId) {
      const botName = sanitizeDisplayName(session.bot.user?.nick || session.bot.user?.name, userId)
      if (botName) return botName
    }

    try {
      if (session.guildId && typeof session.bot.getGuildMember === 'function') {
        const member = await session.bot.getGuildMember(session.guildId, userId)
        const name = sanitizeDisplayName(member?.nick || member?.name || member?.user?.nick || member?.user?.name, userId)
        if (name) return name
      }
    } catch {
      // ignore
    }

    try {
      if (typeof session.bot.getUser === 'function') {
        const user = await session.bot.getUser(userId, session.guildId)
        const name = sanitizeDisplayName(user?.nick || user?.name, userId)
        if (name) return name
      }
    } catch {
      // ignore
    }

    return ''
  }

  async resolveGroupAvatarUrl(session: Session): Promise<string | undefined> {
    const gid = session.guildId || session.channelId
    if (!gid) return undefined

    if (session.platform === 'onebot' && /^\d+$/.test(gid)) {
      return `https://p.qlogo.cn/gh/${gid}/${gid}/640`
    }

    try {
      if (typeof session.bot.getGuild === 'function') {
        const guild = await session.bot.getGuild(gid)
        if (guild?.avatar) return guild.avatar
      }
    } catch {
      // ignore
    }

    return session.author?.avatar || session.bot.user?.avatar
  }

  async downloadImage(url: string): Promise<Buffer> {
    if (url.startsWith('data:')) {
      const comma = url.indexOf(',')
      const b64 = comma >= 0 ? url.slice(comma + 1) : url
      return Buffer.from(b64, 'base64')
    }
    const arr = await this.ctx.http.get<ArrayBuffer>(url, {
      responseType: 'arraybuffer',
      timeout: 15000,
    })
    return Buffer.from(arr)
  }
}
