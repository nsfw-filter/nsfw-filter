import { buildSiteBlockingRules, parseDomainList, RULE_IDS, SiteBlockingInput, toRuleDomain } from '../../src/utils/siteBlocking'

const BLOCK_PAGE = 'chrome-extension://abc/src/blocked.html'

const input = (changes: Partial<SiteBlockingInput> = {}): SiteBlockingInput => ({
  enabled: true,
  siteBlocking: true,
  safeSearch: false,
  websites: [],
  blockedSites: [],
  ...changes
})

const ruleIds = (rules: chrome.declarativeNetRequest.Rule[]): number[] => rules.map(rule => rule.id).sort((a, b) => a - b)

describe('utils => siteBlocking => toRuleDomain', () => {
  test('reduces a URL to its host', () => {
    expect(toRuleDomain('https://www.Example.com/path')).toBe('example.com')
  })

  test('converts an international domain to punycode', () => {
    expect(toRuleDomain('bücher.de')).toBe('xn--bcher-kva.de')
  })

  test('drops entries Chrome would reject', () => {
    expect(toRuleDomain('')).toBeNull()
    expect(toRuleDomain('*.example.com')).toBeNull()
    expect(toRuleDomain('exa mple.com')).toBeNull()
  })
})

describe('utils => siteBlocking => parseDomainList', () => {
  test('skips comments and blank lines and dedupes', () => {
    expect(parseDomainList('# header\nexample.com\n\nother.org # note\nEXAMPLE.com\n')).toEqual(['example.com', 'other.org'])
  })
})

