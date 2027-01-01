import * as z from 'zod'
import type { Api } from '../../../server/endpoint.ts'

export const Diagram = z.object({
  id: z.string(),
  title: z.string(),
  width: z.number().optional(),
  height: z.number().optional(),
  kind: z.enum(['mermaid', 'svg']).describe('What the source is; missing when the pane that drew it predates sources').optional(),
  path: z.string().describe("The picture's file; empty when it's gone").optional(),
  at: z.number().describe("When it was drawn, in ms since the epoch; 0 when its id doesn't say and it isn't kept yet").optional(),
}).meta({ id: 'Diagram' })
export type Diagram = z.output<typeof Diagram>

export const DiagramSession = z.object({
  id: z.string().describe("The session's agent id"),
  title: z.string(),
  isOpen: z.boolean().describe('False once the session closed'),
  isInHistory: z.boolean().describe('Whether a closed session is still in History'),
  diagrams: z.array(Diagram),
}).meta({ id: 'DiagramSession' })
export type DiagramSession = z.output<typeof DiagramSession>

const tag = 'Media'

export const DIAGRAM_API = {
  'GET /v1/diagrams': {
    id: 'listDiagrams', scope: 'read', tag,
    dependsOn: ['diagrams', 'history'],
    summary: 'Every diagram agents drew, by session, those of closed sessions too',
    description: "Open sessions come first, in the Board's order, then closed ones, the last drawn first. With Settings' diagrams.removeOnClose on, closed sessions are left out.",
    query: z.object({ agentId: z.string().optional().describe('Only the ones this session drew') }),
    replies: { 200: { says: 'The sessions that hold a diagram', schema: z.object({ sessions: z.array(DiagramSession) }) } },
  },
  'DELETE /v1/agents/{agentId}/diagrams/{diagramId}': {
    id: 'closeDiagram', scope: 'act', tag,
    params: { agentId: "The agent's Claude Code session id", diagramId: 'The id the list gave' },
    summary: "Remove a diagram for good, as the desktop app's Diagrams does",
    description: 'Dominus deletes its copy and never lists the diagram again, even when its session is reopened.',
    replies: { 204: { says: 'Removed' } },
    refuses: [404],
  },
  'GET /v1/agents/{agentId}/diagrams/{diagramId}/source': {
    id: 'getDiagramSource', scope: 'read', tag,
    dependsOn: [],
    params: { agentId: "The agent's Claude Code session id", diagramId: 'The id the list gave' },
    summary: "One diagram's Mermaid or SVG source, for the desktop app to draw itself",
    description: 'A 404 means the diagram is gone, or the pane that drew it predates sources; fall back to its image.',
    replies: { 200: { says: 'The source', schema: z.object({ kind: z.enum(['mermaid', 'svg']), source: z.string() }) } },
    refuses: [404],
  },
  'GET /v1/agents/{agentId}/diagrams/{diagramId}/image': {
    id: 'getDiagramImage', scope: 'read', tag,
    dependsOn: [],
    params: { agentId: "The agent's Claude Code session id", diagramId: "The id the list gave: the picture's file name, which stays the diagram's while others close" },
    summary: 'One diagram as the image the pane drew',
    replies: { 200: { says: 'The image', types: ['image/png', 'image/svg+xml'] } },
    refuses: [404],
  },
} as const satisfies Api
