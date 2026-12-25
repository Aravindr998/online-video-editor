/** Rational frame rate, e.g. 30000/1001. */
export interface Fps { num: number; den: number }

/** x/y/w/h as 0–1 fractions of whatever they are relative to. */
export interface Rect { x: number; y: number; w: number; h: number }

export interface Asset {
  /** Content fingerprint: the same recording keeps its ID when renamed, moved or copied. */
  id: string
  name: string
  size: number
  /** Display size, with non-square pixels already applied. */
  width: number
  height: number
  fps: Fps
  durationUs: number
  videoCodec: string
  audioCodec: string | null
}

export interface Highlight {
  id: string
  assetId: string
  name: string
  inUs: number
  /** Exclusive. */
  outUs: number
  color?: string
  notes?: string
  tags?: string[]
}

/** Centre of the visible picture, 0–1 of the source, and zoom, where 1 just fills the region. */
export interface Framing { x: number; y: number; zoom: number }

/** Which layer of the layout a clip belongs to. 'broll' is extra footage laid over the rest. */
export type ClipRole = 'gameplay' | 'facecam' | 'broll' | 'none'

export type Ease = 'linear' | 'in' | 'out' | 'inOut' | 'hold' | 'bounce' | 'elastic' | 'bezier'
/** Two handles, x1 y1 x2 y2, as in CSS: across is time and must stay within 0–1, up is progress. */
export type Bezier = [number, number, number, number]
/** `frame` counts from the start of the clip. `ease` shapes the way to the next keyframe. */
export interface Keyframe { frame: number; value: number; ease: Ease; /** For the ease `bezier`. */ curve?: Bezier }
export type KeyProp = 'x' | 'y' | 'scale' | 'scaleX' | 'scaleY' | 'rotation' | 'opacity' | 'zoom' | 'focusX' | 'focusY' | 'volume' | 'intensity'

export type Blend = 'normal' | 'screen' | 'add' | 'multiply'
export interface Look {
  opacity?: number
  /** Degrees, clockwise. */
  rotation?: number
  scale?: number
  /** Width and height on their own, on top of `scale`. Not for text. */
  scaleX?: number
  scaleY?: number
  /** The point that stays put when scaling and turning, 0–1 of the box. Missing means its middle. Not for text. */
  anchor?: { x: number; y: number }
  /** Corner radius as a fraction of the shorter side; 0.5 on a square is a circle. */
  radius?: number
  /** Canvas pixels. */
  border?: number
  borderColor?: string
  shadow?: number
  /** Softens every edge that isn't on the edge of the canvas, over this share of the region's height. */
  fade?: number
  flip?: boolean
  blend?: Blend
}

/** Every value is -1 to 1, and 0 changes nothing. */
export interface ColorSettings {
  exposure?: number; contrast?: number; saturation?: number; temperature?: number; tint?: number
  highlights?: number; shadows?: number
}
export interface ChromaKey { color: string; similarity: number; smoothness: number }
/** Hides part of the source, normally the webcam embedded in the gameplay. */
export interface Cover { rect: Rect; mode: 'blur' | 'pixelate' | 'solid' }

/** Shows only what is inside a drawn shape. Points are 0–1 of the clip's box, so the shape moves along with it. */
export interface Mask {
  points: { x: number; y: number }[]
  /** Curved through the points instead of straight between them. */
  smooth: boolean
  /** Width of the soft edge, as a share of the box's shorter side. */
  feather: number
  /** Shows what is outside instead. */
  invert?: boolean
}
/** Playing speed when the recording reaches a point. */
export interface SpeedPoint { us: number; speed: number }

export interface TextStyle {
  font: string
  /** Pixels on a canvas 1080 wide. */
  size: number
  color: string
  /** Colour of the word being spoken. */
  highlight: string
  outline: number
  outlineColor: string
  background: string | null
  shadow: number
  uppercase: boolean
}
export type TextAnimation = 'none' | 'pop' | 'bounce' | 'fade' | 'slide' | 'typewriter'

export type EffectTarget = 'all' | 'facecam' | 'gameplay'
export type LayoutTransition = 'cut' | 'smooth' | 'snap' | 'bounce' | 'elastic'

/** What a clip shows or does when it isn't a piece of a recording. */
export type Content =
  | { type: 'text'; text: string; style: TextStyle; animation: TextAnimation }
  | { type: 'image'; itemId: string }
  | { type: 'sound'; soundId: string; durationUs: number }
  | { type: 'effect'; effect: string; target: EffectTarget; intensity: number; speed?: number; direction?: number }
  | { type: 'layout'; layout: string; transition: LayoutTransition; transitionFrames: number }
  /** Other clips joined into one, on the tracks they came from. Their frames count from the start of the compound. */
  | { type: 'compound'; name: string; durationUs: number; tracks: Track[] }

