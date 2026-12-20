import { settings, initialSettings, SettingsState } from '../../src/popup/redux/reducers/settings'

describe('redux => settings reducer', () => {
  test('backfills keys added after an older version saved its state', () => {
    const saved = { enabled: false, logging: false, filterEffect: 'hide', filterStrictness: 70, websites: ['a.com'] } as unknown as SettingsState
    const state = settings(saved, { type: '@@INIT' } as never)
    expect(state).toEqual({ ...initialSettings, ...saved })
    expect(state.siteBlocking).toBe(true)
    expect(state.blockedSites).toEqual([])
  })

  test('keeps the same reference when nothing is missing', () => {
    expect(settings(initialSettings, { type: '@@INIT' } as never)).toBe(initialSettings)
  })
})
