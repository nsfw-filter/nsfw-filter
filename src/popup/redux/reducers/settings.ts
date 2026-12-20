import { SettingsActionTypes } from '../actions/settings'
import {
  TOGGLE_LOGGING,
  TOGGLE_ENABLED,
  SET_FILTER_EFFECT,
  SET_FILTER_STRICTNESS,
  SET_WEBSITE_LIST,
  TOGGLE_SITE_BLOCKING,
  TOGGLE_SAFE_SEARCH,
  SET_BLOCKED_SITE_LIST
} from '../actions/settings/settingsTypes'

export type SettingsState = {
  enabled: boolean
  logging: boolean
  filterEffect: 'hide' | 'blur' | 'grayscale'
  filterStrictness: number
  // Sites left alone: no image filtering and no site blocking.
  websites: string[]
  // Redirect sites on the bundled adult list to the block page.
  siteBlocking: boolean
  blockedSites: string[]
  safeSearch: boolean
}

export const initialSettings: SettingsState = {
  enabled: true,
  logging: process.env.NODE_ENV === 'development',
  filterEffect: 'blur',
  filterStrictness: 55,
  websites: [],
  siteBlocking: true,
  blockedSites: [],
  safeSearch: false
}

const settingKeys = Object.keys(initialSettings) as Array<keyof SettingsState>

export function settings (state = initialSettings, action: SettingsActionTypes): SettingsState {
  // Persisted state from an older version lacks keys added later.
  // reduxed-chrome-storage hydrates from storage as-is, so backfill defaults;
  // otherwise a missing `enabled` reads as undefined and silently disables
  // filtering after an upgrade. Only allocate when a key is actually missing,
  // so unrelated actions keep the same `settings` reference.
  const hydrated = settingKeys.every(key => state[key] !== undefined)
  const s = hydrated ? state : { ...initialSettings, ...state }
  switch (action.type) {
    case TOGGLE_ENABLED:
      return { ...s, enabled: !s.enabled }
    case TOGGLE_LOGGING:
      return { ...s, logging: !s.logging }
    case SET_FILTER_EFFECT:
      return { ...s, filterEffect: action.payload.filterEffect }
    case SET_FILTER_STRICTNESS:
      return { ...s, filterStrictness: action.payload.filterStrictness }
    case SET_WEBSITE_LIST:
      return { ...s, websites: action.payload.websites }
    case TOGGLE_SITE_BLOCKING:
      return { ...s, siteBlocking: !s.siteBlocking }
    case TOGGLE_SAFE_SEARCH:
      return { ...s, safeSearch: !s.safeSearch }
    case SET_BLOCKED_SITE_LIST:
      return { ...s, blockedSites: action.payload.blockedSites }
    default:
      return s
  }
}
