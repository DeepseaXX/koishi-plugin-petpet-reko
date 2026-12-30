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

function extractImagesFromElements(elements: h[] | undefined): string[] {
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

  const atTargets: { id: string; name?: string }[] = []
  const imageUrls: string[] = []

  for (const el of elements) {
    if (el.type === 'at') {
      const id = String(el.attrs?.id ?? '')
      if (id) {
        atTargets.push({ id, name: el.attrs?.name ? String(el.attrs.name) : undefined })
      }
    } else if (el.type === 'img' || el.type === 'image') {
      const src = el.attrs?.src || el.attrs?.url
      if (typeof src === 'string' && src) imageUrls.push(src)
    }
  }

  let quoteImageUrls = extractImagesFromElements(session.quote?.elements)
  if (quoteImageUrls.length === 0 && session.quote?.id && quotePoolLookup) {
    quoteImageUrls = quotePoolLookup(session.quote.id) ?? []
  }

  const quoteAuthorId = session.quote?.user?.id
  const quoteAuthorName = session.quote?.user?.nick || session.quote?.user?.name

  const extraTokens: string[] = []
  for (const tok of rawArgs) {
    if (!tok) continue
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
    commandHead?: string
    quotePoolLookup?: (msgId: string) => string[] | undefined
  },
): ParsedPetInput | null {
  const rawElements = session.elements ?? []
  const elements = stripLeadingBotMention(rawElements, session.selfId)

  const atTargets: { id: string; name?: string }[] = []
  const imageUrls: string[] = []
  const textParts: string[] = []

  for (const el of elements) {
    if (el.type === 'at') {
      const id = String(el.attrs?.id ?? '')
      if (id) {
        atTargets.push({ id, name: el.attrs?.name ? String(el.attrs.name) : undefined })
      }
    } else if (el.type === 'img' || el.type === 'image') {
      const src = el.attrs?.src || el.attrs?.url
      if (typeof src === 'string' && src) imageUrls.push(src)
    } else if (el.type === 'text') {
      const content = String(el.attrs?.content ?? '')
      if (content) textParts.push(content)
    }
  }

  let joinedText = textParts.join(' ').trim()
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
