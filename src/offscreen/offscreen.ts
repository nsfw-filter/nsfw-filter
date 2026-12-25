// The offscreen document is the only place in a Manifest V3 extension with both
// a full DOM (so `new Image()` works) and the ability to run TensorFlow.js. The
// service worker forwards every image URL here; we load it, classify it, and
// return a boolean. We prefer the WebGL (GPU) backend, the one the MV2 background
// page used, and fall back to single-threaded WASM (CPU) when no usable GPU is
// available. trySetWebglBackend() and setWasmBackend() cover the CSP details, and
// restartRealm() covers why the fallback reloads the document.
//
// This file owns the tfjs backend and serializes work; the model itself
// (weights, preprocessing, decision) lives in BinaryClassifier.

import { backend, enableProdMode, env as tfEnv, getBackend, setBackend, tensor1d, tidy } from '@tensorflow/tfjs'
import { setWasmPaths } from '@tensorflow/tfjs-backend-wasm'
import type { MathBackendWebGL } from '@tensorflow/tfjs-backend-webgl'

import { Logger } from '../utils/Logger'
import {
  OffscreenClassifyResponse,
  OffscreenRequest,
  RESTARTING_MESSAGE
} from '../utils/messages'
import { withTimeout } from '../utils/withTimeout'

import { keepCanvasesOnCpu } from './canvas'
import { BinaryClassifier, INPUT_SIZE } from './classifiers/BinaryClassifier'
import { Classifier, ClassifierInput } from './classifiers/Classifier'
import { looksAnimatable, readFrames, withFrameSlot } from './frames'
import { readRestartState, RestartState, saveRestartState } from './restartState'

// The offscreen document fetches the image again, CORS-anonymous so it can read
// the pixels. 1s came from Manifest V2, where two loads ran at a time and a stuck
// one starved the other slot; MV3 loads them in parallel, so a budget that tight
// only turns a slow image into an unfiltered one.
const LOADING_TIMEOUT = 10000
const DEFAULT_FILTER_STRICTNESS = 55
const MAX_LOAD_ATTEMPTS = 5

const logger = new Logger()

enableProdMode()

const WEBGL_PROBE_TIMEOUT = 3000
// Cap a single classification. Predictions are serialised through `enqueue`, so
// one stuck predict would wedge every queued image behind it (and the content
// script's pending-hide stylesheet would leave them hidden). On timeout the
// prediction rejects, the image is revealed, and the chain is freed. It covers less
// than it looks like: predict() runs its graph synchronously and only then returns
// a promise, so on WASM most of the inference is already over before this timer is
// armed.
const PREDICTION_TIMEOUT = 10000
// Fetching and compiling the .wasm binary is slower than probing WebGL.
const WASM_INIT_TIMEOUT = 15000

// Caps a whole animation, which would otherwise hold the chain for frames * PREDICTION_TIMEOUT.
const ANIMATION_TIMEOUT = 20000

// A context lost again within this window means WebGL isn't coming back.
const CONTEXT_LOSS_WINDOW = 10 * 60 * 1000
const CONTEXT_LOSS_GRACE = 500

const restartState = readRestartState(sessionStorage, logger)
if (restartState?.backend === 'wasm') keepCanvasesOnCpu()

// Switch TensorFlow.js to the WebGL (GPU) backend, the one the MV2 background
// page used by default. The MV3 CSP only forbids JS eval; the WebGL backend
// compiles GLSL shaders on the GPU instead of evaluating JS, so it stays
// CSP-safe. Returns true if WebGL registered and a small GPU op round-trips;
// false (without throwing) if anything fails or hangs, so the caller can restart.
const trySetWebglBackend = async (): Promise<boolean> => {
  try {
    // setBackend resolves false when async initialisation fails, so trust the
    // boolean and getBackend() rather than calling tf.ready() after it.
    if (!(await withTimeout(setBackend('webgl'), WEBGL_PROBE_TIMEOUT, 'WebGL setBackend'))) return false
    watchContext()
    // setBackend('webgl') can register but still fail or hang on the first real
    // op if the context is unusable. Run a small computation and read it back
    // from the GPU to prove the path works. tidy() returns the result tensor, so
    // dispose it after reading, or it leaks a GPU texture for the life of the
    // document.
    const probe = tidy(() => tensor1d([1, 2, 3]).square())
    try {
      await withTimeout(probe.data(), WEBGL_PROBE_TIMEOUT, 'WebGL probe op')
    } finally {
      probe.dispose()
    }
    return getBackend() === 'webgl'
  } catch (error) {
    // A lost context gets another go at WebGL; false would send it to WASM.
    await throwIfContextDying()
    logger.error(error as Error)
    return false
  }
}

// Switch to the WASM (CPU) backend, forcing the single-threaded variant. The
// multi-threaded build (tfjs-backend-wasm-threaded-simd.wasm) spawns Web Workers
// from blob: URLs, which the MV3 CSP blocks, and needs cross-origin isolation
// the offscreen document lacks. One thread is enough for the single image we
// classify at a time.
const setWasmBackend = async (): Promise<boolean> => {
  setWasmPaths(chrome.runtime.getURL('src/'))
  tfEnv().set('WASM_HAS_MULTITHREAD_SUPPORT', false)

  const ok = await withTimeout(setBackend('wasm'), WASM_INIT_TIMEOUT, 'WASM backend')
  return ok && getBackend() === 'wasm'
}

