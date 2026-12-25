import type { Conv, Dense, Model, Norm } from "./model.ts"

// Images are Float32Arrays in the order y, x, channel.

/** Winograd's F(4x4, 3x3): the transforms of input, weights and output */
const B = [
  [4, 0, -5, 0, 1, 0],
  [0, -4, -4, 1, 1, 0],
  [0, 4, -4, -1, 1, 0],
  [0, -2, -1, 2, 1, 0],
  [0, 2, -1, -2, 1, 0],
  [0, 4, 0, -5, 0, 1],
]
const G = [
  [1 / 4, 0, 0],
  [-1 / 6, -1 / 6, -1 / 6],
  [-1 / 6, 1 / 6, -1 / 6],
  [1 / 24, 1 / 12, 1 / 6],
  [1 / 24, -1 / 12, 1 / 6],
  [0, 0, 1],
]
const A = [
  [1, 1, 1, 1, 1, 0],
  [0, 1, -1, 2, -2, 0],
  [0, 1, 1, 4, 4, 0],
  [0, 1, -1, 8, -8, 1],
]

/** out[o..] += a * in[i..] for n channels */
function axpy(
  out: Float32Array,
  o: number,
  a: number,
  input: Float32Array,
  i: number,
  n: number,
) {
  for (let c = 0; c < n; c++) out[o + c] += a * input[i + c]
}

/**
 * out = input * weights, for `rows` rows. This is where the time is spent, so
 * four inputs are handled per pass over the outputs.
 */
function multiply(
  out: Float32Array,
  o: number,
  input: Float32Array,
  i: number,
  weights: Float32Array,
  w: number,
  rows: number,
  inputs: number,
  outputs: number,
) {
  for (let r = 0; r < rows; r++, o += outputs, i += inputs) {
    let k = 0
    for (; k + 3 < inputs; k += 4) {
      const a = input[i + k],
        b = input[i + k + 1],
        c = input[i + k + 2],
        d = input[i + k + 3]
      if (a === 0 && b === 0 && c === 0 && d === 0) continue
      const wa = w + k * outputs, wb = wa + outputs
      const wc = wb + outputs, wd = wc + outputs
      for (let j = 0; j < outputs; j++) {
        out[o + j] += a * weights[wa + j] + b * weights[wb + j] +
          c * weights[wc + j] + d * weights[wd + j]
      }
    }
    for (; k < inputs; k++) {
      axpy(out, o, input[i + k], weights, w + k * outputs, outputs)
    }
  }
}

const transformed = new WeakMap<Conv, Float32Array>()

function transformWeights(conv: Conv): Float32Array {
  let res = transformed.get(conv)
  if (res) return res
  const n = conv.inputs * conv.outputs
  res = new Float32Array(36 * n)
  for (let u = 0; u < 6; u++) {
    for (let v = 0; v < 6; v++) {
      for (let y = 0; y < 3; y++) {
        for (let x = 0; x < 3; x++) {
          const g = G[u][y] * G[v][x]
          if (g) axpy(res, (u * 6 + v) * n, g, conv.weights, (y * 3 + x) * n, n)
        }
      }
    }
  }
  transformed.set(conv, res)
  return res
}

function convolve3(input: Float32Array, size: number, conv: Conv) {
  const { inputs, outputs } = conv
  const weights = transformWeights(conv)
  const side = Math.ceil(size / 4), tiles = side * side
  const from = new Float32Array(36 * tiles * inputs)
  const to = new Float32Array(36 * tiles * outputs)
  const out = new Float32Array(size * size * outputs)
  const tmp = new Float32Array(36 * Math.max(inputs, outputs))
  for (let t = 0; t < tiles; t++) {
    const top = Math.floor(t / side) * 4 - 1, left = t % side * 4 - 1
    tmp.fill(0)
    for (let y = 0; y < 6; y++) {
      if (top + y < 0 || top + y >= size) continue
      for (let x = 0; x < 6; x++) {
        if (left + x < 0 || left + x >= size) continue
        const p = ((top + y) * size + left + x) * inputs
        for (let v = 0; v < 6; v++) {
          const b = B[v][x]
          if (b) axpy(tmp, (y * 6 + v) * inputs, b, input, p, inputs)
        }
      }
    }
    for (let u = 0; u < 6; u++) {
      for (let y = 0; y < 6; y++) {
        const b = B[u][y]
        if (!b) continue
        for (let v = 0; v < 6; v++) {
          const o = ((u * 6 + v) * tiles + t) * inputs
          axpy(from, o, b, tmp, (y * 6 + v) * inputs, inputs)
        }
      }
    }
  }
  for (let f = 0; f < 36; f++) {
    multiply(
      to,
      f * tiles * outputs,
      from,
      f * tiles * inputs,
      weights,
      f * inputs * outputs,
      tiles,
      inputs,
      outputs,
    )
  }
  for (let t = 0; t < tiles; t++) {
    const top = Math.floor(t / side) * 4, left = t % side * 4
    tmp.fill(0)
    for (let y = 0; y < 4; y++) {
      for (let u = 0; u < 6; u++) {
        const a = A[y][u]
        if (!a) continue
        for (let v = 0; v < 6; v++) {
          const i = ((u * 6 + v) * tiles + t) * outputs
          axpy(tmp, (y * 6 + v) * outputs, a, to, i, outputs)
        }
      }
    }
    for (let y = 0; y < 4 && top + y < size; y++) {
      for (let x = 0; x < 4 && left + x < size; x++) {
        const o = ((top + y) * size + left + x) * outputs
        for (let v = 0; v < 6; v++) {
          const a = A[x][v]
          if (a) axpy(out, o, a, tmp, (y * 6 + v) * outputs, outputs)
        }
      }
    }
  }
  return out
}

