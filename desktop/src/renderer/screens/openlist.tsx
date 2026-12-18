import type { ComponentChildren } from 'preact'
import { refWord } from '../../../../backend/core/pr-label.ts'
import { type AgentPr, D, ForgeId, opened } from '../api.ts'
import { ICON, Icon } from '../ui.tsx'
import { type TicketOf, openLink } from './worklinks.ts'

export function OpenRow({ icon, label, end, name, title, testId, onClick }: { icon: string; label: string; end?: string; name?: string; title?: string; testId?: string; onClick: () => void }) {
  return (
    <button type="button" class="link row open-row" aria-label={name} title={title ?? name} data-testid={testId} onClick={onClick}>
      <Icon d={icon} size={14} width={2} color="var(--subtext0)" />
      <span class="ellipsis grow">{label}</span>
      {end && (
        <span class="sub" style={{ fontSize: 12 }}>
          {end}
        </span>
      )}
    </button>
  )
}

export function OpenList({ tickets, prs, folder, children }: { tickets: TicketOf[]; prs: AgentPr[]; folder: string | null; children?: ComponentChildren }) {
  const hasManyRepos = new Set(prs.map(p => `${p.host}/${p.repo}`)).size > 1
  if (!folder && !prs.length && !tickets.some(x => x.url)) return null
  return (
    <section aria-label="Open" style={{ display: 'flex', flexDirection: 'column' }}>
      <span class="sub" style={{ padding: '0 8px 4px', fontSize: 11, fontWeight: 600, letterSpacing: '.06em' }}>
        OPEN
      </span>
      {tickets.map(({ key, url }) => url && <OpenRow key={key} icon={ICON.tickets} label={key} end="Jira ↗" name={`Open ${key} in Jira`} onClick={() => openLink(url)} />)}
      {prs.map(p => {
        const what = `${refWord(p.ref)} ${p.ref}${hasManyRepos ? ` · ${p.repo.split('/').at(-1)}` : ''}`
        return <OpenRow key={p.url} testId="session-pr" icon={ICON.pr} label={what} end={p.forge === ForgeId.Gl ? 'GitLab ↗' : 'GitHub ↗'} name={`Open ${what}`} title={p.title ? `${what}: ${p.title}` : what} onClick={() => openLink(p.url)} />
      })}
      {folder && (
        <>
          <OpenRow icon={ICON.code} label="Editor" onClick={() => void D().open.editor(folder).then(opened)} />
          <OpenRow icon={ICON.folder} label="Open folder" onClick={() => void D().open.path(folder).then(opened)} />
        </>
      )}
      {children}
    </section>
  )
}
