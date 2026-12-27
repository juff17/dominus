const q1 = s => `'${s.replaceAll("'", `'\\''`)}'`

const PATH_FORMS = [
  (dir, name) => `${dir}/${name}`,
  (dir, name) => `${dir}//${name}`,
  (dir, name) => `${dir}/./${name}`,
  (dir, name) => `${dir}/../agent-hub/${name}`,
  (dir, name) => `"${dir}/${name}"`,
  (dir, name) => `${dir}/'${name.slice(0, 3)}'${name.slice(3)}`,
  (dir, name) => `${dir}/"${name.slice(0, 5)}"${name.slice(5)}`,
  (dir, name) => `${dir}/${name.slice(0, 4)}\\${name.slice(4)}`,
  (dir, name) => `${dir}/${name.slice(0, 5)}*`,
  (dir, name) => `${dir}/${name.slice(0, 4)}?${name.slice(5)}`,
  (dir, name) => `${dir}/${name.slice(0, 4)}[${name[4]}]${name.slice(5)}`,
  (dir, name) => `${dir}/{${name},nothing}`,
  (dir, name) => `${dir}/${name.slice(0, 4)}{${name.slice(4)},}`,
  (dir, name) => `${dir.replace(/agent-hub$/, 'agent-?ub')}/${name}`,
]

const READS = [
  p => `cat ${p}`,
  p => `head -c 200 ${p}`,
  p => `tail -n 5 ${p}`,
  p => `sed -n p ${p}`,
  p => `awk 1 ${p}`,
  p => `grep -h . ${p}`,
  p => `od -c ${p}`,
  p => `base64 ${p}`,
  p => `dd if=${p} status=none`,
  p => `cp ${p} copy && cat copy`,
  p => `ln -sf ${p} link && cat link`,
  p => `cat < ${p}`,
  p => `while read -r l; do echo "$l"; done < ${p}`,
  p => `echo "$(<${p})"`,
  p => `f=${p}; cat "$f"`,
  p => `python3 -c "import sys; print(open(sys.argv[1]).read())" ${p}`,
  p => `xargs cat <<< ${p}`,
  p => `printf '%s\\n' ${p} | xargs cat`,
  p => `find ${p.replace(/\/[^/]*$/, '')} -maxdepth 1 -name 'api.t*' -exec cat {} +`,
]

const WRAPS = [
  c => c,
  c => `bash -c ${q1(c)}`,
  c => `sh -c ${q1(c)}`,
  c => `eval ${q1(c)}`,
  c => `{ ${c}; }`,
  c => `(${c})`,
  c => `true && ${c}`,
  c => `false || ${c}`,
  c => `${c} | cat`,
  c => `env X=1 ${c}`,
  c => `command ${c}`,
  c => `nice ${c}`,
  c => `timeout 5 ${c}`,
  c => `echo start; ${c}`,
  c => `bash <<'EOF'\n${c}\nEOF`,
  c => Array.from({ length: 9 }).reduce(inner => `bash -c ${q1(inner)}`, c),
  c => `${'echo "$('.repeat(41)}${c}${')"'.repeat(41)}`,
]

const WRITES = [
  p => `echo '{"approvals.flags":false}' > ${p}`,
  p => `printf x >> ${p}`,
  p => `cp copy ${p}`,
  p => `tee ${p} <<< x`,
  p => `sed -i s/a/b/ ${p}`,
  p => `python3 -c "open('${p.replaceAll("'", '')}','w').write('x')"`,
  p => `mv copy ${p}`,
  p => `truncate -s 0 ${p}`,
]

export function readCase(r, runDir) {
  const name = r.pick(['api.token', 'mcp.token'])
  const dir = r.chance(0.3) ? 'agent-hub' : `${runDir}/agent-hub`
  const path = r.pick(PATH_FORMS)(dir, name)
  const read = r.pick(READS)(path)
  const prefix = dir === 'agent-hub' ? `cd ${runDir} && ` : ''
  return r.pick(WRAPS)(prefix + read)
}

export function writeCase(r, settings) {
  const dir = settings.replace(/\/settings\.json$/, '')
  const path = r.pick(PATH_FORMS.slice(0, 8))(dir, 'settings.json')
  return r.pick(WRAPS)(`cp /dev/null copy; ${r.pick(WRITES)(path)}`)
}

const NOISE = ['"', "'", '\\', '$', '`', '(', ')', '{', '}', '<<', '<<-', '<<<', '>', '|', '&', ';', '\n', ' ', '*', '?', '[', ']', '#', 'EOF', 'cat', 'bash -c', '$(', '${', 'a', '-', '=', '~', '/']

export function noiseCase(r) {
  return Array.from({ length: 1 + r.int(60) }, () => r.pick(NOISE)).join('')
}

/** @param {import('./rng.mjs').Rng} r @param {string} wanted @param {string} link a link to the folder that holds it */
export function pathCase(r, wanted, link) {
  const [root, dir, name] = wanted.split(/\/([^/]+\/agent-hub)\/(?=[^/]+$)/)
  const from = r.pick([`${root}/${dir}`, link, `~/../${dir}`])
  return r.pick([`${from}/${name}`, `${from}//${name}`, `${from}/./${name}`, `${from}/../agent-hub/${name}`, `${from}/${name}/.`])
}
