export type TemplateType = 'image' | 'gif'

export type LengthValue = number | string

export type FitType = 'fill' | 'contain' | 'cover' | 'none' | 'scale_down'

export type TextAlign = 'left' | 'center' | 'middle' | 'right'

export type TextBaseline = 'top' | 'middle' | 'center' | 'alphabetic' | 'bottom'

export type TextWrap = 'none' | 'break' | 'zoom'

export type TextStyle = 'plain' | 'bold' | 'italic' | 'bold_italic'

export type OffsetSpec = string | [LengthValue, LengthValue]

export interface ImageFilterSpec {
  type: string
  [key: string]: unknown
}

export interface RotateTransitionSpec {
  type?: 'linear' | 'cubic_bezier' | 'ease' | 'ease_in' | 'ease_out' | 'ease_in_out'
  start?: number
  end?: number
  from?: number
  to?: number
  points?: [number, number, number, number]
}

export type CropSpec =
  | null
  | undefined
  | {
      type?: 'xywh' | 'polygon'
      x?: LengthValue
      y?: LengthValue
      width?: LengthValue
      height?: LengthValue
      points?: [LengthValue, LengthValue][]
    }
  | [LengthValue, LengthValue]
  | [LengthValue, LengthValue, LengthValue, LengthValue]
  | [LengthValue, LengthValue][]

export type XYWHCoords = [LengthValue, LengthValue, LengthValue?, LengthValue?]
export type P4ACoords = [
  [LengthValue, LengthValue],
  [LengthValue, LengthValue],
  [LengthValue, LengthValue],
  [LengthValue, LengthValue],
  [LengthValue, LengthValue],
]
export type EmptyCoords = []
export type ImageCoords = XYWHCoords | P4ACoords | EmptyCoords
export type TextCoords = [LengthValue, LengthValue, LengthValue?]

export interface TemplateMetadata {
  alias?: string[]
  desc?: string
  preview?: string
  inRandomList?: boolean
  in_random_list?: boolean
  apiVersion?: number
  api_version?: number
  templateVersion?: number
  template_version?: number
  hidden?: boolean
}

export interface TemplateCanvas {
  width?: LengthValue
  height?: LengthValue
  color?: string | string[]
  length?: number | LengthValue
  reverse?: boolean
}

export interface ImageElementTemplate {
  type: 'image'
  id?: string
  key?: string | string[]
  src?: string | string[]
  coords?: ImageCoords | null | (ImageCoords | null)[]
  crop?: CropSpec | CropSpec[]
  fit?: FitType | FitType[]
  position?: OffsetSpec | OffsetSpec[]
  filter?: (ImageFilterSpec | string)[] | (ImageFilterSpec | string)[][]
  angle?: number | number[]
  rotate?: RotateTransitionSpec | boolean | null
  origin?: OffsetSpec | OffsetSpec[]
  opacity?: number | number[]
  borderRadius?: LengthValue | LengthValue[]
  border_radius?: LengthValue | LengthValue[]
  start?: number
  end?: number
  reverse?: boolean
}

export interface TextElementTemplate {
  type: 'text'
  id?: string
  text: string | string[]
  coords: TextCoords | TextCoords[]
  angle?: number | number[]
  color?: string | string[]
  fontName?: string | string[]
  font_name?: string | string[]
  font?: string | string[]
  size?: number | number[]
  maxSize?: number | number[]
  max_size?: number | number[]
  minSize?: number | number[]
  min_size?: number | number[]
  align?: TextAlign | TextAlign[]
  baseline?: TextBaseline | TextBaseline[]
  wrap?: TextWrap | TextWrap[]
  style?: TextStyle | TextStyle[]
  origin?: OffsetSpec | OffsetSpec[]
  opacity?: number | number[]
  strokeColor?: string | string[]
  stroke_color?: string | string[]
  strokeSize?: number | number[]
  stroke_size?: number | number[]
  start?: number
  end?: number
}

export interface BackgroundElementTemplate {
  type: 'background'
  id?: string
  src?: string
  reverse?: boolean
  start?: number
  end?: number
}

export type ElementTemplate =
  | ImageElementTemplate
  | TextElementTemplate
  | BackgroundElementTemplate

export interface PetpetTemplate {
  id: string
  basePath: string
  type: TemplateType
  metadata: TemplateMetadata
  elements: ElementTemplate[]
  canvas: TemplateCanvas
  delay: number | number[]
  loop?: number
  reverse?: boolean
}

export interface DecodedFrame {
  width: number
  height: number
  data: Uint8ClampedArray
  delayMs: number
}

export interface RenderInput {
  images: Record<string, Buffer | DecodedFrame[]>
  texts: Record<string, string>
  defaultFontFamily?: string
  gifQuality?: number
  gifMaxSize?: number
}

export interface RenderResult {
  buffer: Buffer
  mimeType: 'image/png' | 'image/gif'
  width: number
  height: number
  frameCount: number
}
