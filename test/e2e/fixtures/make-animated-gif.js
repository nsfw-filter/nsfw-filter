// Regenerates test/e2e/fixtures/animated.gif:
//   node test/e2e/fixtures/make-animated-gif.js test/e2e/fixtures/animated.gif
// Hand-written so the repo doesn't take a GIF encoder dependency for one fixture.
// The LZW is literal-only (one code per pixel): valid, not compact, and it tracks
// the decoder's code-size growth, which is all a fixture this small needs.

const fs = require('fs')

const PALETTE = [[255,0,0],[0,255,0],[0,0,255],[255,255,255]]
const MIN_CODE_SIZE = 2
const CLEAR = 1 << MIN_CODE_SIZE      // 4
const EOI = CLEAR + 1                 // 5

class BitWriter {
  constructor () { this.bytes = []; this.cur = 0; this.n = 0 }
  write (code, size) {
    for (let i = 0; i < size; i++) {
      this.cur |= ((code >> i) & 1) << this.n
      if (++this.n === 8) { this.bytes.push(this.cur); this.cur = 0; this.n = 0 }
    }
  }
  flush () { if (this.n > 0) { this.bytes.push(this.cur); this.cur = 0; this.n = 0 } }
}

const lzwLiteral = (indices) => {
  const w = new BitWriter()
  let next, size, prev
  const reset = () => { next = CLEAR + 2; size = MIN_CODE_SIZE + 1; prev = false }
  reset()
  w.write(CLEAR, size)
  for (const px of indices) {
    if (next >= 4094) { w.write(CLEAR, size); reset() }
    w.write(px, size)
    if (prev) { next++; if (next === (1 << size) && size < 12) size++ }
    prev = true
  }
  w.write(EOI, size)
  w.flush()
  return w.bytes
}

const subBlocks = (bytes) => {
  const out = []
  for (let i = 0; i < bytes.length; i += 255) {
    const chunk = bytes.slice(i, i + 255)
    out.push(chunk.length, ...chunk)
  }
  out.push(0)
  return out
}

const makeGif = (w, h, frameColourIndices, delayCs) => {
  const b = []
  const u16 = v => b.push(v & 0xff, (v >> 8) & 0xff)
  b.push(...Buffer.from('GIF89a'))
  u16(w); u16(h)
  b.push(0xf1, 0, 0)                       // GCT flag, 4-colour table, depth
  for (const [r, g, bl] of PALETTE) b.push(r, g, bl)
  b.push(0x21, 0xff, 11, ...Buffer.from('NETSCAPE2.0'), 3, 1, 0, 0, 0) // loop forever

  for (const ci of frameColourIndices) {
    b.push(0x21, 0xf9, 4, 0x04); u16(delayCs); b.push(0, 0)  // GCE, dispose=1
    b.push(0x2c); u16(0); u16(0); u16(w); u16(h); b.push(0)  // image descriptor
    b.push(MIN_CODE_SIZE, ...subBlocks(lzwLiteral(new Array(w * h).fill(ci))))
  }
  b.push(0x3b)
  return Buffer.from(b)
}

const [, , outPath] = process.argv
fs.writeFileSync(outPath, makeGif(96, 96, [0, 1, 2], 50))
console.log('wrote', outPath, fs.statSync(outPath).size, 'bytes')
