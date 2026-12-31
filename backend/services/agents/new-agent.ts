import type * as z from 'zod'
import type { TaskSpec } from '../../agents/launch.ts'
import { type SkillWorld, workSkill } from '../../agents/work-skill.ts'
import { CoderId } from '../../agents/coders/coder.ts'
import { mergeLine } from '../../core/prompts/merge.ts'
import { expandHome } from '../../core/paths.ts'
import { isDir } from '../../core/repos.ts'
import { t } from '../../core/text.ts'
import type { Settings } from '../../settings/catalog.ts'
import { defaultFolderSetting, load as settings } from '../../settings/settings.ts'
import { invalid } from '../../server/http.ts'
import type { NewAgent } from './api.ts'

type Task = z.output<typeof NewAgent>

export function taskSpec(asked: Task, w?: SkillWorld): TaskSpec & { cwd: string } {
  const v = settings()
  const { folder, prompt, images = [] } = asked
  const cwd = expandHome(folder)
  if (!isDir(cwd)) throw invalid('folder', t('desktop.api.noFolder', { folder }))
  const worktree = asked.inWorktree ?? v['newAgent.task.branch'] === 'worktree'
  const coder = asked.coder ?? v['general.coder']
  const { skill, refused } = workSkill(v, { asked: asked.skill, coder }, w)
  if (refused) throw invalid('skill', refused)
  return {
    kind: 'task',
    cwd,
    ...(coder !== CoderId.Claude ? { coder } : {}),
    prompt,
    name: asked.name || undefined,
    model: asked.model ?? v['newAgent.task.model'],
    mode: asked.permissionMode ?? v['newAgent.task.mode'],
    effort: asked.effort ?? v['newAgent.task.effort'],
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
