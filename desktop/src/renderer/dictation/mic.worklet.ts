declare const registerProcessor: (name: string, processor: unknown) => void
declare class AudioWorkletProcessor {
  readonly port: MessagePort
}

const BATCH = 1600

class Mic extends AudioWorkletProcessor {
  batch = new Int16Array(BATCH)
  size = 0
  isDone = false

  constructor() {
    super()
    this.port.onmessage = () => {
      this.isDone = true
      this.flush()
      this.port.postMessage(null)
    }
  }

  flush() {
    if (this.size) this.port.postMessage(this.batch.slice(0, this.size))
    this.size = 0
  }

  process(inputs: Float32Array[][]): boolean {
    if (this.isDone) return false
    for (const x of inputs[0]?.[0] ?? []) {
      this.batch[this.size++] = Math.max(-32_768, Math.min(32_767, Math.round(x * 32_768)))
      if (this.size === BATCH) this.flush()
    }
    return true
  }
}

registerProcessor('mic', Mic)
