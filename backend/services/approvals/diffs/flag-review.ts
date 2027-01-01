import { FLAGS, VIEWED } from '../../../core/paths.ts'
import { load as settings } from '../../../settings/settings.ts'
import { ChangesError, type ReviewFiles, reviewFiles } from './changes.ts'
import type { Git } from './diff.ts'
import { type FileReview, type Lines, type Review, checkOf, reviewOf, reviewedFlags, worktreeLines } from './flags.ts'
import { type Marker, sigOf } from './viewed.ts'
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

export async function withReview<F extends { path: string }>(of: Marker, files: readonly F[], sig: (path: string) => Promise<string>, lines: Lines, isFromBase?: (f: F) => boolean): Promise<Flagged<F>> {
  if (!isFlagsOn()) return { review: null, files: [...files] }
  const { review, files: byPath } = await reviewOf(checkOf(FLAGS, of), files, sig, lines, reviewedFlags(VIEWED, of))
  return {
    review,
    files: files.map(f => {
      const r = byPath.get(f.path) ?? { isChecked: false, flags: [] }
      return { ...f, review: isFromBase?.(f) ? { ...r, isChecked: true } : r }
    }),
  }
}

export const worktreeReview = <F extends { path: string }>(of: Marker, root: string, files: readonly F[]) => withReview(of, files, p => sigOf(root, p), worktreeLines(root))

export async function uncheckedOf(git: Git, of: Marker, cwd: string): Promise<string[]> {
  const { root, paths } = await ownFiles(git, cwd)
  const check = checkOf(FLAGS, of)
  const out: string[] = []
  for (const p of paths) if (!check || check.files[p] !== (await sigOf(root, p))) out.push(p)
  return out
}
