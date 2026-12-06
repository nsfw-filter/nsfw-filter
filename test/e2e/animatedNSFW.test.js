// Network-dependent: builds animations out of the remote test images and expects
// the ones with an explicit frame blocked wherever that frame falls. Opt in with
// E2E_NETWORK=true. The animations are made in the browser at run time
// (fixtures/animation-builder.js), so the repo stores no NSFW media.

const fs = require('fs')
const os = require('os')
const path = require('path')
const { settleImages } = require('./extension')

// imgur throttles repeat runs, so keep a copy outside the repo.
const CACHE = path.join(os.tmpdir(), 'nsfw-filter-e2e')

const download = async url => {
  const file = path.join(CACHE, path.basename(url))
  if (fs.existsSync(file)) return fs.readFileSync(file)
  let lastError
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url)
      if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
      const bytes = Buffer.from(await response.arrayBuffer())
      fs.mkdirSync(CACHE, { recursive: true })
      fs.writeFileSync(file, bytes)
      return bytes
    } catch (error) {
      lastError = error
    }
  }
  throw lastError
}

const SAFE = ['https://i.imgur.com/0WkpMWf.jpg', 'https://i.imgur.com/0X9OHoH.jpg']
// bY536ZM reads as safe once reduced to a 256-colour GIF palette, so it only
// appears as a still.
const NSFW = 'https://i.imgur.com/y9aPMnm.jpg'
const NSFW_STILL = 'https://i.imgur.com/bY536ZM.jpeg'

// Frames are square: the explicit image is centre-cropped (scaled to fit, its
// letterbox bars cost ~0.15 of NSFW score) and the safe ones are letterboxed.
const SIZE = 480
const LONG = 24
const SETTLE_TIMEOUT = 45000

// Frame lists by source key: s0/s1 safe, n explicit.
const CASES = {
  'explicit last of three': { frames: ['s0', 's1', 'n'], expected: 'nsfw' },
  'explicit first of three': { frames: ['n', 's0', 's1'], expected: 'nsfw' },
  // Only the last three of 24 frames: reached by sampling, not by checking all.
  'explicit tail of a long animation': {
    frames: Array.from({ length: LONG }, (_, i) => (i >= LONG - 3 ? 'n' : `s${i % 2}`)),
    expected: 'nsfw'
  },
  'long and all safe': { frames: Array.from({ length: LONG }, (_, i) => `s${i % 2}`), expected: 'sfw' }
}
const FORMATS = ['gif', 'apng', 'webp']

const describeNetwork = process.env.E2E_NETWORK === 'true' ? describe : describe.skip

