import { BlockReason } from './siteBlocking'

export class PredictionRequest {
  public readonly url: string
  // What to classify, when that isn't the url itself. A video frame travels as a
  // data url under a one-off key, so nothing downstream has to log, cache or map
  // on megabytes of base64.
  public readonly source?: string
  public readonly type?: string // @DOCS Chrome internal usage
  public reconectTimer?: number
  private _reconectCount: number

  constructor (url: string, source?: string) {
    this.url = url
    this.source = source
    this._reconectCount = 0
  }

  public clearTimer (): number {
    this._reconectCount++
    clearTimeout(this.reconectTimer)
    return this._reconectCount
  }
}

// Right-click "unhide" flow. The content script reports whether the element
// under the cursor is one this extension filtered, so the service worker can
// show the context-menu item only over filtered images; clicking it sends the
// unhide command back to the exact frame that reported the target.
export const CONTEXT_TARGET = 'NSFW_FILTER_CONTEXT_TARGET'
export const UNHIDE_IMAGE = 'NSFW_FILTER_UNHIDE'

export type ContextTargetMessage = {
  type: typeof CONTEXT_TARGET
  filtered: boolean
}

export type UnhideImageMessage = {
  type: typeof UNHIDE_IMAGE
}

// Messages exchanged between the service worker and the offscreen document.
// The offscreen document hosts TensorFlow.js + the DOM image loading that a
// Manifest V3 service worker cannot do itself.
export type OffscreenClassifyRequest = {
  target: 'offscreen'
  type: 'CLASSIFY'
  url: string
  // What to call this image in logs and errors, when the url is a video frame
  // megabytes of base64 long.
  label?: string
}

export type OffscreenSettingsRequest = {
  target: 'offscreen'
  type: 'SET_SETTINGS'
  filterStrictness: number
  logging: boolean
}

export type OffscreenRequest = OffscreenClassifyRequest | OffscreenSettingsRequest

export type OffscreenClassifyResponse = {
  result: boolean
  error?: string
}

export class PredictionResponse {
  public readonly result: boolean
  public readonly message: string
  public readonly url: string

  constructor (result: boolean, url: string, error?: string) {
    const message = typeof error === 'string' && error.length > 0
      ? `Prediction result is ${result} for image ${url}, error: ${error}`
      : `Prediction result is ${result} for image ${url}`

    this.url = url
    this.result = result
    this.message = message
  }
}

// A classification lost to the offscreen document reloading itself onto WASM,
// rather than one the model answered. The service worker matches on it to decide
// whether sending the image again is worth anything.
export const RESTARTING_MESSAGE = 'Restarting the offscreen document on WASM'

// Sent by the block page to allow the site it blocked; answered with `true`
// once the redirect rules no longer cover it.
export const ALLOW_BLOCKED_SITE = 'NSFW_FILTER_ALLOW_BLOCKED_SITE'

export type AllowBlockedSiteMessage = {
  type: typeof ALLOW_BLOCKED_SITE
  host: string
  // Which list the page was showing. A page from the built-in list must not
  // lift a custom block added after it opened.
  reason: BlockReason
}
