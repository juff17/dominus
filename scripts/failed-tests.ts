import { relative } from 'node:path'
import type { TestEvent } from 'node:test/reporters'

const isParent = (error: unknown): boolean => error instanceof Error && 'failureType' in error && error.failureType === 'subtestsFailed'

export default async function* failedTests(source: AsyncIterable<TestEvent>): AsyncGenerator<string> {
  for await (const { type, data } of source) {
    if (type !== 'test:fail' || data.skip !== undefined || data.todo !== undefined || isParent(data.details.error)) continue
    const file = data.file ? relative(process.cwd(), data.file) : ''
    const name = data.name.replace(/\s+/g, ' ')
    yield `  ✖ ${name}${file && !name.endsWith(file) ? ` (${file})` : ''}\n`
  }
}
