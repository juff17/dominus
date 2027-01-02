import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { type Logger, errorMessage } from '../../../core/log.ts'
import { installRoot } from '../../../core/paths.ts'
import { t } from '../../../core/text.ts'

type Archive = { name: string; url: string; sha256: string; bytes: number }
const PARAKEET: Archive = {
  name: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2',
  sha256: 'a2bc508667e1016024d4a335627c1f3d866a0b9e70a2279fed299b18e756e3d1',
  bytes: 488_251_891,
}

export const ModelState = { Missing: 'missing', Downloading: 'downloading', Unpacking: 'unpacking', Ready: 'ready', Failed: 'failed' } as const
export type ModelState = (typeof ModelState)[keyof typeof ModelState]
type ModelView = { state: ModelState; percent: number; err: string }
type Model = { dir: () => string; view: () => ModelView; isReady: () => boolean; isInstalling: () => boolean; install: () => Promise<void> }

const FILES = ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt']
const DOWNLOAD_MS = 60 * 60_000

function unpack(file: string, into: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const tar = spawn('tar', ['--no-same-owner', '-xjf', file, '-C', into], { stdio: ['ignore', 'ignore', 'pipe'] })
    let said = ''
    tar.stderr.on('data', (b: Buffer) => {
      said = (said + b.toString('utf8')).slice(-500)
    })
    tar.on('error', reject)
    tar.on('close', code => (code === 0 ? resolve() : reject(new Error(`tar exited with ${code}: ${said.trim()}`))))
  })
}

type Options = { log: Logger; archive?: Archive; root?: string; onChange?: () => void }

export function speechModel({ log, archive = PARAKEET, root = join(installRoot(), 'speech'), onChange = () => {} }: Options): Model {
  const dir = join(root, archive.name)
  const tmp = join(root, '.download')
  let running: Promise<void> | null = null
  let phase: ModelState = ModelState.Missing
  let percent = 0
  let err = ''

  const isReady = () => FILES.every(f => existsSync(join(dir, f)))
  const show = (next: ModelState, done = 0) => {
    const whole = Math.min(100, Math.floor((100 * done) / archive.bytes))
    if (next === phase && whole === percent) return
    phase = next
    percent = whole
    onChange()
  }

  const fetchTo = async (file: string) => {
    const res = await fetch(archive.url, { signal: AbortSignal.timeout(DOWNLOAD_MS) })
    if (!res.ok || !res.body) throw new Error(`the download answered ${res.status}`)
    const hash = createHash('sha256')
    let done = 0
    const count = new Transform({
      transform(chunk: Buffer, _enc, next) {
        hash.update(chunk)
        done += chunk.length
        show(ModelState.Downloading, done)
        next(null, chunk)
      },
    })
    await pipeline(Readable.fromWeb(res.body as never), count, createWriteStream(file, { mode: 0o600 }))
    const sum = hash.digest('hex')
    if (sum !== archive.sha256) throw new Error(`the download’s sha256 is ${sum}, not ${archive.sha256}`)
  }

  const run = async () => {
    const started = performance.now()
    err = ''
    show(ModelState.Downloading)
    log.info('speech model download started', { id: archive.name, bytes: archive.bytes })
    try {
      rmSync(tmp, { recursive: true, force: true })
      mkdirSync(tmp, { recursive: true, mode: 0o700 })
      const file = join(tmp, 'model.tar.bz2')
      await fetchTo(file)
      show(ModelState.Unpacking, archive.bytes)
      await unpack(file, tmp)
      rmSync(dir, { recursive: true, force: true })
      renameSync(join(tmp, archive.name), dir)
      if (!isReady()) throw new Error('the download lacks a model file')
      show(ModelState.Ready, archive.bytes)
      log.info('speech model installed', { id: archive.name, path: dir, ms: Math.round(performance.now() - started) })
    } catch (e) {
      err = errorMessage(e)
      show(ModelState.Failed)
      log.error('speech model not installed', { id: archive.name, err: e, ms: Math.round(performance.now() - started) })
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  }

  const settleCutOff = () => {
    if (!existsSync(tmp)) return
    try {
      if (isReady()) return rmSync(tmp, { recursive: true, force: true })
      phase = ModelState.Failed
      err = t('desktop.api.dictationCutOff')
      const left = readdirSync(tmp)
      for (const f of left) rmSync(join(tmp, f), { recursive: true, force: true })
      if (left.length) log.warn('speech model download was cut off', { id: archive.name, left })
    } catch (e) {
      log.warn('cut off speech model download not cleared', { id: archive.name, err: e })
    }
  }
  settleCutOff()

  return {
    dir: () => dir,
    isReady,
    isInstalling: () => running !== null,
    view: () => {
      if (!running && isReady()) return { state: ModelState.Ready, percent: 100, err: '' }
      if (!running && phase === ModelState.Ready) return { state: ModelState.Missing, percent: 0, err: '' }
      return { state: phase, percent, err }
    },
    install: () => {
      if (!running && isReady()) return Promise.resolve()
      running ??= run().finally(() => {
        running = null
      })
      return running
    },
  }
}
