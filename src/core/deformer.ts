export interface Point2D {
  x: number
  y: number
}

class Matrix3D {
  constructor(
    public m00: number,
    public m01: number,
    public m02: number,
    public m10: number,
    public m11: number,
    public m12: number,
    public m20: number,
    public m21: number,
    public m22: number,
  ) {}

  clone(): Matrix3D {
    return new Matrix3D(
      this.m00,
      this.m01,
      this.m02,
      this.m10,
      this.m11,
      this.m12,
      this.m20,
      this.m21,
      this.m22,
    )
  }

  determinant(): number {
    return (
      this.m00 * (this.m11 * this.m22 - this.m12 * this.m21) -
      this.m01 * (this.m10 * this.m22 - this.m12 * this.m20) +
      this.m02 * (this.m10 * this.m21 - this.m11 * this.m20)
    )
  }

  invert(): void {
    const det = this.determinant()
    const invDet = det === 0 ? 0 : 1 / det
    const nm00 = this.m22 * this.m11 - this.m21 * this.m12
    const nm01 = -(this.m22 * this.m01 - this.m21 * this.m02)
    const nm02 = this.m12 * this.m01 - this.m11 * this.m02
    const nm10 = -(this.m22 * this.m10 - this.m20 * this.m12)
    const nm11 = this.m22 * this.m00 - this.m20 * this.m02
    const nm12 = -(this.m12 * this.m00 - this.m10 * this.m02)
    const nm20 = this.m21 * this.m10 - this.m20 * this.m11
    const nm21 = -(this.m21 * this.m00 - this.m20 * this.m01)
    const nm22 = this.m11 * this.m00 - this.m10 * this.m01
    this.m00 = nm00 * invDet
    this.m01 = nm01 * invDet
    this.m02 = nm02 * invDet
    this.m10 = nm10 * invDet
    this.m11 = nm11 * invDet
    this.m12 = nm12 * invDet
    this.m20 = nm20 * invDet
    this.m21 = nm21 * invDet
    this.m22 = nm22 * invDet
  }

  mul(b: Matrix3D): void {
    const nm00 = this.m00 * b.m00 + this.m01 * b.m10 + this.m02 * b.m20
    const nm01 = this.m00 * b.m01 + this.m01 * b.m11 + this.m02 * b.m21
    const nm02 = this.m00 * b.m02 + this.m01 * b.m12 + this.m02 * b.m22
    const nm10 = this.m10 * b.m00 + this.m11 * b.m10 + this.m12 * b.m20
    const nm11 = this.m10 * b.m01 + this.m11 * b.m11 + this.m12 * b.m21
    const nm12 = this.m10 * b.m02 + this.m11 * b.m12 + this.m12 * b.m22
    const nm20 = this.m20 * b.m00 + this.m21 * b.m10 + this.m22 * b.m20
    const nm21 = this.m20 * b.m01 + this.m21 * b.m11 + this.m22 * b.m21
    const nm22 = this.m20 * b.m02 + this.m21 * b.m12 + this.m22 * b.m22
    this.m00 = nm00
    this.m01 = nm01
    this.m02 = nm02
    this.m10 = nm10
    this.m11 = nm11
    this.m12 = nm12
    this.m20 = nm20
    this.m21 = nm21
    this.m22 = nm22
  }

  transform3(x: number, y: number, z: number): [number, number, number] {
    return [
      this.m00 * x + this.m01 * y + this.m02 * z,
      this.m10 * x + this.m11 * y + this.m12 * z,
      this.m20 * x + this.m21 * y + this.m22 * z,
    ]
  }

  transform2(x: number, y: number): [number, number] {
    const w = this.m20 * x + this.m21 * y + this.m22
    if (w === 0) return [0, 0]
    return [
      (this.m00 * x + this.m01 * y + this.m02) / w,
      (this.m10 * x + this.m11 * y + this.m12) / w,
    ]
  }
}

function computeProjectionMatrix(p: Point2D[]): Matrix3D {
  const m = new Matrix3D(
    p[0].x,
    p[1].x,
    p[2].x,
    p[0].y,
    p[1].y,
    p[2].y,
    1,
    1,
    1,
  )
  const mInv = m.clone()
  mInv.invert()
  const [px, py, pz] = mInv.transform3(p[3].x, p[3].y, 1)
  m.m00 *= px
  m.m01 *= py
  m.m02 *= pz
  m.m10 *= px
  m.m11 *= py
  m.m12 *= pz
  m.m20 *= px
  m.m21 *= py
  m.m22 *= pz
  return m
}

function computeRectMatrix(w: number, h: number): Matrix3D {
  return computeProjectionMatrix([
    { x: 0, y: 0 },
    { x: 0, y: h },
    { x: w, y: h },
    { x: w, y: 0 },
  ])
}

