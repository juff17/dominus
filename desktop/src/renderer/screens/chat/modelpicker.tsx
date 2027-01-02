import { useState } from 'preact/hooks'
import { EFFORTS, type Effort, MODEL_IDS, type ModelId } from '../../../../../backend/settings/models.ts'
import { Seg } from '../../ui.tsx'
import { Pop } from '../logs/pop.tsx'

export type ModelPick = { model?: ModelId; effort?: Effort }

const MODELS: Record<ModelId, { name: string; what: string }> = { fable: { name: 'Fable', what: 'Hardest problems' }, opus: { name: 'Opus', what: 'Complex work' }, sonnet: { name: 'Sonnet', what: 'Everyday tasks' }, haiku: { name: 'Haiku', what: 'Fastest' } }
const EFFORT_NAMES: Record<Effort, string> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'X-high', max: 'Max' }

type PickerProps = { model: string; effort: string; isBlocked: boolean; onPick: (wanted: ModelPick) => Promise<void> }

export function ModelPicker({ model, effort, isBlocked, onPick }: PickerProps) {
  const [isOpen, setOpen] = useState(false)
  const [isSwitching, setSwitching] = useState(false)
  const pick = (wanted: ModelPick) => {
    setOpen(false)
    setSwitching(true)
    void onPick(wanted).finally(() => setSwitching(false))
  }
  const effortName = EFFORT_NAMES[effort as Effort] ?? ''
  const label = [model || 'Model', effortName].filter(Boolean).join(' · ')
  return (
    <span class="chat-model">
      <Pop
        label="Model and effort"
        width={320}
        isOpen={isOpen}
        onOpen={setOpen}
        button={({ toggle }) => (
          <button type="button" class="chat-model-chip" aria-label={`Model and effort: ${label}`} title="Model and effort, for this session" aria-haspopup="dialog" aria-expanded={isOpen} disabled={isSwitching || isBlocked} onClick={toggle}>
            {isSwitching ? 'Switching…' : label}
          </button>
        )}
      >
        {() => (
          <>
            <span class="cap">Model</span>
            {MODEL_IDS.map(id => {
              const isOn = model.startsWith(MODELS[id].name)
              return (
                <button type="button" key={id} class="menu-opt" aria-pressed={isOn} onClick={() => (isOn ? setOpen(false) : pick({ model: id }))}>
                  <span class="grow">{MODELS[id].name}</span>
                  <span class="sub">{MODELS[id].what}</span>
                </button>
              )
            })}
            <span class="rule" />
            <span class="cap">Effort</span>
            <Seg label="Effort" value={effort as Effort} options={EFFORTS} names={EFFORT_NAMES} onChange={e => (e === effort ? setOpen(false) : pick({ effort: e }))} />
          </>
        )}
      </Pop>
    </span>
  )
}
