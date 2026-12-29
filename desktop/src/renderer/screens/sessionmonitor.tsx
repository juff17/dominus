import { pin, useApi, useLive, useNav } from '../api.ts'
import { useSync } from '../effects.ts'
import { Found, settled } from '../lastsession.ts'
import { ReadError } from '../readerror.tsx'
import { Empty } from '../ui.tsx'
import { ApprovalPane } from './monitor-approvals.tsx'
import { approvalOfKey, monitorAt, waitsOf } from './monitor-approvals-model.ts'
import { MonitorPane } from './running.tsx'
import type { Running } from './running-model.ts'

export function SessionMonitor({ id }: { id: string }) {
  const { snapshot } = useLive()
  const { route } = useNav()
  const { data, error } = useApi<{ monitors: Running[] }>('/v1/monitors')
  const row = data && monitorAt(data.monitors, id)
  const found = !data ? Found.Loading : row ? Found.Yes : Found.No
  useSync(() => {
    const next = settled(route, found)
    if (next) pin(next)
    return null
  }, [route, found])
  const waits = row ? waitsOf(row, snapshot?.proposals ?? []).map(p => ({ row, p })) : []
  const asked = approvalOfKey(id)
  const ask = waits.find(x => x.p.id === asked)
  return (
    <section class="main" aria-label="Monitor">
      {!data && (error ? <ReadError what="the monitors" why={error} /> : <Empty>Reading the monitor…</Empty>)}
      {data && !row && <Empty>{asked === null ? 'That monitor has gone.' : 'That one was settled or dismissed.'} Pick another in the sidebar.</Empty>}
      {row && (
        <div class="run-view">
          {ask ? <ApprovalPane at={ask} list={waits} agent={snapshot?.agents.find(a => a.id === row.agentId)} /> : <MonitorPane m={row} waits={waits.map(x => x.p)} />}
        </div>
      )}
    </section>
  )
}
