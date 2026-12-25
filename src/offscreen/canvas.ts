let onCpu = false

// Canvases usually live in the GPU process, and go blank without an error when it
// dies. On WebGL the lost context gives that away and the document reloads. On WASM
// nothing would, and a blank picture scores as safe.
export const keepCanvasesOnCpu = (): void => { onCpu = true }

export const get2dContext = (canvas: HTMLCanvasElement): CanvasRenderingContext2D | null =>
  canvas.getContext('2d', { willReadFrequently: onCpu })
