// An <img> only ever hands a canvas frame 0 of an animation, so frames past the
// first are read with WebCodecs' ImageDecoder. nsfwjs's classifyGif can't be used:
// its gif-frames -> ndarray dependency calls `new Function`, which the MV3 CSP
// blocks (see webpack/gif-frames-stub.js).

import { ILogger } from '../utils/Logger'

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
  if (url.startsWith('data:')) return ANIMATABLE_TYPES.has(url.slice(5, url.indexOf(';')).toLowerCase())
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

type DecodedImage = CanvasImageSource & { close: () => void, displayWidth: number, displayHeight: number }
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

const toCanvas = (image: DecodedImage): HTMLCanvasElement => {
  const canvas = document.createElement('canvas')
  canvas.width = image.displayWidth
  canvas.height = image.displayHeight
  canvas.getContext('2d')?.drawImage(image, 0, 0)
  return canvas
}

const decodeSampled = async (decoder: ImageDecoderLike, url: string, type: string, logger: ILogger): Promise<HTMLCanvasElement[]> => {
  await decoder.tracks.ready
  await decoder.completed
  const track = decoder.tracks.selectedTrack
  if (track === null || !track.animated || track.frameCount <= 1) return []

  // ImageDecoder returns each frame already composited over the ones before it,
  // and seeks to any index, so only the sampled frames are decoded.
  const frames: HTMLCanvasElement[] = []
  for (const frameIndex of sampleIndices(track.frameCount, MAX_CLASSIFIED_FRAMES)) {
    const { image } = await decoder.decode({ frameIndex })
    try {
      frames.push(toCanvas(image))
    } finally {
      image.close()
    }
  }
  if (logger.status) logger.log(`Animated media: ${track.frameCount} frames (${type}), classifying ${frames.length} for ${url}`)
  return frames
}

// Sampled frames of an animation, or none when `url` isn't animated media this
// browser can decode. Never throws: no frames sends the caller down the <img> path.
export const decodeAnimationFrames = async (url: string, logger: ILogger): Promise<HTMLCanvasElement[]> => {
  const ImageDecoderCtor = getImageDecoder()
  if (ImageDecoderCtor === null) return []

  let decoder: ImageDecoderLike | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT) })
    if (!response.ok) return []
    const data = await readCapped(response)
    if (data === null) return []
    const type = resolveType(response.headers.get('content-type'), new Uint8Array(data, 0, Math.min(16, data.byteLength)))
    if (type === null || !(await ImageDecoderCtor.isTypeSupported(type))) return []

    const active = new ImageDecoderCtor({ data, type })
    decoder = active
    // close() rejects the pending decode, so a decoder that stalls can't hang the caller.
    timer = setTimeout(() => active.close(), DECODE_TIMEOUT)
    return await decodeSampled(active, url, type, logger)
  } catch (error) {
    if (logger.status) logger.log(`Frame decode failed for ${url}: ${(error as Error)?.message ?? String(error)}`)
    return []
  } finally {
    clearTimeout(timer)
    try { decoder?.close() } catch { /* already closed */ }
  }
}
