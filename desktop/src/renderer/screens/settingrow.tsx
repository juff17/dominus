import type { ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'

const FLASH_MS = 1600

export function useFlash(): [lit: string, flash: (which: string) => void] {
  const [lit, setLit] = useState('')
  useEffect(() => {
    if (!lit) return
    const id = setTimeout(() => setLit(''), FLASH_MS)
    return () => clearTimeout(id)
  }, [lit])
  return [lit, setLit]
}

type Save = (v: unknown) => Promise<boolean>
export function useCaughtUp(value: unknown, change: Save): [isBehind: boolean, put: Save] {
  const [from, setFrom] = useState<unknown>(null)
  const put: Save = async v => {
    setFrom(value)
    const took = await change(v)
    if (!took) setFrom(null)
    return took
  }
  return [from !== null && from === value, put]
}

function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split('\n').map((line, i) => (
        <span key={i} class="setting-line">
          {line.split(/\*\*(.+?)\*\*/).map((part, j) => (j % 2 ? <b key={j}>{part}</b> : part))}
        </span>
      ))}
    </>
  )
}

const said = (text: ComponentChildren) => (typeof text === 'string' ? <Rich text={text} /> : text)

type Props = { label: string; data: Record<`data-${string}`, string>; sub?: ComponentChildren; where?: string; more?: ComponentChildren; aside?: ComponentChildren; isStacked?: boolean; isSaved?: boolean; children?: ComponentChildren }

export function SettingRow({ label, data, sub, where, more, aside, isStacked, isSaved, children }: Props) {
  const text = (
    <div class="setting-text">
      <span class="setting-name">
        <b>{label}</b>
        {where && <span class="sub">{where}</span>}
      </span>
      {sub && <span class="sub">{said(sub)}</span>}
      {more}
    </div>
  )
  const look = `setting${isStacked ? ' stacked' : ''}${isSaved ? ' saved' : ''}`
  if (!isStacked)
    return (
      <div class={look} {...data}>
        {text}
        {children}
      </div>
    )
  return (
    <section class={look} aria-label={label} {...data}>
      <div class="setting-top">
        {text}
        {aside}
      </div>
      {children}
    </section>
  )
}

export const SettingHead = ({ name, sub }: { name: string; sub?: string }) => (
  <div class="setting-head">
    <h3>{name}</h3>
    {sub && <span class="sub">{said(sub)}</span>}
  </div>
)
