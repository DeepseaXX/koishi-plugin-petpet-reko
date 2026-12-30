import type { ImageFilterSpec } from './types'

export interface FilterContext {
  frameIndex: number
  totalFrames: number
  getImage?: (key: string) => { data: Uint8ClampedArray; width: number; height: number } | null
}

function getParam<T>(val: T | T[] | undefined, frameIndex: number, fallback: T): T {
  if (val === undefined || val === null) return fallback
  if (Array.isArray(val)) {
    if (val.length === 0) return fallback
    return val[frameIndex % val.length]
  }
  return val
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0
}

function sampleBilinear(
  src: Uint8ClampedArray,
  w: number,
  h: number,
  x: number,
  y: number,
): [number, number, number, number] {
  if (x < 0 || x >= w || y < 0 || y >= h) return [0, 0, 0, 0]
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const x1 = Math.min(w - 1, x0 + 1)
  const y1 = Math.min(h - 1, y0 + 1)
  const fx = x - x0
  const fy = y - y0
  const i00 = (y0 * w + x0) * 4
  const i10 = (y0 * w + x1) * 4
  const i01 = (y1 * w + x0) * 4
  const i11 = (y1 * w + x1) * 4
  const w00 = (1 - fx) * (1 - fy)
  const w10 = fx * (1 - fy)
  const w01 = (1 - fx) * fy
  const w11 = fx * fy
  return [
    src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11,
    src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11,
    src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11,
    src[i00 + 3] * w00 + src[i10 + 3] * w10 + src[i01 + 3] * w01 + src[i11 + 3] * w11,
  ]
}

function applyMirror(data: Uint8ClampedArray, w: number, h: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data.length)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const si = (y * w + (w - 1 - x)) * 4
      const di = (y * w + x) * 4
      out[di] = data[si]
      out[di + 1] = data[si + 1]
      out[di + 2] = data[si + 2]
      out[di + 3] = data[si + 3]
    }
  }
  return out
}

function applyFlip(data: Uint8ClampedArray, w: number, h: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data.length)
  const rowBytes = w * 4
  for (let y = 0; y < h; y++) {
    const srcOff = (h - 1 - y) * rowBytes
    const dstOff = y * rowBytes
    out.set(data.subarray(srcOff, srcOff + rowBytes), dstOff)
  }
  return out
}

function applyGray(data: Uint8ClampedArray): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data)
  for (let i = 0; i < out.length; i += 4) {
    const l = Math.round(0.299 * out[i] + 0.587 * out[i + 1] + 0.114 * out[i + 2])
    out[i] = l
    out[i + 1] = l
    out[i + 2] = l
  }
  return out
}

function applyBinarize(data: Uint8ClampedArray, threshold = 128): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data)
  for (let i = 0; i < out.length; i += 4) {
    const l = 0.299 * out[i] + 0.587 * out[i + 1] + 0.114 * out[i + 2]
    const v = l >= threshold ? 255 : 0
    out[i] = v
    out[i + 1] = v
    out[i + 2] = v
  }
  return out
}

// Fast 3-pass box blur approximating Gaussian blur
function applyBlur(data: Uint8ClampedArray, w: number, h: number, radius: number): Uint8ClampedArray {
  const r = Math.max(1, Math.round(radius))
  let src = new Uint8ClampedArray(data)
  let dst = new Uint8ClampedArray(data.length)

  for (let pass = 0; pass < 3; pass++) {
    // Horizontal pass
    for (let y = 0; y < h; y++) {
      let rSum = 0, gSum = 0, bSum = 0, aSum = 0
      const count = r * 2 + 1
      for (let kx = -r; kx <= r; kx++) {
        const cx = Math.max(0, Math.min(w - 1, kx))
        const idx = (y * w + cx) * 4
        rSum += src[idx]
        gSum += src[idx + 1]
        bSum += src[idx + 2]
        aSum += src[idx + 3]
      }
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4
        dst[idx] = (rSum / count) | 0
        dst[idx + 1] = (gSum / count) | 0
        dst[idx + 2] = (bSum / count) | 0
        dst[idx + 3] = (aSum / count) | 0

        const addX = Math.min(w - 1, x + r + 1)
        const subX = Math.max(0, x - r)
        const addIdx = (y * w + addX) * 4
        const subIdx = (y * w + subX) * 4
        rSum += src[addIdx] - src[subIdx]
        gSum += src[addIdx + 1] - src[subIdx + 1]
        bSum += src[addIdx + 2] - src[subIdx + 2]
        aSum += src[addIdx + 3] - src[subIdx + 3]
      }
    }
    // Vertical pass
    for (let x = 0; x < w; x++) {
      let rSum = 0, gSum = 0, bSum = 0, aSum = 0
      const count = r * 2 + 1
      for (let ky = -r; ky <= r; ky++) {
        const cy = Math.max(0, Math.min(h - 1, ky))
        const idx = (cy * w + x) * 4
        rSum += dst[idx]
        gSum += dst[idx + 1]
        bSum += dst[idx + 2]
        aSum += dst[idx + 3]
      }
      for (let y = 0; y < h; y++) {
        const idx = (y * w + x) * 4
        src[idx] = (rSum / count) | 0
        src[idx + 1] = (gSum / count) | 0
        src[idx + 2] = (bSum / count) | 0
        src[idx + 3] = (aSum / count) | 0

        const addY = Math.min(h - 1, y + r + 1)
        const subY = Math.max(0, y - r)
        const addIdx = (addY * w + x) * 4
        const subIdx = (subY * w + x) * 4
        rSum += dst[addIdx] - dst[subIdx]
        gSum += dst[addIdx + 1] - dst[subIdx + 1]
        bSum += dst[addIdx + 2] - dst[subIdx + 2]
        aSum += dst[addIdx + 3] - dst[subIdx + 3]
      }
    }
  }
  return src
}

