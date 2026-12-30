import fs from 'node:fs'
import path from 'node:path'
import type { Context, Session } from 'koishi'

export interface ChannelPermissionRecord {
  id: string // `${platform}:${channelId}`
  commandEnabled: boolean
  atEnabled: boolean
  imageEnabled: boolean
  commandHeadEnabled: boolean
  disabledTemplates: string[]
  nudgeProbability: number // -1 means use global default
  cooldownMs: number // -1 means use global default
}

declare module 'koishi' {
  interface Tables {
    petpet_channel: ChannelPermissionRecord
  }
}

export function isChannelAdmin(session: Session): boolean {
  const auth = (session as unknown as { user?: { authority?: number } }).user?.authority ?? 0
  if (auth >= 3) return true
  const roles = session.author?.roles ?? []
  return roles.some((r) => {
    const low = String(r).toLowerCase()
    return low === 'admin' || low === 'owner' || low === 'administrator' || low === 'guild_owner'
  })
}

export class PermissionStore {
  private filePath: string
  private memoryCache = new Map<string, ChannelPermissionRecord>()
  private userCooldowns = new Map<string, number>()
  private channelCooldowns = new Map<string, number>()
  private useDatabase = false

  constructor(
    private ctx: Context,
    dataDir: string,
  ) {
    this.filePath = path.join(dataDir, 'permissions.json')
    this.initStorage()
  }

  private initStorage(): void {
    if (this.ctx.database) {
      this.useDatabase = true
      this.ctx.model.extend(
        'petpet_channel',
        {
          id: 'string',
          commandEnabled: { type: 'boolean', initial: true },
          atEnabled: { type: 'boolean', initial: true },
          imageEnabled: { type: 'boolean', initial: true },
          commandHeadEnabled: { type: 'boolean', initial: false },
          disabledTemplates: { type: 'json', initial: [] },
          nudgeProbability: { type: 'float', initial: -1 },
          cooldownMs: { type: 'integer', initial: -1 },
        },
        { primary: 'id' },
      )
      return
    }

    if (fs.existsSync(this.filePath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Record<string, ChannelPermissionRecord>
        for (const [k, v] of Object.entries(raw)) {
          this.memoryCache.set(k, v)
        }
      } catch {
        // ignore corrupted file
      }
    }
  }

  private saveFile(): void {
    if (this.useDatabase) return
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
      const obj: Record<string, ChannelPermissionRecord> = {}
      for (const [k, v] of this.memoryCache.entries()) obj[k] = v
      fs.writeFileSync(this.filePath, JSON.stringify(obj, null, 2))
    } catch {
      // ignore
    }
  }

  private channelKey(session: Session): string {
    return `${session.platform}:${session.channelId || session.guildId || session.userId || 'default'}`
  }

  async getChannelConfig(session: Session): Promise<ChannelPermissionRecord> {
    const id = this.channelKey(session)
    const cached = this.memoryCache.get(id)
    if (cached) return cached

    if (this.useDatabase) {
      try {
        const rows = await this.ctx.database.get('petpet_channel', { id })
        if (rows[0]) {
          this.memoryCache.set(id, rows[0])
          return rows[0]
        }
      } catch {
        // fallback if DB not ready
      }
    }

    const def: ChannelPermissionRecord = {
      id,
      commandEnabled: true,
      atEnabled: true,
      imageEnabled: true,
      commandHeadEnabled: false,
      disabledTemplates: [],
      nudgeProbability: -1,
      cooldownMs: -1,
    }
    this.memoryCache.set(id, def)
    return def
  }

  async updateChannelConfig(
    session: Session,
    updater: (curr: ChannelPermissionRecord) => ChannelPermissionRecord,
  ): Promise<ChannelPermissionRecord> {
    const curr = await this.getChannelConfig(session)
    const next = updater({ ...curr, disabledTemplates: [...curr.disabledTemplates] })
    this.memoryCache.set(next.id, next)
    if (this.useDatabase) {
      try {
        await this.ctx.database.upsert('petpet_channel', [next])
      } catch {
        // ignore
      }
    } else {
      this.saveFile()
    }
    return next
  }

  checkAndConsumeCooldown(session: Session, userCdMs: number, groupCdMs: number): number {
    const now = Date.now()
    const uKey = `${session.platform}:${session.userId}`
    const cKey = this.channelKey(session)

    if (userCdMs > 0 && session.userId) {
      const expire = this.userCooldowns.get(uKey) ?? 0
      if (now < expire) return expire - now
    }
    if (groupCdMs > 0) {
      const expire = this.channelCooldowns.get(cKey) ?? 0
      if (now < expire) return expire - now
    }

    if (userCdMs > 0 && session.userId) {
      this.userCooldowns.set(uKey, now + userCdMs)
    }
    if (groupCdMs > 0) {
      this.channelCooldowns.set(cKey, now + groupCdMs)
    }
    return 0
  }
}
