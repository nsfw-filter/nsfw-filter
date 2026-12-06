// Every animated format the offscreen document decodes, the single request it
// makes per image, and the media it can't read. The fixtures are solid
// red -> green -> blue (see fixtures/make-animated-fixtures.sh), so a frame count
// in the offscreen log is the evidence and the repo needs no NSFW imagery.

const fs = require('fs')
const path = require('path')

const { captureOffscreenLogs, settleImages, updateSettings } = require('./extension')

// CI's swiftshader takes ~5s per ViT inference, so a 3-frame animation needs
// ~15s. Still inside the content script's 60s analysis deadline, so an image
// that only settled because that deadline fired fails here.
const SETTLE_TIMEOUT = 45000
// fetch (10s) then the <img> fallback (10s) both time out before this settles.
const STALL_SETTLE_TIMEOUT = 40000

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const unique = (() => { let n = 0; return url => `${url}${url.includes('?') ? '&' : '?'}n=${Date.now()}-${n++}` })()

describe('Animated media', () => {
  let page
  let logs

  beforeAll(async () => {
    await updateSettings(global.__BROWSER__, { logging: true })
    logs = await captureOffscreenLogs(global.__BROWSER__)
    page = await global.__BROWSER__.newPage()
    await page.goto(`${global.__BASE_URL__}blank.html`, { waitUntil: 'domcontentloaded' })
  })

  afterAll(async () => {
    await page.close()
    await logs.stop()
    await updateSettings(global.__BROWSER__, { logging: false })
  })

  const requestsFor = async url => {
    const requests = await (await fetch(`${global.__BASE_URL__}__requests`)).json()
    return requests.filter(request => request.url === url.slice(global.__BASE_URL__.length - 1))
  }

  // APNG has PNG's signature, so it's sniffed and decoded as image/png.
  test.each([
    ['animated.gif', 'image/gif'],
    ['animated.apng', 'image/png'],
    ['animated.webp', 'image/webp'],
    ['animated.avif', 'image/avif']
  ])('classifies every frame of %s', async (file, type) => {
    const url = unique(`${global.__BASE_URL__}${file}`)
    const { results } = await settleImages(page, [url], SETTLE_TIMEOUT)

    expect(results[0]).toMatchObject({ status: 'sfw', visibility: 'visible' })
    await logs.waitFor(new RegExp(`Animated media \\(${escape(type)}\\), classifying 3 frames for ${escape(url)}$`))
  })

  test('skips sampled frames identical to the one before', async () => {
    const url = unique(`${global.__BASE_URL__}held.gif`)
    const { results } = await settleImages(page, [url], SETTLE_TIMEOUT)

    expect(results[0]).toMatchObject({ status: 'sfw', visibility: 'visible' })
    await logs.waitFor(new RegExp(`Animated media \\(image/gif\\), classifying 2 frames for ${escape(url)}$`))
  })

  test('classifies every frame of an animated data: URL', async () => {
    const gif = fs.readFileSync(path.join(__dirname, 'fixtures/animated.gif')).toString('base64')
    const url = `data:image/gif;base64,${gif}`
    const { results } = await settleImages(page, [url], SETTLE_TIMEOUT)

    expect(results[0]).toMatchObject({ status: 'sfw', visibility: 'visible' })
    await logs.waitFor(/Animated media \(image\/gif\), classifying 3 frames for data:image\/gif/)
  })

  // The page's own <img> is one request; the extension must add exactly one more,
  // not a fetch for frames plus an <img> for the still.
  test.each(['animated.gif', 'icon.png'])('fetches %s once for classification', async file => {
    const url = unique(`${global.__BASE_URL__}${file}`)
    await settleImages(page, [url], SETTLE_TIMEOUT)

    const requests = await requestsFor(url)
    const fromExtension = requests.filter(request => request.origin?.startsWith('chrome-extension://') || request.dest !== 'image')
    expect(requests).toHaveLength(2)
    expect(fromExtension).toHaveLength(1)
  })

  test('reads a still PNG as one frame', async () => {
    const url = unique(`${global.__BASE_URL__}icon.png`)
    const { results } = await settleImages(page, [url], SETTLE_TIMEOUT)

    expect(results[0]).toMatchObject({ status: 'sfw', visibility: 'visible' })
    expect(logs.lines.filter(line => line.includes(url))).toEqual(
      expect.not.arrayContaining([expect.stringMatching(/Animated media|Frame read failed/)])
    )
  })

  test('decodes a GIF served as application/octet-stream', async () => {
    const url = unique(`${global.__BASE_URL__}mislabeled.gif`)
    const { results } = await settleImages(page, [url], SETTLE_TIMEOUT)

    expect(results[0]).toMatchObject({ status: 'sfw', visibility: 'visible' })
    await logs.waitFor(new RegExp(`Animated media \\(image/gif\\), classifying 3 frames for ${escape(url)}$`))
  })

  // None of these can be classified. What matters is that each settles instead
  // of staying hidden, and that the oversized ones are never buffered in full.
  test.each([
    ['a corrupt GIF', 'broken.gif'],
    ['a 404', 'missing.gif'],
    ['a GIF past the size cap, by Content-Length', 'oversized.gif?declared'],
    ['a GIF past the size cap, streamed', 'oversized.gif']
  ])('settles %s', async (_name, file) => {
    const url = unique(`${global.__BASE_URL__}${file}`)
    const { results } = await settleImages(page, [url], SETTLE_TIMEOUT)

    expect(results[0].status).not.toBe('processing')
    expect(results[0].visibility).toBe('visible')
    expect(logs.lines.some(line => line.startsWith('Animated media') && line.includes(url))).toBe(false)
  })

  test('settles a GIF whose server stops sending', async () => {
    const url = unique(`${global.__BASE_URL__}stalled.gif`)
    const { results } = await settleImages(page, [url], STALL_SETTLE_TIMEOUT)

    expect(results[0].status).not.toBe('processing')
    expect(results[0].visibility).toBe('visible')
  }, STALL_SETTLE_TIMEOUT + 10000)
})
