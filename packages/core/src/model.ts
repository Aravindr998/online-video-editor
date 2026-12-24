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
}

/** Centre of the visible picture, 0–1 of the source, and zoom, where 1 just fills the region. */
export interface Framing { x: number; y: number; zoom: number }

export type ClipRole = 'gameplay' | 'facecam' | 'none'

export interface Clip {
  id: string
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
}

export interface Track {
  id: string
  kind: 'video' | 'audio'
  name: string
  /** Hidden for video, muted for audio. */
  disabled?: boolean
  clips: Clip[]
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
}
