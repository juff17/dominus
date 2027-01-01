import { compareVersions, isNewer, parseVersion } from '../../../backend/release/layout.ts'

export const Meeting = { Same: 'same', Replace: 'replace', Differs: 'differs', Newer: 'newer', NewCode: 'newCode' } as const
export type Meeting = (typeof Meeting)[keyof typeof Meeting]

export type AppSide = { build: string; api: number; inUse: string; isCheckout: boolean; code: string; startedOn: string; hasReplaced: boolean }
export type BackendSide = { build: string; api: number; code?: string }

type Row = [Meeting, (app: AppSide, backend: BackendSide) => boolean]

const isBackendNewer = (app: AppSide, backend: BackendSide): boolean => compareVersions(backend.build, app.build) > 0
const isBackendOlder = (app: AppSide, backend: BackendSide): boolean => compareVersions(backend.build, app.build) < 0
const hasCodeMoved = ({ code, startedOn }: AppSide, backend: BackendSide): boolean => code !== '' && (startedOn !== code || backend.code !== code)

const TABLE: readonly Row[] = [
  [Meeting.Same, (app, backend) => !app.build || !backend.build],
  [Meeting.Newer, (app, backend) => isBackendNewer(app, backend) && backend.api === app.api],
  [Meeting.Differs, isBackendNewer],
  [Meeting.NewCode, (app, backend) => app.isCheckout && (isBackendOlder(app, backend) || hasCodeMoved(app, backend))],
  [Meeting.Newer, app => !app.isCheckout && isNewer(app.inUse, app.build)],
  [Meeting.Replace, (app, backend) => parseVersion(backend.build) !== null && isBackendOlder(app, backend) && app.inUse === app.build && !app.hasReplaced],
  [Meeting.Differs, isBackendOlder],
]

export const meet = (app: AppSide, backend: BackendSide): Meeting => TABLE.find(([, isSo]) => isSo(app, backend))?.[0] ?? Meeting.Same
