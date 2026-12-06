import { looksAnimatable, magicType, MAX_CLASSIFIED_FRAMES, sameFrame, sampleIndices } from '../../src/offscreen/frames'

// looksAnimatable decides which URLs are fetched and decoded frame by frame
// instead of loaded through <img>, so it decides which media can be filtered past
// its first frame at all. Too narrow and animated content slips through.
describe('looksAnimatable', () => {
  test.each([
    'https://example.com/cat.gif',
    'https://example.com/cat.GIF',
    'https://example.com/cat.webp',
    'https://example.com/cat.avif',
    'https://example.com/cat.apng',
    'https://example.com/cat.png'
  ])('accepts animatable container %s', url => {
    expect(looksAnimatable(url)).toBe(true)
  })

  test('ignores the query string when reading the extension', () => {
    expect(looksAnimatable('https://example.com/cat.gif?w=400&v=2')).toBe(true)
    // A .jpg with "gif" elsewhere in the URL is still a JPEG.
    expect(looksAnimatable('https://example.com/gif/cat.jpg')).toBe(false)
    expect(looksAnimatable('https://example.com/cat.jpg?format=gif')).toBe(false)
  })

  test.each([
    'https://example.com/cat.jpg',
    'https://example.com/cat.jpeg',
    'https://example.com/cat.svg',
    'https://example.com/photo'
  ])('skips still or unknown media %s', url => {
    expect(looksAnimatable(url)).toBe(false)
  })

  test('reads the media type out of a data URL', () => {
    expect(looksAnimatable('data:image/gif;base64,R0lGODlh')).toBe(true)
    expect(looksAnimatable('data:image/jpeg;base64,/9j/4AAQ')).toBe(false)
    expect(looksAnimatable('data:image/gif,%47%49%46%38')).toBe(true)
    expect(looksAnimatable('data:image/jpeg,%FF%D8')).toBe(false)
  })

  test('always tries blob URLs, whose type the URL never reveals', () => {
    expect(looksAnimatable('blob:https://example.com/8f1d-4c2a')).toBe(true)
  })

  test('skips schemes the offscreen document cannot fetch', () => {
    expect(looksAnimatable('chrome-extension://abc/images/icon128.png')).toBe(false)
    expect(looksAnimatable('')).toBe(false)
  })
})

describe('sampleIndices', () => {
  test('takes every frame of a short animation', () => {
    expect(sampleIndices(3, MAX_CLASSIFIED_FRAMES)).toEqual([0, 1, 2])
  })

  // Content that only appears at the end of a long GIF must still be sampled.
  test('spreads samples across a long animation, ending on the last frame', () => {
    const picked = sampleIndices(500, MAX_CLASSIFIED_FRAMES)
    expect(picked).toHaveLength(MAX_CLASSIFIED_FRAMES)
    expect(picked[0]).toBe(0)
    expect(picked[picked.length - 1]).toBe(499)
    expect(new Set(picked).size).toBe(picked.length)
  })
})

describe('magicType', () => {
  const bytes = (...values: Array<number | string>): Uint8Array =>
    Uint8Array.from(values.flatMap(v => typeof v === 'string' ? [...v].map(c => c.charCodeAt(0)) : [v]))

  test.each([
    ['image/gif', bytes('GIF89a', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)],
    ['image/png', bytes(0x89, 'PNG', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0)],
    ['image/webp', bytes('RIFF', 0, 0, 0, 0, 'WEBPVP8X')],
    ['image/avif', bytes(0, 0, 0, 0x20, 'ftypavif', 0, 0, 0, 0)]
  ])('recognises %s', (type, data) => {
    expect(magicType(data)).toBe(type)
  })

  test('returns null for a JPEG', () => {
    expect(magicType(bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0))).toBeNull()
  })
})

// A skipped frame is never classified, so "same" has to mean the same picture,
// not a similar one.
describe('sameFrame', () => {
  const solid = (value: number): Uint8ClampedArray => new Uint8ClampedArray(224 * 224 * 4).fill(value)

  test('matches identical frames and encoder noise', () => {
    expect(sameFrame(solid(120), solid(120))).toBe(true)
    const noisy = solid(120)
    for (let i = 0; i < noisy.length; i += 7) noisy[i] = 123
    expect(sameFrame(noisy, solid(120))).toBe(true)
  })

  test('tells apart frames that differ in a single pixel', () => {
    const changed = solid(120)
    changed.set([140, 120, 120], 4 * 200)
    expect(sameFrame(changed, solid(120))).toBe(false)
  })

  test('never matches when there is no previous frame', () => {
    expect(sameFrame(solid(0), new Uint8ClampedArray())).toBe(false)
  })
})
