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

export type Ease = 'linear' | 'in' | 'out' | 'inOut' | 'hold' | 'bounce' | 'elastic'
/** `frame` counts from the start of the clip. `ease` shapes the way to the next keyframe. */
export interface Keyframe { frame: number; value: number; ease: Ease }
export type KeyProp = 'x' | 'y' | 'scale' | 'rotation' | 'opacity' | 'zoom' | 'focusX' | 'focusY' | 'volume' | 'intensity'

export type Blend = 'normal' | 'screen' | 'add' | 'multiply'
export interface Look {
  opacity?: number
  /** Degrees, clockwise. */
  rotation?: number
  scale?: number
  /** Corner radius as a fraction of the shorter side; 0.5 on a square is a circle. */
  radius?: number
  /** Canvas pixels. */
  border?: number
  borderColor?: string
  shadow?: number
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

export interface Clip {
  id: string
  /** Empty when `content` is set. */
  assetId: string
  startFrame: number
  durationFrames: number
  sourceInUs: number
  role: ClipRole
  linkId: string | null
  /** Part of the source frame to show, relative to the source. */
  crop: Rect
  /** Where it goes, relative to the canvas. The crop is scaled to cover it. */
  region: Rect
  /** Gameplay position and zoom. Missing means centred at zoom 1. */
  framing?: Framing
  content?: Content
  /** Playback rate of the footage. 0 holds one frame. Missing means 1. */
  speed?: number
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
  durationUs?: number
  width?: number
  height?: number
}
