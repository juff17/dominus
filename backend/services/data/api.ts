import * as z from 'zod'
import { type Api, filled } from '../../server/endpoint.ts'

const tag = 'Data'
const Unread = z.object({ path: z.string(), err: z.string(), copy: z.string().describe('Where a copy of the damaged file is. Empty when there is none') })
const Difference = z.object({ kind: z.string(), words: z.string().describe('What it is, in words'), id: z.string(), at: z.number() })

export const DATA_API = {
  'GET /v1/data': {
    id: 'getData', scope: 'local', tag,
    dependsOn: [],
    summary: 'Where Dominus keeps its own records, and what is wrong with them',
    replies: {
      200: { says: 'The database, or the files when it could not be used', schema: z.object({
        isInDatabase: z.boolean(),
        why: z.string().describe('Why it still saves to files. Empty when it uses the database'),
        path: z.string(),
        size: z.int().describe('Bytes'),
        records: z.array(z.object({ what: z.string(), n: z.int() })),
        backups: z.array(z.object({ name: z.string(), at: z.number(), size: z.int() })).describe('Newest first'),
        backupError: z.string().describe('Why the last try to back up failed. Empty when it worked'),
        unread: z.array(Unread).describe('Saved files that could not be read'),
        differences: z.array(Difference).describe('Records an older version of Dominus changed as well, which wait for the user to pick a side'),
      }) },
    },
  },
  'POST /v1/data/check': {
    id: 'checkData', scope: 'local', tag,
    summary: 'Look the database over, and take in what an older version of Dominus saved to files',
    replies: {
      200: { says: 'What was found', schema: z.object({
        problems: z.array(z.string()).describe('Damage. Empty when the database is well'),
        failed: z.array(z.string()).describe('Old files and folders that could not be looked at, so what an older version saved there is not taken in'),
        tookIn: z.object({ added: z.int(), updated: z.int(), removed: z.int(), differ: z.int() }),
      }) },
    },
  },
  'POST /v1/data/export': {
    id: 'exportData', scope: 'local', tag,
    summary: 'Write every record to files in a new folder, as Dominus kept them before the database',
    isExact: true,
    body: z.strictObject({ folder: filled.describe('A path from the root. It must be empty or not exist yet') }),
    replies: { 200: { says: 'How many files were written', schema: z.object({ files: z.int() }) } },
    refuses: [409],
  },
  'POST /v1/data/differences': {
    id: 'settleDifferences', scope: 'local', tag,
    summary: 'Pick which side to keep of the records two versions of Dominus changed',
    description: 'The other side is kept in the database too, out of use.',
    isExact: true,
    body: z.strictObject({ keep: z.enum(['database', 'files']) }),
    replies: { 200: { says: 'How many were settled', schema: z.object({
      n: z.int().describe('Those that now have the side you picked'),
      kept: z.int().describe('Those that stayed as the database has them, though you picked the files, because they may already have been sent'),
    }) } },
  },
} as const satisfies Api
