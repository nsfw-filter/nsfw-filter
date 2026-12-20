import { BLOCK_PAGE_PATH, RULE_IDS, buildSiteBlockingRules, parseDomainList, SiteBlockingInput } from '../utils/siteBlocking'

const BUILT_IN_LIST_PATH = 'blocklists/adult.txt'
const APPLIED_KEY = 'nsfw-filter-site-blocking-applied'

// Dynamic rules outlive the service worker and survive browser restarts, so
// the rules only need rewriting when their inputs change. A fingerprint of the
// inputs is kept next to them; the extension version is part of it because an
// update can ship a new list.
export class SiteBlocker {
  private builtInList: Promise<string[]> | null = null
  // Serialized so a fast run of settings changes can't interleave two updates.
  private chain: Promise<void> = Promise.resolve()

  public async sync (input: SiteBlockingInput): Promise<void> {
    const run = this.chain.then(async () => await this.apply(input))
    // A failed update must not wedge later ones, but the caller still hears of it.
    this.chain = run.catch(() => undefined)
    return await run
  }

  private async apply (input: SiteBlockingInput): Promise<void> {
    const fingerprint = JSON.stringify([chrome.runtime.getManifest().version, input])
    const stored = await chrome.storage.local.get(APPLIED_KEY)
    if (stored[APPLIED_KEY] === fingerprint) return

    const list = input.enabled && input.siteBlocking ? await this.loadBuiltInList() : []
    const addRules = buildSiteBlockingRules(input, list, chrome.runtime.getURL(BLOCK_PAGE_PATH))
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: Object.values(RULE_IDS),
      addRules
    })
    await chrome.storage.local.set({ [APPLIED_KEY]: fingerprint })
  }

  private async loadBuiltInList (): Promise<string[]> {
    if (this.builtInList === null) {
      // A packaged file, not a network request.
      this.builtInList = fetch(chrome.runtime.getURL(BUILT_IN_LIST_PATH))
        .then(async response => await response.text())
        .then(parseDomainList)
        .catch(error => {
          this.builtInList = null
          throw error
        })
    }
    return await this.builtInList
  }
}
