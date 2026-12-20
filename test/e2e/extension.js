// Drives the extension's own contexts from a test: its stored settings, and the
// offscreen document's console, which is where per-image logging goes.

const STORAGE_KEY = 'nsfw-filter-redux-storage'

const serviceWorker = async browser => {
  const target = await browser.waitForTarget(t => t.type() === 'service_worker', { timeout: 30000 })
  return await target.worker()
}

// reduxed-chrome-storage stores [writerId, timestamp, state] and only applies a
// write whose id isn't its own, so a fresh id makes every context pick it up.
const updateSettings = async (browser, changes) => {
  const worker = await serviceWorker(browser)
  await worker.evaluate(async (key, changes) => {
    const stored = (await chrome.storage.local.get(key))[key]
    const state = stored[2]
    state.settings = { ...state.settings, ...changes }
    await chrome.storage.local.set({ [key]: [crypto.randomUUID(), Date.now(), state] })
  }, STORAGE_KEY, changes)
}

const offscreenTarget = async browser =>
  await browser.waitForTarget(t => t.url().endsWith('/src/offscreen.html'), { timeout: 30000 })

// Collects console.log lines from the offscreen document until stop() is called.
const captureOffscreenLogs = async browser => {
  const session = await (await offscreenTarget(browser)).createCDPSession()
  const lines = []
  session.on('Runtime.consoleAPICalled', event => {
    lines.push(event.args.map(arg => arg.value ?? arg.description ?? '').join(' '))
  })
  await session.send('Runtime.enable')
  return {
    lines,
    // from: skip lines logged before that index, e.g. lines.length taken before
    // the action under test.
    waitFor: async (match, timeout = 30000, from = 0) => {
      const deadline = Date.now() + timeout
      for (;;) {
        const line = lines.slice(from).find(l => match.test(l))
        if (line !== undefined) return line
        if (Date.now() > deadline) throw new Error(`No offscreen log matching ${match}. Saw:\n${lines.join('\n')}`)
        await new Promise(resolve => setTimeout(resolve, 100))
      }
    },
    stop: async () => await session.detach()
  }
}

const evaluateInOffscreen = async (browser, expression) => {
  const session = await (await offscreenTarget(browser)).createCDPSession()
  const { result } = await session.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  await session.detach()
  return result.value
}

// Adds an <img> per src and resolves with each one's settled status and
// visibility, failing if any is still unsettled after `timeout`.
const settleImages = async (page, sources, timeout) => {
  const started = Date.now()
  await page.evaluate(sources => {
    for (const src of sources) {
      const img = document.createElement('img')
      img.src = src
      img.width = 96
      img.height = 96
      img.dataset.testSrc = src
      document.body.appendChild(img)
    }
  }, sources)
  await page.waitForFunction(sources => sources.every(src => {
    const img = document.querySelector(`img[data-test-src="${CSS.escape(src)}"]`)
    const status = img?.getAttribute('data-nsfw-filter-status')
    return status != null && status !== 'processing'
  }), { timeout, polling: 100 }, sources)
  const results = await page.evaluate(sources => sources.map(src => {
    const img = document.querySelector(`img[data-test-src="${CSS.escape(src)}"]`)
    return { src, status: img.getAttribute('data-nsfw-filter-status'), visibility: getComputedStyle(img).visibility, filter: img.style.filter }
  }), sources)
  return { results, elapsed: Date.now() - started }
}

const readSettings = async browser => {
  const worker = await serviceWorker(browser)
  return await worker.evaluate(async key => (await chrome.storage.local.get(key))[key][2].settings, STORAGE_KEY)
}

// Site blocking rewrites its dynamic rules after a settings change; resolves
// once the rule ids match.
const waitForDynamicRules = async (browser, predicate, timeout = 15000) => {
  const worker = await serviceWorker(browser)
  const deadline = Date.now() + timeout
  for (;;) {
    const ids = await worker.evaluate(async () => (await chrome.declarativeNetRequest.getDynamicRules()).map(rule => rule.id))
    if (predicate(ids)) return ids
    if (Date.now() > deadline) throw new Error(`Dynamic rules never settled, last saw ${JSON.stringify(ids)}`)
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

module.exports = { updateSettings, readSettings, waitForDynamicRules, captureOffscreenLogs, evaluateInOffscreen, settleImages }
