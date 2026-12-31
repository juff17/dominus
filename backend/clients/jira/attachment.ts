import { multipart } from '../../core/pictures.ts'

export function attachment(name: string, data: Uint8Array): { body: Uint8Array; headers: Record<string, string> } {
  const form = multipart(name, data)
  return { body: form.body, headers: { 'Content-Type': form.type, 'X-Atlassian-Token': 'no-check' } }
}
