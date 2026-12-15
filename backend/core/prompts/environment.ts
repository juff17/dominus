import { oneLine } from '../plain.ts'

type Named = { name: string; value: string; isSecret: boolean }

const listed = (words: readonly string[]): string => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`)

export function environmentLine(e: { name: string; instructions: string; values: readonly Named[] }, command: string): string {
  const plain = e.values.filter(v => !v.isSecret && v.value)
  const secrets = e.values.filter(v => v.isSecret).map(v => v.name)
  const said = [`You test on the ${e.name} environment, which I picked.`]
  if (plain.length) said.push(`${listed(plain.map(v => `${v.name} is ${v.value}`))}.`)
  if (e.values.length) said.push(`Run a command that needs these variables as \`${command} -- <command>\`: it sets them for that command alone.`)
  if (secrets.length) {
    said.push(`${listed(secrets)} ${secrets.length === 1 ? 'is a secret' : 'are secrets'}: you know only the name${secrets.length === 1 ? '' : 's'}, and that command shows the name in place of the value in its output.`)
    said.push(`In the browser, type a secret's name exactly, such as ${secrets[0]}, with browser_type or browser_fill_form, and Playwright fills in its value. If the page gets the name itself, stop and tell me.`)
    said.push('Never print, encode, save or screenshot a secret, or a token you get by logging in with one, even while debugging.')
  }
  if (e.instructions) said.push(`For this environment: ${oneLine(e.instructions).trim()}`)
  return said.join(' ')
}