function applySwirl(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  angle: number,
  radius: number,
  cxRatio: number,
  cyRatio: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data.length)
  const cx = w * cxRatio
  const cy = h * cyRatio
  const rMax = radius > 0 ? radius : Math.min(w, h) * 0.5

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - cx
      const dy = y - cy
      const dist = Math.hypot(dx, dy)
      let sx = x
      let sy = y
      if (dist < rMax && rMax > 0) {
        const percent = (rMax - dist) / rMax
        const theta = percent * percent * angle
        const sin = Math.sin(theta)
        const cos = Math.cos(theta)
        sx = cx + dx * cos - dy * sin
        sy = cy + dx * sin + dy * cos
      }
      const [r, g, b, a] = sampleBilinear(data, w, h, sx, sy)
      const di = (y * w + x) * 4
      out[di] = r
      out[di + 1] = g
      out[di + 2] = b
      out[di + 3] = a
    }
  }
  return out
}

function applyBulge(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  strength: number,
  radius: number,
  cxRatio: number,
  cyRatio: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data.length)
  const cx = w * cxRatio
  const cy = h * cyRatio
  const rMax = radius > 0 ? radius : Math.min(w, h) * 0.5

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - cx
      const dy = y - cy
      const dist = Math.hypot(dx, dy)
      let sx = x
      let sy = y
      if (dist < rMax && dist > 0) {
        const rn = dist / rMax
        const factor = Math.pow(rn, strength)
        sx = cx + dx * factor
        sy = cy + dy * factor
      }
      const [r, g, b, a] = sampleBilinear(data, w, h, sx, sy)
      const di = (y * w + x) * 4
      out[di] = r
      out[di + 1] = g
      out[di + 2] = b
      out[di + 3] = a
    }
  }
  return out
}

function applySwim(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  amount: number,
  scale: number,
  time: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data.length)
  const s = scale <= 0 ? 32 : scale
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = Math.sin((y / s) + time) * Math.cos((x / s) * 0.5 + time)
      const ny = Math.cos((x / s) + time) * Math.sin((y / s) * 0.5 - time)
      const [r, g, b, a] = sampleBilinear(data, w, h, x + nx * amount, y + ny * amount)
      const di = (y * w + x) * 4
      out[di] = r
      out[di + 1] = g
      out[di + 2] = b
      out[di + 3] = a
    }
  }
  return out
}

function applySwingTwist(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  frameIndex: number,
  indexOffset: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data.length)
  const t = Math.max(0, frameIndex + indexOffset)
  const amp = Math.max(0, 12 * Math.exp(-t * 0.12))
  const freq = 0.8
  for (let y = 0; y < h; y++) {
    const ratio = (h - y) / Math.max(1, h)
    const shift = Math.sin(t * freq + ratio * Math.PI * 1.5) * amp * (1 - ratio * 0.4)
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = sampleBilinear(data, w, h, x + shift, y)
      const di = (y * w + x) * 4
      out[di] = r
      out[di + 1] = g
      out[di + 2] = b
      out[di + 3] = a
    }
  }
  return out
}

function applyContrast(data: Uint8ClampedArray, contrast: number, brightness: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data)
  for (let i = 0; i < out.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const v = (out[i + c] - 128) * contrast + 128 + brightness * 255
      out[i + c] = clampByte(v)
    }
  }
  return out
}

function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  r /= 255
  g /= 255
  b /= 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  let h = 0
  if (d !== 0) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6
    else if (max === g) h = ((b - r) / d + 2) / 6
    else h = ((r - g) / d + 4) / 6
  }
  const s = max === 0 ? 0 : d / max
  return [h, s, max]
}

