// The TF.js WASM backend runs a MatMul through XNNPACK only when it is not
// batched. ViT attention multiplies all heads at once, a batched MatMul, which
// falls to a scalar loop: on v6 that was 866 of ~1100 ms per image on one thread.
// Rewriting every attention block as MatMul -> Softmax -> MatMul per head does
// the same arithmetic through XNNPACK, about 3x faster end to end. Only the graph
// changes; the weights are the same tensors.

export type GraphNode = {
  name: string
  op: string
  input?: string[]
  attr?: Record<string, unknown>
}

export type GraphTopology = { node: GraphNode[] }

const FLOAT = { T: { type: 'DT_FLOAT' } }
const NO_TRANSPOSE = { transpose_a: { b: false }, transpose_b: { b: false }, ...FLOAT }

const isPlainBatchMatMul = (node: GraphNode | undefined): node is GraphNode =>
  node?.op === 'BatchMatMulV2' &&
  !['adj_x', 'adj_y'].some(flag => (node.attr?.[flag] as { b?: boolean } | undefined)?.b === true)

// `heads` comes from the model, not the graph: the topology carries no shapes. A
// wrong count can't quietly drop a head, because the Pack of the wrong number no
// longer fits the Reshape after it, so the warm-up fails.
export const splitAttentionHeads = (topology: GraphTopology, heads: number): GraphTopology => {
  const byName = new Map(topology.node.map(node => [node.name, node]))
  const consumers = new Map<string, string[]>()
  for (const node of topology.node) {
    for (const input of node.input ?? []) {
      const source = input.replace(/^\^/, '').split(':')[0]
      consumers.set(source, [...(consumers.get(source) ?? []), node.name])
    }
  }
  const only = (name: string): string | undefined => {
    const users = consumers.get(name) ?? []
    return users.length === 1 ? users[0] : undefined
  }

  const dropped = new Set<string>()
  const replacements = new Map<string, GraphNode[]>()

  for (const softmax of topology.node) {
    if (softmax.op !== 'Softmax') continue
    const scores = byName.get(softmax.input?.[0] ?? '')
    const mixed = byName.get(only(softmax.name) ?? '')
    if (!isPlainBatchMatMul(scores) || !isPlainBatchMatMul(mixed)) continue
    if (only(scores.name) !== softmax.name || mixed.input?.[0] !== softmax.name) continue

    const [q, k] = scores.input ?? []
    const v = mixed.input?.[1]
    if (q === undefined || k === undefined || v === undefined) continue

    // The rewritten block keeps the second MatMul's name, so its consumers need no rewiring.
    const name = mixed.name
    const nodes: GraphNode[] = []
    for (const [tag, source] of [['q', q], ['k', k], ['v', v]]) {
      nodes.push(
        { name: `${name}/${tag}/sq`, op: 'Squeeze', input: [source], attr: { squeeze_dims: { list: { i: ['0'] } }, ...FLOAT } },
        { name: `${name}/${tag}/un`, op: 'Unpack', input: [`${name}/${tag}/sq`], attr: { num: { i: String(heads) }, axis: { i: '0' }, ...FLOAT } }
      )
    }
    for (let h = 0; h < heads; h++) {
      const part = h === 0 ? '' : `:${h}`
      nodes.push(
        { name: `${name}/h${h}/scores`, op: 'MatMul', input: [`${name}/q/un${part}`, `${name}/k/un${part}`], attr: NO_TRANSPOSE },
        { name: `${name}/h${h}/softmax`, op: 'Softmax', input: [`${name}/h${h}/scores`], attr: FLOAT },
        { name: `${name}/h${h}/out`, op: 'MatMul', input: [`${name}/h${h}/softmax`, `${name}/v/un${part}`], attr: NO_TRANSPOSE }
      )
    }
    nodes.push(
      { name: `${name}/pack`, op: 'Pack', input: Array.from({ length: heads }, (_, h) => `${name}/h${h}/out`), attr: { N: { i: String(heads) }, axis: { i: '0' }, ...FLOAT } },
      { name, op: 'Pack', input: [`${name}/pack`], attr: { N: { i: '1' }, axis: { i: '0' }, ...FLOAT } }
    )

    dropped.add(scores.name)
    dropped.add(softmax.name)
    replacements.set(name, nodes)
  }

  const node = topology.node.flatMap(n => dropped.has(n.name) ? [] : replacements.get(n.name) ?? [n])
  return { ...topology, node }
}
