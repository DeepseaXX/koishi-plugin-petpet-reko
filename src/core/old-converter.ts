import fs from 'node:fs'
import path from 'node:path'
import type {
  BackgroundElementTemplate,
  CropSpec,
  ElementTemplate,
  FitType,
  ImageCoords,
  ImageElementTemplate,
  ImageFilterSpec,
  LengthValue,
  OffsetSpec,
  PetpetTemplate,
  TextAlign,
  TextBaseline,
  TextElementTemplate,
  TextStyle,
  TextWrap,
} from './types'

interface OldAvatarRaw {
  type: string
  pos: unknown[]
  posType?: 'ZOOM' | 'DEFORM'
  crop?: number[]
  cropType?: 'NONE' | 'PIXEL' | 'PERCENT'
  fit?: string
  style?: string[]
  filter?: unknown[]
  angle?: number
  origin?: 'DEFAULT' | 'CENTER'
  opacity?: number
  round?: boolean
  rotate?: boolean
  avatarOnTop?: boolean
}

interface OldTextRaw {
  text: string
  pos?: number[]
  angle?: number
  color?: string
  font?: string
  size?: number
  align?: string
  baseline?: string
  wrap?: string
  style?: string
  position?: string[]
  origin?: 'DEFAULT' | 'CENTER'
  strokeColor?: string
  strokeSize?: number
  greedy?: boolean
}

interface OldBackgroundRaw {
  size: (string | number)[]
  color?: string
  length?: number
}

export interface OldPetpetRaw {
  type: 'GIF' | 'IMG' | 'gif' | 'img'
  avatar?: OldAvatarRaw[]
  text?: OldTextRaw[]
  background?: OldBackgroundRaw
  delay?: number
  alias?: string[]
  inRandomList?: boolean
  reverse?: boolean
  hidden?: boolean
}

const BG_PNG_REGEX = /^\d+\.png$/i
const TEXT_VAR_REGEX = /\$txt([1-9]\d*)\[(.*?)]/g
const TEXT_VAR_TOKENS = ['from', 'to', 'group', 'bot'] as const

function replaceWidthHeightTokens(val: unknown): unknown {
  if (Array.isArray(val)) return val.map(replaceWidthHeightTokens)
  if (typeof val === 'string') {
    return val.replace(/width/g, '100cw').replace(/height/g, '100ch')
  }
  return val
}

function replaceElementToken(text: string): string {
  return text.replace(/Width/g, '_width').replace(/Height/g, '_height')
}

function mapOldFit(fit?: string): FitType {
  const f = (fit ?? 'fill').toLowerCase()
  if (f === 'contain' || f === 'cover' || f === 'none' || f === 'scale_down') return f
  return 'fill'
}

function mapOldStyleToFilters(styles: string[] | undefined): ImageFilterSpec[] {
  if (!styles?.length) return []
  const out: ImageFilterSpec[] = []
  for (const s of styles) {
    const up = s.toUpperCase()
    if (up === 'MIRROR') out.push({ type: 'mirror' })
    else if (up === 'FLIP') out.push({ type: 'flip' })
    else if (up === 'GRAY') out.push({ type: 'gray' })
    else if (up === 'BINARIZATION') out.push({ type: 'binarize' })
  }
  return out
}

function normalizeOldFilters(filters: unknown[] | undefined): ImageFilterSpec[] {
  if (!filters?.length) return []
  return filters
    .map((f): ImageFilterSpec | null => {
      if (typeof f === 'string') return { type: f.toLowerCase() }
      if (f && typeof f === 'object') {
        const obj = { ...(f as Record<string, unknown>) }
        if (typeof obj.type === 'string') obj.type = obj.type.toLowerCase()
        return obj as ImageFilterSpec
      }
      return null
    })
    .filter((f): f is ImageFilterSpec => f !== null)
}

