import { createStore } from 'redux'

import { SettingsActionTypes, setBlockedSiteList, setWebsiteList } from '../popup/redux/actions/settings'
import { StatisticsActionTypes } from '../popup/redux/actions/statistics'
import { createChromeStore } from '../popup/redux/chrome-storage'
import { rootReducer, RootState } from '../popup/redux/reducers'
import { ILogger, Logger } from '../utils/Logger'
import { blocksAfterAllowing, isHostAllowed, normalizeHostEntry } from '../utils/allowlist'
import { ALLOW_BLOCKED_SITE, AllowBlockedSiteMessage, CONTEXT_TARGET, ContextTargetMessage, PredictionResponse, UNHIDE_IMAGE } from '../utils/messages'
import { BLOCK_PAGE_PATH, SiteBlockingInput } from '../utils/siteBlocking'

import { OffscreenModel } from './OffscreenModel'
import { DEFAULT_TAB_ID, TabIdUrl } from './Queue/QueueBase'
import { QueueWrapper as Queue } from './Queue/QueueWrapper'
import { SiteBlocker } from './SiteBlocker'

// The Manifest V3 background page is a non-persistent service worker with no DOM
// and no eval, so it can't run TensorFlow.js itself. It keeps the orchestration
// (queue, cache, per-tab tracking, statistics, redux) and delegates image
// download and classification to an offscreen document. Listeners are registered
// synchronously at the top level so the worker can handle events after a restart.

export type IReduxedStorage = {
  getState: () => RootState
  dispatch: (action: SettingsActionTypes | StatisticsActionTypes) => Promise<void> // returns dispatchedAction
}

type Runtime = {
  logger: ILogger
  store: IReduxedStorage
  model: OffscreenModel
  queue: Queue
  siteBlocker: SiteBlocker
}

const OFFSCREEN_DOCUMENT_PATH = 'src/offscreen.html'

const _buildTabIdUrl = (tab?: chrome.tabs.Tab): TabIdUrl => {
  return {
    tabId: tab?.id ? tab.id : DEFAULT_TAB_ID,
    tabUrl: tab?.url ? tab.url : `${DEFAULT_TAB_ID}`
  }
}

// --- Offscreen document lifecycle -----------------------------------------

// @types/chrome (0.0.122) predates the MV3 offscreen and getContexts APIs, so
// the slices we call are declared here.
type OffscreenApi = {
  createDocument: (parameters: { url: string, reasons: string[], justification: string }) => Promise<void>
  hasDocument?: () => Promise<boolean>
}
type RuntimeWithContexts = {
  getContexts?: (filter: { contextTypes: string[] }) => Promise<unknown[]>
}

const getOffscreenApi = (): OffscreenApi => (chrome as unknown as { offscreen: OffscreenApi }).offscreen

let creatingOffscreen: Promise<void> | null = null

const hasOffscreenDocument = async (): Promise<boolean> => {
  const runtime = chrome.runtime as unknown as RuntimeWithContexts
  if (typeof runtime.getContexts === 'function') {
    const contexts = await runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })
    return contexts.length > 0
  }

  // Older Chrome builds expose offscreen.hasDocument() instead of getContexts.
  const offscreen = getOffscreenApi()
  if (offscreen.hasDocument !== undefined) {
    return await offscreen.hasDocument()
  }

  return false
}

const ensureOffscreenDocument = async (): Promise<void> => {
  if (await hasOffscreenDocument()) return

  if (creatingOffscreen !== null) {
    await creatingOffscreen
    return
  }

  creatingOffscreen = getOffscreenApi().createDocument({
    url: OFFSCREEN_DOCUMENT_PATH,
    reasons: ['DOM_SCRAPING'],
    justification: 'Load images into an <img> element and run the TensorFlow.js NSFW classification model, which require DOM APIs unavailable in a service worker.'
  })

  try {
    await creatingOffscreen
  } finally {
    creatingOffscreen = null
  }
}

// --- Lazy runtime initialisation ------------------------------------------

let runtimePromise: Promise<Runtime> | null = null

