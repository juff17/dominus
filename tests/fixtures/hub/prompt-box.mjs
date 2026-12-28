import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'

const [server, pidFile, draft = ''] = process.argv.slice(2)
const RULE = '─'.repeat(60)
const start = () => spawn(process.execPath, [server], { stdio: 'ignore' })
let child = start()
let typed = draft
let said = 'working'
const draw = () => process.stdout.write(`\x1b[2J\x1b[H● ${said}\r\n\r\n${RULE}\r\n❯ ${typed}\r\n${RULE}\r\n  auto mode on\r\n`)

process.on('exit', () => child.kill())
for (const signal of ['SIGHUP', 'SIGTERM']) process.on(signal, () => process.exit(0))
process.stdin.setRawMode(true)
process.stdin.on('data', data => {
  for (const key of data.toString()) {
    if (key !== '\r') typed += key
    else {
      const [, name] = /^\/mcp reconnect (\S+)$/.exec(typed) ?? []
      said = name ? `Reconnected to ${name}` : `sent: ${typed}`
      typed = ''
      if (name) {
        child.kill()
        child = start()
      }
    }
  }
  draw()
})
draw()
writeFileSync(pidFile, String(process.pid))
