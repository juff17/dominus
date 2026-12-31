import { cli } from '../../../agents/watching/cli.ts'
import { isPipelineTarget, main as watchPipeline } from './pipeline.ts'
import { LOG } from './pr-forge.ts'
import { main as watchPr } from './pr.ts'
import type { Sleep, Write } from '../../../agents/watching/shared.ts'

export const main = (argv: readonly string[], deps: { write: Write; sleep?: Sleep }): Promise<number> => (isPipelineTarget(argv) ? watchPipeline(argv, deps) : watchPr(argv, deps))

if (import.meta.main) await cli(LOG, (argv, write) => main(argv, { write }), process.argv.slice(2))