function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const i = Math.floor(h * 6)
  const f = h * 6 - i
  const p = v * (1 - s)
  const q = v * (1 - f * s)
  const t = v * (1 - (1 - f) * s)
  let r = 0, g = 0, b = 0
  switch (i % 6) {
    case 0: r = v; g = t; b = p; break
    case 1: r = q; g = v; b = p; break
    case 2: r = p; g = v; b = t; break
    case 3: r = p; g = q; b = v; break
    case 4: r = t; g = p; b = v; break
    case 5: r = v; g = p; b = q; break
  }
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)]
}

function applyHSB(data: Uint8ClampedArray, hFactor: number, sFactor: number, bFactor: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data)
  for (let i = 0; i < out.length; i += 4) {
    const [h, s, v] = rgbToHsv(out[i], out[i + 1], out[i + 2])
    const nh = (h + hFactor + 1) % 1
    const ns = Math.max(0, Math.min(1, s + sFactor))
    const nv = Math.max(0, Math.min(1, v + bFactor))
    const [r, g, b] = hsvToRgb(nh, ns, nv)
    out[i] = r
    out[i + 1] = g
    out[i + 2] = b
  }
  return out
}

function applyOil(data: Uint8ClampedArray, w: number, h: number, range = 3, levels = 20): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data.length)
  const r = Math.max(1, Math.min(6, Math.round(range)))
  const lvl = Math.max(4, Math.min(64, Math.round(levels)))
  const intensityCount = new Int32Array(lvl)
  const sumR = new Int32Array(lvl)
  const sumG = new Int32Array(lvl)
  const sumB = new Int32Array(lvl)

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      intensityCount.fill(0)
      sumR.fill(0)
      sumG.fill(0)
      sumB.fill(0)

      for (let ky = -r; ky <= r; ky++) {
        const py = Math.max(0, Math.min(h - 1, y + ky))
        for (let kx = -r; kx <= r; kx++) {
          const px = Math.max(0, Math.min(w - 1, x + kx))
          const idx = (py * w + px) * 4
          const curI = Math.min(
            lvl - 1,
            (((data[idx] + data[idx + 1] + data[idx + 2]) / 3) * lvl / 256) | 0,
          )
          intensityCount[curI]++
          sumR[curI] += data[idx]
          sumG[curI] += data[idx + 1]
          sumB[curI] += data[idx + 2]
        }
      }

      let maxIdx = 0
      for (let i = 1; i < lvl; i++) {
        if (intensityCount[i] > intensityCount[maxIdx]) maxIdx = i
      }
      const cnt = Math.max(1, intensityCount[maxIdx])
      const di = (y * w + x) * 4
      out[di] = (sumR[maxIdx] / cnt) | 0
      out[di + 1] = (sumG[maxIdx] / cnt) | 0
      out[di + 2] = (sumB[maxIdx] / cnt) | 0
      out[di + 3] = data[di + 3]
    }
  }
  return out
}

function applyNoise(data: Uint8ClampedArray, amount = 25): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data)
  for (let i = 0; i < out.length; i += 4) {
    const n = (Math.random() - 0.5) * 2 * amount
    out[i] = clampByte(out[i] + n)
    out[i + 1] = clampByte(out[i + 1] + n)
    out[i + 2] = clampByte(out[i + 2] + n)
  }
  return out
}

function applyDenoise(data: Uint8ClampedArray, w: number, h: number): Uint8ClampedArray {
  // 3x3 median filter per channel
  const out = new Uint8ClampedArray(data.length)
  const arr = new Uint8Array(9)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const di = (y * w + x) * 4
      for (let c = 0; c < 3; c++) {
        let k = 0
        for (let ky = -1; ky <= 1; ky++) {
          const py = Math.max(0, Math.min(h - 1, y + ky))
          for (let kx = -1; kx <= 1; kx++) {
            const px = Math.max(0, Math.min(w - 1, x + kx))
            arr[k++] = data[(py * w + px) * 4 + c]
          }
        }
        arr.sort()
        out[di + c] = arr[4]
      }
      out[di + 3] = data[di + 3]
    }
  }
  return out
}

function applyHalftone(data: Uint8ClampedArray, w: number, h: number, dotSize = 6): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data.length)
  const step = Math.max(2, Math.round(dotSize))
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const bx = Math.floor(x / step) * step + step * 0.5
      const by = Math.floor(y / step) * step + step * 0.5
      const sx = Math.min(w - 1, bx | 0)
      const sy = Math.min(h - 1, by | 0)
      const si = (sy * w + sx) * 4
      const lum = (0.299 * data[si] + 0.587 * data[si + 1] + 0.114 * data[si + 2]) / 255
      const rMax = step * 0.55
      const rDot = (1 - lum) * rMax
      const dist = Math.hypot(x - bx, y - by)
      const v = dist <= rDot ? 0 : 255
      const di = (y * w + x) * 4
      out[di] = v
      out[di + 1] = v
      out[di + 2] = v
      out[di + 3] = data[di + 3]
    }
  }
  return out
}

