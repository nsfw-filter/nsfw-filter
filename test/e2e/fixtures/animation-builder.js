// Builds animated GIF, APNG and WebP files in the browser from canvases, so the
// network suite can make animations out of remote test images at run time and the
// repo never stores NSFW media. Loaded into a test page; exposes
// window.buildAnimation(format, canvases, delayMs) -> Promise<Blob>.
(() => {
  const toBlob = (canvas, type, quality) => new Promise(resolve => canvas.toBlob(resolve, type, quality))
  const bytesOf = async blob => new Uint8Array(await blob.arrayBuffer())

  const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc32 = bytes => {
    let c = 0xffffffff
    for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const u32be = n => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
  const u16be = n => [(n >>> 8) & 255, n & 255]
  const u32le = n => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]
  const u24le = n => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255]
  const u16le = n => [n & 255, (n >>> 8) & 255]
  const ascii = s => [...s].map(c => c.charCodeAt(0))
  const concat = parts => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
    let o = 0
    for (const p of parts) { out.set(p, o); o += p.length }
    return out
  }

  // --- APNG: lossless, reuses each canvas PNG's IDAT stream ---
  const pngChunks = bytes => {
    const chunks = []
    const view = new DataView(bytes.buffer, bytes.byteOffset)
    for (let o = 8; o < bytes.length;) {
      const length = view.getUint32(o)
      chunks.push({ type: String.fromCharCode(...bytes.subarray(o + 4, o + 8)), data: bytes.subarray(o + 8, o + 8 + length) })
      o += 12 + length
    }
    return chunks
  }
  const pngChunk = (type, data) => {
    const body = concat([new Uint8Array(ascii(type)), data])
    return concat([new Uint8Array(u32be(data.length)), body, new Uint8Array(u32be(crc32(body)))])
  }
  const buildApng = async (canvases, delayMs) => {
    const pngs = await Promise.all(canvases.map(async c => pngChunks(await bytesOf(await toBlob(c, 'image/png')))))
    const { width, height } = canvases[0]
    const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])]
    parts.push(pngChunk('IHDR', pngs[0].find(c => c.type === 'IHDR').data))
    parts.push(pngChunk('acTL', new Uint8Array([...u32be(canvases.length), ...u32be(0)])))
    let sequence = 0
    pngs.forEach((chunks, index) => {
      parts.push(pngChunk('fcTL', new Uint8Array([
        ...u32be(sequence++), ...u32be(width), ...u32be(height), ...u32be(0), ...u32be(0),
        ...u16be(delayMs), ...u16be(1000), 0, 0
      ])))
      for (const { data } of chunks.filter(c => c.type === 'IDAT')) {
        parts.push(index === 0 ? pngChunk('IDAT', data) : pngChunk('fdAT', concat([new Uint8Array(u32be(sequence++)), data])))
      }
    })
    parts.push(pngChunk('IEND', new Uint8Array()))
    return new Blob([concat(parts)], { type: 'image/png' })
  }

  // --- WebP: wraps each canvas's lossy WebP bitstream in an ANMF frame ---
  const riffChunks = bytes => {
    const chunks = []
    const view = new DataView(bytes.buffer, bytes.byteOffset)
    for (let o = 12; o + 8 <= bytes.length;) {
      const length = view.getUint32(o + 4, true)
      chunks.push({ type: String.fromCharCode(...bytes.subarray(o, o + 4)), raw: bytes.subarray(o, o + 8 + length + (length & 1)) })
      o += 8 + length + (length & 1)
    }
    return chunks
  }
  const riffChunk = (type, data) => concat([new Uint8Array([...ascii(type), ...u32le(data.length)]), data, new Uint8Array(data.length & 1)])
  const buildWebp = async (canvases, delayMs) => {
    const { width, height } = canvases[0]
    const frames = await Promise.all(canvases.map(async c => {
      const chunks = riffChunks(await bytesOf(await toBlob(c, 'image/webp', 0.95)))
      return concat(chunks.filter(ch => ['ALPH', 'VP8 ', 'VP8L'].includes(ch.type)).map(ch => ch.raw))
    }))
    const body = concat([
      new Uint8Array(ascii('WEBP')),
      riffChunk('VP8X', new Uint8Array([0x02, 0, 0, 0, ...u24le(width - 1), ...u24le(height - 1)])),
      riffChunk('ANIM', new Uint8Array([0, 0, 0, 0, ...u16le(0)])),
      ...frames.map(frame => riffChunk('ANMF', concat([
        new Uint8Array([...u24le(0), ...u24le(0), ...u24le(width - 1), ...u24le(height - 1), ...u24le(delayMs), 0x02]),
        frame
      ])))
    ])
    return new Blob([concat([new Uint8Array([...ascii('RIFF'), ...u32le(body.length)]), body])], { type: 'image/webp' })
  }

  // --- GIF: median-cut palette per frame, then LZW ---
  const medianCut = (pixels, size) => {
    let boxes = [pixels]
    while (boxes.length < size) {
      let best = -1; let bestRange = 0; let bestChannel = 0
      boxes.forEach((box, i) => {
        if (box.length < 2) return
        for (let ch = 0; ch < 3; ch++) {
          let lo = 255; let hi = 0
          for (const p of box) { if (p[ch] < lo) lo = p[ch]; if (p[ch] > hi) hi = p[ch] }
          if (hi - lo > bestRange) { bestRange = hi - lo; best = i; bestChannel = ch }
        }
      })
      if (best < 0) break
      const box = boxes[best].sort((a, b) => a[bestChannel] - b[bestChannel])
      const mid = box.length >> 1
      boxes.splice(best, 1, box.slice(0, mid), box.slice(mid))
    }
    return boxes.map(box => [0, 1, 2].map(ch => Math.round(box.reduce((s, p) => s + p[ch], 0) / box.length)))
  }
  const indexFrame = canvas => {
    const { width, height } = canvas
    const data = canvas.getContext('2d').getImageData(0, 0, width, height).data
    const sample = []
    for (let i = 0; i < data.length; i += 4 * 7) sample.push([data[i], data[i + 1], data[i + 2]])
    const palette = medianCut(sample, 256)
    while (palette.length < 256) palette.push([0, 0, 0])
    const cache = new Int16Array(32768).fill(-1)
    const nearest = (r, g, b) => {
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)
      if (cache[key] < 0) {
        let best = 0; let bestDistance = Infinity
        palette.forEach(([pr, pg, pb], i) => {
          const d = (pr - r) ** 2 + (pg - g) ** 2 + (pb - b) ** 2
          if (d < bestDistance) { bestDistance = d; best = i }
        })
        cache[key] = best
      }
      return cache[key]
    }
    // Floyd-Steinberg, as ImageMagick does by default. Undithered banding is
    // enough to flip the model's verdict on skin tones.
    const work = Float32Array.from(data)
    const spread = (x, y, error, weight) => {
      if (x < 0 || x >= width || y >= height) return
      const o = (y * width + x) * 4
      for (let ch = 0; ch < 3; ch++) work[o + ch] += error[ch] * weight
    }
    const clamp = v => Math.max(0, Math.min(255, Math.round(v)))
    const indices = new Uint8Array(width * height)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = y * width + x
        const rgb = [clamp(work[p * 4]), clamp(work[p * 4 + 1]), clamp(work[p * 4 + 2])]
        const index = nearest(...rgb)
        indices[p] = index
        const error = rgb.map((v, ch) => v - palette[index][ch])
        spread(x + 1, y, error, 7 / 16)
        spread(x - 1, y + 1, error, 3 / 16)
        spread(x, y + 1, error, 5 / 16)
        spread(x + 1, y + 1, error, 1 / 16)
      }
    }
    return { palette, indices }
  }
  const lzw = (indices, minCodeSize) => {
    const clear = 1 << minCodeSize; const eoi = clear + 1
    const out = []; let cur = 0; let bits = 0
    let size = minCodeSize + 1; let next = eoi + 1
    let dict = new Map()
    const write = code => {
      cur |= code << bits; bits += size
      while (bits >= 8) { out.push(cur & 255); cur >>>= 8; bits -= 8 }
    }
    write(clear)
    let prefix = indices[0]
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i]; const key = prefix * 256 + k
      const found = dict.get(key)
      if (found !== undefined) { prefix = found; continue }
      write(prefix)
      if (next < 4096) {
        dict.set(key, next++)
        if (next > (1 << size) && size < 12) size++
      } else {
        write(clear); dict = new Map(); size = minCodeSize + 1; next = eoi + 1
      }
      prefix = k
    }
    write(prefix); write(eoi)
    if (bits > 0) out.push(cur & 255)
    const blocks = []
    for (let i = 0; i < out.length; i += 255) blocks.push(out.length - i < 255 ? out.length - i : 255, ...out.slice(i, i + 255))
    return [minCodeSize, ...blocks, 0]
  }
  const buildGif = async (canvases, delayMs) => {
    const { width, height } = canvases[0]
    const parts = [new Uint8Array([...ascii('GIF89a'), ...u16le(width), ...u16le(height), 0, 0, 0])]
    parts.push(new Uint8Array([0x21, 0xff, 0x0b, ...ascii('NETSCAPE2.0'), 3, 1, 0, 0, 0]))
    for (const canvas of canvases) {
      const { palette, indices } = indexFrame(canvas)
      parts.push(new Uint8Array([0x21, 0xf9, 4, 0x04, ...u16le(Math.round(delayMs / 10)), 0, 0]))
      parts.push(new Uint8Array([0x2c, 0, 0, 0, 0, ...u16le(width), ...u16le(height), 0x87, ...palette.flat()]))
      parts.push(new Uint8Array(lzw(indices, 8)))
    }
    parts.push(new Uint8Array([0x3b]))
    return new Blob([concat(parts)], { type: 'image/gif' })
  }

  window.buildAnimation = async (format, canvases, delayMs) => {
    if (format === 'gif') return await buildGif(canvases, delayMs)
    if (format === 'apng') return await buildApng(canvases, delayMs)
    if (format === 'webp') return await buildWebp(canvases, delayMs)
    throw new Error(`Unknown format ${format}`)
  }
})()
