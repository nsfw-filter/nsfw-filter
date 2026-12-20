// The allowlist is a set of hosts the user has chosen to leave unfiltered. It's
// edited from the popup (one-click "allow this site") and the options page, and
// read by the content script to decide whether to filter the current page. Both
// storing and matching go through here so a host is normalized the same way
// wherever it enters.

// Reduce any user input (a bare host, a full URL, a pasted address) to the
// host as the browser reports it: lowercase punycode with no trailing dot, so
// `bücher.de` here matches `location.hostname` and the blocking rules. A
// leading `www.` is dropped so `www.example.com` and `example.com` collapse to
// one entry. Anything that can't be a hostname (`*.example.com`) returns ''.
export const normalizeHostEntry = (input: string): string => {
  let host = input.trim().toLowerCase()
  if (host === '') return ''

  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//.test(host)) host = new URL(host).hostname
    else host = host.split('/')[0]
  } catch {
    host = host.split('/')[0]
  }

  host = host.split(':')[0].replace(/\.+$/, '')
  if (host.startsWith('www.')) host = host.slice(4)
  try {
    host = new URL(`http://${host}`).hostname
  } catch {
    return ''
  }
  // Underscores aren't valid in DNS names, but browsers load such hosts.
  return /^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/.test(host) ? host : ''
}

// A page is allowed when its host equals an entry or is a subdomain of one. The
// dot in `.${entry}` is what stops `evilexample.com` from matching `example.com`
// while still letting `m.example.com` through.
export const isHostAllowed = (hostname: string, websites: string[]): boolean => {
  const host = normalizeHostEntry(hostname)
  if (host === '') return false

  return websites.some(entry => {
    const allowed = normalizeHostEntry(entry)
    if (allowed === '') return false
    return host === allowed || host.endsWith(`.${allowed}`)
  })
}

// Allowing a host lifts the user's own blocks on it and its subdomains. A block
// on a parent domain stays: allowing shop.example.com shouldn't unblock all of
// example.com. The rules let the narrower allow win there instead.
export const blocksAfterAllowing = (host: string, blockedSites: string[]): string[] => {
  const allowed = normalizeHostEntry(host)
  return blockedSites.filter(site => !isHostAllowed(site, [allowed]))
}
