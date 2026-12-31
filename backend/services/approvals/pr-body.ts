import { str } from '../../core/json.ts'
import { PR_HEADINGS } from '../../core/pr-headings.ts'
import { type Caller, git } from './forge.ts'
import { ProposeError } from './types.ts'
import { lines } from '../../core/plain.ts'

const TEMPLATE = /^(?:(?:\.github\/|docs\/)?pull_request_template(?:\.(?:md|txt))?|\.gitlab\/merge_request_templates)$/i
const FENCED = /^ {0,3}(```|~~~)[\s\S]*?(?:^ {0,3}\1[^\n]*$|(?![\s\S]))/gm
const INLINE_CODE = /`([^`\n]*)`/g
const COMMENT = /<!--[\s\S]*?(?:-->|$)/g
const HEADING = /^ {0,3}#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/

const plain = (heading: string): string => heading.replace(/[*_`:]/g, '').trim().toLowerCase()

const prose = (body: string): string => body.replace(FENCED, '').replace(INLINE_CODE, (_, code: string) => code.replaceAll('<!--', '')).replace(COMMENT, '')

function missingHeadings(body: string): string[] {
  const has = new Set(lines(prose(body)).flatMap(l => HEADING.exec(l)?.[1] ?? []).map(plain))
  return PR_HEADINGS.filter(h => h.isRequired && !has.has(plain(h.name))).map(h => h.name)
}

async function hasTemplate(cx: Caller, wt: string, from: string): Promise<boolean> {
  const root = await git(cx, wt, 'ls-tree', '--name-only', '--full-tree', from)
  const inside = await git(cx, wt, 'ls-tree', '--name-only', '--full-tree', from, '.github/', '.gitlab/', 'docs/')
  return [...lines(root), ...lines(inside)].some(path => TEMPLATE.test(path))
}

export async function checkHeadings(cx: Caller, wt: string, from: string, project: Record<string, unknown>, body: string): Promise<void> {
  const missing = missingHeadings(body)
  if (!missing.length || str(project.merge_requests_template).trim() || (await hasTemplate(cx, wt, from))) return
  const list = missing.map(name => `## ${name}`).join(', ')
  throw new ProposeError(422, 'invalid', `The description lacks ${list}. Add ${missing.length === 1 ? 'it' : 'them'} and propose it again: only a repo with its own PR template goes without these headings`, 'body')
}
