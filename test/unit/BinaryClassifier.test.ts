/**
 * @jest-environment jsdom
 */

import { keepCanvasesOnCpu } from '../../src/offscreen/canvas'
import { BinaryClassifier } from '../../src/offscreen/classifiers/BinaryClassifier'
import { Logger } from '../../src/utils/Logger'

const mockScore = { value: 0 }

jest.mock('@tensorflow/tfjs', () => ({
  getBackend: () => 'webgl',
  loadGraphModel: jest.fn(async () => ({ dispose: jest.fn() })),
  tidy: () => ({ data: async () => [mockScore.value], dispose: jest.fn() })
}))

const predict = async (score: number): Promise<boolean> => {
  const classifier = new BinaryClassifier(new Logger(), { filterStrictness: 55 })
  await classifier.load(true)
  mockScore.value = score
  return await classifier.predict(document.createElement('canvas'), 'test')
}

describe('offscreen => BinaryClassifier', () => {
  test('Should block above the threshold and pass below it', async () => {
    expect(await predict(5)).toBe(true)
    expect(await predict(-9)).toBe(false)
  })

  test.each([0, -0, NaN])('Should not turn a dead context\'s %p into a verdict', async score => {
    await expect(predict(score)).rejects.toThrow('No score from the model')
  })
})

describe('offscreen => canvas', () => {
  test('Should read pixels from a CPU canvas once told to', () => {
    jest.isolateModules(() => {
      const { get2dContext } = require('../../src/offscreen/canvas') as typeof import('../../src/offscreen/canvas')
      const canvas = document.createElement('canvas')
      const getContext = jest.spyOn(canvas, 'getContext').mockReturnValue(null)

      get2dContext(canvas)
      expect(getContext).toHaveBeenLastCalledWith('2d', { willReadFrequently: false })
    })

    const canvas = document.createElement('canvas')
    const getContext = jest.spyOn(canvas, 'getContext').mockReturnValue(null)
    keepCanvasesOnCpu()
    const { get2dContext } = jest.requireActual<typeof import('../../src/offscreen/canvas')>('../../src/offscreen/canvas')
    get2dContext(canvas)
    expect(getContext).toHaveBeenLastCalledWith('2d', { willReadFrequently: true })
  })
})
