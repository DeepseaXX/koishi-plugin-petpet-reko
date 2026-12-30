import fs from 'node:fs'
import path from 'node:path'
import { createCanvas, type Canvas, type SKRSContext2D } from '@napi-rs/canvas'
import { decodeImageFrames, encodeGifFrames } from './codec'
import { deformImageRGBA, toAbsoluteDeformCoords, type Point2D } from './deformer'
import { buildEvaluationOrder } from './dependency'
import { applyFilterPipeline } from './filters'
import { evaluateLength, type LengthContext } from './length'
import { drawTextElement, expandTextTemplate, layoutTextElement } from './text'
import type {
  BackgroundElementTemplate,
  CropSpec,
  DecodedFrame,
  ElementTemplate,
  FitType,
  ImageCoords,
  ImageElementTemplate,
  LengthValue,
  OffsetSpec,
  P4ACoords,
  PetpetTemplate,
  RenderInput,
  RenderResult,
  RotateTransitionSpec,
  TextAlign,
  TextBaseline,
  TextCoords,
  TextElementTemplate,
  TextStyle,
  TextWrap,
  XYWHCoords,
} from './types'

const FONT_FALLBACK_CHAIN = '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "SimHei", sans-serif'
const NUMBERED_PNG_REGEX = /^(\d+)\.png$/i

function pickFrameValue<T>(val: T | T[] | undefined, frameIndex: number, fallback: T): T {
  if (val === undefined || val === null) return fallback
  if (Array.isArray(val)) {
    if (val.length === 0) return fallback
    return val[frameIndex % val.length]
  }
  return val
}

function isP4ACoords(c: unknown): c is P4ACoords {
  return (
    Array.isArray(c) &&
    c.length === 5 &&
    Array.isArray(c[0]) &&
    c[0].length === 2 &&
    !Array.isArray(c[0][0])
  )
}

function isPerFrameImageCoords(c: unknown): c is ImageCoords[] {
  if (!Array.isArray(c) || c.length === 0) return false
  if (isP4ACoords(c)) return false
  return Array.isArray(c[0])
}

function isPerFrameTextCoords(c: unknown): c is TextCoords[] {
  return Array.isArray(c) && c.length > 0 && Array.isArray(c[0])
}

function parseOffsetSpec(
  spec: OffsetSpec | undefined,
  ctx: LengthContext,
  defaultX = 0.5,
  defaultY = 0.5,
): [number, number] {
  if (!spec) return [defaultX * ctx.cw, defaultY * ctx.ch]
  if (Array.isArray(spec)) {
    const x = evaluateLength(spec[0], { ...ctx, basePercent: ctx.cw }, defaultX * ctx.cw)
    const y = evaluateLength(spec[1], { ...ctx, basePercent: ctx.ch }, defaultY * ctx.ch)
    return [x, y]
  }
  const parts = String(spec).trim().split(/\s+/)
  const sx = parts[0] ?? 'center'
  const sy = parts[1] ?? sx

  const resolveAxis = (token: string, size: number, axis: 'x' | 'y'): number => {
    const low = token.toLowerCase()
    if (low === 'left' || low === 'top') return 0
    if (low === 'right' || low === 'bottom') return size
    if (low === 'center') return size * 0.5
    return evaluateLength(token, { ...ctx, basePercent: size }, axis === 'x' ? defaultX * size : defaultY * size)
  }

  return [resolveAxis(sx, ctx.cw, 'x'), resolveAxis(sy, ctx.ch, 'y')]
}

function cubicBezier(p1x: number, p1y: number, p2x: number, p2y: number, t: number): number {
  const u = 1 - t
  // Approximate y(t) directly for easing
  void p1x
  void p2x
  return 3 * u * u * t * p1y + 3 * u * t * t * p2y + t * t * t
}

