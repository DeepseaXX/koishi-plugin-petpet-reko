import { createCanvas, loadImage } from '@napi-rs/canvas'
import { GIFEncoder, applyPalette, quantize } from 'gifenc'
import { decompressFrames, parseGIF } from 'gifuct-js'
import type { DecodedFrame } from './types'

function isGifBuffer(buf: Buffer): boolean {
  return buf.length >= 6 && buf.subarray(0, 6).toString('ascii').startsWith('GIF8')
}

export async function decodeImageFrames(buf: Buffer): Promise<DecodedFrame[]> {
  if (isGifBuffer(buf)) {
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
    const gif = parseGIF(ab)
    const frames = decompressFrames(gif, true)
    if (frames.length > 0) {
      const width = gif.lsd.width
      const height = gif.lsd.height
      const fullCanvas = createCanvas(width, height)
      const fullCtx = fullCanvas.getContext('2d')
      const out: DecodedFrame[] = []

      for (const f of frames) {
        const prev =
          f.disposalType === 3 ? fullCtx.getImageData(0, 0, width, height) : null

        const patchCanvas = createCanvas(f.dims.width, f.dims.height)
        const patchCtx = patchCanvas.getContext('2d')
        const imgData = patchCtx.createImageData(f.dims.width, f.dims.height)
        imgData.data.set(f.patch)
        patchCtx.putImageData(imgData, 0, 0)
        fullCtx.drawImage(patchCanvas, f.dims.left, f.dims.top)

        const composite = fullCtx.getImageData(0, 0, width, height)
        out.push({
          width,
          height,
          data: new Uint8ClampedArray(composite.data),
          delayMs: Math.max(20, (f.delay || 10) * 10),
        })

        if (f.disposalType === 2) {
          fullCtx.clearRect(f.dims.left, f.dims.top, f.dims.width, f.dims.height)
        } else if (f.disposalType === 3 && prev) {
          fullCtx.putImageData(prev, 0, 0)
        }
      }
      return out
    }
  }

  const img = await loadImage(buf)
  const w = Math.max(1, img.width)
  const h = Math.max(1, img.height)
  const canvas = createCanvas(w, h)
  const ctx = canvas.getContext('2d')
  ctx.drawImage(img, 0, 0, w, h)
  const imgData = ctx.getImageData(0, 0, w, h)
  return [
    {
      width: w,
      height: h,
      data: new Uint8ClampedArray(imgData.data),
      delayMs: 65,
    },
  ]
}

export function encodeGifFrames(
  frames: DecodedFrame[],
  options: { quality?: number; maxSize?: number; repeat?: number } = {},
): { buffer: Buffer; width: number; height: number } {
  if (frames.length === 0) {
    throw new Error('Cannot encode empty GIF frames')
  }

  let targetW = frames[0].width
  let targetH = frames[0].height
  const maxSize = options.maxSize ?? 0
  if (maxSize > 0 && (targetW > maxSize || targetH > maxSize)) {
    const scale = Math.min(maxSize / targetW, maxSize / targetH)
    targetW = Math.max(1, Math.round(targetW * scale))
    targetH = Math.max(1, Math.round(targetH * scale))
  }

  const needResize = targetW !== frames[0].width || targetH !== frames[0].height
  const gif = GIFEncoder()
  const maxColors = 256

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i]
    let rgba = f.data
    if (needResize) {
      const srcCanvas = createCanvas(f.width, f.height)
      const srcCtx = srcCanvas.getContext('2d')
      const srcImg = srcCtx.createImageData(f.width, f.height)
      srcImg.data.set(f.data)
      srcCtx.putImageData(srcImg, 0, 0)

      const dstCanvas = createCanvas(targetW, targetH)
      const dstCtx = dstCanvas.getContext('2d')
      dstCtx.drawImage(srcCanvas, 0, 0, targetW, targetH)
      rgba = new Uint8ClampedArray(dstCtx.getImageData(0, 0, targetW, targetH).data)
    }

    // Check if frame has transparency
    let hasAlpha = false
    for (let p = 3; p < rgba.length; p += 4) {
      if (rgba[p] < 128) {
        hasAlpha = true
        break
      }
    }

    const palette = quantize(rgba, hasAlpha ? 255 : maxColors, { format: 'rgba4444', oneBitAlpha: hasAlpha })
    const index = applyPalette(rgba, palette, 'rgba4444')

    let transparentIndex = -1
    if (hasAlpha) {
      for (let p = 0; p < palette.length; p++) {
        if ((palette[p][3] ?? 255) < 128) {
          transparentIndex = p
          break
        }
      }
    }

    gif.writeFrame(index, targetW, targetH, {
      palette,
      delay: Math.max(20, Math.round(f.delayMs)),
      repeat: i === 0 ? (options.repeat ?? 0) : undefined,
      transparent: transparentIndex !== -1,
      transparentIndex: transparentIndex !== -1 ? transparentIndex : 0,
      dispose: hasAlpha ? 2 : 1,
    })
  }

  gif.finish()
  return {
    buffer: Buffer.from(gif.bytes()),
    width: targetW,
    height: targetH,
  }
}
