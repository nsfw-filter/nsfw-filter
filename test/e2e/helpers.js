const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')

const extensionPath = path.join(__dirname, '../../dist')
const fixturesPath = path.join(__dirname, 'fixtures')

// Resolve a Chrome binary that works locally and on CI:
// 1. CI images (mujo-code/puppeteer-headful) provide Chrome via an env var.
// 2. puppeteer.executablePath() points at the version it shipped with, which is
//    not always the Chrome for Testing build actually installed in the cache.
// 3. Local fallback: whatever build is in the Puppeteer cache, resolving the
//    platform-specific binary instead of assuming macOS.
// Returns undefined if none resolve, so puppeteer falls back to its own default.
const resolveChromePath = () => {
  const fromEnv = process.env.PUPPETEER_EXEC_PATH ?? process.env.PUPPETEER_EXECUTABLE_PATH
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv

  const declared = require('puppeteer').executablePath()
  if (declared && fs.existsSync(declared)) return declared

  const cache = path.join(os.homedir(), '.cache/puppeteer/chrome')
  if (!fs.existsSync(cache)) return undefined
  const build = fs.readdirSync(cache).sort().pop()
  if (build === undefined) return undefined

  return [
    ['chrome-linux64', 'chrome'],
    ['chrome-mac-arm64', 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'],
    ['chrome-mac-x64', 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'],
    ['chrome-win64', 'chrome.exe']
  ].map(parts => path.join(cache, build, ...parts)).find(p => fs.existsSync(p))
}

// E2E_GPU=true runs the WebGL browser on the machine's real GPU instead of
// SwiftShader. Some tfjs bugs only show on real-GPU WebGL (minified flag
// registration was one), and timings from software GL say nothing about users.
const realGpu = process.env.E2E_GPU === 'true'

// `webgl: false` turns GL off entirely instead of enabling software GL, so the
// offscreen document has to come up on WASM, the path a machine with no usable
// GPU takes.
const launchOptions = ({ webgl = true } = {}) => ({
  headless: process.env.HEADLESS !== 'false',
  executablePath: resolveChromePath(),
  defaultViewport: null,
  // Chrome disables extensions under automation by default; allow ours through.
  ignoreDefaultArgs: ['--disable-extensions'],
  args: [
    `--disable-extensions-except=${extensionPath}`,
    `--load-extension=${extensionPath}`,
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    ...(!webgl
      ? ['--disable-gpu', '--disable-software-rasterizer', '--use-gl=disabled']
      : realGpu
        ? []
        // The model runs on WebGL; force a software backend so it works without a GPU.
        : ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader'])
  ]
})

const CONTENT_TYPES = {
  '.html': 'text/html',
  '.png': 'image/png',
  '.apng': 'image/apng',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.webm': 'video/webm',
  '.css': 'text/css'
}

// One past the offscreen document's 32MB read cap.
const OVERSIZED_BYTES = 32 * 1024 * 1024 + 1
// Past the offscreen fetch and load timeouts (10s each) combined.
const STALL_MS = 25000

// Long enough that the Manifest V2 budget of 1s would have given up on it, short
// enough to stay well inside the current one.
const SLOW_IMAGE_DELAY = 2500

// A small static server so tests run against local fixtures instead of remote
// hosts. Local images load instantly, which keeps classification deterministic.
//
// Every request is recorded, so a test can count how often the extension fetched
// a URL (GET /__requests). Bodies POSTed to /__generated/<name> are served back
// from the same path, for media a test builds in the browser at run time.
const startFixtureServer = async () => {
  const icon = fs.readFileSync(path.join(extensionPath, 'images/icon128.png'))
  const animatedGif = fs.readFileSync(path.join(fixturesPath, 'animated.gif'))
  const requests = []
  const generated = new Map()

  const server = http.createServer((req, res) => {
    const url = req.url.split('?')[0]

    if (url === '/__requests') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(requests))
      return
    }
    requests.push({ url: req.url, origin: req.headers.origin ?? null, dest: req.headers['sec-fetch-dest'] ?? null })

    if (url.startsWith('/__generated/')) {
      if (req.method === 'POST') {
        const chunks = []
        req.on('data', chunk => chunks.push(chunk))
        req.on('end', () => {
          generated.set(url, { body: Buffer.concat(chunks), type: req.headers['content-type'] })
          res.writeHead(204, { 'Access-Control-Allow-Origin': '*' })
          res.end()
        })
        return
      }
      const entry = generated.get(url)
      res.writeHead(entry === undefined ? 404 : 200, entry === undefined ? {} : { 'Content-Type': entry.type })
      res.end(entry?.body)
      return
    }

    // Animated media the offscreen document can't decode, or shouldn't wait on.
    // Each must still settle instead of leaving its image hidden.
    if (url === '/broken.gif') {
      res.writeHead(200, { 'Content-Type': 'image/gif' })
      res.end(Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(512, 0xab)]))
      return
    }
    // Servers often send a GIF as octet-stream; the bytes, not the header, decide.
    if (url === '/mislabeled.gif') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
      res.end(animatedGif)
      return
    }
    if (url === '/oversized.gif') {
      const body = Buffer.alloc(OVERSIZED_BYTES)
      animatedGif.copy(body)
      // ?declared tests the Content-Length check; without it the streamed count.
      res.writeHead(200, {
        'Content-Type': 'image/gif',
        ...(req.url.includes('declared') ? { 'Content-Length': body.length } : {})
      })
      res.end(body)
      return
    }
    if (url === '/stalled.gif') {
      res.writeHead(200, { 'Content-Type': 'image/gif' })
      res.write(animatedGif.subarray(0, 16))
      setTimeout(() => res.destroy(), STALL_MS).unref()
      return
    }
    if (url === '/icon.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' })
      res.end(icon)
      return
    }

    // The same icon, answered slower than a fast local file but well inside the
    // offscreen document's load budget. slowImage.test.js uses it to prove a
    // sluggish image is still classified rather than waved through.
    if (url === '/slow-icon.png') {
      // unref so the pending delay can't hold the test runner open past the suite.
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'image/png' })
        res.end(icon)
      }, SLOW_IMAGE_DELAY).unref()
      return
    }

    const file = path.join(fixturesPath, url === '/' ? 'static.html' : url)
    if (!file.startsWith(fixturesPath) || !fs.existsSync(file)) {
      res.writeHead(404)
      res.end()
      return
    }

    const body = fs.readFileSync(file)
    const type = CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream'
    // Chrome asks for video by range and will not start playback on a server that
    // answers 200 to every request.
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '')
    // An empty file has no satisfiable range; answering the whole of it is allowed.
    if (range !== null && body.length > 0) {
      // `bytes=-500` asks for the last 500 bytes, not the first 501.
      const suffix = range[1] === ''
      const start = suffix ? Math.max(body.length - Number(range[2]), 0) : Number(range[1])
      const end = suffix || range[2] === '' ? body.length - 1 : Math.min(Number(range[2]), body.length - 1)
      if (start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${body.length}` })
        res.end()
        return
      }
      res.writeHead(206, {
        'Content-Type': type,
        'Content-Range': `bytes ${start}-${end}/${body.length}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': end - start + 1
      })
      res.end(body.subarray(start, end + 1))
      return
    }

    res.writeHead(200, { 'Content-Type': type, 'Content-Length': body.length, 'Accept-Ranges': 'bytes' })
    res.end(body)
  })

  await new Promise(resolve => server.listen(0, resolve))
  return { server, baseUrl: `http://localhost:${server.address().port}/` }
}

module.exports = { launchOptions, realGpu, startFixtureServer }
