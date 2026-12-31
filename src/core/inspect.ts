import type { PetpetTemplate } from './types'

export interface TemplateRequirements {
  imageCount: number
  usesSenderAvatar: boolean
  usesBotAvatar: boolean
  usesGroupAvatar: boolean
  acceptsText: boolean
  textSlotCount: number
  acceptsRawText: boolean
}

const BRACED_USER_TEXT_VAR_RE = /\$\{(\d+|raw)(?=[:}+=\-]|$)/g
const SHORT_USER_TEXT_VAR_RE = /\$(\d+|raw)(?![a-zA-Z0-9_])/g

function scanTextPlaceholders(
  source: string,
  onIndex: (idx: number) => void,
  onRaw: () => void,
): void {
  // Remove backslash-escaped characters so "\$0" is not treated as a placeholder
  const unescaped = source.replace(/\\./g, '')

  for (const re of [BRACED_USER_TEXT_VAR_RE, SHORT_USER_TEXT_VAR_RE]) {
    re.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = re.exec(unescaped)) !== null) {
      const token = match[1]
      if (token === 'raw') {
        onRaw()
      } else {
        const idx = Number.parseInt(token, 10)
        if (Number.isFinite(idx) && idx >= 0) {
          onIndex(idx)
        }
      }
    }
  }
}

/**
 * Inspect a loaded template to determine how many target images it expects
 * and whether it accepts user-provided text placeholders.
 */
export function inspectTemplateRequirements(template: PetpetTemplate): TemplateRequirements {
  let maxImageIndex = -1
  let usesSenderAvatar = false
  let usesBotAvatar = false
  let usesGroupAvatar = false

  let maxTextIndex = -1
  let acceptsRawText = false

  const recordImageKey = (rawKey: unknown) => {
    const key = String(rawKey ?? '').trim().toLowerCase()
    if (!key || key === 'unknown') return
    if (key === 'from') {
      usesSenderAvatar = true
    } else if (key === 'bot') {
      usesBotAvatar = true
    } else if (key === 'group') {
      usesGroupAvatar = true
    } else if (key === 'to') {
      maxImageIndex = Math.max(maxImageIndex, 0)
    } else if (/^\d+$/.test(key)) {
      const idx = Number.parseInt(key, 10)
      if (Number.isFinite(idx) && idx >= 0) {
        maxImageIndex = Math.max(maxImageIndex, idx)
      }
    }
  }

  for (const el of template.elements) {
    if (el.type === 'image') {
      const keys = Array.isArray(el.key) ? el.key : el.key ? [el.key] : []
      for (const rawKey of keys) {
        recordImageKey(rawKey)
      }
      const flatFilters = Array.isArray(el.filter) ? el.filter.flat() : []
      for (const fl of flatFilters) {
        if (fl && typeof fl === 'object' && String(fl.type ?? '').toLowerCase() === 'mirage' && fl.key) {
          const mKeys = Array.isArray(fl.key) ? fl.key : [fl.key]
          for (const mk of mKeys) recordImageKey(mk)
        }
      }
    } else if (el.type === 'text') {
      const texts = Array.isArray(el.text) ? el.text : [el.text]
      for (const rawText of texts) {
        if (typeof rawText !== 'string' || !rawText) continue
        scanTextPlaceholders(
          rawText,
          (idx) => {
            maxTextIndex = Math.max(maxTextIndex, idx)
          },
          () => {
            acceptsRawText = true
          },
        )
      }
    }
  }

  const imageCount = maxImageIndex >= 0 ? maxImageIndex + 1 : 0
  const textSlotCount = Math.max(maxTextIndex >= 0 ? maxTextIndex + 1 : 0, acceptsRawText ? 1 : 0)

  return {
    imageCount,
    usesSenderAvatar,
    usesBotAvatar,
    usesGroupAvatar,
    acceptsText: textSlotCount > 0 || acceptsRawText,
    textSlotCount,
    acceptsRawText,
  }
}