// The tfjs backend is global and picked once per document: WebGL, or WASM once
// WebGL has failed. It is never switched in place; see restartRealm.
let currentBackend: 'webgl' | 'wasm' | null = null
let restarting = false
let saveForRestart: (() => void) | null = null

const ensureBackend = async (): Promise<void> => {
  if (currentBackend !== null) return

  // Only a document restarted for WASM goes straight to it. A WebGL attempt that
  // fails restarts instead, since trySetWebglBackend also returns false on a
  // timeout, and the timed-out work is still holding the GPU.
  if (restartState?.backend !== 'wasm') {
    if (await trySetWebglBackend()) {
      currentBackend = 'webgl'
      return
    }
    restartRealm('wasm')
  }

  // Throw rather than leave currentBackend claiming a backend that isn't active.
  // bringUpClassifier retries, then every classification rejects and the content
  // script reveals the images.
  if (!(await setWasmBackend())) throw new Error('No usable TensorFlow.js backend')
  currentBackend = 'wasm'
}

// Work that timed out may still be running underneath, and switching the live
// tfjs engine can wait on it indefinitely, so come back up in a clean realm
// instead, carrying the settings the service worker already pushed. Callers must
// not carry on afterwards: reload() only schedules the navigation, hence the
// throw. In-flight classifications are dropped; the service worker sends them again.
const restartRealm = (backend: RestartState['backend'], contextLostAt = restartState?.contextLostAt): never => {
  if (!restarting) {
    restarting = true
    saveForRestart = () => saveRestartState(sessionStorage, {
      filterStrictness: pendingStrictness,
      logging: pendingLogging,
      backend,
      contextLostAt
    })
    saveForRestart()
    location.reload()
  }

  throw new Error(RESTARTING_MESSAGE)
}

// When the GPU process dies or the driver resets, every tensor is gone and tfjs
// never notices: its reads poll a fence that can't signal, so each prediction
// would sit out its timeout and reveal its image, one at a time, for good.
let gl: WebGL2RenderingContext | null = null

const throwIfRestarting = (): void => {
  if (!restarting && gl?.isContextLost() === true) {
    logger.log('WebGL context lost; restarting the offscreen document')
    const now = Date.now()
    const lostBefore = restartState?.contextLostAt
    const again = lostBefore !== undefined && now - lostBefore < CONTEXT_LOSS_WINDOW
    restartRealm(again ? 'wasm' : 'webgl', now)
  }
  if (restarting) throw new Error(RESTARTING_MESSAGE)
}

// A dying GPU process shows up as failed shader compiles before Chrome marks the
// context lost, and it can only mark it once this thread goes idle. Without the
// wait, everything queued fails in one go and is revealed.
const throwIfContextDying = async (): Promise<void> => {
  if (gl !== null && !restarting) await new Promise(resolve => setTimeout(resolve, CONTEXT_LOSS_GRACE))
  throwIfRestarting()
}

const watchContext = (): void => {
  gl = (backend() as MathBackendWebGL).gpgpu.gl as WebGL2RenderingContext
  gl.canvas.addEventListener('webglcontextlost', () => {
    try { throwIfRestarting() } catch { /* the reload is scheduled */ }
  })
  throwIfRestarting()
}

// --- The active model and the work queue ----------------------------------

let activeClassifier: Classifier | null = null
let bringingUp = false
let pendingStrictness = restartState?.filterStrictness ?? DEFAULT_FILTER_STRICTNESS
let pendingLogging = restartState?.logging ?? false

if (pendingLogging) logger.enable()

// Serialise bring-up and predictions on one chain (model concurrency = 1).
// Image *loading* still runs in parallel; it happens before joining here.
let opChain: Promise<unknown> = Promise.resolve()

const enqueue = async <T>(op: () => Promise<T>): Promise<T> => {
  const run = opChain.then(op)
  opChain = run.catch(() => undefined) // keep the chain alive past a rejection
  return await run
}

const createClassifier = (): Classifier =>
  new BinaryClassifier(logger, { filterStrictness: pendingStrictness })

// Load the model on the current backend, with retries. A model that can't come
// up on WebGL restarts the document on WASM instead.
const bringUpClassifier = async (): Promise<Classifier> => {
  await ensureBackend()

  let attempts = 0
  while (true) {
    try {
      const classifier = createClassifier()
      // Warm up on every backend so a model that can't run is never accepted.
      const ok = await classifier.load(true)
      if (!ok) await throwIfContextDying()
      if (!ok && currentBackend === 'webgl') {
        logger.log('WebGL cannot run the model; restarting the offscreen document on WASM')
        restartRealm('wasm')
      }
      if (!ok) {
        classifier.dispose()
        throw new Error('Model warm-up failed')
      }
      logger.log(`TFJS backend: ${currentBackend}`)
      return classifier
    } catch (error) {
      // A restart is already scheduled; retrying would reload the model on the
      // backend that can't run it, in a realm about to be dropped.
      throwIfRestarting()
      attempts++
      logger.error(error as Error)
      logger.log(`Reload model, attempt: ${attempts}`)
      // Out of retries on WebGL. A load that keeps failing there may be waiting on
      // GPU work we can't cancel, so drop the realm rather than report no model.
      if (attempts >= MAX_LOAD_ATTEMPTS) {
        if (currentBackend === 'webgl') restartRealm('wasm')
        throw error
      }
      await new Promise(resolve => setTimeout(resolve, 200))
    }
  }
}

