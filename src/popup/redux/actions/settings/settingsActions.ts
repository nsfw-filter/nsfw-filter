import {
  TOGGLE_LOGGING,
  TOGGLE_DIV_FILTERING,
  TOGGLE_ENABLED,
  SET_FILTER_EFFECT,
  SET_FILTER_STRICTNESS,
  SET_WEBSITE_LIST,
  TOGGLE_SITE_BLOCKING,
  TOGGLE_SAFE_SEARCH,
  SET_BLOCKED_SITE_LIST
} from './settingsTypes'

export const toggleLogging = () => ({ type: TOGGLE_LOGGING } as const)
export const toggleDivFiltering = () => ({ type: TOGGLE_DIV_FILTERING } as const)
export const toggleEnabled = () => ({ type: TOGGLE_ENABLED } as const)

export const setFilterEffect = (filterEffect: 'hide' | 'blur' | 'grayscale') => ({
  type: SET_FILTER_EFFECT,
  payload: { filterEffect }
} as const)

export const setFilterStrictness = (filterStrictness: number) => ({
  type: SET_FILTER_STRICTNESS,
  payload: { filterStrictness }
} as const)

export const setWebsiteList = (websites: string[]) => ({
  type: SET_WEBSITE_LIST,
  payload: { websites }
} as const)

export const toggleSiteBlocking = () => ({ type: TOGGLE_SITE_BLOCKING } as const)
export const toggleSafeSearch = () => ({ type: TOGGLE_SAFE_SEARCH } as const)

export const setBlockedSiteList = (blockedSites: string[]) => ({
  type: SET_BLOCKED_SITE_LIST,
  payload: { blockedSites }
} as const)
