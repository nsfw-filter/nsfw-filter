// The 1..100 strictness slider maps to a threshold on the NSFW log-odds,
// piecewise linear between anchors measured on held-out images (bench:
// calibrate.py). Log-odds, not probability: the useful range is p 0.0003..0.98,
// and a linear probability scale would spend almost the whole slider above 0.5.
// [slider, log-odds threshold]; higher slider = lower threshold = stricter.
const STRICTNESS_ANCHORS: ReadonlyArray<readonly [number, number]> = [
  [1, 4],
  [55, -3.704980492591858], // v6's default threshold, about 0.6% of safe web photos blocked on dev
  [100, -8]
]

export const strictnessToThreshold = (value: number): number => {
  const v = Math.min(100, Math.max(1, value))
  for (let i = 1; i < STRICTNESS_ANCHORS.length; i++) {
    const [x0, y0] = STRICTNESS_ANCHORS[i - 1]
    const [x1, y1] = STRICTNESS_ANCHORS[i]
    if (v <= x1) return y0 + ((v - x0) / (x1 - x0)) * (y1 - y0)
  }
  return STRICTNESS_ANCHORS[STRICTNESS_ANCHORS.length - 1][1]
}