const initRuntime = async (): Promise<Runtime> => {
  await ensureOffscreenDocument()

  const store = await createChromeStore({ createStore })(rootReducer)
  const { enabled, logging, filterStrictness } = store.getState().settings
  refreshActionBadge(enabled)

  const logger = new Logger()
  if (logging === true) logger.enable()

  const model = new OffscreenModel(ensureOffscreenDocument)
  model.setSettings(filterStrictness, logging)

  const queue = new Queue(model, logger, store)

  const siteBlocker = new SiteBlocker()
  let blockingInput = siteBlockingInput(store.getState())
  siteBlocker.sync(blockingInput).catch(() => undefined)

  // reduxed keeps this worker's store synced with storage, so a popup change
  // lands here even while the popup is open. Propagate live: mirror `enabled`
  // onto the badge, and push strictness/logging to the offscreen document as
  // they change.
  // Guard on change so per-image statistics ticks don't trigger any of this.
  let applied = { enabled, logging, filterStrictness }
  store.subscribe(() => {
    const next = store.getState().settings
    if (next.enabled !== applied.enabled) refreshActionBadge(next.enabled)

    const nextBlockingInput = siteBlockingInput(store.getState())
    if (!sameSiteBlockingInput(nextBlockingInput, blockingInput)) {
      blockingInput = nextBlockingInput
      siteBlocker.sync(blockingInput).catch(() => undefined)
    }

    if (
      next.logging !== applied.logging ||
      next.filterStrictness !== applied.filterStrictness
    ) {
      if (next.logging) logger.enable()
      else logger.disable()
      model.setSettings(next.filterStrictness, next.logging)
      // Only a new verdict invalidates cached predictions; a logging toggle
      // doesn't, so don't force re-classification of already-seen images for it.
      if (next.filterStrictness !== applied.filterStrictness) {
        queue.clearCache()
      }
    }

    applied = {
      enabled: next.enabled,
      logging: next.logging,
      filterStrictness: next.filterStrictness
    }
  })

  // The worker may have been restarted, losing the per-tab map. Reseed it from
  // the currently open tabs so in-flight prediction guards stay accurate.
  try {
    const tabs = await new Promise<chrome.tabs.Tab[]>((resolve) => chrome.tabs.query({}, resolve))
    for (const tab of tabs) queue.addTabIdUrl(_buildTabIdUrl(tab))
  } catch (error) {
    logger.error(error as Error)
  }

  return { logger, store, model, queue, siteBlocker }
}

const siteBlockingInput = (state: RootState): SiteBlockingInput => {
  const { enabled, siteBlocking, safeSearch, websites, blockedSites } = state.settings
  return { enabled, siteBlocking, safeSearch, websites, blockedSites }
}

// reduxed hands out fresh objects on every storage sync, so compare by value;
// per-image statistics ticks must not trigger a rule rewrite.
const sameSiteBlockingInput = (a: SiteBlockingInput, b: SiteBlockingInput): boolean =>
  JSON.stringify(a) === JSON.stringify(b)

const getRuntime = async (): Promise<Runtime> => {
  if (runtimePromise === null) runtimePromise = initRuntime()

  try {
    return await runtimePromise
  } catch (error) {
    // Allow a later event to retry from scratch instead of caching a failure.
    runtimePromise = null
    throw error
  }
}

// A small "OFF" badge on the toolbar icon mirrors the popup's on/off switch, so
// the disabled state is visible without opening the popup.
const refreshActionBadge = (enabled: boolean): void => {
  chrome.action.setBadgeText({ text: enabled ? '' : 'OFF' }).catch(() => undefined)
  chrome.action.setBadgeBackgroundColor({ color: '#687074' }).catch(() => undefined)
}

// --- Right-click "unhide" context menu ------------------------------------

const UNHIDE_MENU_ID = 'nsfw-filter-unhide'

// Created hidden; the content script flips it visible only while the cursor is
// over media this extension filtered (see CONTEXT_TARGET below).
const createUnhideMenu = (): void => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: UNHIDE_MENU_ID,
      title: 'Unhide this (NSFW Filter)',
      contexts: ['image', 'video'],
      visible: false
    })
  })
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== UNHIDE_MENU_ID || tab?.id === undefined) return
  // Target the exact frame that reported the image, not the whole tab.
  chrome.tabs.sendMessage(tab.id, { type: UNHIDE_IMAGE }, { frameId: info.frameId }).catch(() => undefined)
})

// --- Event listeners (registered synchronously) ---------------------------

// Content scripts report, on each right-click, whether the cursor is over an
// image we filtered, so the menu item only appears over reversible images.
chrome.runtime.onMessage.addListener((message: ContextTargetMessage) => {
  if (message?.type !== CONTEXT_TARGET) return
  chrome.contextMenus.update(UNHIDE_MENU_ID, { visible: message.filtered === true }).catch(() => undefined)
})