function computeRotateAngle(
  rotate: RotateTransitionSpec | boolean | null | undefined,
  frameIndex: number,
  totalFrames: number,
): number {
  if (!rotate) return 0
  if (rotate === true) {
    return totalFrames <= 1 ? 0 : (frameIndex / totalFrames) * 360
  }
  const start = rotate.start ?? rotate.from ?? 0
  const end = rotate.end ?? rotate.to ?? 360
  const progress = totalFrames <= 1 ? 0 : frameIndex / totalFrames
  const type = (rotate.type ?? 'linear').toLowerCase()
  let eased = progress
  if (type === 'ease') eased = cubicBezier(0.25, 0.1, 0.25, 1, progress)
  else if (type === 'ease_in') eased = cubicBezier(0.42, 0, 1, 1, progress)
  else if (type === 'ease_out') eased = cubicBezier(0, 0, 0.58, 1, progress)
  else if (type === 'ease_in_out') eased = cubicBezier(0.42, 0, 0.58, 1, progress)
  else if (type === 'cubic_bezier' && rotate.points) {
    eased = cubicBezier(rotate.points[0], rotate.points[1], rotate.points[2], rotate.points[3], progress)
  }
  return start + (end - start) * eased
}

function listNumberedPngs(dirPath: string): string[] {
  if (!fs.existsSync(dirPath)) return []
  const files = fs.readdirSync(dirPath)
  const numbered: { idx: number; full: string }[] = []
  for (const f of files) {
    const m = f.match(NUMBERED_PNG_REGEX)
    if (m) {
      numbered.push({ idx: Number.parseInt(m[1], 10), full: path.join(dirPath, f) })
    }
  }
  numbered.sort((a, b) => a.idx - b.idx)
  return numbered.map((x) => x.full)
}

function frameToCanvas(frame: DecodedFrame): Canvas {
  const c = createCanvas(frame.width, frame.height)
  const ctx = c.getContext('2d')
  const imgData = ctx.createImageData(frame.width, frame.height)
  imgData.data.set(frame.data)
  ctx.putImageData(imgData, 0, 0)
  return c
}

function applyCropToFrame(frame: DecodedFrame, crop: CropSpec): DecodedFrame {
  if (!crop) return frame
  const ctxBase: LengthContext = {
    vw: frame.width,
    vh: frame.height,
    cw: frame.width,
    ch: frame.height,
    vars: {},
  }

  if (Array.isArray(crop)) {
    if (crop.length === 0) return frame
    if (Array.isArray(crop[0])) {
      // Polygon crop
      const pts = (crop as [LengthValue, LengthValue][]).map(([px, py]) => [
        evaluateLength(px, { ...ctxBase, basePercent: frame.width }),
        evaluateLength(py, { ...ctxBase, basePercent: frame.height }),
      ])
      const c = createCanvas(frame.width, frame.height)
      const g = c.getContext('2d')
      g.beginPath()
      pts.forEach(([x, y], i) => (i === 0 ? g.moveTo(x, y) : g.lineTo(x, y)))
      g.closePath()
      g.clip()
      g.drawImage(frameToCanvas(frame), 0, 0)
      return {
        width: frame.width,
        height: frame.height,
        data: new Uint8ClampedArray(g.getImageData(0, 0, frame.width, frame.height).data),
        delayMs: frame.delayMs,
      }
    }
    // [w, h] or [x, y, w, h]
    let x = 0, y = 0, w = frame.width, h = frame.height
    if (crop.length === 2) {
      w = Math.max(1, Math.round(evaluateLength(crop[0] as LengthValue, { ...ctxBase, basePercent: frame.width }, frame.width)))
      h = Math.max(1, Math.round(evaluateLength(crop[1] as LengthValue, { ...ctxBase, basePercent: frame.height }, frame.height)))
    } else if (crop.length >= 4) {
      x = Math.round(evaluateLength(crop[0] as LengthValue, { ...ctxBase, basePercent: frame.width }, 0))
      y = Math.round(evaluateLength(crop[1] as LengthValue, { ...ctxBase, basePercent: frame.height }, 0))
      w = Math.max(1, Math.round(evaluateLength(crop[2] as LengthValue, { ...ctxBase, basePercent: frame.width }, frame.width)))
      h = Math.max(1, Math.round(evaluateLength(crop[3] as LengthValue, { ...ctxBase, basePercent: frame.height }, frame.height)))
    }
    const c = createCanvas(w, h)
    const g = c.getContext('2d')
    g.drawImage(frameToCanvas(frame), x, y, w, h, 0, 0, w, h)
    return {
      width: w,
      height: h,
      data: new Uint8ClampedArray(g.getImageData(0, 0, w, h).data),
      delayMs: frame.delayMs,
    }
  }

  if (typeof crop === 'object') {
    if (crop.type === 'polygon' && crop.points?.length) {
      return applyCropToFrame(frame, crop.points)
    }
    const x = Math.round(evaluateLength(crop.x, { ...ctxBase, basePercent: frame.width }, 0))
    const y = Math.round(evaluateLength(crop.y, { ...ctxBase, basePercent: frame.height }, 0))
    const w = Math.max(1, Math.round(evaluateLength(crop.width, { ...ctxBase, basePercent: frame.width }, frame.width)))
    const h = Math.max(1, Math.round(evaluateLength(crop.height, { ...ctxBase, basePercent: frame.height }, frame.height)))
    const c = createCanvas(w, h)
    const g = c.getContext('2d')
    g.drawImage(frameToCanvas(frame), x, y, w, h, 0, 0, w, h)
    return {
      width: w,
      height: h,
      data: new Uint8ClampedArray(g.getImageData(0, 0, w, h).data),
      delayMs: frame.delayMs,
    }
  }

  return frame
}