// Lazily bring up the model the first time it's needed (first settings push or
// first image). The background pushes settings on every worker start, so this
// still pre-warms before the first page image in practice.
const ensureUp = (): void => {
  if (bringingUp) return
  bringingUp = true
  enqueue(async () => {
    try {
      activeClassifier = await bringUpClassifier()
    } catch (error) {
      bringingUp = false // allow a later event to retry from scratch
      throw error
    }
  }).catch(() => undefined)
}

const loadImage = async (url: string, label: string): Promise<HTMLImageElement> => {
  const image: HTMLImageElement = new Image()

  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Image load timeout ${label}`)), LOADING_TIMEOUT)
    image.crossOrigin = 'anonymous'
    image.onload = () => { clearTimeout(timer); resolve(image) }
    image.onerror = (err) => { clearTimeout(timer); reject(err) }
    image.src = url
  })
}

const predictOne = async (frame: ClassifierInput, label: string): Promise<boolean> => {
  // ensureUp() swallows the restart so it can't reject an unrelated caller, which
  // leaves the model null here. Say which it is: the service worker sends a lost
  // classification again once the new realm is up, but only this one is worth
  // sending again.
  if (restarting) throw new Error(RESTARTING_MESSAGE)
  if (activeClassifier === null) throw new Error('Model is not loaded')
  return await withTimeout(activeClassifier.predict(frame, label), PREDICTION_TIMEOUT, 'Prediction')
}

// Blocked if any sampled frame is NSFW, so stop at the first one that is.
// Running out of budget throws rather than returning false: the frames not yet
// checked have no verdict, and false would be cached as safe for the URL.
const classifyFrames = async (frames: ClassifierInput[], label: string): Promise<boolean> => {
  const deadline = Date.now() + ANIMATION_TIMEOUT
  for (let index = 0; index < frames.length; index++) {
    // Each frame gets only what is left, so slow frames can't stretch the
    // animation past its budget and hold the chain.
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error(`Animation budget exhausted after ${index} of ${frames.length} frames`)
    const prediction = predictOne(frames[index], `${label} [frame ${index + 1}/${frames.length}]`)
    if (await withTimeout(prediction, remaining, 'Animation budget')) return true
  }
  return false
}

// Holds the chain until a failure is known not to be the context going, timeouts
// included, so nothing behind it runs on a dying one.
const enqueueVerdict = async (op: () => Promise<boolean>): Promise<boolean> =>
  await enqueue(async () => {
    try {
      return await op()
    } catch (error) {
      await throwIfContextDying()
      throw error
    }
  })

const classifyRead = async (url: string, label: string): Promise<boolean | null> =>
  await withFrameSlot(async () => {
    const frames = await readFrames(url, INPUT_SIZE, logger)
    if (frames === null) return null
    if (frames.length === 1) return await enqueueVerdict(async () => await predictOne(frames[0], label))
    return await enqueueVerdict(async () => await classifyFrames(frames, label))
  })

const classify = async (url: string, label: string): Promise<boolean> => {
  ensureUp()

  if (looksAnimatable(url)) {
    const verdict = await classifyRead(url, label)
    if (verdict !== null) return verdict
  }

  const image = await loadImage(url, label)
  return await enqueueVerdict(async () => await predictOne(image, label))
}

chrome.runtime.onMessage.addListener((
  message: OffscreenRequest,
  _sender,
  sendResponse: (response: OffscreenClassifyResponse) => void
) => {
  if (message?.target !== 'offscreen') return

  if (message.type === 'SET_SETTINGS') {
    pendingStrictness = message.filterStrictness
    pendingLogging = message.logging
    if (pendingLogging) logger.enable()
    else logger.disable()
    // The reload is only scheduled, so settings can still arrive before it.
    saveForRestart?.()

    ensureUp()
    // A classifier still loading picks pendingStrictness up in createClassifier.
    enqueue(async () => {
      activeClassifier?.setSettings({ filterStrictness: pendingStrictness })
    }).catch(() => undefined)
    return
  }

  if (message.type === 'CLASSIFY') {
    classify(message.url, message.label ?? message.url)
      // The loss event is queued, so a prediction can settle on a dead context
      // before it. Neither its verdict nor its error says anything about the image.
      .finally(throwIfRestarting)
      .then(result => sendResponse({ result }))
      .catch((error: Error) => sendResponse({ result: false, error: error?.message ?? String(error) }))

    return true // keep the message channel open for the async response
  }
})
