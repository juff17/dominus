export const Group = { New: 'New', Improved: 'Improved', Fixed: 'Fixed', Internal: 'Internal' } as const
type Group = (typeof Group)[keyof typeof Group]
export const GROUPS: readonly Group[] = Object.values(Group)
type Entry = Map<Group, string[]>

const MAX_BULLET = 240
const BULLET = /^- \*\*[^*]+\.\*\* \S/
const WRAPPED = /^ {2}(?!- )\S/

export const SHAPE = `write it as

### New
- **Approvals history.** Pick a PR, ticket or branch and read everything sent for it.

Pick the group by the first yes:
  Internal  a user would never notice it (tests, scripts, refactors). The app hides these.
  Fixed     something was broken or wrong before.
  New       you can do something you couldn't before.
  Improved  anything else: something that was there is faster, clearer or easier.
Two changes are two bullets. One change that fits two groups goes in the first that matches.`

const isGroup = (name: string): name is Group => (GROUPS as readonly string[]).includes(name)

function parse(text: string): { entry: Entry; wrong: string[] } {
  const entry: Entry = new Map()
  const wrong: string[] = []
  let bullets: string[] | null = null
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    const heading = /^#+\s*(.*?)\s*$/.exec(line)
    if (heading) {
      const name = heading[1]
      bullets = []
      if (line !== `### ${name}` || !isGroup(name)) wrong.push(`"${line}" isn't a group: use ${GROUPS.map(g => `### ${g}`).join(', ')}`)
      else if (entry.has(name)) wrong.push(`### ${name} is there twice`)
      else entry.set(name, bullets)
    } else if (!bullets) {
      wrong.push(`"${line}" has no group heading above it`)
      bullets = []
    } else if (line.startsWith('- ')) bullets.push(line)
    else if (WRAPPED.test(line) && bullets.length > 0) bullets[bullets.length - 1] += `\n${line}`
    else wrong.push(`"${line}" is neither a "- " bullet nor a line wrapped under one with 2 spaces`)
  }
  if (entry.size === 0 && wrong.length === 0) wrong.push('it is empty')
  for (const [group, list] of entry) {
    if (list.length === 0) wrong.push(`### ${group} has no bullets`)
    for (const bullet of list) {
      const flat = bullet.replace(/\n\s*/g, ' ')
      if (!BULLET.test(flat)) wrong.push(`"${flat.slice(0, 60)}" doesn't start with a bold lead that ends in a period, then a sentence`)
      if (flat.length > MAX_BULLET) wrong.push(`"${flat.slice(0, 60)}" is ${flat.length} characters, over ${MAX_BULLET}: shorten it, or split it if it's two changes`)
    }
  }
  return { entry, wrong }
}

export function problems(changelog: string, files: Map<string, string>): string[] {
  const out: string[] = []
  if (/^## \[Unreleased\]/m.test(changelog)) out.push('CHANGELOG.md has an ## [Unreleased] section: move its bullets to a new file in changelog.d/')
  for (const [file, text] of files) {
    if (!/^changelog\.d\/[^/]+\.md$/.test(file)) out.push(`${file}: changelog.d/ holds only .md files, with no folders`)
    else out.push(...parse(text).wrong.map(why => `${file}: ${why}`))
  }
  return out
}

export function fold(changelog: string, files: Map<string, string>, version: string, day: string): string {
  if (files.size === 0) throw new Error('changelog.d/ is empty: say what this release changes')
  const entries = [...files.keys()].sort().map(file => parse(files.get(file)!).entry)
  const groups = GROUPS.map(group => ({ group, bullets: entries.flatMap(e => e.get(group) ?? []) })).filter(g => g.bullets.length > 0)
  const section = `## [${version}] - ${day}\n\n${groups.map(g => `### ${g.group}\n\n${g.bullets.join('\n')}\n`).join('\n')}`
  const at = changelog.search(/^## \[/m)
  return at < 0 ? `${changelog.trimEnd()}\n\n${section}` : `${changelog.slice(0, at)}${section}\n${changelog.slice(at)}`
}
