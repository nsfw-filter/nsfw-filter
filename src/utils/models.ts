// The classifiers the user can pick between in the popup. The id is what gets
// persisted in settings and sent to the offscreen document, so it must stay
// stable; renaming one silently resets that user's choice to the default.
//
// `ViT_NSFW_384` is our binary (NSFW vs SFW) ViT and the default; the id
// predates the current weights and stays so saved choices survive upgrades.
// `MobileNet_v1.2` is the original nsfwjs/gantman graph model (5-class, the
// slider tunes per-class thresholds), kept for users who prefer it. See
// src/offscreen for how each id maps to a Classifier.
//
// Users never see the ids: they pick by the label and description below.

export const TRAINED_MODELS = ['ViT_NSFW_384', 'MobileNet_v1.2'] as const

export type TrainedModel = typeof TRAINED_MODELS[number]

export const DEFAULT_TRAINED_MODEL: TrainedModel = 'ViT_NSFW_384'

export const TRAINED_MODEL_LABELS: Record<TrainedModel, string> = {
  ViT_NSFW_384: 'Standard (recommended)',
  'MobileNet_v1.2': 'Classic'
}

export const TRAINED_MODEL_DESCRIPTIONS: Record<TrainedModel, string> = {
  ViT_NSFW_384: 'Our own model. Catches explicit photos and drawings, and blocks far less everyday anime and art by mistake.',
  'MobileNet_v1.2': 'The original NSFW Filter model, for people who prefer how it behaves.'
}

export const isTrainedModel = (value: unknown): value is TrainedModel =>
  typeof value === 'string' && (TRAINED_MODELS as readonly string[]).includes(value)
