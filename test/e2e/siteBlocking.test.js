const { updateSettings, readSettings, waitForDynamicRules } = require('./extension')

// Rule ids from src/utils/siteBlocking.ts.
const BUILT_IN_LIST = 1
const ALLOWED = 2
const CUSTOM_LIST = 3
const GOOGLE = 4
const CUSTOM_WITH_EXCEPTIONS = 100
const BING = 5

const extensionOrigin = async () => {
  const target = await global.__BROWSER__.waitForTarget(
    t => t.type() === 'service_worker' && t.url().startsWith('chrome-extension://'),
    { timeout: 25000 }
  )
  // URL.origin is "null" for chrome-extension: URLs.
  return `chrome-extension://${new URL(target.url()).host}`
}

// Answers every remote request with a stub page, so the tests never reach the
// real sites. Requests the rules redirect never get here.
const stubRemote = async page => {
  const requested = []
  await page.setRequestInterception(true)
  page.on('request', request => {
    requested.push(request.url())
    if (/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(request.url()) || !request.url().startsWith('http')) {
      request.continue().catch(() => undefined)
    } else {
      request.respond({ status: 200, contentType: 'text/html', body: '<p>stub</p>' }).catch(() => undefined)
    }
  })
  return requested
}

// The fixture server listens on 127.0.0.1; reaching it as localhost gives the
// rules a host name to match.
const localUrl = () => global.__BASE_URL__.replace('127.0.0.1', 'localhost')

const defaults = { enabled: true, siteBlocking: true, safeSearch: false, websites: [], blockedSites: [] }

