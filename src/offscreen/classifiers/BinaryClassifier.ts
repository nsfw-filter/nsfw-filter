import {
  browser,
  getBackend,
  GraphModel,
  image as tfImage,
  io,
  loadGraphModel,
  Tensor,
  tidy
} from '@tensorflow/tfjs'

import { ILogger } from '../../utils/Logger'
import { withTimeout } from '../../utils/withTimeout'
import { get2dContext } from '../canvas'

import { Classifier, ClassifierInput, ClassifierSettings, MODEL_LOAD_TIMEOUT, WARMUP_TIMEOUT } from './Classifier'
import { GraphTopology, splitAttentionHeads } from './splitAttentionHeads'
import { strictnessToThreshold } from './strictness'

// NSFW Filter's own ViT-Tiny @384 (v6): Marqo/nsfw-image-detection-384
// distilled from a SigLIP 2 probe under our explicit-only policy, so safe anime
// and lingerie pass. Same weights as the v6 revision of
// nsfw-filter/explicit-image-classifier, as a TFJS GraphModel with fp16 weights
// (11 MB). onnx2tf transposed the graph to NHWC, so the input is
// [1,384,384,3], exactly what browser.fromPixels produces. Output is [1,2] logits, index 0 = NSFW.
const MODEL_PATH = '../models/vit/model.json'
export const INPUT_SIZE = 384
const NSFW_INDEX = 0
// ViT-Tiny. Only the WASM backend uses it, to run attention one head at a time.
export const ATTENTION_HEADS = 3

// (x/255 - 0.5) / 0.5 per channel, as in training. Changing these feeds the
// model inputs it never saw.
const NORM_MEAN = 0.5
const NORM_STD = 0.5

// fromPixels reads an <img> at its width/height attributes, not its natural
// size, so copy it to a canvas at natural size (capped so a huge photo can't
// exhaust GPU memory) and do the one resize to 384 tensor-side, as in training.
const MAX_SOURCE_SIDE = 2048

const fullResolution = (source: HTMLImageElement | HTMLCanvasElement): HTMLCanvasElement => {
  if (source instanceof HTMLCanvasElement) return source
  const scale = Math.min(1, MAX_SOURCE_SIDE / Math.max(source.naturalWidth, source.naturalHeight, 1))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(source.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(source.naturalHeight * scale))
  const ctx = get2dContext(canvas)
  if (ctx) {
    // transparent pixels would read as black; put them on white, as a page shows them
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
  }
  return canvas
}

// WebGL gets the shipped graph untouched. WASM gets attention split per head (see
// ./splitAttentionHeads), same weights, same scores, about 3x faster on one thread.
const loadModel = async (): Promise<GraphModel> => {
  if (getBackend() !== 'wasm') return await loadGraphModel(MODEL_PATH)
  const handler = io.http(MODEL_PATH)
  if (handler.load === undefined) throw new Error('No model loader')
  const artifacts = await handler.load()
  const modelTopology = splitAttentionHeads(artifacts.modelTopology as GraphTopology, ATTENTION_HEADS)
  return await loadGraphModel(io.fromMemory({ ...artifacts, modelTopology }))
}

export class BinaryClassifier implements Classifier {
  private readonly logger: ILogger
  private model: GraphModel | null = null
  private threshold: number

  constructor (logger: ILogger, settings: ClassifierSettings) {
    this.logger = logger
    this.threshold = strictnessToThreshold(settings.filterStrictness)
  }

  public async load (requireWarm: boolean): Promise<boolean> {
    this.model = await withTimeout(loadModel(), MODEL_LOAD_TIMEOUT, 'Model load')
    const warmed = await this.warmUp()
    if (!warmed && requireWarm) {
      this.dispose()
      return false
    }
    return true
  }

  private async warmUp (): Promise<boolean> {
    try {
      const canvas = document.createElement('canvas')
      canvas.width = INPUT_SIZE
      canvas.height = INPUT_SIZE
      const prob = this.nsfwLogOdds(canvas)
      try {
        await withTimeout(prob.data(), WARMUP_TIMEOUT, 'Model warm-up')
      } finally {
        prob.dispose()
      }
      return true
    } catch (error) {
      this.logger.error(error as Error)
      return false
    }
  }

  // Returns a scalar tensor = log(P(NSFW) / P(SFW)), the logit difference, which
  // stays precise where softmax would round to 0. Intermediates are freed by
  // tidy; the returned scalar is the caller's to dispose after reading it.
  private nsfwLogOdds (source: ClassifierInput): Tensor {
    return tidy(() => {
      const pixels = browser.fromPixels(fullResolution(source))
      // halfPixelCenters matches torch's align_corners=False, which the
      // thresholds in ./strictness were measured with.
      const resized = tfImage.resizeBilinear(pixels, [INPUT_SIZE, INPUT_SIZE], false, true)
      const normalized = resized.toFloat().div(255).sub(NORM_MEAN).div(NORM_STD).expandDims(0)
      const logits = this.model?.predict(normalized) as Tensor
      const pair = logits.reshape([2])
      return pair.slice([NSFW_INDEX], [1]).sub(pair.slice([1 - NSFW_INDEX], [1])).reshape([])
    })
  }

  public async predict (image: ClassifierInput, url: string): Promise<boolean> {
    if (this.model === null) throw new Error('Model is not loaded')

    const score = this.nsfwLogOdds(image)
    let logOdds: number
    try {
      [logOdds] = await score.data()
    } finally {
      score.dispose()
    }

    // What a lost WebGL context reads back as. No real picture lands on exactly 0.
    if (logOdds === 0 || Number.isNaN(logOdds)) throw new Error('No score from the model')

    const result = logOdds >= this.threshold
    if (this.logger.status) {
      this.logger.log(`IMG prediction (ViT) NSFW log-odds ${logOdds.toFixed(3)} (>= ${this.threshold.toFixed(3)} = ${result}) for ${url}`)
    }
    return result
  }

  public setSettings (settings: ClassifierSettings): void {
    this.threshold = strictnessToThreshold(settings.filterStrictness)
  }

  public dispose (): void {
    this.model?.dispose()
    this.model = null
  }
}
