// Refreshes dist/blocklists/adult.txt from ShadowWhisperer's Adult list. Run by
// hand before a release; the extension never downloads lists at runtime.
//
//   node scripts/update-blocklist.cjs
//
// ShadowWhisperer's Adult list was picked over HaGeZi NSFW and OISD nsfw
// because those also block dating and AI companion sites, which an image
// filter's users didn't ask for. It's released under the Unlicense.

const fs = require('fs')
const path = require('path')

const SOURCE = 'https://raw.githubusercontent.com/ShadowWhisperer/BlockLists/master/Lists/Adult'
const OUT = path.join(__dirname, '../dist/blocklists/adult.txt')

// Mainstream sites the source lists, each checked by hand. Matching covers
// subdomains, so one wrong entry would block a whole platform.
// General sites the upstream list catches, found by checking its hits against
// the Tranco top 100k.
const EXCLUDE = new Set([
  'cafepress.com',
  'chomikuj.pl',
  'dmhy.org',
  'dmm.com', // the adult store is dmm.co.jp, which stays blocked
  'fark.com',
  'grindr.com',
  'grindr.mobi',
  'hmv.co.jp',
  'kapu.hu',
  'marieclaire.it',
  'modelmayhem.com',
  'more.com',
  'nixnet.services',
  'quoka.de',
  'suruga-ya.jp',
  'tia.com.ec',
  'wnycstudios.org'
])

const isDomain = d => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d)

const main = async () => {
  const response = await fetch(SOURCE)
  if (!response.ok) throw new Error(`${SOURCE}: HTTP ${response.status}`)
  const text = await response.text()

  const domains = new Set()
  for (const line of text.split('\n')) {
    const entry = line.split('#')[0].trim().toLowerCase()
    if (isDomain(entry)) domains.add(entry)
  }

  // The DNR rule matches subdomains, so an entry under a listed parent, or
  // under an excluded one, is dropped.
  const covered = (domain, set) => {
    const parts = domain.split('.')
    for (let i = 1; i < parts.length - 1; i++) {
      if (set.has(parts.slice(i).join('.'))) return true
    }
    return false
  }
  const kept = [...domains]
    .filter(d => !EXCLUDE.has(d) && !covered(d, EXCLUDE) && !covered(d, domains))
    .sort()

  if (kept.length < 50000) throw new Error(`Only ${kept.length} domains; refusing to replace the list`)

  const header = [
    '# Adult websites blocked by NSFW Filter, one registrable domain per line.',
    `# Source: ShadowWhisperer's Adult list, ${SOURCE}`,
    '# License: The Unlicense (public domain). https://github.com/ShadowWhisperer/BlockLists',
    `# Generated: ${new Date().toISOString().slice(0, 10)} by scripts/update-blocklist.cjs`,
    `# Domains: ${kept.length}`,
    ''
  ]
  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  fs.writeFileSync(OUT, header.join('\n') + kept.join('\n') + '\n')
  console.log(`Wrote ${kept.length} domains to ${path.relative(process.cwd(), OUT)}`)
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