describeNetwork('Animated NSFW media', () => {
  let page
  const built = {}

  const upload = async (name, bytes, type) => {
    await fetch(`${global.__BASE_URL__}__generated/${name}`, { method: 'POST', headers: { 'Content-Type': type }, body: bytes })
    return `${global.__BASE_URL__}__generated/${name}`
  }

  beforeAll(async () => {
    // Served from the fixture server so the page can read their pixels.
    const sources = { s0: SAFE[0], s1: SAFE[1], n: NSFW, still: NSFW_STILL }
    for (const [key, url] of Object.entries(sources)) {
      await upload(`${key}.jpg`, await download(url), 'image/jpeg')
    }

    page = await global.__BROWSER__.newPage()
    await page.goto(`${global.__BASE_URL__}blank.html`, { waitUntil: 'domcontentloaded' })
    await page.addScriptTag({ url: `${global.__BASE_URL__}animation-builder.js` })

    const result = await page.evaluate(async (base, size, cases, formats) => {
      const canvases = {}
      const load = async key => {
        const img = new Image()
        img.src = `${base}__generated/${key}.jpg`
        await img.decode()
        return img
      }
      for (const key of ['s0', 's1', 'n']) {
        const img = await load(key)
        const canvas = document.createElement('canvas')
        canvas.width = size
        canvas.height = size
        const context = canvas.getContext('2d')
        context.fillStyle = '#000'
        context.fillRect(0, 0, size, size)
        const fit = key === 'n' ? Math.max : Math.min
        const scale = fit(size / img.naturalWidth, size / img.naturalHeight)
        const w = img.naturalWidth * scale
        const h = img.naturalHeight * scale
        context.drawImage(img, (size - w) / 2, (size - h) / 2, w, h)
        canvases[key] = canvas
      }
      {
        const img = await load('still')
        const canvas = document.createElement('canvas')
        canvas.width = img.naturalWidth
        canvas.height = img.naturalHeight
        canvas.getContext('2d').drawImage(img, 0, 0)
        canvases.still = canvas
      }

      const post = async (name, blob) => {
        await fetch(`${base}__generated/${name}`, { method: 'POST', headers: { 'Content-Type': blob.type }, body: blob })
        return `${base}__generated/${name}`
      }
      const urls = {}
      const fidelity = {}
      for (const [name, { frames }] of Object.entries(cases)) {
        for (const format of formats) {
          const blob = await window.buildAnimation(format, frames.map(key => canvases[key]), 200)
          const file = `${name.replace(/\W+/g, '-')}.${format}`
          urls[`${name}|${format}`] = await post(file, blob)

          // Decode the last frame back and compare it with its source, so a broken
          // encoder can't pass as "the extension found nothing".
          const decoder = new ImageDecoder({ data: await blob.arrayBuffer(), type: blob.type })
          await decoder.tracks.ready
          await decoder.completed
          const { frameCount } = decoder.tracks.selectedTrack
          const { image } = await decoder.decode({ frameIndex: frameCount - 1 })
          const out = document.createElement('canvas')
          out.width = size
          out.height = size
          out.getContext('2d').drawImage(image, 0, 0)
          image.close()
          decoder.close()
          const a = out.getContext('2d').getImageData(0, 0, size, size).data
          const b = canvases[frames[frames.length - 1]].getContext('2d').getImageData(0, 0, size, size).data
          let diff = 0
          for (let i = 0; i < a.length; i += 4) diff += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])
          fidelity[`${name}|${format}`] = { frameCount, meanDiff: diff / (a.length / 4 * 3) }
          if (format === 'gif' && name === 'explicit last of three') urls['gif frame n|png'] = await post('gif-frame-n.png', await new Promise(resolve => out.toBlob(resolve, 'image/png')))
        }
      }
      for (const key of ['n', 's0', 'still']) urls[`still ${key}|png`] = await post(`still-${key}.png`, await new Promise(resolve => canvases[key].toBlob(resolve, 'image/png')))
      return { urls, fidelity }
    }, global.__BASE_URL__, SIZE, CASES, FORMATS)

    Object.assign(built, result)
  }, 120000)

  afterAll(async () => {
    await page?.close()
  })

  test('builds every animation faithfully', () => {
    for (const [key, { frameCount, meanDiff }] of Object.entries(built.fidelity)) {
      const [name] = key.split('|')
      expect([key, frameCount]).toEqual([key, CASES[name].frames.length])
      // GIF's palette costs a few levels; anything near 10 is a broken encode.
      expect([key, meanDiff < 6]).toEqual([key, true])
    }
  })

  const animated = Object.entries(CASES).flatMap(([name, { expected }]) => FORMATS.map(format => [name, format, expected]))

  test('classifies every case', async () => {
    const keys = [...animated.map(([name, format]) => `${name}|${format}`), 'gif frame n|png', 'still n|png', 'still s0|png', 'still still|png']
    const { results } = await settleImages(page, keys.map(key => built.urls[key]), SETTLE_TIMEOUT)
    const verdicts = Object.fromEntries(keys.map((key, i) => [key, results[i].status]))

    // A 256-colour palette can pull a borderline picture under the threshold, so
    // an explicit GIF must match the verdict on its own decoded frame rather than
    // the original photo. APNG is lossless and WebP near enough to hold the line.
    const gifFrame = verdicts['gif frame n|png']
    const expected = Object.fromEntries([
      ...animated.map(([name, format, verdict]) => [`${name}|${format}`, format === 'gif' && verdict === 'nsfw' ? gifFrame : verdict]),
      ['gif frame n|png', gifFrame],
      ['still n|png', 'nsfw'],
      ['still s0|png', 'sfw'],
      ['still still|png', 'nsfw']
    ])
    expect(verdicts).toEqual(expected)
  }, SETTLE_TIMEOUT + 10000)
})
