import * as z from 'zod'
import type { Api } from '../../../server/endpoint.ts'

const DictationState = z.object({
  isOn: z.boolean(),
  model: z.object({
    state: z.enum(['missing', 'downloading', 'unpacking', 'ready', 'failed']),
    percent: z.int().min(0).max(100),
    err: z.string().describe('Why the last download failed'),
  }),
}).meta({ id: 'DictationState' })

const DictationText = z.object({
  text: z.string(),
  isLoud: z.boolean().describe('The microphone is so loud that the sound is distorted'),
  isFull: z.boolean().describe('It reached 15 minutes, so audio since then was left out'),
}).meta({ id: 'DictationText' })

const tag = 'Dictation'

export const DICTATION_API = {
  'GET /v1/dictation': {
    id: 'getDictation', scope: 'read', tag,
    dependsOn: ['dictation'],
    summary: "Whether dictation is on, and its speech model's state",
    replies: { 200: { says: 'The state', schema: DictationState } },
  },
  'POST /v1/dictation/model': {
    id: 'installSpeechModel', scope: 'admin', tag,
    summary: "Download the speech model, if it isn't installed",
    description: 'Answers at once. Read the progress from GET /v1/dictation.',
    replies: { 202: { says: 'The state as the download starts', schema: DictationState } },
    refuses: [409],
  },
  'POST /v1/dictation/sessions': {
    id: 'startDictation', scope: 'act', tag,
    summary: 'Start a dictation, ending any other',
    description: 'Refused with 409 `dictation-off` while Settings has it off, and `no-model` before the model is installed. One with no audio for 30 seconds ends by itself.',
    replies: { 201: { says: 'Started', schema: z.object({ id: z.string() }) } },
    refuses: [409],
  },
  'DELETE /v1/dictation/sessions/{dictationId}': {
    id: 'cancelDictation', scope: 'act', tag,
    summary: 'Throw a dictation away',
    replies: { 204: { says: 'Gone' } },
  },
  'POST /v1/dictation/sessions/{dictationId}/audio': {
    id: 'addDictationAudio', scope: 'act', tag,
    summary: 'Add the next piece of audio, and read the words heard so far',
    description: 'The words can still change until the dictation is finished. Send one piece at a time, in order. Audio past 15 minutes is left out, and `isFull` says so. Finish then, to keep the words. Nothing is written to disk or logged.',
    takes: ['audio/l16'],
    replies: { 200: { says: 'The words so far', schema: DictationText } },
    refuses: [404, 409, 415, 502],
  },
  'POST /v1/dictation/sessions/{dictationId}/finish': {
    id: 'finishDictation', scope: 'act', tag,
    summary: 'End a dictation and read its final words',
    replies: { 200: { says: 'The final words', schema: DictationText } },
    refuses: [404, 409, 502],
  },
} as const satisfies Api