function fitImageIntoBox(
  frame: DecodedFrame,
  boxW: number,
  boxH: number,
  fit: FitType,
  position: OffsetSpec | undefined,
  lengthCtx: LengthContext,
): DecodedFrame {
  const w = Math.max(1, Math.round(boxW))
  const h = Math.max(1, Math.round(boxH))
  const srcW = frame.width
  const srcH = frame.height

  let drawW = w
  let drawH = h
  if (fit === 'contain' || (fit === 'scale_down' && (srcW > w || srcH > h))) {
    const scale = Math.min(w / srcW, h / srcH)
    drawW = srcW * scale
    drawH = srcH * scale
  } else if (fit === 'cover') {
    const scale = Math.max(w / srcW, h / srcH)
    drawW = srcW * scale
    drawH = srcH * scale
  } else if (fit === 'none' || fit === 'scale_down') {
    drawW = srcW
    drawH = srcH
  }

  const boxCtx: LengthContext = { ...lengthCtx, cw: w, ch: h }
  const [posX, posY] = parseOffsetSpec(position, boxCtx, 0.5, 0.5)
  const ratioX = w > 0 ? posX / w : 0.5
  const ratioY = h > 0 ? posY / h : 0.5
  const dx = (w - drawW) * ratioX
  const dy = (h - drawH) * ratioY

  const c = createCanvas(w, h)
  const g = c.getContext('2d')
  g.drawImage(frameToCanvas(frame), dx, dy, drawW, drawH)
  return {
    width: w,
    height: h,
    data: new Uint8ClampedArray(g.getImageData(0, 0, w, h).data),
    delayMs: frame.delayMs,
  }
}

function applyBorderRadius(frame: DecodedFrame, radiusExpr: LengthValue | undefined): DecodedFrame {
  if (radiusExpr === undefined || radiusExpr === null || radiusExpr === '' || radiusExpr === 0) {
    return frame
  }
  const r = evaluateLength(
    radiusExpr,
    { vw: frame.width, vh: frame.height, cw: frame.width, ch: frame.height, basePercent: Math.min(frame.width, frame.height), vars: {} },
    0,
  )
  if (r <= 0) return frame
  const rad = Math.min(r, frame.width / 2, frame.height / 2)
  const c = createCanvas(frame.width, frame.height)
  const g = c.getContext('2d')
  g.beginPath()
  g.moveTo(rad, 0)
  g.arcTo(frame.width, 0, frame.width, frame.height, rad)
  g.arcTo(frame.width, frame.height, 0, frame.height, rad)
  g.arcTo(0, frame.height, 0, 0, rad)
  g.arcTo(0, 0, frame.width, 0, rad)
  g.closePath()
  g.clip()
  g.drawImage(frameToCanvas(frame), 0, 0)
  return {
    width: frame.width,
    height: frame.height,
    data: new Uint8ClampedArray(g.getImageData(0, 0, frame.width, frame.height).data),
    delayMs: frame.delayMs,
  }
}

