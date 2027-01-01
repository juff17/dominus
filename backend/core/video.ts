const MP4_BRAND = /^(?:isom|iso[2-9]|mp4[12]|avc1|M4V |MSNV|dash)$/
const EBML = '\x1aE\xdf\xa3'
const DOCTYPE_WITHIN = 64
const NAMED = /\.(?:mp4|webm)$/i

const latin = (data: Uint8Array, from: number, to: number): string => String.fromCharCode(...data.subarray(from, to))

export function videoType(data: Uint8Array): 'video/mp4' | 'video/webm' | null {
  if (latin(data, 4, 8) === 'ftyp' && MP4_BRAND.test(latin(data, 8, 12))) return 'video/mp4'
  return latin(data, 0, 4) === EBML && latin(data, 4, DOCTYPE_WITHIN).includes('webm') ? 'video/webm' : null
}

export const isVideoName = (path: string): boolean => NAMED.test(path)

export function shotsWord(paths: readonly string[]): 'Screenshots' | 'Videos' | 'Screenshots and videos' {
  const videos = paths.filter(isVideoName).length
  return !videos ? 'Screenshots' : videos === paths.length ? 'Videos' : 'Screenshots and videos'
}