function pointInPolygon(x: number, y: number, poly: Point2D[]): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x
    const yi = poly[i].y
    const xj = poly[j].x
    const yj = poly[j].y
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi
    if (intersect) inside = !inside
  }
  return inside
}

/**
 * 5-point relative coords -> [4 absolute points in local bounding box, anchor offset (topLeftX, topLeftY)]
 * Points order: [topLeft, bottomLeft, bottomRight, topRight, anchor]
 */
export function toAbsoluteDeformCoords(points5: Point2D[]): {
  quad: [Point2D, Point2D, Point2D, Point2D]
  anchor: Point2D
} {
  let minX = Infinity
  let minY = Infinity
  for (let i = 0; i < 4; i++) {
    if (points5[i].x < minX) minX = points5[i].x
    if (points5[i].y < minY) minY = points5[i].y
  }
  const quad: [Point2D, Point2D, Point2D, Point2D] = [
    { x: points5[0].x - minX, y: points5[0].y - minY },
    { x: points5[1].x - minX, y: points5[1].y - minY },
    { x: points5[2].x - minX, y: points5[2].y - minY },
    { x: points5[3].x - minX, y: points5[3].y - minY },
  ]
  const anchor: Point2D = {
    x: points5[4].x + minX,
    y: points5[4].y + minY,
  }
  return { quad, anchor }
}

export function deformImageRGBA(
  srcData: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  quad: [Point2D, Point2D, Point2D, Point2D],
): { data: Uint8ClampedArray; width: number; height: number } {
  const deformedMatrix = computeProjectionMatrix(quad)
  const rectMatrix = computeRectMatrix(srcW, srcH)
  rectMatrix.invert()
  const originToDeformed = deformedMatrix.clone()
  originToDeformed.mul(rectMatrix)

  const deformedToOrigin = originToDeformed.clone()
  deformedToOrigin.invert()

  const p0 = originToDeformed.transform2(0, 0)
  const p1 = originToDeformed.transform2(0, srcH)
  const p2 = originToDeformed.transform2(srcW, srcH)
  const p3 = originToDeformed.transform2(srcW, 0)

  const poly: Point2D[] = [
    { x: p0[0], y: p0[1] },
    { x: p1[0], y: p1[1] },
    { x: p2[0], y: p2[1] },
    { x: p3[0], y: p3[1] },
  ]

  const maxX = Math.max(1, Math.ceil(Math.max(p0[0], p1[0], p2[0], p3[0])))
  const maxY = Math.max(1, Math.ceil(Math.max(p0[1], p1[1], p2[1], p3[1])))
  const dst = new Uint8ClampedArray(maxX * maxY * 4)

  for (let y = 0; y < maxY; y++) {
    for (let x = 0; x < maxX; x++) {
      if (!pointInPolygon(x + 0.5, y + 0.5, poly)) continue
      const [ox, oy] = deformedToOrigin.transform2(x + 0.5, y + 0.5)
      if (ox < 0 || ox >= srcW || oy < 0 || oy >= srcH) continue

      // Bilinear interpolation
      const x0 = Math.max(0, Math.min(srcW - 1, Math.floor(ox)))
      const y0 = Math.max(0, Math.min(srcH - 1, Math.floor(oy)))
      const x1 = Math.min(srcW - 1, x0 + 1)
      const y1 = Math.min(srcH - 1, y0 + 1)
      const fx = ox - x0
      const fy = oy - y0

      const i00 = (y0 * srcW + x0) * 4
      const i10 = (y0 * srcW + x1) * 4
      const i01 = (y1 * srcW + x0) * 4
      const i11 = (y1 * srcW + x1) * 4

      const w00 = (1 - fx) * (1 - fy)
      const w10 = fx * (1 - fy)
      const w01 = (1 - fx) * fy
      const w11 = fx * fy

      const outIdx = (y * maxX + x) * 4
      dst[outIdx] = Math.round(srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11)
      dst[outIdx + 1] = Math.round(srcData[i00 + 1] * w00 + srcData[i10 + 1] * w10 + srcData[i01 + 1] * w01 + srcData[i11 + 1] * w11)
      dst[outIdx + 2] = Math.round(srcData[i00 + 2] * w00 + srcData[i10 + 2] * w10 + srcData[i01 + 2] * w01 + srcData[i11 + 2] * w11)
      dst[outIdx + 3] = Math.round(srcData[i00 + 3] * w00 + srcData[i10 + 3] * w10 + srcData[i01 + 3] * w01 + srcData[i11 + 3] * w11)
    }
  }

  return { data: dst, width: maxX, height: maxY }
}