export async function renderTemplate(
  template: PetpetTemplate,
  input: RenderInput,
): Promise<RenderResult> {
  // 1. Decode all input images
  const inputFrames = new Map<string, DecodedFrame[]>()
  for (const [k, v] of Object.entries(input.images)) {
    if (Buffer.isBuffer(v)) {
      inputFrames.set(k, await decodeImageFrames(v))
    } else {
      inputFrames.set(k, v)
    }
  }

  // Fallback mapping: if 'to' missing, use first available image; if 'from' missing, fallback to 'to'
  const firstFrames = inputFrames.values().next().value as DecodedFrame[] | undefined
  if (!inputFrames.has('to') && firstFrames) inputFrames.set('to', firstFrames)
  if (!inputFrames.has('from') && inputFrames.has('to')) inputFrames.set('from', inputFrames.get('to')!)
  if (!inputFrames.has('bot') && inputFrames.has('from')) inputFrames.set('bot', inputFrames.get('from')!)
  if (!inputFrames.has('group') && inputFrames.has('to')) inputFrames.set('group', inputFrames.get('to')!)

  // 2. Preload local asset caches (single files & numbered PNG directories)
  const localCache = new Map<string, DecodedFrame[]>()
  const loadLocal = async (rel: string): Promise<DecodedFrame[]> => {
    const abs = path.resolve(template.basePath, rel)
    if (localCache.has(abs)) return localCache.get(abs)!
    if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
      const files = listNumberedPngs(abs)
      const frames: DecodedFrame[] = []
      for (const f of files) {
        const decoded = await decodeImageFrames(fs.readFileSync(f))
        if (decoded[0]) frames.push(decoded[0])
      }
      localCache.set(abs, frames)
      return frames
    }
    if (fs.existsSync(abs)) {
      const decoded = await decodeImageFrames(fs.readFileSync(abs))
      localCache.set(abs, decoded)
      return decoded
    }
    return []
  }

  const numberedBgFrames = listNumberedPngs(template.basePath)
  const preloadedBgFrames: DecodedFrame[] = []
  const hasBgElement = template.elements.some((e) => e.type === 'background')
  if (hasBgElement && numberedBgFrames.length > 0) {
    for (const f of numberedBgFrames) {
      const decoded = await decodeImageFrames(fs.readFileSync(f))
      if (decoded[0]) preloadedBgFrames.push(decoded[0])
    }
  }

  // Preload all src assets referenced by image elements
  for (const el of template.elements) {
    if (el.type === 'image' && el.src) {
      const srcs = Array.isArray(el.src) ? el.src : [el.src]
      for (const s of srcs) await loadLocal(s)
    }
  }

  // 3. Build variable map (input image dimensions)
  const vars: Record<string, number> = {}
  for (const [k, frames] of inputFrames.entries()) {
    if (frames[0]) {
      vars[`${k}_width`] = frames[0].width
      vars[`${k}_height`] = frames[0].height
      vars[`${k}_length`] = frames.length
    }
  }

  // 4. Evaluate canvas & element dimensions in topological order
  const evalOrder = buildEvaluationOrder(template)
  let canvasW = preloadedBgFrames[0]?.width ?? 300
  let canvasH = preloadedBgFrames[0]?.height ?? 300

  const resolveImageElementSource = (el: ImageElementTemplate, frameIdx: number): DecodedFrame | null => {
    if (el.src) {
      const srcVal = pickFrameValue(el.src, frameIdx, '')
      if (srcVal) {
        const abs = path.resolve(template.basePath, srcVal)
        const frames = localCache.get(abs)
        if (frames && frames.length > 0) {
          const offset = el.start ?? 0
          const localIdx = Math.max(0, frameIdx - offset)
          return frames[localIdx % frames.length]
        }
      }
    }
    if (el.key) {
      const keyVal = pickFrameValue(el.key, frameIdx, 'to')
      const frames = inputFrames.get(keyVal) ?? inputFrames.get('to')
      if (frames && frames.length > 0) {
        return frames[frameIdx % frames.length]
      }
    }
    return null
  }

  const measureCanvas = createCanvas(1, 1)
  const measureCtx = measureCanvas.getContext('2d')

  const resolveTextParams = (el: TextElementTemplate, frameIdx: number) => {
    const rawText = pickFrameValue(el.text, frameIdx, '')
    const expanded = expandTextTemplate(rawText, input.texts)
    const tCoords: TextCoords = isPerFrameTextCoords(el.coords)
      ? el.coords[frameIdx % el.coords.length]
      : ((el.coords as TextCoords) ?? [0, 0])

    const baseLenCtx: LengthContext = { vw: canvasW, vh: canvasH, cw: canvasW, ch: canvasH, vars }
    const x = evaluateLength(tCoords[0] ?? 0, { ...baseLenCtx, basePercent: canvasW }, 0)
    const y = evaluateLength(tCoords[1] ?? 0, { ...baseLenCtx, basePercent: canvasH }, 0)
    const wrap = (pickFrameValue(el.wrap, frameIdx, 'none') as string).toLowerCase() as TextWrap
    const maxWidth =
      tCoords.length >= 3
        ? evaluateLength(tCoords[2], { ...baseLenCtx, basePercent: canvasW }, 0)
        : wrap !== 'none'
          ? 200
          : undefined

    const fontFamily = pickFrameValue(
      el.fontName ?? el.font_name ?? el.font,
      frameIdx,
      input.defaultFontFamily ?? 'MiSans',
    )
    const size = pickFrameValue(el.size ?? el.minSize ?? el.min_size, frameIdx, 16)
    const minSize = pickFrameValue(el.minSize ?? el.min_size, frameIdx, size)
    const maxSize = pickFrameValue(el.maxSize ?? el.max_size, frameIdx, 96)
    const style = (pickFrameValue(el.style, frameIdx, 'plain') as string).toLowerCase() as TextStyle

    return { expanded, x, y, maxWidth, fontFamily, size, minSize, maxSize, wrap, style }
  }

  for (const nodeIdx of evalOrder) {
    if (nodeIdx === -1) {
      // Find first local src size if canvas width/height not specified
      if (template.canvas.width !== undefined) {
        canvasW = Math.max(
          1,
          Math.round(
            evaluateLength(template.canvas.width, { vw: canvasW, vh: canvasH, cw: canvasW, ch: canvasH, vars }, canvasW),
          ),
        )
      }
      if (template.canvas.height !== undefined) {
        canvasH = Math.max(
          1,
          Math.round(
            evaluateLength(template.canvas.height, { vw: canvasW, vh: canvasH, cw: canvasW, ch: canvasH, vars }, canvasH),
          ),
        )
      }
    } else {
      const el = template.elements[nodeIdx]
      if (el.id && el.type === 'image') {
        const f = resolveImageElementSource(el, 0)
        if (f) {
          vars[`${el.id}_width`] = f.width
          vars[`${el.id}_height`] = f.height
        }
      } else if (el.id && el.type === 'text') {
        const p = resolveTextParams(el, 0)
        if (!p.expanded) {
          vars[`${el.id}_width`] = 0
          vars[`${el.id}_height`] = 0
        } else {
          const layout = layoutTextElement(measureCtx, {
            text: p.expanded,
            maxWidth: p.maxWidth,
            fontFamily: p.fontFamily,
            fontFallbackChain: FONT_FALLBACK_CHAIN,
            size: p.size,
            minSize: p.minSize,
            maxSize: p.maxSize,
            wrap: p.wrap,
            style: p.style,
          })
          vars[`${el.id}_width`] = layout.width
          vars[`${el.id}_height`] = layout.height
        }
      }
    }
  }

  // Re-evaluate canvas once if it depended on element vars
  if (template.canvas.width !== undefined) {
    canvasW = Math.max(1, Math.round(evaluateLength(template.canvas.width, { vw: canvasW, vh: canvasH, cw: canvasW, ch: canvasH, vars }, canvasW)))
  }
  if (template.canvas.height !== undefined) {
    canvasH = Math.max(1, Math.round(evaluateLength(template.canvas.height, { vw: canvasW, vh: canvasH, cw: canvasW, ch: canvasH, vars }, canvasH)))
  }

  // 5. Determine total frame count
  let totalFrames = 1
  if (template.type === 'gif') {
    if (template.canvas.length !== undefined) {
      totalFrames = Math.max(
        1,
        Math.round(evaluateLength(template.canvas.length, { vw: canvasW, vh: canvasH, cw: canvasW, ch: canvasH, vars }, 1)),
      )
    } else if (preloadedBgFrames.length > 0) {
      totalFrames = preloadedBgFrames.length
    } else {
      let maxArr = 1
      for (const el of template.elements) {
        if (el.type === 'image') {
          if (isPerFrameImageCoords(el.coords)) maxArr = Math.max(maxArr, el.coords.length)
          if (el.src && typeof el.src === 'string') {
            const abs = path.resolve(template.basePath, el.src)
            const frames = localCache.get(abs)
            if (frames && frames.length > 1) maxArr = Math.max(maxArr, frames.length)
          }
        }
      }
      if (maxArr === 1) {
        for (const frames of inputFrames.values()) {
          if (frames.length > maxArr) maxArr = frames.length
        }
      }
      totalFrames = maxArr
    }
  }

  // 6. Render each frame
  const renderedFrames: DecodedFrame[] = []
  const bgColors = Array.isArray(template.canvas.color)
    ? template.canvas.color
    : template.canvas.color
      ? [template.canvas.color]
      : []

  for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
    const effectiveIdx = template.reverse ? totalFrames - 1 - frameIdx : frameIdx
    const canvas = createCanvas(canvasW, canvasH)
    const ctx: SKRSContext2D = canvas.getContext('2d')

    if (bgColors.length > 0) {
      const bgColor = bgColors[effectiveIdx % bgColors.length]
      if (bgColor && bgColor !== '#00000000' && bgColor !== 'transparent') {
        ctx.fillStyle = bgColor
        ctx.fillRect(0, 0, canvasW, canvasH)
      }
    }

    for (const el of template.elements) {
      const start = (el as { start?: number }).start ?? 0
      const rawEnd = (el as { end?: number }).end
      const end = rawEnd === undefined ? totalFrames - 1 : rawEnd < 0 ? totalFrames + rawEnd : rawEnd
      if (effectiveIdx < start || effectiveIdx > end) continue

      if (el.type === 'background') {
        if (preloadedBgFrames.length > 0) {
          const bgFrame = preloadedBgFrames[effectiveIdx % preloadedBgFrames.length]
          ctx.drawImage(frameToCanvas(bgFrame), 0, 0, canvasW, canvasH)
        }
        continue
      }

      if (el.type === 'image') {
        const srcFrame = resolveImageElementSource(el, effectiveIdx)
        if (!srcFrame) continue

        // Crop
        const cropSpec = Array.isArray(el.crop) && el.crop.length > 0 && (Array.isArray(el.crop[0]) || typeof el.crop[0] === 'object')
          ? (el.crop[effectiveIdx % el.crop.length] as CropSpec)
          : (el.crop as CropSpec)
        const cropped = applyCropToFrame(srcFrame, cropSpec)

        const baseLenCtx: LengthContext = {
          vw: canvasW,
          vh: canvasH,
          cw: cropped.width,
          ch: cropped.height,
          vars,
        }

        // Coords
        let frameCoords: ImageCoords = []
        if (el.coords) {
          if (isPerFrameImageCoords(el.coords)) {
            frameCoords = el.coords[effectiveIdx % el.coords.length]
          } else {
            frameCoords = el.coords as ImageCoords
          }
        }

        const fit = pickFrameValue(el.fit, effectiveIdx, 'fill')
        const pos = pickFrameValue(el.position as OffsetSpec | OffsetSpec[] | undefined, effectiveIdx, undefined)
        const borderRad = pickFrameValue(
          (el.borderRadius ?? el.border_radius) as LengthValue | LengthValue[] | undefined,
          effectiveIdx,
          undefined,
        )
        const opacity = pickFrameValue(el.opacity, effectiveIdx, 1)
        const staticAngle = pickFrameValue(el.angle, effectiveIdx, 0)
        const rotAngle = computeRotateAngle(el.rotate, effectiveIdx, totalFrames)
        const totalAngle = staticAngle + rotAngle

        const filtersForFrame = (() => {
          if (!el.filter || el.filter.length === 0) return []
          if (Array.isArray(el.filter[0])) {
            return (el.filter as (typeof el.filter)[number][])[effectiveIdx % el.filter.length] as unknown as typeof el.filter
          }
          return el.filter
        })()

        if (isP4ACoords(frameCoords)) {
          // 5-point perspective deformation
          const fitted = fitImageIntoBox(cropped, cropped.width, cropped.height, fit, pos, baseLenCtx)
          const rounded = applyBorderRadius(fitted, borderRad)
          const filteredData = filtersForFrame.length
            ? applyFilterPipeline(rounded.data, rounded.width, rounded.height, filtersForFrame as never, {
                frameIndex: effectiveIdx,
                totalFrames,
                getImage: (k) => {
                  const f = inputFrames.get(k)
                  return f?.[effectiveIdx % f.length] ?? null
                },
              })
            : rounded.data

          const pts5: Point2D[] = frameCoords.map(([px, py]) => ({
            x: evaluateLength(px, { ...baseLenCtx, basePercent: canvasW }),
            y: evaluateLength(py, { ...baseLenCtx, basePercent: canvasH }),
          }))
          const { quad, anchor } = toAbsoluteDeformCoords(pts5)
          const deformed = deformImageRGBA(filteredData, rounded.width, rounded.height, quad)

          ctx.save()
          ctx.globalAlpha = Math.max(0, Math.min(1, opacity))
          ctx.drawImage(
            frameToCanvas({ ...deformed, delayMs: srcFrame.delayMs }),
            anchor.x,
            anchor.y,
          )
          ctx.restore()
        } else {
          // XYWH or Empty
          const xywh = frameCoords as XYWHCoords
          const x = xywh.length >= 1 ? evaluateLength(xywh[0], { ...baseLenCtx, basePercent: canvasW }, 0) : 0
          const y = xywh.length >= 2 ? evaluateLength(xywh[1], { ...baseLenCtx, basePercent: canvasH }, 0) : 0
          const w = xywh.length >= 3 ? evaluateLength(xywh[2], { ...baseLenCtx, basePercent: canvasW }, cropped.width) : cropped.width
          const h = xywh.length >= 4 ? evaluateLength(xywh[3], { ...baseLenCtx, basePercent: canvasH }, cropped.height) : cropped.height

          const fitted = fitImageIntoBox(cropped, w, h, fit, pos, baseLenCtx)
          const rounded = applyBorderRadius(fitted, borderRad)
          const filteredData = filtersForFrame.length
            ? applyFilterPipeline(rounded.data, rounded.width, rounded.height, filtersForFrame as never, {
                frameIndex: effectiveIdx,
                totalFrames,
                getImage: (k) => {
                  const f = inputFrames.get(k)
                  return f?.[effectiveIdx % f.length] ?? null
                },
              })
            : rounded.data

          const finalFrame: DecodedFrame = {
            width: rounded.width,
            height: rounded.height,
            data: filteredData,
            delayMs: srcFrame.delayMs,
          }

          ctx.save()
          ctx.globalAlpha = Math.max(0, Math.min(1, opacity))
          if (totalAngle !== 0) {
            const originSpec = pickFrameValue(el.origin as OffsetSpec | OffsetSpec[] | undefined, effectiveIdx, 'center center')
            const [ox, oy] = parseOffsetSpec(originSpec, { ...baseLenCtx, cw: w, ch: h }, 0.5, 0.5)
            ctx.translate(x + ox, y + oy)
            ctx.rotate((totalAngle * Math.PI) / 180)
            ctx.drawImage(frameToCanvas(finalFrame), -ox, -oy)
          } else {
            ctx.drawImage(frameToCanvas(finalFrame), x, y)
          }
          ctx.restore()
        }
        continue
      }

      if (el.type === 'text') {
        const p = resolveTextParams(el, effectiveIdx)
        if (!p.expanded) continue

        const angle = pickFrameValue(el.angle, effectiveIdx, 0)
        let originX = 0
        let originY = 0
        if (angle !== 0 && el.origin !== undefined) {
          const layout = layoutTextElement(measureCtx, {
            text: p.expanded,
            maxWidth: p.maxWidth,
            fontFamily: p.fontFamily,
            fontFallbackChain: FONT_FALLBACK_CHAIN,
            size: p.size,
            minSize: p.minSize,
            maxSize: p.maxSize,
            wrap: p.wrap,
            style: p.style,
          })
          const originSpec = pickFrameValue(el.origin as OffsetSpec | OffsetSpec[] | undefined, effectiveIdx, 'left top')
          const [ox, oy] = parseOffsetSpec(
            originSpec,
            { vw: canvasW, vh: canvasH, cw: layout.width, ch: layout.height, vars },
            0,
            0,
          )
          originX = ox
          originY = oy
        }

        drawTextElement(ctx, {
          text: p.expanded,
          x: p.x,
          y: p.y,
          maxWidth: p.maxWidth,
          fontFamily: p.fontFamily,
          fontFallbackChain: FONT_FALLBACK_CHAIN,
          size: p.size,
          minSize: p.minSize,
          maxSize: p.maxSize,
          color: pickFrameValue(el.color, effectiveIdx, '#191919'),
          strokeColor: pickFrameValue(el.strokeColor ?? el.stroke_color, effectiveIdx, '#ffffff'),
          strokeSize: pickFrameValue(el.strokeSize ?? el.stroke_size, effectiveIdx, 0),
          align: pickFrameValue(el.align, effectiveIdx, 'left') as TextAlign,
          baseline: pickFrameValue(el.baseline, effectiveIdx, 'top') as TextBaseline,
          wrap: p.wrap,
          style: p.style,
          angle,
          originX,
          originY,
          opacity: pickFrameValue(el.opacity, effectiveIdx, 1),
        })
      }
    }

    const delayMs = Array.isArray(template.delay)
      ? (template.delay[effectiveIdx % template.delay.length] ?? 65)
      : (template.delay || 65)

    const frameData = ctx.getImageData(0, 0, canvasW, canvasH)
    renderedFrames.push({
      width: canvasW,
      height: canvasH,
      data: new Uint8ClampedArray(frameData.data),
      delayMs,
    })
  }

  // 7. Encode output
  if (template.type === 'gif' && renderedFrames.length > 0) {
    const encoded = encodeGifFrames(renderedFrames, {
      quality: input.gifQuality,
      maxSize: input.gifMaxSize,
      repeat: template.loop ?? 0,
    })
    return {
      buffer: encoded.buffer,
      mimeType: 'image/gif',
      width: encoded.width,
      height: encoded.height,
      frameCount: renderedFrames.length,
    }
  }

  // Static PNG
  const outCanvas = frameToCanvas(renderedFrames[0])
  const buffer = await outCanvas.encode('png')
  return {
    buffer,
    mimeType: 'image/png',
    width: canvasW,
    height: canvasH,
    frameCount: 1,
  }
}
