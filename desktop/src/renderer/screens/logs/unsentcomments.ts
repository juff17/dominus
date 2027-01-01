import { useState } from 'preact/hooks'
import { ask } from '../../api.ts'
import { useSync } from '../../effects.ts'
import { guardLeaving } from '../../leaving.ts'
import { countWhileSending } from '../../unsent.ts'

export const NEW_COMMENT = ''
export const isUnder = (place: string, path: string): boolean => path !== '' && (place === path || place.startsWith(`${path}/`))

const countSent = countWhileSending('sending your comment')
type WhileSending = <T>(id: string, work: () => Promise<T>) => Promise<T>
export function useUnsentComments(comment: string | undefined, replies: Readonly<Record<string, string | null>>): { hasComment: boolean; whileSending: WhileSending } {
  const [onWay, setOnWay] = useState<ReadonlySet<string>>(new Set())
  const isUnsent = (id: string, text: string | null | undefined): boolean => Boolean(text?.trim()) && !onWay.has(id)
  const hasComment = isUnsent(NEW_COMMENT, comment)
  const hasReply = Object.entries(replies).some(([id, text]) => isUnsent(id, text))
  const question = [...(hasComment ? ['comment'] : []), ...(hasReply ? ['reply'] : [])].join(' or your ')
  useSync(() => {
    guardLeaving(question ? () => ask(`Leave without sending your ${question}?`, 'Leave', true) : null)
    return () => guardLeaving(null)
  }, [question])
  const whileSending: WhileSending = async (id, work) => {
    setOnWay(was => new Set([...was, id]))
    try {
      return await countSent(work)
    } finally {
      setOnWay(was => new Set([...was].filter(x => x !== id)))
    }
  }
  return { hasComment, whileSending }
}
