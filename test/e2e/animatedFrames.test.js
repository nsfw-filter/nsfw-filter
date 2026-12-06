// An <img> only ever gives a canvas frame 0, so a GIF that turns explicit later
// slipped through. The fixture is solid red -> green -> blue, so "which frame did
// we see" is one pixel read and the repo needs no NSFW imagery.

const FRAME_COLOURS = [[255, 0, 0], [0, 255, 0], [0, 0, 255]]

describe('Animated media frames', () => {
  let page

  beforeAll(async () => {
    page = await global.__BROWSER__.newPage()
    await page.goto(global.__BASE_URL__, { waitUntil: 'domcontentloaded' })
  })

  afterAll(async () => {
    await page.close()
  })

  test('an <img> only ever exposes the first frame of an animation', async () => {
    const samples = await page.evaluate(async (base) => {
      const read = async (settleMs) => {
        const img = new Image()
        img.crossOrigin = 'anonymous'
        await new Promise((resolve, reject) => {
          img.onload = resolve
          img.onerror = reject
          img.src = `${base}animated.gif?cachebust=${settleMs}`
        })
        // Long enough for the 0.5s-per-frame animation to have advanced twice.
        await new Promise(resolve => setTimeout(resolve, settleMs))
        const canvas = document.createElement('canvas')
        canvas.width = img.naturalWidth
        canvas.height = img.naturalHeight
        const context = canvas.getContext('2d')
        context.drawImage(img, 0, 0)
        return [...context.getImageData(48, 48, 1, 1).data].slice(0, 3)
      }
      return { immediate: await read(0), settled: await read(1200) }
    }, global.__BASE_URL__)

    // Both reads are frame 0 (red), including the one taken well after the
    // animation should have moved on. This is the gap frames.ts exists to close.
    expect(samples.immediate).toEqual(FRAME_COLOURS[0])
    expect(samples.settled).toEqual(FRAME_COLOURS[0])
  })

  test('ImageDecoder yields every frame, composited and in order', async () => {
    const decoded = await page.evaluate(async (base) => {
      const response = await fetch(`${base}animated.gif`)
      const decoder = new ImageDecoder({ data: await response.arrayBuffer(), type: 'image/gif' })
      await decoder.tracks.ready
      await decoder.completed

      const track = decoder.tracks.selectedTrack
      const frames = []
      for (let index = 0; index < track.frameCount; index++) {
        const { image } = await decoder.decode({ frameIndex: index })
        const canvas = document.createElement('canvas')
        canvas.width = image.displayWidth
        canvas.height = image.displayHeight
        const context = canvas.getContext('2d')
        context.drawImage(image, 0, 0)
        frames.push([...context.getImageData(48, 48, 1, 1).data].slice(0, 3))
        image.close()
      }
      decoder.close()
      return { animated: track.animated, frameCount: track.frameCount, frames }
    }, global.__BASE_URL__)

    expect(decoded.animated).toBe(true)
    expect(decoded.frameCount).toBe(FRAME_COLOURS.length)
    expect(decoded.frames).toEqual(FRAME_COLOURS)
  })

  test('the extension classifies the animated fixture and settles it', async () => {
    // The verdict is sfw either way; this pins that the decoder path doesn't leave
    // the image stuck hidden in `processing`.
    await global.getDocumentImageAttributes(page)
    const animated = await page.evaluate(() => {
      const img = document.getElementById('animated')
      return {
        status: img.getAttribute('data-nsfw-filter-status'),
        visibility: getComputedStyle(img).visibility
      }
    })

    expect(animated.status).toBe('sfw')
    expect(animated.visibility).toBe('visible')
  })
})
