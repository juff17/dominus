export function problems(changelog: string, files: Map<string, string>): string[] {
  const out: string[] = []
  if (/^## \[Unreleased\]/m.test(changelog)) out.push('CHANGELOG.md has an ## [Unreleased] section: move its bullets to a new file in changelog.d/')
  for (const [file, text] of files) {
    if (!/^changelog\.d\/[^/]+\.md$/.test(file)) out.push(`${file}: changelog.d/ holds only .md files, with no folders`)
    else if (!text.startsWith('- ') || text.split('\n').some(line => line !== '' && !/^(- | {2,}\S)/.test(line)))
      out.push(`${file}: write only bullets that start with "- ", with wrapped lines indented by 2 spaces`)
  }
  return out
}

export function fold(changelog: string, files: Map<string, string>, version: string, day: string): string {
  const bullets = [...files.keys()].sort().map(file => files.get(file)!.trim())
  if (bullets.length === 0) throw new Error('changelog.d/ is empty: say what this release changes')
  const section = `## [${version}] - ${day}\n\n${bullets.join('\n')}\n`
  const at = changelog.search(/^## \[/m)
  return at < 0 ? `${changelog.trimEnd()}\n\n${section}` : `${changelog.slice(0, at)}${section}\n${changelog.slice(at)}`
}
