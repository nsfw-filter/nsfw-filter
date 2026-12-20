import { normalizeHostEntry } from './allowlist'

// Site blocking is a handful of declarativeNetRequest dynamic rules, so the
// browser redirects a blocked navigation before any request leaves it. One rule
// can hold the whole bundled list: requestDomains also matches subdomains, so
// the list only needs registrable domains.

export const BLOCK_PAGE_PATH = 'src/blocked.html'

export type SiteBlockingInput = {
  enabled: boolean
  siteBlocking: boolean
  safeSearch: boolean
  websites: string[]
  blockedSites: string[]
}

type Rule = chrome.declarativeNetRequest.Rule

export const RULE_IDS = {
  builtInList: 1,
  allowed: 2,
  customList: 3,
  google: 4,
  bing: 5,
  duckDuckGo: 6,
  braveSearch: 7,
  youtube: 8,
  // A blocked domain with allowed hosts under it gets its own rule from here up.
  customWithExceptions: 100
} as const

// Allowed sites outrank the bundled list so a false positive can be undone, but
// a site the user blocked by hand stays blocked. Safe search outranks the
// allowlist too: allowing google.com to stop its images being filtered
// shouldn't also turn SafeSearch off there. An allowed host under a domain the
// user blocked is carved out of that block rule instead of outranking it, so a
// narrower block below it and safe search still apply there.
const PRIORITY = { builtInList: 1, allowed: 2, safeSearch: 3, customList: 4 }

// requestDomains takes lowercase punycode only, and one bad entry makes Chrome
// reject the whole update, so anything else is dropped here.
export const toRuleDomain = (entry: string): string | null => {
  const host = normalizeHostEntry(entry)
  return host === '' ? null : host
}

const toRuleDomains = (entries: string[]): string[] =>
  [...new Set(entries.map(toRuleDomain).filter((d): d is string => d !== null))]

// regexSubstitution needs an absolute URL, and the extension's origin is only
// known at runtime, which is why these are dynamic rather than static rules.
// The blocked URL rides in the fragment so the block page can show it.
// The query tells the block page which list matched.
export type BlockReason = 'list' | 'custom'

const redirectToBlockPage = (id: number, priority: number, domains: string[], blockPageUrl: string, reason: BlockReason, excluded: string[] = []): Rule => ({
  id,
  priority,
  action: {
    type: 'redirect',
    redirect: { regexSubstitution: `${blockPageUrl}?reason=${reason}#\\0` }
  },
  condition: {
    requestDomains: domains,
    ...(excluded.length > 0 ? { excludedRequestDomains: excluded } : {}),
    regexFilter: '^.*$',
    resourceTypes: ['main_frame']
  }
})

// Adding a parameter that's already set produces the same URL, which Chrome
// doesn't redirect, so these can't loop.
const forceQueryParam = (id: number, regexFilter: string, key: string, value: string): Rule => ({
  id,
  priority: PRIORITY.safeSearch,
  action: {
    type: 'redirect',
    redirect: { transform: { queryTransform: { addOrReplaceParams: [{ key, value }] } } }
  },
  condition: {
    regexFilter,
    resourceTypes: ['main_frame', 'sub_frame']
  }
})

const safeSearchRules = (): Rule[] => [
  forceQueryParam(RULE_IDS.google, '^https://(www\\.)?google\\.[a-z]{2,3}(\\.[a-z]{2})?/search\\?', 'safe', 'active'),
  forceQueryParam(RULE_IDS.bing, '^https://(www\\.)?bing\\.com/(images/|videos/)?search\\?', 'adlt', 'strict'),
  forceQueryParam(RULE_IDS.duckDuckGo, '^https://(html\\.|lite\\.)?duckduckgo\\.com/.*[?&]q=', 'kp', '1'),
  forceQueryParam(RULE_IDS.braveSearch, '^https://search\\.brave\\.com/(search|images|videos)\\?', 'safesearch', 'strict'),
  // YouTube has no URL switch for Restricted Mode, only this header, which is
  // also what network filters and Google Workspace admins set.
  {
    id: RULE_IDS.youtube,
    priority: PRIORITY.safeSearch,
    action: {
      type: 'modifyHeaders',
      requestHeaders: [{
        header: 'YouTube-Restrict',
        operation: 'set',
        value: 'Moderate'
      }]
    },
    condition: {
      requestDomains: ['youtube.com', 'youtube-nocookie.com', 'youtubei.googleapis.com'],
      resourceTypes: ['main_frame', 'sub_frame', 'xmlhttprequest']
    }
  }
]

const allowRule = (id: number, priority: number, domains: string[]): Rule => ({
  id,
  priority,
  action: { type: 'allow' },
  condition: {
    requestDomains: domains,
    resourceTypes: ['main_frame', 'sub_frame', 'xmlhttprequest']
  }
})

export const buildSiteBlockingRules = (input: SiteBlockingInput, builtInList: string[], blockPageUrl: string): Rule[] => {
  if (!input.enabled) return []

  const rules: Rule[] = []
  const allowed = toRuleDomains(input.websites)
  const custom = toRuleDomains(input.blockedSites)

  if (input.siteBlocking && builtInList.length > 0) {
    rules.push(redirectToBlockPage(RULE_IDS.builtInList, PRIORITY.builtInList, builtInList, blockPageUrl, 'list'))
  }
  // excludedRequestDomains applies to a whole rule, so each blocked domain with
  // allowed hosts under it needs a rule of its own.
  const exceptionsUnder = (block: string): string[] => allowed.filter(host => host.endsWith(`.${block}`))
  const plain = custom.filter(block => exceptionsUnder(block).length === 0)
  if (plain.length > 0) {
    rules.push(redirectToBlockPage(RULE_IDS.customList, PRIORITY.customList, plain, blockPageUrl, 'custom'))
  }
  custom.filter(block => !plain.includes(block)).forEach((block, i) => {
    rules.push(redirectToBlockPage(RULE_IDS.customWithExceptions + i, PRIORITY.customList, [block], blockPageUrl, 'custom', exceptionsUnder(block)))
  })
  if (input.safeSearch) rules.push(...safeSearchRules())

  if (allowed.length > 0 && rules.length > 0) {
    rules.push(allowRule(RULE_IDS.allowed, PRIORITY.allowed, allowed))
  }

  return rules
}

// The bundled list is one registrable domain per line; `#` starts a comment.
export const parseDomainList = (text: string): string[] =>
  toRuleDomains(text.split('\n').map(line => line.split('#')[0]).filter(line => line.trim() !== ''))
