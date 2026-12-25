/**
 * @jest-environment jsdom
 */

// Drives the real offscreen orchestration (the message listener, the op chain and
// the restarts) against a stubbed tfjs and a stubbed classifier. Nothing here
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
  // Urls whose prediction throws.
  failing: Set<string>
  settle: (url: string) => void
}

const holding = new Map<string, (result: boolean) => void>()

const mockRegistry: Registry = {
  created: [],
  warm: true,
  stuck: new Set(),
  failing: new Set(),
  settle: (url: string) => { holding.get(url)?.(false); holding.delete(url) }
}

const makeClassifier = (settings: { filterStrictness: number }): FakeClassifier => {
  const classifier: FakeClassifier = {
    settings,
    load: jest.fn(async () => mockRegistry.warm),
    predict: jest.fn(async (_image: unknown, url: string) => await new Promise<boolean>((resolve, reject) => {
      if (mockRegistry.failing.has(url)) reject(new Error('Failed to compile shader'))
      else if (!mockRegistry.stuck.has(url)) resolve(false)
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

// The context tfjs draws with. Chrome can flag the loss well after things start
// failing, and queues the event separately, so the tests set each on its own.
const mockGl = {
  lost: false,
  canvas: new EventTarget(),
  isContextLost: () => mockGl.lost
}

const loseContext = (): void => {
  mockGl.lost = true
  mockGl.canvas.dispatchEvent(new Event('webglcontextlost'))
}

jest.mock('@tensorflow/tfjs', () => {
  return {
    backend: () => ({ gpgpu: { gl: mockGl } }),
    enableProdMode: jest.fn(),
    env: () => ({ set: jest.fn() }),
    getBackend: () => mockTf.backend,
    setBackend: jest.fn(async (name: string) => { mockTf.backend = name; return true }),
    tensor1d: () => ({ square: () => ({ data: async () => [1], dispose: jest.fn() }) }),
    tidy: (fn: () => unknown) => fn()
  }
})

const mockKeepCanvasesOnCpu = jest.fn()
jest.mock('../../src/offscreen/canvas', () => ({ keepCanvasesOnCpu: mockKeepCanvasesOnCpu }))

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
    mockRegistry.failing = new Set()
    mockGl.lost = false
    mockGl.canvas = new EventTarget()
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
    await jest.advanceTimersByTimeAsync(10500)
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
    await jest.advanceTimersByTimeAsync(1000)

    expect(await answer).toEqual({ result: false, error: RESTARTING_MESSAGE })
    expect(reloads()).toBe(1)
    expect(savedRestartState()).toEqual({ filterStrictness: 70, logging: true, backend: 'wasm' })
  })

  it('Should come back up on WASM with the settings the restart carried over', async () => {
    sessionStorage.setItem(RESTART_KEY, JSON.stringify({ filterStrictness: 42, logging: false, backend: 'wasm' }))
    loadOffscreen()

    const answer = classify('https://example.com/a.jpg')
    await jest.advanceTimersByTimeAsync(100)

    expect(await answer).toEqual({ result: false })
    expect(mockTf.backend).toBe('wasm')
    expect(mockKeepCanvasesOnCpu).toHaveBeenCalledTimes(1)
    expect(mockRegistry.created[0].settings).toEqual({ filterStrictness: 42 })
    expect(reloads()).toBe(0)
  })

  const URL_A = 'https://example.com/a.jpg'
  const URL_B = 'https://example.com/b.jpg'
  const RESTARTING = { result: false, error: RESTARTING_MESSAGE }

  it('Should restart on WebGL and hand back everything in flight when the context is lost', async () => {
    mockRegistry.stuck.add(URL_A)
    loadOffscreen()
    setSettings(70)

    const inFlight = classify(URL_A)
    const queued = classify(URL_B)
    await jest.advanceTimersByTimeAsync(100)

    loseContext()
    expect(reloads()).toBe(1)
    expect(savedRestartState()).toEqual({ filterStrictness: 70, logging: false, backend: 'webgl', contextLostAt: Date.now() })

    // Even a verdict that still arrives says nothing about the image.
    mockRegistry.settle(URL_A)
    await jest.advanceTimersByTimeAsync(100)
    expect(await inFlight).toEqual(RESTARTING)
    expect(await queued).toEqual(RESTARTING)
    expect(reloads()).toBe(1)
  })

  it('Should hand over settings that arrive before the reload happens', async () => {
    loadOffscreen()
    setSettings(70)
    await jest.advanceTimersByTimeAsync(100)

    loseContext()
    setSettings(80, true)

    expect(savedRestartState()).toEqual({ filterStrictness: 80, logging: true, backend: 'webgl', contextLostAt: Date.now() })
  })

  it('Should not trust a verdict that settles before the loss event', async () => {
    mockRegistry.stuck.add(URL_A)
    loadOffscreen()

    const answer = classify(URL_A)
    await jest.advanceTimersByTimeAsync(100)
    mockGl.lost = true
    mockRegistry.settle(URL_A)
    await jest.advanceTimersByTimeAsync(0)

    expect(await answer).toEqual(RESTARTING)
    expect(reloads()).toBe(1)
  })

  it('Should hold the queue when a prediction fails just before the context is flagged lost', async () => {
    mockRegistry.failing.add(URL_A).add(URL_B)
    loadOffscreen()

    const first = classify(URL_A)
    const second = classify(URL_B)
    await jest.advanceTimersByTimeAsync(100)
    loseContext()
    await jest.advanceTimersByTimeAsync(1000)

    expect(await first).toEqual(RESTARTING)
    expect(await second).toEqual(RESTARTING)
    expect(mockRegistry.created[0].predict).toHaveBeenCalledTimes(1)
  })

  it('Should not report a timeout when the context is flagged lost just after it', async () => {
    mockRegistry.stuck.add(URL_A)
    loadOffscreen()

    const answer = classify(URL_A)
    await jest.advanceTimersByTimeAsync(10100)
    loseContext()
    await jest.advanceTimersByTimeAsync(1000)

    expect(await answer).toEqual(RESTARTING)
  })

  it('Should report an ordinary failure when the context is fine', async () => {
    mockRegistry.failing.add(URL_A)
    loadOffscreen()

    const answer = classify(URL_A)
    await jest.advanceTimersByTimeAsync(1000)

    expect(await answer).toEqual({ result: false, error: 'Failed to compile shader' })
    expect(reloads()).toBe(0)
  })

  it.each([
    ['WASM', 'a second loss soon after', 60 * 1000, 'wasm'],
    ['WebGL', 'a second loss much later', 60 * 60 * 1000, 'webgl']
  ])('Should restart on %s after %s', async (_name, _when, ago, backend) => {
    sessionStorage.setItem(RESTART_KEY, JSON.stringify({
      filterStrictness: 42, logging: false, backend: 'webgl', contextLostAt: Date.now() - ago
    }))
    loadOffscreen()

    const answer = classify(URL_A)
    await jest.advanceTimersByTimeAsync(100)
    expect(await answer).toEqual({ result: false })
    expect(mockTf.backend).toBe('webgl')

    loseContext()
    expect(savedRestartState()?.backend).toBe(backend)
  })

  it('Should go back to WebGL when the context is lost while the model loads', async () => {
    mockRegistry.warm = false
    loadOffscreen()

    const answer = classify(URL_A)
    await jest.advanceTimersByTimeAsync(100)
    mockGl.lost = true
    await jest.advanceTimersByTimeAsync(1000)

    expect(await answer).toEqual(RESTARTING)
    expect(savedRestartState()?.backend).toBe('webgl')
    expect(reloads()).toBe(1)
  })
})
