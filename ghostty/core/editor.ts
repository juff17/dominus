import { chmodSync, copyFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

// A .env opened to be filled in starts as its folder's .env.example, kept to
// its owner since it will hold keys. Returns why it couldn't be made, or ''.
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

// The editor a viewer opens a file in: $VISUAL, then $EDITOR, then nano.
// Either may carry arguments ("code --wait", "emacsclient -t"), so it runs
// through sh with the file as "$1", never pasted into the command.

export type EditorCommand = { editor: string; cmd: string; args: string[] }

// The one $VISUAL or $EDITOR names, '' when neither names one (unset, or only
// spaces).
export const chosenEditor = (env: { VISUAL?: string; EDITOR?: string } = process.env): string => env.VISUAL?.trim() || env.EDITOR?.trim() || ''

export function editorCommand(file: string, env: NodeJS.ProcessEnv = process.env): EditorCommand {
  const editor = chosenEditor(env) || 'nano'
  return { editor, cmd: 'sh', args: ['-c', `${editor} "$1"`, 'sh', file] }
}
