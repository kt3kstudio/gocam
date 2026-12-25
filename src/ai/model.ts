// Reads KataGo networks in their ".bin" format: whitespace separated text with
// "@BIN@" before each block of little-endian floats. Only what convolutional
// networks of model version 8 to 10 use is supported.
// Format: https://github.com/lightvector/KataGo/blob/master/cpp/neuralnet/desc.cpp

export interface Conv {
  size: number
  inputs: number
  outputs: number
  /** In the order y, x, input, output */
  weights: Float32Array
}
export interface Dense {
  inputs: number
  outputs: number
  /** In the order input, output */
  weights: Float32Array
}
/** Batch normalization, reduced to a scale and a bias per channel */
export interface Norm {
  scale: Float32Array
  bias: Float32Array
}
export interface Block {
  norm1: Norm
  conv1: Conv
  pool?: { conv: Conv; norm: Norm; dense: Dense }
  norm2: Norm
  conv2: Conv
}
export interface Model {
  name: string
  conv: Conv
  dense: Dense
  blocks: Block[]
  norm: Norm
  policy: {
    conv1: Conv
    poolConv: Conv
    poolNorm: Norm
    poolDense: Dense
    norm: Norm
    conv2: Conv
  }
  value: {
    conv: Conv
    norm: Norm
    dense: Dense
    bias: Float32Array
    result: Dense
    resultBias: Float32Array
    score: Dense
    scoreBias: Float32Array
    ownership: Conv
  }
}

export function parseModel(data: Uint8Array<ArrayBuffer>): Model {
  let at = 0
  const word = () => {
    while (data[at] <= 32) at++
    const start = at
    while (data[at] > 32) at++
    if (start === at) throw new Error("Unexpected end of the model")
    return String.fromCharCode(...data.subarray(start, at))
  }
  const int = () => {
    const n = Number(word())
    if (!Number.isInteger(n)) throw new Error("Broken model")
    return n
  }
  const floats = (n: number) => {
    while (data[at] <= 32) at++
    if (String.fromCharCode(...data.subarray(at, at + 5)) !== "@BIN@") {
      throw new Error("Broken model")
    }
    at += 5
    const end = at + n * 4
    if (end > data.length) throw new Error("Unexpected end of the model")
    const values = new Float32Array(data.slice(at, end).buffer)
    at = end
    return values
  }
  const conv = (): Conv => {
    word()
    const size = int()
    if (int() !== size) throw new Error("Unsupported convolution")
    const inputs = int(), outputs = int()
    if (int() !== 1 || int() !== 1) throw new Error("Unsupported convolution")
    const weights = floats(size * size * inputs * outputs)
    return { size, inputs, outputs, weights }
  }
  const dense = (): Dense => {
    word()
    const inputs = int(), outputs = int()
    return { inputs, outputs, weights: floats(inputs * outputs) }
  }
  const vector = () => {
    word()
    return floats(int())
  }
  /** A normalization and the ReLU after it, which has only a name */
  const norm = (): Norm => {
    word()
    const n = int()
    const epsilon = Number(word())
    const hasScale = int(), hasBias = int()
    const mean = floats(n), variance = floats(n)
    const scale = hasScale ? floats(n) : new Float32Array(n).fill(1)
    const bias = hasBias ? floats(n) : new Float32Array(n)
    for (let i = 0; i < n; i++) {
      scale[i] /= Math.sqrt(variance[i] + epsilon)
      bias[i] -= scale[i] * mean[i]
    }
    word()
    return { scale, bias }
  }

  const name = word()
  const version = int()
  if (version < 8 || version > 10) {
    throw new Error(`Unsupported model version: ${version}`)
  }
  int() // Input channels
  int() // Global input channels
  word() // The name of the trunk
  const blockCount = int()
  for (let i = 0; i < 5; i++) int() // Channel counts
  const trunkConv = conv()
  const trunkDense = dense()
  const blocks: Block[] = []
  for (let i = 0; i < blockCount; i++) {
    const kind = word()
    if (kind !== "ordinary_block" && kind !== "gpool_block") {
      throw new Error(`Unsupported block: ${kind}`)
    }
    word()
    const norm1 = norm(), conv1 = conv()
    const pool = kind === "gpool_block"
      ? { conv: conv(), norm: norm(), dense: dense() }
      : undefined
    blocks.push({ norm1, conv1, pool, norm2: norm(), conv2: conv() })
  }
  const trunkNorm = norm()

  word()
  const policy = {
    conv1: conv(),
    poolConv: conv(),
    poolNorm: norm(),
    poolDense: dense(),
    norm: norm(),
    conv2: conv(),
  }
  dense() // The logit of a pass

  word()
  const valueConv = conv(), valueNorm = norm()
  const valueDense = dense(), bias = vector()
  word() // ReLU
  const value = {
    conv: valueConv,
    norm: valueNorm,
    dense: valueDense,
    bias,
    result: dense(),
    resultBias: vector(),
    score: dense(),
    scoreBias: vector(),
    ownership: conv(),
  }
  return {
    name,
    conv: trunkConv,
    dense: trunkDense,
    blocks,
    norm: trunkNorm,
    policy,
    value,
  }
}
