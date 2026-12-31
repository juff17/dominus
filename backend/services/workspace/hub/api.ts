import * as z from 'zod'
import type { Api } from '../../../server/endpoint.ts'

const HubPlace = z.object({
  x: z.int().min(0).describe('The first column, counted from 0'),
  y: z.int().min(0).describe('The first row, counted from 0'),
  w: z.int().min(1).describe("Columns wide, within the widget's sizes"),
  h: z.int().min(1).describe("Rows tall, within the widget's sizes"),
}).meta({ id: 'HubPlace' })

const HubLayout = z.object({
  version: z.literal(1),
  widgets: z.array(z.object({
    id: z.string().regex(/^[A-Za-z0-9-]{1,40}$/).describe('Unique in the layout'),
    type: z.string().describe("The widget. A name this release doesn't know is kept as it is.").meta({ example: 'approvals' }),
    option: z.string().describe("One of the widget's options, the id of a session or the place of a service. Left out for the default").optional(),
    span: z.string().describe('How far back the widget counts, such as 15m, 4h or 1d. Only Log tail has one. Left out for the default').optional(),
    wide: HubPlace,
    narrow: HubPlace.optional(),
  })).max(40),
}).meta({ id: 'HubLayout' })

const tag = 'Hub'

export const HUB_API = {
  'GET /v1/hub': {
    id: 'getHub', scope: 'read', tag,
    dependsOn: ['hub'],
    summary: "The Hub's saved layout, or the starting one when none is saved",
    description: "Reading is forgiving. A size outside a widget's limits is pulled to the nearest allowed one, overlaps are settled the way a move settles them, and a widget of a kind this release doesn't know is kept but not drawn. An unreadable file gives the starting layout and a warning in the log.",
    replies: {
      200: { says: 'The layout', schema: HubLayout.extend({
        isDefault: z.boolean().describe('True when no layout is saved and this is the starting one'),
        isUnreadable: z.boolean().describe("True when a saved layout couldn't be read. The next save or reset keeps it aside as hub.json.broken-<time>"),
      }) },
    },
  },
  'PUT /v1/hub': {
    id: 'saveHub', scope: 'act', tag,
    summary: 'Replace the whole layout',
    description: "A layout that breaks a rule (a size outside a widget's limits, two widgets on one cell, two Consoles) is refused with 422, and the saved one stays.",
    body: HubLayout,
    replies: { 200: { says: 'The layout as saved', schema: HubLayout.extend({ isDefault: z.boolean(), isUnreadable: z.boolean() }) } },
  },
  'DELETE /v1/hub': {
    id: 'resetHub', scope: 'act', tag,
    summary: 'Remove the saved layout, so the Hub shows the starting one',
    replies: { 204: { says: 'Removed' } },
  },
} as const satisfies Api