// "Allow this site" on the block page. The rules have to be rewritten before
// the page navigates back, or the redirect would catch it again, so this
// answers only once the update has landed.
chrome.runtime.onMessage.addListener((message: AllowBlockedSiteMessage, sender, sendResponse: (ok: boolean) => void) => {
  if (message?.type !== ALLOW_BLOCKED_SITE || typeof message.host !== 'string') return
  // Content scripts run on every page, so only the block page may lift a block.
  if (sender.url?.startsWith(chrome.runtime.getURL(BLOCK_PAGE_PATH)) !== true) return
  // The page is web accessible, so a site could frame it and bait the click.
  if (sender.frameId !== 0) return
  const entry = normalizeHostEntry(message.host)
  if (entry === '') return

  getRuntime()
    .then(async ({ store, siteBlocker }) => {
      const { blockedSites } = store.getState().settings
      // A custom block added after a built-in-list page opened wins; the page
      // gets a no and stays put.
      if (message.reason !== 'custom' && isHostAllowed(entry, blockedSites)) {
        sendResponse(false)
        return
      }
      const stillBlocked = message.reason === 'custom' ? blocksAfterAllowing(entry, blockedSites) : blockedSites
      if (stillBlocked.length !== blockedSites.length) await store.dispatch(setBlockedSiteList(stillBlocked))
      // Read after the await: another unblock may have added its host meanwhile.
      const { websites } = store.getState().settings
      // A broader allow entry doesn't lift a block on a parent domain; an exact one does.
      const covered = isHostAllowed(entry, websites) && !isHostAllowed(entry, stillBlocked)
      if (!covered && !websites.includes(entry)) await store.dispatch(setWebsiteList([...websites, entry]))
      await siteBlocker.sync(siteBlockingInput(store.getState()))
      sendResponse(true)
    })
    .catch(() => sendResponse(false))

  return true
})

// Any message reaching this listener: a content-script classification request,
// plus the offscreen and SIGN_CONNECT messages that are handled elsewhere.
type IncomingMessage = {
  target?: string
  type?: string
  url?: unknown
  source?: unknown
}

// Image classification requests coming from content scripts.
chrome.runtime.onMessage.addListener((request: IncomingMessage, sender, sendResponse: (value: PredictionResponse) => void) => {
  // Messages addressed to the offscreen document are handled there, not here.
  if (request?.target === 'offscreen') return
  if (request?.type === 'SIGN_CONNECT') return
  if (typeof request?.url !== 'string') return

  const { url } = request
  const source = typeof request.source === 'string' ? request.source : undefined

  getRuntime()
    .then(({ queue }) => {
      const tabIdUrl = _buildTabIdUrl(sender.tab)
      // Guarantee the requesting tab is known even after a worker restart.
      queue.addTabIdUrl(tabIdUrl)

      queue.predict(url, tabIdUrl, source)
        .then(result => sendResponse(new PredictionResponse(result, url)))
        .catch(err => sendResponse(new PredictionResponse(false, url, err.message)))
    })
    .catch(err => sendResponse(new PredictionResponse(false, url, err?.message)))

  return true // https://stackoverflow.com/a/56483156
})

// When user opened a new tab
chrome.tabs.onCreated.addListener((tab) => {
  getRuntime().then(({ queue }) => queue.addTabIdUrl(_buildTabIdUrl(tab))).catch(() => undefined)
})

// When user closed a tab
chrome.tabs.onRemoved.addListener((tabId) => {
  getRuntime().then(({ queue }) => queue.clearByTabId(tabId)).catch(() => undefined)
})

// When user went to a new url in the same tab
chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (changeInfo.status === 'loading') {
    getRuntime().then(({ queue }) => queue.updateTabIdUrl(_buildTabIdUrl(tab))).catch(() => undefined)
  }
})

// When user selected a tab as active
chrome.tabs.onActivated.addListener((activeInfo) => {
  getRuntime().then(({ queue }) => queue.setActiveTabId(activeInfo.tabId)).catch(() => undefined)
})

// When the popup window is closed, reload settings and clear the cache so new
// strictness/logging settings take effect immediately.
chrome.runtime.onConnect.addListener(port => port.onDisconnect.addListener(() => {
  getRuntime()
    .then(({ store, logger, model, queue }) => {
      const { enabled, logging, filterStrictness } = store.getState().settings
      refreshActionBadge(enabled)

      if (logging) logger.enable()
      else logger.disable()
      model.setSettings(filterStrictness, logging)

      queue.clearCache()
    })
    .catch(() => undefined)
}))

// Warm the model up front so the first image on a page isn't slow. The worker
// spins down after ~30s idle, but an offscreen document opened with the
// DOM_SCRAPING reason has no idle timeout and outlives the worker, so the loaded
// model stays resident across restarts and ensureOffscreenDocument() reuses it.
// Pre-warm on install and on startup, plus whenever the worker first spins up.
chrome.runtime.onInstalled.addListener(() => { getRuntime().catch(() => undefined) })
chrome.runtime.onStartup.addListener(() => { getRuntime().catch(() => undefined) })
// Recreate the menu on every worker spin-up, not just onInstalled/onStartup:
// disabling then re-enabling the extension tears the menu down but fires neither
// event, which would otherwise leave the unhide item gone until a browser restart.
createUnhideMenu()
getRuntime().catch(() => undefined)
