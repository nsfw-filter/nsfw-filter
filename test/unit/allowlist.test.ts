import { blocksAfterAllowing, isHostAllowed, normalizeHostEntry } from '../../src/utils/allowlist'

describe('utils => allowlist => normalizeHostEntry', () => {
  test('lowercases the host', () => {
    expect(normalizeHostEntry('Example.COM')).toBe('example.com')
  })

  test('strips protocol, path, and query', () => {
    expect(normalizeHostEntry('https://example.com/some/path?q=1')).toBe('example.com')
  })

  test('drops a leading www. so it dedupes against the bare domain', () => {
    expect(normalizeHostEntry('www.example.com')).toBe('example.com')
  })

  test('trims surrounding whitespace', () => {
    expect(normalizeHostEntry('   example.com  ')).toBe('example.com')
  })

  test('returns an empty string for input with no host', () => {
    expect(normalizeHostEntry('')).toBe('')
    expect(normalizeHostEntry('   ')).toBe('')
  })
})

describe('utils => allowlist => canonical hosts', () => {
  it('matches what the browser reports for the host', () => {
    expect(normalizeHostEntry('bücher.de')).toBe('xn--bcher-kva.de')
    expect(normalizeHostEntry('https://example.com./')).toBe('example.com')
    expect(normalizeHostEntry('example.com.')).toBe('example.com')
  })

  it('keeps hosts with underscores, which browsers load', () => {
    expect(normalizeHostEntry('my_photos.example.com')).toBe('my_photos.example.com')
    expect(isHostAllowed('my_photos.example.com', ['example.com'])).toBe(true)
  })

  it('rejects what cannot be a hostname', () => {
    expect(normalizeHostEntry('*.example.com')).toBe('')
    expect(normalizeHostEntry('exa mple.com')).toBe('')
  })

  it('compares Unicode entries against punycode hosts', () => {
    expect(isHostAllowed('xn--bcher-kva.de', ['bücher.de'])).toBe(true)
    expect(isHostAllowed('shop.bücher.de', ['xn--bcher-kva.de'])).toBe(true)
  })
})

describe('utils => allowlist => isHostAllowed', () => {
  test('matches an exact hostname', () => {
    expect(isHostAllowed('example.com', ['example.com'])).toBe(true)
  })

  test('matches a subdomain of an allowed entry', () => {
    expect(isHostAllowed('www.example.com', ['example.com'])).toBe(true)
    expect(isHostAllowed('m.example.com', ['example.com'])).toBe(true)
  })

  test('does not match a lookalike domain that only ends with the entry text', () => {
    expect(isHostAllowed('evilexample.com', ['example.com'])).toBe(false)
  })

  test('does not match an unrelated host', () => {
    expect(isHostAllowed('other.com', ['example.com'])).toBe(false)
  })

  test('tolerates un-normalized stored entries', () => {
    expect(isHostAllowed('www.example.com', ['https://www.Example.com/'])).toBe(true)
  })

  test('an empty allowlist allows nothing', () => {
    expect(isHostAllowed('example.com', [])).toBe(false)
  })
})

describe('utils => allowlist => blocksAfterAllowing', () => {
  it('lifts blocks on the host and its subdomains', () => {
    expect(blocksAfterAllowing('example.com', ['example.com', 'shop.example.com', 'other.org'])).toEqual(['other.org'])
    expect(blocksAfterAllowing('www.bücher.de', ['xn--bcher-kva.de'])).toEqual([])
  })

  it('keeps a block on a parent domain', () => {
    expect(blocksAfterAllowing('shop.example.com', ['example.com'])).toEqual(['example.com'])
  })
})
