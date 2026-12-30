// The only network route from the offline test container is the local API.
import { createConnection, createServer } from 'node:net'
import { spawn } from 'node:child_process'

const api = { host: '127.0.0.1', port: 57481 }
const socket = { path: process.argv[2] }
const command = process.argv.slice(3)
const guest = command.length > 0
createServer(client => {
  const backend = createConnection(guest ? socket : api)
  const close = () => { client.destroy(); backend.destroy() }
  for (const stream of [client, backend]) {
    stream.on('error', close)
    stream.on('close', close)
  }
  backend.pipe(client).pipe(backend)
}).listen(guest ? api : socket, () => {
  if (guest) {
    spawn(command[0], command.slice(1), { stdio: 'inherit' })
      .on('exit', code => process.exit(code ?? 1))
  }
})
