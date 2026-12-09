import { chmodSync, copyFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

export function envFromExample(file: string): string {
  const example = join(dirname(file), '.env.example')
  if (existsSync(file) || !existsSync(example)) return ''
  try {
    copyFileSync(example, file)
    chmodSync(file, 0o600)
    return ''
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}
