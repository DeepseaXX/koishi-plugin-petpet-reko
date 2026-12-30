import type { h, Session } from 'koishi'

export interface ParsedPetInput {
  templateToken: string
  extraTokens: string[]
  rawExtraText: string
  atTargets: { id: string; name?: string }[]
  imageUrls: string[]
  quoteImageUrls: string[]
  quoteAuthorId?: string
  quoteAuthorName?: string
  useBotAsTarget: boolean
}

const SATORI_TAG_REGEX =
  /<\/?(?:img|image|at|face|quote|video|audio|file|p|span|message|author|mface|poke|share|location|json|xml|record|forward|node)(?:\s[^>]*)?\/?>/gi

export function stripSatoriTags(text: string): string {
  return text.replace(SATORI_TAG_REGEX, ' ').replace(/\s+/g, ' ').trim()
}

export function sanitizeTemplateToken(token: string): string {
  return stripSatoriTags(token).replace(/\s+/g, '')
}

function stripOuterQuotes(text: string): string {
  const trimmed = text.trim()
  if (trimmed.length < 2) return trimmed
  const pairs: [string, string][] = [
    ['"', '"'],
    ["'", "'"],
    ['“', '”'],
    ['‘', '’'],
  ]
  for (const [open, close] of pairs) {
    if (trimmed.startsWith(open) && trimmed.endsWith(close)) {
      return trimmed.slice(open.length, trimmed.length - close.length).trim()
    }
  }
  return trimmed
}

export function parseTextOption(rawText: string): { tokens: string[]; raw: string } {
  const cleaned = stripOuterQuotes(stripSatoriTags(rawText))
  if (!cleaned) return { tokens: [], raw: '' }
  if (cleaned.includes('|')) {
    const parts = cleaned.split('|').map((s) => stripOuterQuotes(s))
    return {
      tokens: parts,
      raw: parts.filter(Boolean).join(' '),
    }
  }
  return {
    tokens: [cleaned],
    raw: cleaned,
  }
}

function isImageUrlFragment(token: string, knownUrls: string[]): boolean {
  if (!token) return true
  if (knownUrls.some((u) => u === token || (token.length >= 12 && u.includes(token)))) {
    return true
  }
  if (/^https?:\/\/(?:multimedia\.nt\.qq\.com\.cn|gchat\.qpic\.cn|c2cpicdw\.qpic\.cn)/i.test(token)) {
    return true
  }
  return false
}

function collectElements(elements: h[] | undefined, out: {
  atTargets: { id: string; name?: string }[]
  imageUrls: string[]
  textParts: string[]
}): void {
  if (!elements?.length) return
  for (const el of elements) {
    if (el.type === 'quote') continue
    if (el.type === 'at') {
      const id = String(el.attrs?.id ?? '')
      if (id) {
        out.atTargets.push({ id, name: el.attrs?.name ? String(el.attrs.name) : undefined })
      }
      continue
    }
    if (el.type === 'img' || el.type === 'image') {
      const src = el.attrs?.src || el.attrs?.url
      if (typeof src === 'string' && src) out.imageUrls.push(src)
      continue
    }
    if (el.type === 'text') {
      const content = String(el.attrs?.content ?? '')
      if (content) out.textParts.push(content)
      continue
    }
    if (el.children?.length) {
      collectElements(el.children, out)
    }
  }
}

export function extractImagesFromElements(elements: h[] | undefined): string[] {
  if (!elements?.length) return []
  const urls: string[] = []
  for (const el of elements) {
    if (el.type === 'img' || el.type === 'image') {
      const src = el.attrs?.src || el.attrs?.url
      if (typeof src === 'string' && src) urls.push(src)
    }
    if (el.children?.length) {
      urls.push(...extractImagesFromElements(el.children))
    }
  }
  return urls
}

export function stripLeadingBotMention(elements: h[], selfId?: string): h[] {
  if (!elements.length || !selfId) return elements
  const out = [...elements]
  // Skip leading whitespace text
  let idx = 0
  while (idx < out.length && out[idx].type === 'text' && !String(out[idx].attrs?.content ?? '').trim()) {
    idx++
  }
  if (idx < out.length && out[idx].type === 'at' && String(out[idx].attrs?.id) === String(selfId)) {
    out.splice(idx, 1)
    // Trim leading whitespace right after wake-up @bot
    if (idx < out.length && out[idx].type === 'text') {
      const content = String(out[idx].attrs?.content ?? '').replace(/^\s+/, '')
      if (!content) out.splice(idx, 1)
      else out[idx] = { ...out[idx], attrs: { ...out[idx].attrs, content } }
    }
  }
  return out
}

export interface SessionTargets {
  atTargets: { id: string; name?: string }[]
  imageUrls: string[]
  quoteImageUrls: string[]
  quoteAuthorId?: string
  quoteAuthorName?: string
  extraTokens: string[]
  rawExtraText: string
}

