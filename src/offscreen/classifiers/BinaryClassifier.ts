import {
  browser,
  GraphModel,
  image as tfImage,
  loadGraphModel,
  Tensor,
  tidy
} from '@tensorflow/tfjs'

import { ILogger } from '../../utils/Logger'
import { TrainedModel } from '../../utils/models'
import { withTimeout } from '../../utils/withTimeout'

import { Classifier, ClassifierSettings, MODEL_LOAD_TIMEOUT, WARMUP_TIMEOUT } from './Classifier'
import { strictnessToThreshold } from './strictness'

// NSFW Filter's own ViT-Tiny @384: Marqo/nsfw-image-detection-384 fine-tuned
// against a much larger teacher (SigLIP2 + FocalNet) and our explicit-only
// policy, so safe anime and lingerie pass. Exported as a TFJS GraphModel with
// fp16 weights (11 MB, decisions match fp32 on 41k test images bar 5). onnx2tf
// transposed the graph to NHWC, so the input is [1,384,384,3], exactly what
// browser.fromPixels produces. Output is [1,2] logits, index 0 = NSFW.
const MODEL_PATH = '../models/vit/model.json'
const INPUT_SIZE = 384
const NSFW_INDEX = 0

// (x/255 - 0.5) / 0.5 per channel, as in training. Changing these feeds the
// model inputs it never saw.
const NORM_MEAN = 0.5
const NORM_STD = 0.5

// The offscreen loader builds `new Image(224, 224)` for MobileNet, and
// fromPixels honours those attributes, so reading the image directly would
// shrink it to 224 on a canvas and then blow it back up to 384. Copy it 1:1 at
// its natural size instead, capped so a huge photo can't exhaust GPU memory.
const MAX_SOURCE_SIDE = 2048

const fullResolution = (source: HTMLImageElement | HTMLCanvasElement): HTMLCanvasElement => {
  if (source instanceof HTMLCanvasElement) return source
  const scale = Math.min(1, MAX_SOURCE_SIDE / Math.max(source.naturalWidth, source.naturalHeight, 1))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(source.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(source.naturalHeight * scale))
  canvas.getContext('2d')?.drawImage(source, 0, 0, canvas.width, canvas.height)
  return canvas
}

export class BinaryClassifier implements Classifier {
  public readonly trainedModel: TrainedModel = 'ViT_NSFW_384'

  private readonly logger: ILogger
  private model: GraphModel | null = null
  private threshold: number

  constructor (logger: ILogger, settings: ClassifierSettings) {
    this.logger = logger
    this.threshold = strictnessToThreshold(settings.filterStrictness)
  }

  public async load (requireWarm: boolean): Promise<boolean> {
    this.model = await withTimeout(loadGraphModel(MODEL_PATH), MODEL_LOAD_TIMEOUT, 'Model load')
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
  private nsfwLogOdds (source: HTMLImageElement | HTMLCanvasElement): Tensor {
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

  public async predict (image: HTMLImageElement, url: string): Promise<boolean> {
    if (this.model === null) throw new Error('Model is not loaded')

    const score = this.nsfwLogOdds(image)
    let logOdds: number
    try {
      [logOdds] = await score.data()
    } finally {
      score.dispose()
    }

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
