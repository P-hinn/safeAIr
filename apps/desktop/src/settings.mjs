import { existsSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const keys = ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY']
const ollama = 'http://127.0.0.1:11434'

// No credentials in the renderer's settings response, environment files or logs.
// Keys are optional. The first launch never needs access to a keychain.
export function settingsStore(directory, vault) {
  const file = join(directory, 'connections.json')
  let saved = {}
  let unreadable = false
  if (existsSync(file)) {
    try {
      const config = JSON.parse(readFileSync(file, 'utf8'))
      const data = {}
      if (config.ollama === true) data.OLLAMA_URL = ollama
      for (const key of keys) {
        if (config[key]) data[key] = vault.decryptString(Buffer.from(config[key], 'base64'))
      }
      saved = data
    } catch {
      unreadable = true
    }
  }
  const startup = { ...saved }
  const describe = () => ({
    ollama: !!saved.OLLAMA_URL, openai: !!saved.OPENAI_API_KEY, anthropic: !!saved.ANTHROPIC_API_KEY,
    pending: [...keys, 'OLLAMA_URL'].some(key => startup[key] !== saved[key]), unreadable
  })

  async function handle(request) {
    if (request.method === 'GET') return Response.json(describe())
    if (request.method !== 'PUT' || !request.headers.get('content-type')?.startsWith('application/json')) {
      return new Response(null, {status:405})
    }
    const input = await request.json().catch(() => null)
    if (typeof input?.ollama !== 'boolean') return new Response(null, {status:400})
    if (unreadable && input.reset !== true) return new Response(null, {status:409})
    const update = {}
    const stored = {ollama: input.ollama}
    if (input.ollama) update.OLLAMA_URL = ollama
    try {
      for (const key of keys) {
        const value = input[key] === undefined ? saved[key] : input[key]
        if (value === null || value === undefined) continue
        if (typeof value !== 'string' || !/^[!-~]{1,2048}$/.test(value)) return new Response(null, {status:400})
        if (!vault.isEncryptionAvailable()) return new Response(null, {status:503})
        stored[key] = vault.encryptString(value).toString('base64')
        update[key] = value
      }
      const tmp = file + '.tmp'
      writeFileSync(tmp, JSON.stringify(stored), {mode:0o600})
      renameSync(tmp, file)
    } catch {
      rmSync(file + '.tmp', {force:true})
      return new Response(null, {status:503})
    }
    unreadable = false
    saved = update
    return Response.json(describe())
  }

  return {startup, handle}
}