/** A convolution which pads the image with zeros */
export function convolve(
  input: Float32Array,
  size: number,
  conv: Conv,
): Float32Array {
  if (conv.size === 3) return convolve3(input, size, conv)
  const { inputs, outputs, weights } = conv
  const out = new Float32Array(size * size * outputs)
  const r = conv.size >> 1
  for (let y = 0; y < size; y++) {
    for (let ky = 0; ky < conv.size; ky++) {
      const iy = y + ky - r
      if (iy < 0 || iy >= size) continue
      for (let kx = 0; kx < conv.size; kx++) {
        const from = Math.max(0, r - kx), to = Math.min(size, size + r - kx)
        multiply(
          out,
          (y * size + from) * outputs,
          input,
          (iy * size + from + kx - r) * inputs,
          weights,
          (ky * conv.size + kx) * inputs * outputs,
          to - from,
          inputs,
          outputs,
        )
      }
    }
  }
  return out
}

function apply(input: Float32Array, { inputs, outputs, weights }: Dense) {
  const out = new Float32Array(outputs)
  multiply(out, 0, input, 0, weights, 0, 1, inputs, outputs)
  return out
}

function normRelu(input: Float32Array, { scale, bias }: Norm) {
  const n = scale.length
  const out = new Float32Array(input.length)
  for (let i = 0; i < input.length; i += n) {
    for (let c = 0; c < n; c++) {
      const v = input[i + c] * scale[c] + bias[c]
      out[i + c] = v > 0 ? v : 0
    }
  }
  return out
}

/** Adds `values` to every point, or to the point itself for a whole image. */
function add(image: Float32Array, values: Float32Array) {
  const n = values.length
  for (let i = 0; i < image.length; i += n) axpy(image, i, 1, values, 0, n)
}

/** The mean, the mean scaled by the board size, and the maximum or a square */
function pool(image: Float32Array, size: number, forValue = false) {
  const area = size * size
  const n = image.length / area
  const out = new Float32Array(n * 3)
  for (let i = 0; i < image.length; i += n) {
    for (let c = 0; c < n; c++) {
      const v = image[i + c]
      out[c] += v / area
      if (!forValue && v > out[2 * n + c]) out[2 * n + c] = v
    }
  }
  const s = (size - 14) * .1
  for (let c = 0; c < n; c++) {
    out[n + c] = out[c] * s
    if (forValue) out[2 * n + c] = out[c] * (s * s - .1)
  }
  return out
}

export interface Output {
  /** Win, loss and no result as logits, seen by the player to move */
  result: Float32Array
  /** Unscaled mean, deviation and lead of the score, seen by the same player */
  score: Float32Array
  /** One logit per point */
  policy: Float32Array
  /** Before tanh, positive for the player to move */
  ownership: Float32Array
}

export function evaluate(
  model: Model,
  size: number,
  spatial: Float32Array,
  global: Float32Array,
): Output {
  const x = convolve(spatial, size, model.conv)
  add(x, apply(global, model.dense))
  for (const b of model.blocks) {
    const a = normRelu(x, b.norm1)
    const mid = convolve(a, size, b.conv1)
    if (b.pool) {
      const p = normRelu(convolve(a, size, b.pool.conv), b.pool.norm)
      add(mid, apply(pool(p, size), b.pool.dense))
    }
    add(x, convolve(normRelu(mid, b.norm2), size, b.conv2))
  }
  const trunk = normRelu(x, model.norm)

  const p = model.policy
  const pooled = normRelu(convolve(trunk, size, p.poolConv), p.poolNorm)
  const p1 = convolve(trunk, size, p.conv1)
  add(p1, apply(pool(pooled, size), p.poolDense))
  const policy = convolve(normRelu(p1, p.norm), size, p.conv2)

  const v = model.value
  const v1 = normRelu(convolve(trunk, size, v.conv), v.norm)
  const v2 = apply(pool(v1, size, true), v.dense)
  add(v2, v.bias)
  v2.forEach((n, i) => v2[i] = Math.max(0, n))
  const result = apply(v2, v.result)
  add(result, v.resultBias)
  const score = apply(v2, v.score)
  add(score, v.scoreBias)
  return { result, score, policy, ownership: convolve(v1, size, v.ownership) }
}
