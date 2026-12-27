import { createReadStream, readFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { basename, join } from 'node:path'

const [site, build] = process.argv.slice(2)
const latest = JSON.parse(readFileSync(join(build, 'latest.json'), 'utf8'))
const tarball = basename(new URL(latest.url).pathname)
const answer = JSON.stringify({ ...latest, url: `https://localhost:8443/${tarball}` }, null, 2)

createServer({ key: readFileSync(join(site, 'key.pem')), cert: readFileSync(join(site, 'cert.pem')) }, (req, res) => {
  if (req.url === '/latest.json') res.end(answer)
  else if (req.url === '/install.sh' || req.url === `/${tarball}`) createReadStream(join(build, req.url)).pipe(res)
  else res.writeHead(404).end()
}).listen(8443)