function applyMirage(
  frontData: Uint8ClampedArray,
  w: number,
  h: number,
  backImg: { data: Uint8ClampedArray; width: number; height: number } | null,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(frontData.length)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      // White background visible image (front)
      const l1 = 0.299 * frontData[i] + 0.587 * frontData[i + 1] + 0.114 * frontData[i + 2]
      const wLum = 128 + l1 * 0.5 // compress to [128, 255]

      // Black background hidden image (back)
      let bLum = 0
      if (backImg) {
        const bx = (x / w) * backImg.width
        const by = (y / h) * backImg.height
        const [br, bg, bb] = sampleBilinear(backImg.data, backImg.width, backImg.height, bx, by)
        const l2 = 0.299 * br + 0.587 * bg + 0.114 * bb
        bLum = l2 * 0.45 // compress to [0, 115]
      }

      const alpha = clampByte(255 - wLum + bLum)
      const gray = alpha === 0 ? 0 : clampByte((bLum * 255) / alpha)
      out[i] = gray
      out[i + 1] = gray
      out[i + 2] = gray
      out[i + 3] = alpha
    }
  }
  return out
}

export function applyFilterPipeline(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  filters: (ImageFilterSpec | string)[],
  ctx: FilterContext,
): Uint8ClampedArray {
  let curr = data
  for (const rawFilter of filters) {
    const spec: ImageFilterSpec =
      typeof rawFilter === 'string' ? { type: rawFilter } : rawFilter
    const type = String(spec.type ?? '').toLowerCase()
    const fi = ctx.frameIndex

    switch (type) {
      case 'mirror':
        curr = applyMirror(curr, width, height)
        break
      case 'flip':
        curr = applyFlip(curr, width, height)
        break
      case 'gray':
        curr = applyGray(curr)
        break
      case 'binarize':
      case 'binarization':
        curr = applyBinarize(curr, Number(getParam(spec.threshold as number | number[], fi, 128)))
        break
      case 'blur':
        curr = applyBlur(curr, width, height, Number(getParam(spec.radius as number | number[], fi, 5)))
        break
      case 'swirl':
        curr = applySwirl(
          curr,
          width,
          height,
          Number(getParam(spec.angle as number | number[], fi, 3)),
          Number(getParam(spec.radius as number | number[], fi, 0)),
          Number(getParam(spec.center_x as number | number[], fi, 0.5)),
          Number(getParam(spec.center_y as number | number[], fi, 0.5)),
        )
        break
      case 'bulge':
      case 'bulge_pinch':
        curr = applyBulge(
          curr,
          width,
          height,
          Number(getParam(spec.strength as number | number[], fi, 0.5)),
          Number(getParam(spec.radius as number | number[], fi, 0)),
          Number(getParam(spec.center_x as number | number[], fi, 0.5)),
          Number(getParam(spec.center_y as number | number[], fi, 0.5)),
        )
        break
      case 'swim':
        curr = applySwim(
          curr,
          width,
          height,
          Number(getParam(spec.amount as number | number[], fi, 12)),
          Number(getParam(spec.scale as number | number[], fi, 32)),
          Number(getParam(spec.time as number | number[], fi, fi * 0.5)),
        )
        break
      case 'swing_twist':
        curr = applySwingTwist(
          curr,
          width,
          height,
          fi,
          Number(spec.index_offset ?? spec.indexOffset ?? 0),
        )
        break
      case 'contrast':
        curr = applyContrast(
          curr,
          Number(getParam(spec.contrast as number | number[], fi, 1.2)),
          Number(getParam(spec.brightness as number | number[], fi, 0)),
        )
        break
      case 'hsb':
        curr = applyHSB(
          curr,
          Number(getParam(spec.h as number | number[], fi, 0)),
          Number(getParam(spec.s as number | number[], fi, 0)),
          Number(getParam(spec.b as number | number[], fi, 0)),
        )
        break
      case 'oil':
        curr = applyOil(
          curr,
          width,
          height,
          Number(getParam(spec.range as number | number[], fi, 3)),
          Number(getParam(spec.levels as number | number[], fi, 20)),
        )
        break
      case 'noise':
        curr = applyNoise(curr, Number(getParam(spec.amount as number | number[], fi, 25)))
        break
      case 'denoise':
        curr = applyDenoise(curr, width, height)
        break
      case 'halftone':
      case 'dot_screen':
        curr = applyHalftone(curr, width, height, Number(getParam(spec.size as number | number[], fi, 6)))
        break
      case 'mirage': {
        const backKey = String(spec.key ?? 'from')
        const backImg = ctx.getImage ? ctx.getImage(backKey) : null
        curr = applyMirage(curr, width, height, backImg)
        break
      }
      default:
        break
    }
  }
  return curr
}