describe('Site blocking', () => {
  afterEach(async () => {
    await updateSettings(global.__BROWSER__, defaults)
  })

  test('redirects a site on the built-in list to the block page', async () => {
    await waitForDynamicRules(global.__BROWSER__, ids => ids.includes(BUILT_IN_LIST))
    const page = await global.__BROWSER__.newPage()
    try {
      // The redirect happens before any request, so no network is needed.
      await page.goto('https://www.pornhub.com/some/path?x=1')
      const url = new URL(page.url())
      expect(url.protocol).toBe('chrome-extension:')
      expect(url.pathname).toBe('/src/blocked.html')
      expect(url.searchParams.get('reason')).toBe('list')
      expect(url.hash).toBe('#https://www.pornhub.com/some/path?x=1')
      await page.waitForFunction(() => document.body.innerText.includes('This site is blocked'))
    } finally {
      await page.close()
    }
  })

  test('blocks a site the user added and unblocks it from the block page', async () => {
    await updateSettings(global.__BROWSER__, { blockedSites: ['localhost'] })
    await waitForDynamicRules(global.__BROWSER__, ids => ids.includes(CUSTOM_LIST))

    const page = await global.__BROWSER__.newPage()
    try {
      const target = `${localUrl()}/blank.html`
      await page.goto(target)
      expect(new URL(page.url()).searchParams.get('reason')).toBe('custom')

      const unblock = await page.waitForSelector('xpath/.//button[contains(., "Unblock this site")]')
      await Promise.all([page.waitForNavigation(), unblock.click()])
      expect(page.url()).toBe(target)

      const settings = await readSettings(global.__BROWSER__)
      expect(settings.blockedSites).toEqual([])
      expect(settings.websites).toContain('localhost')
    } finally {
      await page.close()
    }
  })

  test('pausing protection lifts every rule', async () => {
    await updateSettings(global.__BROWSER__, { enabled: false, blockedSites: ['localhost'], safeSearch: true })
    await waitForDynamicRules(global.__BROWSER__, ids => ids.length === 0)
  })

  test('safe search adds the strict parameter to Bing searches', async () => {
    await updateSettings(global.__BROWSER__, { safeSearch: true })
    await waitForDynamicRules(global.__BROWSER__, ids => ids.includes(BING))

    const page = await global.__BROWSER__.newPage()
    const requested = []
    page.on('request', request => requested.push(request.url()))
    try {
      // The redirected request is what's checked, so an offline run still
      // proves the rule fired even if the page itself fails to load.
      await page.goto('https://www.bing.com/search?q=cats', { waitUntil: 'domcontentloaded' }).catch(() => undefined)
      expect(requested.some(url => new URL(url).searchParams.get('adlt') === 'strict')).toBe(true)
    } finally {
      await page.close()
    }
  })

  test('allows a listed site from the block page', async () => {
    await waitForDynamicRules(global.__BROWSER__, ids => ids.includes(BUILT_IN_LIST))
    const page = await global.__BROWSER__.newPage()
    try {
      await stubRemote(page)
      await page.goto('https://www.pornhub.com/some/path')
      expect(new URL(page.url()).searchParams.get('reason')).toBe('list')

      const allow = await page.waitForSelector('xpath/.//button[contains(., "Allow it")]')
      await Promise.all([page.waitForNavigation(), allow.click()])
      expect(page.url()).toBe('https://www.pornhub.com/some/path')

      const settings = await readSettings(global.__BROWSER__)
      expect(settings.websites).toContain('pornhub.com')
      await waitForDynamicRules(global.__BROWSER__, ids => ids.includes(ALLOWED))
    } finally {
      await page.close()
    }
  })

  test('unblocking a subdomain keeps the domain you blocked', async () => {
    await updateSettings(global.__BROWSER__, { blockedSites: ['example.com'], websites: [] })
    await waitForDynamicRules(global.__BROWSER__, ids => ids.includes(CUSTOM_LIST))
    const page = await global.__BROWSER__.newPage()
    try {
      await stubRemote(page)
      await page.goto('https://shop.example.com/cart')
      expect(new URL(page.url()).searchParams.get('reason')).toBe('custom')

      const unblock = await page.waitForSelector('xpath/.//button[contains(., "Unblock this site")]')
      await Promise.all([page.waitForNavigation(), unblock.click()])
      expect(page.url()).toBe('https://shop.example.com/cart')
      await waitForDynamicRules(global.__BROWSER__, ids => ids.includes(CUSTOM_WITH_EXCEPTIONS))
      expect((await readSettings(global.__BROWSER__)).blockedSites).toEqual(['example.com'])

      await page.goto('https://other.example.com/')
      expect(new URL(page.url()).searchParams.get('reason')).toBe('custom')
    } finally {
      await page.close()
      await updateSettings(global.__BROWSER__, { blockedSites: [], websites: [] })
      await waitForDynamicRules(global.__BROWSER__, ids => !ids.includes(CUSTOM_LIST) && !ids.includes(CUSTOM_WITH_EXCEPTIONS))
    }
  })

  test('unblocking works under a broader allowed domain', async () => {
    await updateSettings(global.__BROWSER__, { websites: ['example.com'], blockedSites: ['sub.example.com'] })
    await waitForDynamicRules(global.__BROWSER__, ids => ids.includes(CUSTOM_LIST))
    const page = await global.__BROWSER__.newPage()
    try {
      await stubRemote(page)
      await page.goto('https://x.sub.example.com/')
      expect(new URL(page.url()).searchParams.get('reason')).toBe('custom')

      const unblock = await page.waitForSelector('xpath/.//button[contains(., "Unblock this site")]')
      await Promise.all([page.waitForNavigation(), unblock.click()])
      expect(page.url()).toBe('https://x.sub.example.com/')
      expect((await readSettings(global.__BROWSER__)).blockedSites).toEqual(['sub.example.com'])

      await page.goto('https://y.sub.example.com/')
      expect(new URL(page.url()).searchParams.get('reason')).toBe('custom')
    } finally {
      await page.close()
      await updateSettings(global.__BROWSER__, { blockedSites: [], websites: [] })
      await waitForDynamicRules(global.__BROWSER__, ids => !ids.includes(CUSTOM_LIST) && !ids.includes(CUSTOM_WITH_EXCEPTIONS))
    }
  })

  test('leaves sites off the list alone, including ones excluded from it', async () => {
    await waitForDynamicRules(global.__BROWSER__, ids => ids.includes(BUILT_IN_LIST))
    const page = await global.__BROWSER__.newPage()
    try {
      await stubRemote(page)
      for (const url of ['https://example.com/', 'https://www.grindr.com/', 'https://www.wnycstudios.org/']) {
        await page.goto(url)
        expect(page.url()).toBe(url)
      }
    } finally {
      await page.close()
    }
  })

  test('only the block page can allow a site', async () => {
    const page = await global.__BROWSER__.newPage()
    try {
      await page.goto(`${await extensionOrigin()}/src/options.html`)
      const answer = await page.evaluate(() =>
        chrome.runtime.sendMessage({ type: 'NSFW_FILTER_ALLOW_BLOCKED_SITE', host: 'pornhub.com' })
          .then(value => value ?? 'no answer', () => 'no answer'))
      expect(answer).toBe('no answer')
      expect((await readSettings(global.__BROWSER__)).websites).toEqual([])
    } finally {
      await page.close()
    }
  })

  test('blocks and unblocks a site from the options page', async () => {
    const page = await global.__BROWSER__.newPage()
    try {
      await page.goto(`${await extensionOrigin()}/src/options.html`)
      // The blocked sites list comes first on the page.
      await page.type('input[placeholder="example.com"]', '*.localhost')
      await page.keyboard.press('Enter')
      await page.waitForSelector('[role="alert"]')
      expect((await readSettings(global.__BROWSER__)).blockedSites).toEqual([])

      for (let i = 0; i < '*.localhost'.length; i++) await page.keyboard.press('Backspace')
      await page.type('input[placeholder="example.com"]', 'http://localhost./some/path')
      await page.keyboard.press('Enter')
      await waitForDynamicRules(global.__BROWSER__, ids => ids.includes(CUSTOM_LIST))
      expect((await readSettings(global.__BROWSER__)).blockedSites).toEqual(['localhost'])

      const site = await global.__BROWSER__.newPage()
      await site.goto(`${localUrl()}/blank.html`)
      expect(new URL(site.url()).searchParams.get('reason')).toBe('custom')
      await site.close()

      await page.click('button[aria-label="Remove localhost"]')
      await waitForDynamicRules(global.__BROWSER__, ids => !ids.includes(CUSTOM_LIST))
    } finally {
      await page.close()
    }
  })

  test('turning off the built-in list keeps the sites you blocked', async () => {
    await updateSettings(global.__BROWSER__, { siteBlocking: false, blockedSites: ['localhost'] })
    const ids = await waitForDynamicRules(global.__BROWSER__, ids => ids.includes(CUSTOM_LIST) && !ids.includes(BUILT_IN_LIST))
    expect(ids).toEqual([CUSTOM_LIST])
  })

  test('safe search adds the strict parameter to Google searches', async () => {
    await updateSettings(global.__BROWSER__, { safeSearch: true })
    await waitForDynamicRules(global.__BROWSER__, ids => ids.includes(GOOGLE))
    const page = await global.__BROWSER__.newPage()
    try {
      const requested = await stubRemote(page)
      // Allowing a search engine lifts image filtering there, not SafeSearch.
      await updateSettings(global.__BROWSER__, { safeSearch: true, websites: ['google.co.uk'] })
      await waitForDynamicRules(global.__BROWSER__, ids => ids.includes(ALLOWED) && ids.includes(GOOGLE))
      await page.goto('https://www.google.co.uk/search?q=cats&tbm=isch')
      expect(new URL(page.url()).searchParams.get('safe')).toBe('active')
      expect(requested.some(url => url.includes('google.co.uk') && new URL(url).searchParams.get('safe') === 'active')).toBe(true)
    } finally {
      await page.close()
    }
  })
})
