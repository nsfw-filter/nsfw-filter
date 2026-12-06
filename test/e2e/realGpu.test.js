// Runs only with E2E_GPU=true, on the machine's real GPU. Some tfjs failures only
// show on real-GPU WebGL (minified flag registration was one), and only real-GPU
// timings say anything about what users see.

const { realGpu } = require('./helpers')
const { captureOffscreenLogs, evaluateInOffscreen, settleImages, updateSettings } = require('./extension')

const describeGpu = realGpu ? describe : describe.skip

// Generous for a GPU: a busy page settles in a few seconds there. Still well
// under the content script's 60s deadline, so a page that only settled because
// that deadline fired fails here.
const BUSY_PAGE_BUDGET = 20000
const BUSY_PAGE_IMAGES = 30

const RENDERER = `(() => {
  const gl = document.createElement('canvas').getContext('webgl')
  if (gl === null) return null
  const info = gl.getExtension('WEBGL_debug_renderer_info')
  return gl.getParameter(info.UNMASKED_RENDERER_WEBGL)
})()`

describeGpu('Real GPU', () => {
  let logs

  beforeAll(async () => {
    await updateSettings(global.__BROWSER__, { logging: true })
    logs = await captureOffscreenLogs(global.__BROWSER__)
  })

  afterAll(async () => {
    await updateSettings(global.__BROWSER__, { logging: false, trainedModel: 'ViT_NSFW_384' })
    await logs.stop()
  })

  test('the offscreen document gets a hardware WebGL context', async () => {
    const renderer = await evaluateInOffscreen(global.__BROWSER__, RENDERER)
    expect(renderer).not.toBeNull()
    expect(renderer).not.toMatch(/SwiftShader|llvmpipe|Software/i)
  })

  // Loading a model logs the backend it landed on, so a live swap each way proves
  // both models run on WebGL instead of falling back to WASM.
  test.each(['MobileNet_v1.2', 'ViT_NSFW_384'])('loads %s on WebGL without a reload', async model => {
    const from = logs.lines.length
    await updateSettings(global.__BROWSER__, { trainedModel: model })
    const line = await logs.waitFor(new RegExp(`TFJS backend: \\S+, model: ${model.replace('.', '\\.')}`), 30000, from)
    expect(line).toMatch(/TFJS backend: webgl,/)
  })

  test('a busy page of animations and stills settles quickly', async () => {
    const page = await global.__BROWSER__.newPage()
    try {
      await page.goto(`${global.__BASE_URL__}blank.html`, { waitUntil: 'domcontentloaded' })
      const run = Date.now()
      const sources = Array.from({ length: BUSY_PAGE_IMAGES }, (_, i) => [
        `${global.__BASE_URL__}animated.gif?busy=${run}-${i}`,
        `${global.__BASE_URL__}icon.png?busy=${run}-${i}`
      ]).flat()

      const { results, elapsed } = await settleImages(page, sources, BUSY_PAGE_BUDGET)
      console.log(`${sources.length} images (${BUSY_PAGE_IMAGES} animated) settled in ${elapsed}ms`)

      expect(results.every(result => result.status === 'sfw' && result.visibility === 'visible')).toBe(true)
      expect(logs.lines.some(line => /WASM|restarting the offscreen document/.test(line))).toBe(false)
    } finally {
      await page.close()
    }
  })
})
