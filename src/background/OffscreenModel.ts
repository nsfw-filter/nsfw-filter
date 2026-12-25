import {
  OffscreenClassifyResponse,
  OffscreenRequest,
  OffscreenSettingsRequest,
  RESTARTING_MESSAGE
} from '../utils/messages'

// Service-worker-side proxy for the model that runs in the offscreen document.
// It plays the same role the `Model` class did for the queues (`predict` and
// `setSettings`), but every call is an RPC because a Manifest V3 service worker
// can't touch the DOM or run the WebGL/WASM model itself.
export type IOffscreenModel = {
  predict: (url: string, label?: string) => Promise<boolean>
  setSettings: (filterStrictness: number, logging: boolean) => void
}

// A classification that dies with the offscreen realm, as opposed to one the model
// answered. Only these are worth sending again.
class RealmGoneError extends Error {}

// Changing backend or recovering from a lost GPU means reloading the offscreen
// document, which kills every classification in flight. The service worker sees a
// closed port, which is indistinguishable from a real failure, and a failure
// reaches the page as "safe", so the first page open on a machine without a usable
// GPU had every image waved through. Send those again until the new realm answers.
// The budget is how long resends stay admissible, not a deadline on the answer: a
// reload plus a model load has to fit inside it, twice if the GPU doesn't come
// back. It matches the content script's own deadline, past which the page has
// stopped waiting. The clock starts when the loss is first seen, not when the
// classification was sent, because a slow bring-up can burn a request-relative
// budget before the restart it is meant to cover has even happened.
const REALM_RETRY_DELAY = 1000
const REALM_RETRY_WINDOW = 60000

export class OffscreenModel implements IOffscreenModel {
  private settings: OffscreenSettingsRequest | null = null

  constructor (private readonly ensureDocument: () => Promise<void>) {}

  public async predict (url: string, label?: string): Promise<boolean> {
    const request: OffscreenRequest = { target: 'offscreen', type: 'CLASSIFY', url, label }

    let deadline = 0

    for (;;) {
      try {
        return await this.classify(request)
      } catch (error) {
        if (!(error instanceof RealmGoneError)) throw error
        if (deadline === 0) deadline = Date.now() + REALM_RETRY_WINDOW

        await new Promise(resolve => setTimeout(resolve, REALM_RETRY_DELAY))
        await this.reviveDocument()
        // Checked after the wait as well: the window can close while sleeping.
        if (Date.now() >= deadline) throw error
      }
    }
  }

  // A reload brings itself back, a closed document doesn't. Either can have missed
  // settings pushed while it was gone.
  private async reviveDocument (): Promise<void> {
    try {
      await this.ensureDocument()
      this.pushSettings()
    } catch { /* the next resend fails and tries again */ }
  }

  private async classify (request: OffscreenRequest): Promise<boolean> {
    return await new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(request, (response: OffscreenClassifyResponse | undefined) => {
        if (chrome.runtime.lastError !== undefined) {
          reject(new RealmGoneError(chrome.runtime.lastError.message))
          return
        }

        if (response === undefined) {
          reject(new RealmGoneError('No response from offscreen document'))
          return
        }

        if (typeof response.error === 'string' && response.error.length > 0) {
          // The document answers this one before it navigates away, so it is the
          // same loss as a closed port, just reported a moment earlier.
          reject(response.error === RESTARTING_MESSAGE
            ? new RealmGoneError(response.error)
            : new Error(response.error))
          return
        }

        resolve(response.result)
      })
    })
  }

  public setSettings (filterStrictness: number, logging: boolean): void {
    this.settings = {
      target: 'offscreen',
      type: 'SET_SETTINGS',
      filterStrictness,
      logging
    }
    this.pushSettings()
  }

  private pushSettings (): void {
    if (this.settings === null) return

    chrome.runtime.sendMessage(this.settings, () => {
      // Reading lastError marks the "receiving end does not exist" race as
      // handled so Chrome stays quiet. Settings are re-sent whenever the popup
      // closes, so a missed update is self-healing.
      if (chrome.runtime.lastError !== undefined) { /* handled */ }
    })
  }
}
