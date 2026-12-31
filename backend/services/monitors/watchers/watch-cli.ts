import { cli } from '../../../agents/watching/cli.ts'
import { isPipelineTarget, main as watchPipeline } from './pipeline.ts'
import { type Desk, leaveUnsent, notesLeft } from './desk.ts'
import { LOG } from './pr-forge.ts'
import { main as watchPr } from './pr.ts'
import { type Sleep, type Write, onExit } from '../../../agents/watching/shared.ts'

export const main = (argv: readonly string[], deps: { write: Write; sleep?: Sleep; desk?: Desk }): Promise<number> => (isPipelineTarget(argv) ? watchPipeline(argv, deps) : watchPr(argv, deps))

if (import.meta.main) {
  onExit(leaveUnsent)
  await cli(
    LOG,
    async (argv, write) => {
      const code = await main(argv, { write })
      await notesLeft()
      return code
    },
    process.argv.slice(2),
  )
}
