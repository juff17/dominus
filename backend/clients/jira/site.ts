import { siteUrl } from './jira.ts'

export function siteHost(site: string): string {
  const url = siteUrl(site)
  return URL.canParse(url) ? new URL(url).host : ''
}