function convertOldAvatar(raw: OldAvatarRaw, index: number): ImageElementTemplate {
  const replacedPos = replaceWidthHeightTokens(raw.pos) as unknown[]
  let coords: ImageCoords | ImageCoords[] = []
  if (Array.isArray(replacedPos)) {
    if (replacedPos.length === 0) {
      coords = []
    } else if (Array.isArray(replacedPos[0])) {
      // Check if it's a single P4A (5 points) or per-frame array
      if (
        replacedPos.length === 5 &&
        Array.isArray(replacedPos[0]) &&
        replacedPos[0].length === 2 &&
        typeof replacedPos[0][0] !== 'object' &&
        raw.posType === 'DEFORM'
      ) {
        coords = replacedPos as ImageCoords
      } else {
        coords = replacedPos as ImageCoords[]
      }
    } else {
      coords = replacedPos as ImageCoords
    }
  }

  let crop: CropSpec = null
  if (raw.crop && raw.crop.length >= 2 && raw.cropType !== 'NONE') {
    const unit = raw.cropType === 'PERCENT' ? 'cw' : 'px'
    const unitH = raw.cropType === 'PERCENT' ? 'ch' : 'px'
    const toL = (n: number, u: string): LengthValue => `${n}${u}`
    if (raw.crop.length === 2) {
      crop = [toL(raw.crop[0], unit), toL(raw.crop[1], unitH)]
    } else if (raw.crop.length >= 4) {
      crop = [
        toL(raw.crop[0], unit),
        toL(raw.crop[1], unitH),
        toL(raw.crop[2], unit),
        toL(raw.crop[3], unitH),
      ]
    }
  }

  const combinedFilters = [
    ...normalizeOldFilters(raw.filter),
    ...mapOldStyleToFilters(raw.style),
  ]

  const origin: OffsetSpec = raw.origin === 'CENTER' ? 'center center' : 'left top'

  return {
    type: 'image',
    id: `avatar${index}`,
    key: raw.type.toLowerCase(),
    coords,
    crop,
    fit: mapOldFit(raw.fit),
    filter: combinedFilters.length ? combinedFilters : undefined,
    angle: raw.angle ?? 0,
    rotate: raw.rotate ? { type: 'linear', start: 0, end: 360 } : null,
    origin,
    opacity: raw.opacity ?? 1,
    borderRadius: raw.round ? '50%' : undefined,
    position: 'center center',
  }
}

function convertOldText(raw: OldTextRaw, index: number): TextElementTemplate {
  let text = raw.text ?? ''
  for (const token of TEXT_VAR_TOKENS) {
    text = text.replace(new RegExp(`\\$${token}(?![a-zA-Z0-9_])`, 'g'), `\${${token}:-${token}}`)
  }
  let shouldReplaceRaw = Boolean(raw.greedy)
  text = text.replace(TEXT_VAR_REGEX, (_match, rawKey: string, defVal: string) => {
    let key: string
    if (shouldReplaceRaw) {
      shouldReplaceRaw = false
      key = 'raw'
    } else {
      const parsed = Number.parseInt(rawKey, 10)
      key = Number.isNaN(parsed) ? rawKey : String(parsed - 1)
    }
    return `\${${key}:-${defVal}}`
  })

  const pos = raw.pos ?? [0, 0]
  let x: LengthValue = `${pos[0] ?? 0}px`
  let y: LengthValue = `${pos[1] ?? 0}px`
  const w: LengthValue | undefined = pos.length > 2 ? `${pos[2]}px` : undefined

  const posX = (raw.position?.[0] ?? 'LEFT').toUpperCase()
  const posY = (raw.position?.[1] ?? 'TOP').toUpperCase()

  if (posX === 'CENTER') x = `50vw + ${x}`
  else if (posX === 'RIGHT') x = `100vw - 100cw + ${x}`

  let baseline = ((raw.baseline ?? 'ALPHABETIC').toLowerCase()) as TextBaseline
  if (posY === 'CENTER') y = `50vh + ${y}`
  else if (posY === 'BOTTOM') {
    y = `100vh - 100ch + ${y}`
    baseline = 'bottom'
  }

  const align = ((raw.align ?? 'LEFT').toLowerCase()) as TextAlign
  if (align === 'center') baseline = 'middle'

  const wrap = ((raw.wrap ?? 'NONE').toLowerCase()) as TextWrap
  const style = ((raw.style ?? 'PLAIN').toLowerCase()) as TextStyle

  const size = raw.size ?? 16
  let minSize = size
  let maxSize = 96
  if (wrap === 'zoom') {
    minSize = 16
    maxSize = size
  }

  return {
    type: 'text',
    id: `text${index}`,
    text,
    coords: w !== undefined ? [x, y, w] : [x, y],
    angle: raw.angle ?? 0,
    color: raw.color ?? '#191919',
    fontName: raw.font ? raw.font : undefined,
    size: minSize,
    maxSize,
    align,
    baseline,
    wrap,
    style,
    origin: raw.origin === 'CENTER' ? 'center center' : 'left top',
    strokeColor: raw.strokeColor ?? '#ffffff',
    strokeSize: raw.strokeSize ?? 0,
  }
}

