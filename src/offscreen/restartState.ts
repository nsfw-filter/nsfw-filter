import { ILogger } from '../utils/Logger'

// The offscreen document cannot switch or repair the TensorFlow.js backend in
// place, so it reloads itself instead (see restartRealm in offscreen.ts). The
// reloaded document has no way back to the settings the service worker pushed,
// because the worker is still running and won't push them again, so they are
// handed over through sessionStorage.
export const RESTART_KEY = 'nsfw-filter-restart'

export type RestartState = {
  filterStrictness: number
  logging: boolean
  // What the reloaded document comes up on.
  backend: 'webgl' | 'wasm'
  // When this document last lost its WebGL context, so a second loss soon after
  // ends on WASM instead of reloading forever.
  contextLostAt?: number
}

export const saveRestartState = (storage: Storage, state: RestartState): void => {
  storage.setItem(RESTART_KEY, JSON.stringify(state))
}

// null means a first start, so the caller brings the document up on WebGL. A
// record we can't parse is treated the same way rather than trusted: coming up on
// defaults classifies images, and reloading again on a record that will never
// parse would not.
export const readRestartState = (storage: Storage, logger: ILogger): RestartState | null => {
  const saved = storage.getItem(RESTART_KEY)
  if (saved === null) return null

  try {
    return JSON.parse(saved) as RestartState
  } catch (error) {
    logger.error(error as Error)
    return null
  }
}
