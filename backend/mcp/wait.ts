import { type Args, type Op, POLL_MS, type ToolContext, type ToolResult, WAIT_MOST_S, enc, pretty, reply } from './tool-kit.ts'

export const GET_PROPOSAL = { id: 'getProposal', method: 'GET', path: '/v1/proposals/{proposalId}' } as const satisfies Op

type Settled = { id: string; outcome: string; message: string; url: string }

async function goneOr(id: string, cx: ToolContext): Promise<ToolResult> {
  const r = await cx.api.call('GET', `/v1/approval-history?q=${enc(id)}&limit=1`)
  const [last] = r.status === 200 ? (r.body as { approvals: Settled[] }).approvals : []
  if (last?.id === id && last.outcome !== 'failed') return { text: pretty({ id, status: last.outcome, result: { message: last.message, url: last.url } }) }
  const tried = last?.id === id ? ` Its last try failed: ${last.message}` : ''
  return { text: `Proposal ${id} is gone: withdrawn, dismissed by the user, or replaced by a newer one.${tried}`, isError: true }
}

export async function waitFor(args: Args, cx: ToolContext): Promise<ToolResult> {
  const id = String(args.id)
  const most = Math.min(WAIT_MOST_S, Math.max(1, Number(args.timeoutSeconds ?? WAIT_MOST_S))) * 1000
  const end = cx.now() + most
  const path = `/v1/proposals/${enc(id)}`
  for (;;) {
    // ast-grep-ignore: await-in-loop
    const r = await cx.api.call('GET', path)
    if (r.status === 404) return goneOr(id, cx)
    if (r.status !== 200) return reply(r, GET_PROPOSAL)
    const p = r.body as { status?: string; isRunning?: boolean }
    if (p.status !== 'pending' && !p.isRunning) return { text: pretty(r.body) }
    if (cx.now() + POLL_MS > end) return { text: `Still ${p.isRunning ? 'being approved' : 'waiting for the user'} after ${Math.round(most / 1000)} s:\n${pretty(r.body)}` }
    // ast-grep-ignore: await-in-loop
    await cx.sleep(POLL_MS)
  }
}