export function convertOldTemplate(id: string, raw: OldPetpetRaw, basePath: string): PetpetTemplate {
  const elements: ElementTemplate[] = []
  let avatarIndex = 0
  let textIndex = 0

  const avatars = raw.avatar ?? []
  for (const av of avatars) {
    if (av.avatarOnTop === false) {
      elements.push(convertOldAvatar(av, avatarIndex++))
    }
  }

  let hasBgPngs = true
  try {
    const files = fs.readdirSync(basePath)
    hasBgPngs = files.some((f) => BG_PNG_REGEX.test(f))
  } catch {
    hasBgPngs = false
  }
  if (hasBgPngs) {
    const bg: BackgroundElementTemplate = { type: 'background', id: 'background' }
    elements.push(bg)
  }

  for (const av of avatars) {
    if (av.avatarOnTop !== false) {
      elements.push(convertOldAvatar(av, avatarIndex++))
    }
  }

  for (const txt of raw.text ?? []) {
    elements.push(convertOldText(txt, textIndex++))
  }

  const bg = raw.background
  const canvas = bg
    ? {
        width: replaceElementToken(String(bg.size[0] ?? '100vw')),
        height: replaceElementToken(String(bg.size[1] ?? '100vh')),
        color: bg.color ? [bg.color] : undefined,
        length: bg.length ?? 1,
      }
    : {}

  return {
    id,
    basePath,
    type: String(raw.type).toUpperCase() === 'GIF' ? 'gif' : 'image',
    metadata: {
      alias: raw.alias ?? [],
      inRandomList: raw.inRandomList ?? true,
      hidden: raw.hidden ?? false,
      apiVersion: 0,
    },
    elements,
    canvas,
    delay: raw.delay ?? 65,
    reverse: raw.reverse ?? false,
  }
}

export function loadTemplateFromDir(id: string, dirPath: string): PetpetTemplate | null {
  const newPath = path.join(dirPath, 'template.json')
  if (fs.existsSync(newPath)) {
    const raw = JSON.parse(fs.readFileSync(newPath, 'utf8').replace(/^\uFEFF/, '')) as Partial<PetpetTemplate>
    return {
      id,
      basePath: dirPath,
      type: raw.type === 'gif' ? 'gif' : 'image',
      metadata: raw.metadata ?? {},
      elements: raw.elements ?? [],
      canvas: raw.canvas ?? {},
      delay: raw.delay ?? 65,
      loop: raw.loop,
      reverse: raw.reverse ?? raw.canvas?.reverse,
    }
  }
  const oldPath = path.join(dirPath, 'data.json')
  if (fs.existsSync(oldPath)) {
    const raw = JSON.parse(fs.readFileSync(oldPath, 'utf8').replace(/^\uFEFF/, '')) as OldPetpetRaw
    return convertOldTemplate(id, raw, dirPath)
  }
  return null
}
