// An <img> only ever hands a canvas frame 0 of an animation, so frames past the
// first are read with WebCodecs' ImageDecoder. nsfwjs's classifyGif can't be used:
// its gif-frames -> ndarray dependency calls `new Function`, which the MV3 CSP
// blocks (see webpack/gif-frames-stub.js).

import { ILogger } from '../utils/Logger'

import { get2dContext } from './canvas'

// Each sampled frame is one full inference.
export const MAX_CLASSIFIED_FRAMES = 8
// The whole file sits in memory while it decodes.
const MAX_ANIMATION_BYTES = 32 * 1024 * 1024
const FETCH_TIMEOUT = 10000
const DECODE_TIMEOUT = 10000

// A still PNG, WebP or AVIF decodes as one frame and takes the <img> path.
const ANIMATABLE_TYPES = new Set(['image/gif', 'image/webp', 'image/avif', 'image/apng', 'image/png'])
const ANIMATABLE_EXTENSIONS = /\.(gif|webp|avif|apng|png)(?:$|[?#])/i

export const looksAnimatable = (url: string): boolean => {
  if (url.startsWith('blob:')) return true
  if (url.startsWith('data:')) return ANIMATABLE_TYPES.has(url.slice(5).split(/[;,]/)[0].toLowerCase())
  if (!url.startsWith('http')) return false
  try {
    return ANIMATABLE_EXTENSIONS.test(new URL(url).pathname)
  } catch {
    return ANIMATABLE_EXTENSIONS.test(url)
  }
}

export const magicType = (bytes: Uint8Array): string | null => {
  const starts = (...sig: number[]): boolean => sig.every((byte, i) => bytes[i] === byte)
  if (starts(0x47, 0x49, 0x46, 0x38)) return 'image/gif'
  if (starts(0x89, 0x50, 0x4e, 0x47)) return 'image/png'
  // RIFF....WEBP
  if (starts(0x52, 0x49, 0x46, 0x46) &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp'
  // ISO-BMFF 'ftyp' box with an AVIF brand
  if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11])
    if (brand === 'avif' || brand === 'avis') return 'image/avif'
  }
  return null
}

// Servers often label a GIF image/jpeg or application/octet-stream, so the bytes
// win over a header that names a still format.
const resolveType = (contentType: string | null, bytes: Uint8Array): string | null => {
  const sniffed = magicType(bytes)
  if (sniffed !== null) return sniffed
  const declared = contentType?.split(';')[0].trim().toLowerCase() ?? ''
  return ANIMATABLE_TYPES.has(declared) ? declared : null
}

// First and last frame always, the rest evenly between: animations often open on
// an innocuous title card.
export const sampleIndices = (count: number, limit: number): number[] => {
  if (count <= limit) return Array.from({ length: count }, (_, i) => i)
  return Array.from({ length: limit }, (_, i) => Math.round((i * (count - 1)) / (limit - 1)))
}

const readCapped = async (response: Response): Promise<ArrayBuffer | null> => {
  if (Number(response.headers.get('content-length') ?? 0) > MAX_ANIMATION_BYTES) return null
  if (response.body === null) return null
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_ANIMATION_BYTES) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  const data = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    data.set(chunk, offset)
    offset += chunk.byteLength
  }
  return data.buffer
}

type DecodedImage = CanvasImageSource & { close: () => void }
type ImageDecoderLike = {
  tracks: { ready: Promise<void>, selectedTrack: { frameCount: number, animated: boolean } | null }
  completed: Promise<void>
  decode: (options: { frameIndex: number }) => Promise<{ image: DecodedImage }>
  close: () => void
}
type ImageDecoderConstructor = {
  new (init: { data: ArrayBuffer, type: string }): ImageDecoderLike
  isTypeSupported: (type: string) => Promise<boolean>
}

const getImageDecoder = (): ImageDecoderConstructor | null =>
  (globalThis as unknown as { ImageDecoder?: ImageDecoderConstructor }).ImageDecoder ?? null

// Squashed straight to the model's input size. A still is read at full size and
// resized tensor-side instead, but holding eight frames of a 4K animation that
// way would take hundreds of MB.
const toCanvas = (image: CanvasImageSource, size: number): HTMLCanvasElement => {
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = get2dContext(canvas)
  if (ctx) {
    ctx.fillStyle = '#fff' // on white, like stills
    ctx.fillRect(0, 0, size, size)
    ctx.drawImage(image, 0, 0, size, size)
  }
  return canvas
}

// Largest per-channel difference (0-255) any pixel may show for two frames to
// count as the same. Compared at the classifier's input size and as a maximum,
// not a mean, so any change the model could see keeps the frame.
const SAME_FRAME_TOLERANCE = 4

const pixels = (canvas: HTMLCanvasElement): Uint8ClampedArray =>
  canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data ?? new Uint8ClampedArray()

