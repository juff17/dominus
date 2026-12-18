type Asked = { permission: string; url: string; isMainFrame: boolean; kinds: readonly string[] | undefined; own: string; isOn: boolean }

export const isMicAllowed = ({ permission, url, isMainFrame, kinds, own, isOn }: Asked): boolean =>
  isOn && permission === 'media' && isMainFrame && url.split('#')[0] === own && kinds !== undefined && kinds.length > 0 && kinds.every(k => k === 'audio')