export function extractTargetsFromSession(
  session: Session,
  rawArgs: string[],
  quotePoolLookup?: (msgId: string) => string[] | undefined,
): SessionTargets {
  const rawElements = session.elements ?? []
  const elements = stripLeadingBotMention(rawElements, session.selfId)

  const collected = {
    atTargets: [] as { id: string; name?: string }[],
    imageUrls: [] as string[],
    textParts: [] as string[],
  }
  collectElements(elements, collected)
  const { atTargets, imageUrls } = collected

  let quoteImageUrls = extractImagesFromElements(session.quote?.elements)
  if (quoteImageUrls.length === 0 && session.quote?.id && quotePoolLookup) {
    quoteImageUrls = quotePoolLookup(session.quote.id) ?? []
  }

  const quoteAuthorId = session.quote?.user?.id
  const quoteAuthorName = session.quote?.user?.nick || session.quote?.user?.name

  const knownUrls = [...imageUrls, ...quoteImageUrls]
  const extraTokens: string[] = []
  for (const rawTok of rawArgs) {
    if (!rawTok) continue
    const tok = stripSatoriTags(rawTok)
    if (!tok || isImageUrlFragment(tok, knownUrls)) continue
    if (tok === '自己' || tok === 'me') {
      if (session.userId) atTargets.push({ id: session.userId, name: session.author?.nick || session.author?.name })
    } else if (/^\d{5,12}$/.test(tok) && session.platform === 'onebot') {
      atTargets.push({ id: tok })
    } else {
      extraTokens.push(tok)
    }
  }

  return {
    atTargets,
    imageUrls,
    quoteImageUrls,
    quoteAuthorId,
    quoteAuthorName,
    extraTokens,
    rawExtraText: extraTokens.join(' '),
  }
}

export function parseSessionForPet(
  session: Session,
  options: {
    hasTemplate: (token: string) => boolean
    matchTemplatePrefix?: (input: string) => { templateId: string; rest: string } | undefined
    commandHead?: string
    quotePoolLookup?: (msgId: string) => string[] | undefined
  },
): ParsedPetInput | null {
  const rawElements = session.elements ?? []
  const elements = stripLeadingBotMention(rawElements, session.selfId)

  const collected = {
    atTargets: [] as { id: string; name?: string }[],
    imageUrls: [] as string[],
    textParts: [] as string[],
  }
  collectElements(elements, collected)
  const { atTargets, imageUrls, textParts } = collected

  let joinedText = stripSatoriTags(textParts.join(' '))
  // Strip optional leading '/' for qq official bot style
  if (joinedText.startsWith('/')) {
    joinedText = joinedText.slice(1).trim()
  }
  if (options.commandHead && joinedText.startsWith(options.commandHead)) {
    joinedText = joinedText.slice(options.commandHead.length).trim()
  } else if (options.commandHead) {
    return null
  }

  if (!joinedText) return null

  const tokens = joinedText.split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return null

  let templateToken = ''
  let extraTokens: string[] = []

  if (options.hasTemplate(tokens[0])) {
    templateToken = tokens[0]
    extraTokens = tokens.slice(1)
  } else if (tokens.length > 1 && options.hasTemplate(tokens[tokens.length - 1])) {
    templateToken = tokens[tokens.length - 1]
    extraTokens = tokens.slice(0, -1)
  } else if (options.matchTemplatePrefix) {
    const prefixMatch = options.matchTemplatePrefix(tokens[0])
    if (!prefixMatch) return null
    templateToken = prefixMatch.templateId
    extraTokens = prefixMatch.rest ? [prefixMatch.rest, ...tokens.slice(1)] : tokens.slice(1)
  } else {
    return null
  }

  // Quote images
  let quoteImageUrls = extractImagesFromElements(session.quote?.elements)
  if (quoteImageUrls.length === 0 && session.quote?.id && options.quotePoolLookup) {
    quoteImageUrls = options.quotePoolLookup(session.quote.id) ?? []
  }

  const quoteAuthorId = session.quote?.user?.id
  const quoteAuthorName = session.quote?.user?.nick || session.quote?.user?.name

  // Numeric QQ IDs in extraTokens when no explicit @ or image
  const remainingTokens: string[] = []
  let useBotAsTarget = false
  for (const tok of extraTokens) {
    if (tok === '自己' || tok === 'me') {
      if (session.userId) atTargets.push({ id: session.userId, name: session.author?.nick || session.author?.name })
    } else if (/^\d{5,12}$/.test(tok) && session.platform === 'onebot') {
      atTargets.push({ id: tok })
    } else {
      remainingTokens.push(tok)
    }
  }

  if (
    atTargets.length === 0 &&
    imageUrls.length === 0 &&
    quoteImageUrls.length === 0 &&
    !quoteAuthorId &&
    remainingTokens.length === 0
  ) {
    useBotAsTarget = false
  }

  return {
    templateToken,
    extraTokens: remainingTokens,
    rawExtraText: remainingTokens.join(' '),
    atTargets,
    imageUrls,
    quoteImageUrls,
    quoteAuthorId,
    quoteAuthorName,
    useBotAsTarget,
  }
}