export const sameFrame = (a: Uint8ClampedArray, b: Uint8ClampedArray): boolean => {
  if (a.length === 0 || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(a[i] - b[i]) > SAME_FRAME_TOLERANCE) return false
  }
  return true
}

// Sampled frames when the bytes are a multi-frame animation, [] when they're a
// still this decoder reads, or null when it can't read them at all.
const decodeAnimation = async (data: ArrayBuffer, type: string, size: number): Promise<HTMLCanvasElement[] | null> => {
  const ImageDecoderCtor = getImageDecoder()
  if (ImageDecoderCtor === null || !(await ImageDecoderCtor.isTypeSupported(type))) return null

  const decoder = new ImageDecoderCtor({ data, type })
  // close() rejects the pending decode, so a decoder that stalls can't hang the caller.
  const timer = setTimeout(() => decoder.close(), DECODE_TIMEOUT)
  try {
    await decoder.tracks.ready
    await decoder.completed
    const track = decoder.tracks.selectedTrack
    if (track === null || !track.animated || track.frameCount <= 1) return []

    // ImageDecoder returns each frame already composited over the ones before it,
    // and seeks to any index, so only the sampled frames are decoded. A frame the
    // same as the last one kept would get the same verdict, so it costs no
    // inference: GIFs often hold one picture across many frames.
    const frames: HTMLCanvasElement[] = []
    let previous: Uint8ClampedArray = new Uint8ClampedArray()
    for (const frameIndex of sampleIndices(track.frameCount, MAX_CLASSIFIED_FRAMES)) {
      const { image } = await decoder.decode({ frameIndex })
      try {
        const frame = toCanvas(image, size)
        const current = pixels(frame)
        if (sameFrame(current, previous)) continue
        frames.push(frame)
        previous = current
      } finally {
        image.close()
      }
    }
    return frames
  } finally {
    clearTimeout(timer)
    try { decoder.close() } catch { /* already closed */ }
  }
}

// createImageBitmap applies EXIF orientation the way <img> does.
const decodeStill = async (data: ArrayBuffer, type: string | null, size: number): Promise<HTMLCanvasElement> => {
  const bitmap = await createImageBitmap(new Blob([data], type === null ? {} : { type }))
  try {
    return toCanvas(bitmap, size)
  } finally {
    bitmap.close()
  }
}

// Bounds the decoded frames alive at once: a slot is held from the fetch until
// the frames are classified, so a page full of animations can't pile canvases up
// behind the serialised model. Classification is serial anyway, so more slots
// would add memory, not throughput.
const MAX_FRAME_SLOTS = 6
// Past this the caller takes the <img> path instead, so slow hosts holding every
// slot can't push other images toward the content script's 60s reveal deadline.
const FRAME_SLOT_TIMEOUT = 10000
let activeSlots = 0
const waitingSlots: Array<() => void> = []

const acquireFrameSlot = async (): Promise<boolean> => {
  if (activeSlots < MAX_FRAME_SLOTS) {
    activeSlots++
    return true
  }
  return await new Promise<boolean>(resolve => {
    const grant = (): void => {
      clearTimeout(timer)
      resolve(true)
    }
    const timer = setTimeout(() => {
      const index = waitingSlots.indexOf(grant)
      if (index < 0) return
      waitingSlots.splice(index, 1)
      resolve(false)
    }, FRAME_SLOT_TIMEOUT)
    waitingSlots.push(grant)
  })
}

const releaseFrameSlot = (): void => {
  const next = waitingSlots.shift()
  if (next !== undefined) next()
  else activeSlots--
}

// null when no slot came free in time.
export const withFrameSlot = async <T>(work: () => Promise<T>): Promise<T | null> => {
  if (!(await acquireFrameSlot())) return null
  try {
    return await work()
  } finally {
    releaseFrameSlot()
  }
}

// One request serves both cases: the sampled frames of an animation, or the
// single frame of a still. null means the bytes couldn't be fetched or decoded
// here, and the caller falls back to <img>. Never throws.
export const readFrames = async (url: string, size: number, logger: ILogger): Promise<HTMLCanvasElement[] | null> => {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT) })
    if (!response.ok) return null
    const data = await readCapped(response)
    if (data === null) return null
    const type = resolveType(response.headers.get('content-type'), new Uint8Array(data, 0, Math.min(16, data.byteLength)))

    const frames = type === null ? null : await decodeAnimation(data, type, size)
    if (frames !== null && frames.length > 0) {
      if (logger.status) logger.log(`Animated media (${type}), classifying ${frames.length} frames for ${url}`)
      return frames
    }
    return [await decodeStill(data, type, size)]
  } catch (error) {
    if (logger.status) logger.log(`Frame read failed for ${url}: ${(error as Error)?.message ?? String(error)}`)
    return null
  }
}