describe('utils => siteBlocking => buildSiteBlockingRules', () => {
  test('returns no rules while protection is paused', () => {
    expect(buildSiteBlockingRules(input({ enabled: false, safeSearch: true, blockedSites: ['a.com'] }), ['b.com'], BLOCK_PAGE)).toEqual([])
  })

  test('redirects the built-in list to the block page with the original URL', () => {
    const [rule] = buildSiteBlockingRules(input(), ['adult.test'], BLOCK_PAGE)
    expect(rule.id).toBe(RULE_IDS.builtInList)
    expect(rule.condition.requestDomains).toEqual(['adult.test'])
    expect(rule.condition.resourceTypes).toEqual(['main_frame'])
    expect(rule.action.redirect?.regexSubstitution).toBe(`${BLOCK_PAGE}?reason=list#\\0`)
  })

  test('leaves the built-in list out when site blocking is off', () => {
    const rules = buildSiteBlockingRules(input({ siteBlocking: false, blockedSites: ['mine.test'] }), ['adult.test'], BLOCK_PAGE)
    expect(ruleIds(rules)).toEqual([RULE_IDS.customList])
  })

  test('ranks allowed sites above the built-in list but below hand-blocked sites', () => {
    const rules = buildSiteBlockingRules(input({ websites: ['ok.test'], blockedSites: ['mine.test'] }), ['adult.test'], BLOCK_PAGE)
    const byId = new Map(rules.map(rule => [rule.id, rule]))
    const allowed = byId.get(RULE_IDS.allowed)
    expect(allowed?.action.type).toBe('allow')
    expect(allowed?.condition.requestDomains).toEqual(['ok.test'])
    expect(allowed!.priority!).toBeGreaterThan(byId.get(RULE_IDS.builtInList)!.priority!)
    expect(allowed!.priority!).toBeLessThan(byId.get(RULE_IDS.customList)!.priority!)
  })

  test('carves an allowed subdomain out of a domain you blocked', () => {
    const rules = buildSiteBlockingRules(input({ blockedSites: ['example.com', 'mine.test'], websites: ['shop.example.com', 'other.org'] }), [], BLOCK_PAGE)
    const byId = new Map(rules.map(rule => [rule.id, rule]))
    expect(byId.get(RULE_IDS.customList)?.condition.requestDomains).toEqual(['mine.test'])
    const carved = byId.get(RULE_IDS.customWithExceptions)
    expect(carved?.condition.requestDomains).toEqual(['example.com'])
    expect(carved?.condition.excludedRequestDomains).toEqual(['shop.example.com'])
    expect(carved?.priority).toBe(byId.get(RULE_IDS.customList)?.priority)
  })

  test('keeps a narrower block under an allowed subdomain', () => {
    const rules = buildSiteBlockingRules(input({ blockedSites: ['example.com', 'pay.shop.example.com'], websites: ['shop.example.com'] }), [], BLOCK_PAGE)
    const byId = new Map(rules.map(rule => [rule.id, rule]))
    expect(byId.get(RULE_IDS.customList)?.condition.requestDomains).toEqual(['pay.shop.example.com'])
    expect(byId.get(RULE_IDS.customWithExceptions)?.condition.excludedRequestDomains).toEqual(['shop.example.com'])
  })

  test('no allow rule outranks safe search', () => {
    const rules = buildSiteBlockingRules(input({ safeSearch: true, blockedSites: ['brave.com'], websites: ['search.brave.com'] }), [], BLOCK_PAGE)
    const brave = rules.find(rule => rule.id === RULE_IDS.braveSearch)!.priority!
    for (const rule of rules.filter(rule => rule.action.type === 'allow')) expect(rule.priority!).toBeLessThan(brave)
  })

  test('adds no carve-out when nothing allowed sits under a blocked domain', () => {
    const rules = buildSiteBlockingRules(input({ blockedSites: ['example.com'], websites: ['example.com.au', 'example.com'] }), [], BLOCK_PAGE)
    expect(rules.some(rule => rule.id >= RULE_IDS.customWithExceptions)).toBe(false)
    expect(rules.find(rule => rule.id === RULE_IDS.customList)?.condition.excludedRequestDomains).toBeUndefined()
  })

  test('keeps safe search on for an allowed search engine', () => {
    const rules = buildSiteBlockingRules(input({ safeSearch: true, websites: ['google.com', 'youtube.com'] }), [], BLOCK_PAGE)
    const byId = new Map(rules.map(rule => [rule.id, rule]))
    const allowed = byId.get(RULE_IDS.allowed)!.priority!
    for (const id of [RULE_IDS.google, RULE_IDS.bing, RULE_IDS.duckDuckGo, RULE_IDS.braveSearch, RULE_IDS.youtube]) {
      expect(byId.get(id)!.priority!).toBeGreaterThan(allowed)
    }
  })

  test('skips the allow rule when there is nothing to allow past', () => {
    const rules = buildSiteBlockingRules(input({ siteBlocking: false, websites: ['ok.test'] }), [], BLOCK_PAGE)
    expect(rules).toEqual([])
  })

  test('adds the safe search rules only when asked', () => {
    const off = buildSiteBlockingRules(input(), ['adult.test'], BLOCK_PAGE)
    const on = buildSiteBlockingRules(input({ safeSearch: true }), ['adult.test'], BLOCK_PAGE)
    expect(off.some(rule => rule.id === RULE_IDS.google)).toBe(false)
    expect(ruleIds(on)).toEqual(expect.arrayContaining([RULE_IDS.google, RULE_IDS.bing, RULE_IDS.duckDuckGo, RULE_IDS.braveSearch, RULE_IDS.youtube]))
  })

  test('safe search patterns match search URLs and not other pages', () => {
    const rules = buildSiteBlockingRules(input({ siteBlocking: false, safeSearch: true }), [], BLOCK_PAGE)
    const pattern = (id: number): RegExp => new RegExp(rules.find(rule => rule.id === id)!.condition.regexFilter!)
    expect(pattern(RULE_IDS.google).test('https://www.google.com/search?q=cats')).toBe(true)
    expect(pattern(RULE_IDS.google).test('https://www.google.co.uk/search?q=cats')).toBe(true)
    expect(pattern(RULE_IDS.google).test('https://www.google.com/maps?q=cats')).toBe(false)
    expect(pattern(RULE_IDS.bing).test('https://www.bing.com/images/search?q=cats')).toBe(true)
    expect(pattern(RULE_IDS.duckDuckGo).test('https://duckduckgo.com/?q=cats&ia=web')).toBe(true)
    expect(pattern(RULE_IDS.duckDuckGo).test('https://duckduckgo.com/about')).toBe(false)
    expect(pattern(RULE_IDS.braveSearch).test('https://search.brave.com/search?q=cats')).toBe(true)
  })

  test('drops invalid custom entries instead of failing the whole update', () => {
    const rules = buildSiteBlockingRules(input({ siteBlocking: false, blockedSites: ['ok.test', '*bad*'] }), [], BLOCK_PAGE)
    expect(rules[0].condition.requestDomains).toEqual(['ok.test'])
  })
})
