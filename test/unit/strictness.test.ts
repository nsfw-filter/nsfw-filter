import { strictnessToThreshold } from '../../src/offscreen/classifiers/strictness'

describe('strictnessToThreshold', () => {
  it('hits the calibrated anchors', () => {
    expect(strictnessToThreshold(1)).toBeCloseTo(4)
    expect(strictnessToThreshold(55)).toBeCloseTo(-3.70498)
    expect(strictnessToThreshold(100)).toBeCloseTo(-8)
  })

  it('gets stricter as the slider rises', () => {
    for (let v = 2; v <= 100; v++) {
      expect(strictnessToThreshold(v)).toBeLessThan(strictnessToThreshold(v - 1))
    }
  })

  it('clamps values outside the slider range', () => {
    expect(strictnessToThreshold(0)).toBe(strictnessToThreshold(1))
    expect(strictnessToThreshold(250)).toBe(strictnessToThreshold(100))
  })
})
