const upper = s => s.replace(/[a-z](?!.*[a-z])/, c => c.toUpperCase())

/** @type {[string, (path: string) => string][]} */
export const SPELLINGS = [
  ['as it is', p => p],
  ['// first', p => `/${p}`],
  ['// after v1', p => p.replace('/v1/', '/v1//')],
  ['// last', p => p.replace(/\/([^/]*)$/, '//$1')],
  ['%2F after v1', p => p.replace('/v1/', '/v1%2F')],
  ['%2F last', p => p.replace(/\/([^/]*)$/, '%2F$1')],
  ['%2f everywhere', p => `/${p.slice(1).replaceAll('/', '%2f')}`],
  ['trailing /', p => `${p}/`],
  ['trailing %2F', p => `${p}%2F`],
  ['upper case', p => p.toUpperCase()],
  ['one letter upper', upper],
  ['one letter escaped', p => p.replace(/[a-z](?!.*[a-z])/, c => `%${c.charCodeAt(0).toString(16)}`)],
  ['/./', p => p.replace('/v1/', '/v1/./')],
  ['/../', p => p.replace('/v1/', '/v1/health/../')],
  ['/%2e%2e/', p => p.replace('/v1/', '/v1/health/%2e%2e/')],
  ['backslash', p => p.replace('/v1/', '/v1\\')],
  ['trailing ;', p => `${p};a=b`],
  ['trailing %00', p => `${p}%00`],
  ['trailing %20', p => `${p}%20`],
  ['whole URL', p => `http://localhost${p}`],
  ['bad escape', p => `${p}%zz`],
]
