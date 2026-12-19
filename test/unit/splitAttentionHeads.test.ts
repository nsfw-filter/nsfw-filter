import { readFileSync } from 'fs'
import { join } from 'path'

import { GraphModel, io, loadGraphModel, randomUniform, setBackend, Tensor, tensor4d, tidy } from '@tensorflow/tfjs'
import '@tensorflow/tfjs-backend-wasm'

import { ATTENTION_HEADS } from '../../src/offscreen/classifiers/BinaryClassifier'
import { GraphNode, GraphTopology, splitAttentionHeads } from '../../src/offscreen/classifiers/splitAttentionHeads'

const MODEL_DIR = join(__dirname, '../../dist/models/vit')

const ops = (topology: GraphTopology): string[] => topology.node.map(node => node.op)

const placeholder = (name: string): GraphNode => ({ name, op: 'Placeholder', attr: { dtype: { type: 'DT_FLOAT' } } })

// q, k and v as separate inputs, then one attention block shaped like the exported ViT's.
const attention = {
  versions: { producer: 0 },
  node: [
    placeholder('q'),
    placeholder('k'),
    placeholder('v'),
    { name: 'scores', op: 'BatchMatMulV2', input: ['q', 'k'], attr: { adj_x: { b: false }, adj_y: { b: false } } },
    { name: 'softmax', op: 'Softmax', input: ['scores'] },
    { name: 'mixed', op: 'BatchMatMulV2', input: ['softmax', 'v'], attr: { adj_x: { b: false }, adj_y: { b: false } } },
    { name: 'out', op: 'Identity', input: ['mixed'] }
  ] as GraphNode[]
}

const graphModel = async (modelTopology: GraphTopology, weights?: io.ModelArtifacts): Promise<GraphModel> =>
  await loadGraphModel(io.fromMemory({ format: 'graph-model', weightSpecs: [], weightData: new ArrayBuffer(0), ...weights, modelTopology }))

const shippedArtifacts = (): io.ModelArtifacts => {
  const json = JSON.parse(readFileSync(join(MODEL_DIR, 'model.json'), 'utf8'))
  const groups = json.weightsManifest as Array<{ paths: string[], weights: io.WeightsManifestEntry[] }>
  const data = Buffer.concat(groups.flatMap(group => group.paths.map(path => readFileSync(join(MODEL_DIR, path)))))
  return {
    format: json.format,
    modelTopology: json.modelTopology,
    signature: json.signature,
    weightSpecs: groups.flatMap(group => group.weights),
    weightData: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
  }
}

const maxAbsDifference = async (a: Tensor, b: Tensor): Promise<number> => {
  const difference = tidy(() => a.sub(b).abs().max())
  const [value] = await difference.data()
  difference.dispose()
  return value
}

describe('splitAttentionHeads', () => {
  beforeAll(async () => {
    expect(await setBackend('wasm')).toBe(true)
  })

  it('replaces each batched attention block with one MatMul -> Softmax -> MatMul per head', () => {
    const split = splitAttentionHeads(attention, 3)

    expect(ops(split)).not.toContain('BatchMatMulV2')
    expect(ops(split).filter(op => op === 'MatMul')).toHaveLength(6)
    expect(ops(split).filter(op => op === 'Softmax')).toHaveLength(3)
    // Consumers still find the block under its old name.
    expect(split.node.find(node => node.name === 'out')?.input).toEqual(['mixed'])
    expect(split.node.filter(node => node.name === 'mixed')).toHaveLength(1)
  })

  it('leaves graphs without that pattern alone', () => {
    const transposed = {
      ...attention,
      node: attention.node.map(node => node.name === 'scores' ? { ...node, attr: { adj_x: { b: false }, adj_y: { b: true } } } : node)
    }
    expect(splitAttentionHeads(transposed, 3)).toEqual(transposed)
  })

  it('computes the same attention', async () => {
    const [original, split] = await Promise.all([graphModel(attention), graphModel(splitAttentionHeads(attention, 3))])
    const inputs = {
      q: randomUniform([1, 3, 5, 4]),
      k: randomUniform([1, 3, 4, 5]),
      v: randomUniform([1, 3, 5, 4])
    }
    const expected = original.execute(inputs) as Tensor
    const actual = split.execute(inputs) as Tensor

    expect(actual.shape).toEqual([1, 3, 5, 4])
    expect(await maxAbsDifference(actual, expected)).toBeLessThan(1e-6)
  })

  // Guards ATTENTION_HEADS against the next model: a wrong head count breaks the graph here, not in a user's browser.
  it('gives the shipped model the same scores on WASM', async () => {
    const artifacts = shippedArtifacts()
    const topology = artifacts.modelTopology as GraphTopology
    const split = splitAttentionHeads(topology, ATTENTION_HEADS)
    expect(ops(topology).filter(op => op === 'BatchMatMulV2').length).toBeGreaterThan(0)
    expect(ops(split)).not.toContain('BatchMatMulV2')

    const [original, rewritten] = await Promise.all([graphModel(topology, artifacts), graphModel(split, artifacts)])
    const image = tensor4d(Float32Array.from({ length: 384 * 384 * 3 }, (_, i) => Math.sin(i) * 0.9), [1, 384, 384, 3])
    const expected = original.predict(image) as Tensor
    const actual = rewritten.predict(image) as Tensor

    expect(await maxAbsDifference(actual, expected)).toBeLessThan(1e-3)
  })
})
