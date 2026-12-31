import { join } from 'node:path'
import { dir } from '../../core/contract.ts'

export type Places = { folder: string; database: string; importing: string; backups: string; unread: string; filesRule: string; busy: string; suspect: string; told: string }

export function places(folder = dir('closedState')): Places {
  const at = (name: string): string => join(folder, name)
  return {
    folder,
    database: at('dominus.db'),
    importing: at('dominus.db.importing'),
    backups: at('data-backups'),
    unread: at('data-unread'),
    filesRule: at('dominus.db.files-in-use'),
    busy: at('dominus.db.busy'),
    suspect: at('dominus.db.suspect'),
    told: at('dominus.db.told'),
  }
}

export const stampOf = (now = Date.now()): string => new Date(now).toISOString().slice(0, 23).replace(/[-:.]/g, '').replace('T', '-')
