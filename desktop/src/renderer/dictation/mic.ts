const SAMPLE_RATE = 16_000
const FLUSH_MS = 300

export type Mic = { finish: () => Promise<void>; close: () => void }
type Heard = { audio: (pcm: Int16Array) => void; ended: () => void }

export async function openMic({ audio, ended }: Heard): Promise<Mic> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
  const context = new AudioContext({ sampleRate: SAMPLE_RATE })
  const close = () => {
    for (const track of stream.getTracks()) {
      track.onended = null
      track.stop()
    }
    if (context.state !== 'closed') void context.close()
  }
  try {
    await context.audioWorklet.addModule('mic.worklet.js')
    const node = new AudioWorkletNode(context, 'mic', { numberOfInputs: 1, numberOfOutputs: 0 })
    let flushed = () => {}
    node.port.onmessage = (e: MessageEvent<Int16Array | null>) => (e.data ? audio(e.data) : flushed())
    context.createMediaStreamSource(stream).connect(node)
    await context.resume()
    for (const track of stream.getTracks()) track.onended = ended
    return {
      close,
      finish: async () => {
        await Promise.race([
          new Promise<void>(resolve => {
            flushed = resolve
            node.port.postMessage(null)
          }),
          new Promise<void>(resolve => setTimeout(resolve, FLUSH_MS)),
        ])
        close()
      },
    }
  } catch (err) {
    close()
    throw err
  }
}