export interface Clip {
  id: string
  /** Empty when `content` is set. */
  assetId: string
  startFrame: number
  durationFrames: number
  /** The moment of the recording at the first frame. Played backwards, the clip goes to earlier moments from here. */
  sourceInUs: number
  role: ClipRole
  /** Clips with the same one are edited as one. */
  linkId: string | null
  /** Clips with the same one are selected, moved, copied and deleted together, but cut and trimmed on their own. */
  groupId?: string
  /** Part of the source frame to show, relative to the source. */
  crop: Rect
  /** Where it goes, relative to the canvas. The crop is scaled to cover it. */
  region: Rect
  /** Gameplay position and zoom. Missing means centred at zoom 1. */
  framing?: Framing
  content?: Content
  /** Playback rate of the footage. 0 holds one frame, below 0 plays backwards. Missing means 1. */
  speed?: number
  /** Changing speed, on top of `speed`. Tied to the recording, so cuts leave it alone. */
  curve?: SpeedPoint[]
  mask?: Mask
  look?: Look
  color?: ColorSettings
  lutId?: string
  key?: ChromaKey
  cover?: Cover
  keys?: Partial<Record<KeyProp, Keyframe[]>>
  /** 1 is unchanged. */
  volume?: number
  fadeInFrames?: number
  fadeOutFrames?: number
}

export type TrackKind = 'video' | 'audio' | 'overlay' | 'effect' | 'layout'

/** Lowers this track while the trigger is loud, or while someone speaks according to the transcript. */
export interface Ducking {
  trigger: 'speech' | 'original'
  /** Decibels. */
  threshold: number
  amount: number
  /** Milliseconds. */
  attack: number
  hold: number
  release: number
}
export interface Processing {
  highpass?: boolean
  lowpass?: boolean
  denoise?: number
  /** Decibels. */
  bass?: number
  presence?: number
  compressor?: boolean
}

export interface Track {
  id: string
  kind: TrackKind
  name: string
  /** Hidden for video, muted for audio. */
  disabled?: boolean
  locked?: boolean
  solo?: boolean
  /** 1 is unchanged. */
  volume?: number
  pan?: number
  processing?: Processing
  duck?: Ducking
  height?: number
  clips: Clip[]
}

export type CaptionMode = 'highlight' | 'karaoke' | 'box' | 'words' | 'plain'
export interface CaptionSettings {
  style: TextStyle
  mode: CaptionMode
  animation: TextAnimation
  maxWords: number
  /** Centre of the captions, 0–1 of the canvas height. */
  y: number
  /** Kept with the Short but not drawn. */
  hidden?: boolean
}
/** One spoken word, in the recording's own time, so cuts never break captions. */
export interface Word { text: string; startUs: number; endUs: number; /** Always begins a new caption. */ br?: boolean }

export interface Marker { id: string; frame: number; name: string }
export type Background = { type: 'blur' } | { type: 'color'; color: string }
  | { type: 'animated'; /** An entry of BACKDROPS. */ style: string; colors: [string, string]; /** 1 is normal, 0 stands still. */ speed: number }

export interface ExportSettings {
  format: 'mp4' | 'hevc' | 'av1' | 'webm'
  /** Shorter side in pixels. */
  resolution: 720 | 1080 | 1440
  halfRate: boolean
  quality: 'small' | 'standard' | 'high'
}

export interface Sequence {
  id: string
  name: string
  width: number
  height: number
  fps: Fps
  durationFrames: number
  /** Video tracks are ordered bottom to top. */
  tracks: Track[]
  background?: Background
  captions?: CaptionSettings
  markers?: Marker[]
  /** Playback repeats this range. */
  loop?: { from: number; to: number }
  master?: { volume?: number; limiter?: boolean }
  exportSettings?: ExportSettings
  status?: 'draft' | 'ready' | 'exported'
  highlightId?: string
}

/** A small file kept in the browser: an image, sound, font or colour table. */
export interface LibraryItem {
  id: string
  name: string
  kind: 'image' | 'sound' | 'font' | 'lut'
  /** What kind of file it was, such as "PNG". */
  format?: string
  /** The user's sound collection it came from, such as a subscription. */
  collection?: string
  durationUs?: number
  width?: number
  height?: number
}
