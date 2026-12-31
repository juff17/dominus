import type { TaskSpec } from '../../agents/launch.ts'
import { type SkillWorld, workSkill } from '../../agents/work-skill.ts'
import { CoderId } from '../../agents/coders/coder.ts'
import { mergeLine } from '../../core/prompts/merge.ts'
import { expandHome } from '../../core/paths.ts'
import { isDir } from '../../core/repos.ts'
import { t } from '../../core/text.ts'
import { EFFORT, MODE, MODEL, type Settings } from '../../settings/catalog.ts'
import { defaultFolderSetting, load as settings } from '../../settings/settings.ts'
import { bool, imagesOf, invalid, objectBody, oneOf, str } from '../../server/http.ts'

export function taskSpec(body: unknown, w?: SkillWorld): TaskSpec & { cwd: string } {
  const o = objectBody(body)
  const v = settings()
  const folder = str(o, 'folder', { required: true }) ?? ''
  const images = imagesOf(o) ?? []
  const cwd = expandHome(folder)
  if (!isDir(cwd)) throw invalid('folder', t('desktop.api.noFolder', { folder }))
  const worktree = bool(o, 'inWorktree') ?? v['newAgent.task.branch'] === 'worktree'
  const coder = oneOf(o, 'coder', [CoderId.Claude, CoderId.Antigravity] as const) ?? v['general.coder']
  const { skill, refused } = workSkill(v, { asked: str(o, 'skill', { empty: true }), coder }, w)
  if (refused) throw invalid('skill', refused)
  return {
    kind: 'task',
    cwd,
    ...(coder !== CoderId.Claude ? { coder } : {}),
    prompt: str(o, 'prompt', { required: true, empty: false }) ?? '',
    name: str(o, 'name') || undefined,
    model: oneOf(o, 'model', MODEL) ?? v['newAgent.task.model'],
    mode: oneOf(o, 'permissionMode', MODE) ?? v['newAgent.task.mode'],
    effort: oneOf(o, 'effort', EFFORT) ?? v['newAgent.task.effort'],
    worktree,
    ...(skill ? { skill } : {}),
    ...(worktree ? { hub: [mergeLine(v['newAgent.task.merge'])] } : {}),
    ...(images.length ? { images } : {}),
  }
}

export function sessionSpec(v: Settings = settings(), w?: SkillWorld): TaskSpec & { cwd: string } {
  const folder = defaultFolderSetting(v)
  const cwd = expandHome(folder)
  if (!isDir(cwd)) throw invalid('folder', t('desktop.api.noFolder', { folder }))
  const coder = v['general.coder']
  const { skill, refused } = workSkill(v, {}, w)
  if (refused) throw invalid('skill', refused)
  return {
    kind: 'task',
    blank: true,
    cwd,
    ...(coder !== CoderId.Claude ? { coder } : {}),
    model: v['newAgent.task.model'],
    mode: v['newAgent.task.mode'],
    effort: v['newAgent.task.effort'],
    worktree: false,
    ...(skill ? { skill } : {}),
  }
}
