import fs from 'node:fs'
import path from 'node:path'
import { GlobalFonts } from '@napi-rs/canvas'

const FONT_EXTS = new Set(['.ttf', '.otf', '.ttc', '.woff2'])

export class FontManager {
  private registeredPaths = new Set<string>()

  registerFontFile(filePath: string, aliases: string[] = []): number {
    const abs = path.resolve(filePath)
    if (this.registeredPaths.has(abs) || !fs.existsSync(abs)) return 0
    const ext = path.extname(abs).toLowerCase()
    if (!FONT_EXTS.has(ext)) return 0

    let count = 0
    const baseName = path.basename(abs, ext)
    const familyBase = baseName.replace(/[-_](Regular|Bold|Italic|Medium|Light|Heavy|Semibold)$/i, '')
    const spaceName = baseName.replace(/[-_]+/g, ' ').trim()
    const spaceFamilyBase = familyBase.replace(/[-_]+/g, ' ').trim()

    const names = new Set<string>([baseName, familyBase, spaceName, spaceFamilyBase, ...aliases].filter(Boolean))
    for (const name of names) {
      if (GlobalFonts.registerFromPath(abs, name)) {
        count++
      }
    }
    // Also register with native font family name
    if (GlobalFonts.registerFromPath(abs)) {
      count++
    }
    this.registeredPaths.add(abs)
    return count
  }

  scanDirectory(dirPath: string): number {
    if (!fs.existsSync(dirPath)) return 0
    let registered = 0
    const entries = fs.readdirSync(dirPath, { withFileTypes: true })
    for (const entry of entries) {
      const full = path.join(dirPath, entry.name)
      if (entry.isDirectory()) {
        registered += this.scanDirectory(full)
      } else if (entry.isFile()) {
        registered += this.registerFontFile(full) > 0 ? 1 : 0
      }
    }
    return registered
  }
}
