/**
 * @jest-environment jsdom
 */

// Drives the real offscreen orchestration (the message listener, the op chain and
// the WASM restart) against a stubbed tfjs and a stubbed classifier. Nothing here
// tests inference.

import { OffscreenClassifyResponse, OffscreenRequest, RESTARTING_MESSAGE } from '../../src/utils/messages'
import { RESTART_KEY, RestartState } from '../../src/offscreen/restartState'

type FakeClassifier = {
  settings: { filterStrictness: number }
  load: jest.Mock
  predict: jest.Mock
  setSettings: jest.Mock
  dispose: jest.Mock
}

type Registry = {
  created: FakeClassifier[]
  // What load() resolves to; false is a model that can't warm up.
  warm: boolean
  // Urls whose prediction hangs until settle() is called for them.
  stuck: Set<string>
  settle: (url: string) => void
}

const holding = new Map<string, (result: boolean) => void>()

const mockRegistry: Registry = {
  created: [],
  warm: true,
  stuck: new Set(),
  settle: (url: string) => { holding.get(url)?.(false); holding.delete(url) }
}

const makeClassifier = (settings: { filterStrictness: number }): FakeClassifier => {
  const classifier: FakeClassifier = {
    settings,
    load: jest.fn(async () => mockRegistry.warm),
    predict: jest.fn(async (_image: unknown, url: string) => await new Promise<boolean>(resolve => {
      if (!mockRegistry.stuck.has(url)) resolve(false)
      else holding.set(url, resolve)
    })),
    setSettings: jest.fn(),
    dispose: jest.fn()
  }

  mockRegistry.created.push(classifier)
  return classifier
}

// Outside the factory so a test can read it: isolateModules gives every load of
// offscreen.ts its own copy of the mocked module.
const mockTf = { backend: '' }

jest.mock('@tensorflow/tfjs', () => {
  return {
    enableProdMode: jest.fn(),
    env: () => ({ set: jest.fn() }),
    getBackend: () => mockTf.backend,
    setBackend: jest.fn(async (name: string) => { mockTf.backend = name; return true }),
    tensor1d: () => ({ square: () => ({ data: async () => [1], dispose: jest.fn() }) }),
    tidy: (fn: () => unknown) => fn()
  }
})

jest.mock('@tensorflow/tfjs-backend-wasm', () => ({ setWasmPaths: jest.fn() }))

jest.mock('../../src/offscreen/classifiers/BinaryClassifier', () => ({
  INPUT_SIZE: 384,
  BinaryClassifier: jest.fn((_logger: unknown, settings: { filterStrictness: number }) => makeClassifier(settings))
}))

type Listener = (
  message: OffscreenRequest,
  sender: unknown,
  sendResponse: (response: OffscreenClassifyResponse) => void
) => boolean | undefined

let listener: Listener
let consoleError: jest.SpyInstance

// jsdom's location.reload is non-configurable and non-writable, so it can't be
// mocked; it reports the navigation it won't perform through the virtual
// console instead. Count those.
const reloads = (): number => consoleError.mock.calls
  .filter(call => call.some(arg => String(arg).includes('Not implemented: navigation')))
  .length

// Load offscreen.ts fresh so its module-scope state (the op chain, the restart
// record it reads on start) belongs to this test alone.
const loadOffscreen = (): void => {
  jest.isolateModules(() => { require('../../src/offscreen/offscreen') })
}

const send = (message: OffscreenRequest): Promise<OffscreenClassifyResponse> => {
  return new Promise(resolve => { listener(message, null, resolve) })
}

const classify = async (url: string): Promise<OffscreenClassifyResponse> => {
  return await send({ target: 'offscreen', type: 'CLASSIFY', url })
}

// SET_SETTINGS never answers, so drive the listener and let the timers run.
const setSettings = (filterStrictness: number, logging = false): void => {
  listener({ target: 'offscreen', type: 'SET_SETTINGS', filterStrictness, logging }, null, () => undefined)
}

const savedRestartState = (): RestartState | null => {
  const saved = sessionStorage.getItem(RESTART_KEY)
  return saved === null ? null : JSON.parse(saved) as RestartState
}

describe('offscreen => model lifecycle', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    mockRegistry.created = []
    mockRegistry.warm = true
    mockTf.backend = ''
    mockRegistry.stuck = new Set()
    holding.clear()
    sessionStorage.clear()

    consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined)

    // jsdom never fires load for a src it cannot fetch, so hand the document an
    // image that is always ready.
    class ReadyImage {
      public crossOrigin = ''
      public onload: (() => void) | null = null
      public onerror: ((error: unknown) => void) | null = null
      public set src (_value: string) { setTimeout(() => this.onload?.(), 0) }
    }
    ;(global as unknown as { Image: unknown }).Image = ReadyImage

    ;(global as unknown as { chrome: unknown }).chrome = {
      runtime: {
        getURL: (path: string) => `chrome-extension://test/${path}`,
        onMessage: { addListener: (fn: Listener) => { listener = fn } }
      }
    }
  })

  afterEach(() => {
    jest.useRealTimers()
    consoleError.mockRestore()
  })

  it('Should apply a new strictness to the loaded model without reloading it', async () => {
    loadOffscreen()

    const answer = classify('https://example.com/a.jpg')
    await jest.advanceTimersByTimeAsync(100)
    expect(await answer).toEqual({ result: false })

    setSettings(80)
    await jest.advanceTimersByTimeAsync(100)

    expect(mockRegistry.created).toHaveLength(1)
    expect(mockRegistry.created[0].setSettings).toHaveBeenCalledWith({ filterStrictness: 80 })
    expect(mockRegistry.created[0].dispose).not.toHaveBeenCalled()
  })

  it('Should keep classifying after a prediction that never comes back', async () => {
    mockRegistry.stuck.add('https://example.com/stuck.jpg')
    loadOffscreen()

    const stuck = classify('https://example.com/stuck.jpg')
    await jest.advanceTimersByTimeAsync(10000)
    expect(await stuck).toEqual({ result: false, error: 'Prediction timed out after 10000ms' })

    const next = classify('https://example.com/next.jpg')
    await jest.advanceTimersByTimeAsync(100)
    expect(await next).toEqual({ result: false })
    expect(reloads()).toBe(0)
  })

  it('Should restart on WASM with the pushed settings when WebGL cannot run the model', async () => {
    mockRegistry.warm = false
    loadOffscreen()

    setSettings(70, true)
    const answer = classify('https://example.com/a.jpg')
    await jest.advanceTimersByTimeAsync(100)

    expect(await answer).toEqual({ result: false, error: RESTARTING_MESSAGE })
    expect(reloads()).toBe(1)
    expect(savedRestartState()).toEqual({ filterStrictness: 70, logging: true })
  })

  it('Should come back up on WASM with the settings the restart carried over', async () => {
    sessionStorage.setItem(RESTART_KEY, JSON.stringify({ filterStrictness: 42, logging: false }))
    loadOffscreen()

    const answer = classify('https://example.com/a.jpg')
    await jest.advanceTimersByTimeAsync(100)

    expect(await answer).toEqual({ result: false })
    expect(mockTf.backend).toBe('wasm')
    expect(mockRegistry.created[0].settings).toEqual({ filterStrictness: 42 })
    expect(reloads()).toBe(0)
  })
})
