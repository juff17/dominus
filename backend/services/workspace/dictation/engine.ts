import { createRequire } from 'node:module'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { errorMessage } from '../../../core/log.ts'
import { SAMPLE_RATE, samplesOf } from './audio.ts'
import { type Word, wordsOf } from './timed.ts'

type Stream = { acceptWaveform: (wave: { sampleRate: number; samples: Float32Array }) => void }
type Recognizer = { createStream: () => Stream; decode: (s: Stream) => void; getResult: (s: Stream) => { tokens: string[]; timestamps: number[]; durations: number[] } }
type Sherpa = { OfflineRecognizer: new (config: unknown) => Recognizer }

export type ToEngine = { id: number; pcm: Uint8Array }
export type FromEngine = { isReady: true; ms: number } | { id: number; words: Word[] } | { id: number | null; err: string }

const LEAD_IN = SAMPLE_RATE / 2
const MOST_THREADS = 4

const reply = (m: FromEngine): void => void process.send?.(m)

function open(dir: string): Recognizer {
  const sherpa = createRequire(import.meta.url)('sherpa-onnx-node') as Sherpa
  return new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      transducer: { encoder: join(dir, 'encoder.int8.onnx'), decoder: join(dir, 'decoder.int8.onnx'), joiner: join(dir, 'joiner.int8.onnx') },
      tokens: join(dir, 'tokens.txt'),
      numThreads: Math.min(MOST_THREADS, availableParallelism()),
      provider: 'cpu',
      modelType: 'nemo_transducer',
      debug: 0,
    },
  })
}

function main(): void {
  process.on('disconnect', () => process.exit(0))
  const started = performance.now()
  let recognizer: Recognizer
  try {
    recognizer = open(process.argv[2] ?? '')
  } catch (err) {
    process.send?.({ id: null, err: errorMessage(err) } satisfies FromEngine, () => process.exit(1))
    return
  }
  process.on('message', (m: ToEngine) => {
    try {
      const stream = recognizer.createStream()
      stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: samplesOf(m.pcm, LEAD_IN) })
      recognizer.decode(stream)
      reply({ id: m.id, words: wordsOf(recognizer.getResult(stream), LEAD_IN / SAMPLE_RATE) })
    } catch (err) {
      reply({ id: m.id, err: errorMessage(err) })
    }
  })
  reply({ isReady: true, ms: Math.round(performance.now() - started) })
}

if (import.meta.main) main()
