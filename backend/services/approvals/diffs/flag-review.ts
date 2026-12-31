import { FLAGS, VIEWED } from '../../../core/paths.ts'
import { load as settings } from '../../../settings/settings.ts'
import { ChangesError, type ReviewFiles, reviewFiles } from './changes.ts'
import type { Git } from './diff.ts'
import { type FileReview, type Lines, type Review, checkOf, reviewOf, reviewedFlags, worktreeLines } from './flags.ts'
import { sigOf } from './viewed.ts'
import { Problem } from '../../../server/http.ts'

export const isFlagsOn = (): boolean => settings()['approvals.flags'] === true

export async function ownFiles(git: Git, cwd: string): Promise<ReviewFiles> {
  try {
    return await reviewFiles(git, cwd)
  } catch (err) {
    if (err instanceof ChangesError) throw new Problem(422, err.type, err.message)
    throw err
  }
}

export type Flagged<F> = { review: Review | null; files: (F & { review?: FileReview })[] }

export async function withReview<F extends { path: string }>(id: string, files: readonly F[], sig: (path: string) => Promise<string>, lines: Lines, isFromBase?: (f: F) => boolean): Promise<Flagged<F>> {
  if (!isFlagsOn() || !id) return { review: null, files: [...files] }
  const { review, files: byPath } = await reviewOf(checkOf(FLAGS, id), files, sig, lines, reviewedFlags(VIEWED, id))
  return {
    review,
    files: files.map(f => {
      const r = byPath.get(f.path) ?? { isChecked: false, flags: [] }
      return { ...f, review: isFromBase?.(f) ? { ...r, isChecked: true } : r }
    }),
  }
}

export const worktreeReview = <F extends { path: string }>(id: string, root: string, files: readonly F[]) => withReview(id, files, p => sigOf(root, p), worktreeLines(root))

export async function uncheckedOf(git: Git, id: string, cwd: string): Promise<string[]> {
  const { root, paths } = await ownFiles(git, cwd)
  const check = checkOf(FLAGS, id)
  const out: string[] = []
  for (const p of paths) if (!check || check.files[p] !== (await sigOf(root, p))) out.push(p)
  return out
}
