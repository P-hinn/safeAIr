import { spawn } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'

const secret = () => randomBytes(32).toString('hex')

// Inventory hints from the server edition refer to .env files, containers
// and package installs. A desktop user controls connections in Settings.
function desktopInventory(data) {
  for (const item of data.engines ?? data.providers ?? data.capabilities ?? []) {
    const id = item.id ?? item.name
    const state = item.sourceStatus ?? item.status
    if (state === 'ready' || state === 'manual') continue
    if (['ollama', 'provider-ollama'].includes(id)) {
      item.detail = 'Optional. Aktiviere Ollama in den lokalen Einstellungen und starte den Dienst auf diesem Gerät.'
    } else if (['llama-guard', 'moderation-service-llama-guard'].includes(id)) {
      item.detail = 'Optional. Aktiviere Ollama in den lokalen Einstellungen. Die Moderation benötigt das Modell llama-guard3 in Ollama.'
    } else if (/^(provider-)?(anthropic|openai)$/.test(id)) {
      if (state === 'not_configured') item.detail = 'Optional. Du kannst einen API-Schlüssel in den lokalen Einstellungen hinterlegen.'
    } else if (['not_configured', 'not_installed', 'planned'].includes(state) && !['promptfoo', 'garak'].includes(id)) {
      item.detail = 'Diese optionale Erweiterung ist in der Desktop-Version nicht enthalten.'
    }
  }
  return data
}

// Deliberately do not inherit API credentials, proxies, PYTHONPATH, virtual
// environments or tools installed in the user's shell.
export function runtimeEnv(directory, preferences) {
  const env = {
    PATH: process.platform === 'win32' ? join(process.env.SystemRoot, 'System32') : '', DATA_DIR: directory,
    OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '1', VECLIB_MAXIMUM_THREADS: '1',
    TLDEXTRACT_CACHE: join(directory, 'suffixes'),
    ...preferences
  }
  for (const key of ['SystemRoot', 'WINDIR', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR', 'LANG']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return env
}

export function startRuntime(runtime, directory, preferences = {}, diagnostic) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const windows = process.platform === 'win32'
  const executable = join(runtime, 'python', windows ? 'python.exe' : 'bin/python3.12')
  const args = ['-I', '-B', '-X', 'utf8', join(runtime, 'server.py')]
  if (diagnostic) args.push('--test-startup')
  const child = spawn(executable, args, {
    cwd: runtime, windowsHide: true, stdio: [windows ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    env: runtimeEnv(directory, preferences)
  })
  // Do not write requests, credentials or model inputs to disk. A failure
  // category alone is enough to identify missing components during packaging.
  let category = 'Start'
  const errors = createInterface({input: child.stderr})
  errors.on('line', line => {
    if (/^startup: (interpreter|services|assistant|language models|database|listener)$/.test(line)) diagnostic?.(line)
    const frame = line.match(/[/\\]([\w.-]+\.py)", line (\d+)/)
    if (frame) diagnostic?.('Python ' + frame[1] + ':' + frame[2])
    const error = line.match(/^(\w{1,40}Error):/)
    if (error) {
      category = error[1]
      diagnostic?.(category)
    }
  })
  const stopped = new Promise(resolve => child.once('close', resolve))
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(Error('Zeitüberschreitung beim Start der lokalen Dienste.'))
      child.kill()
    }, 180_000)
    child.once('error', error => {
      diagnostic?.('Startup ' + error.code)
      clearTimeout(timer)
      reject(Error('Die mitgelieferte Laufzeit konnte nicht gestartet werden.'))
    })
    child.once('close', (code, signal) => {
      diagnostic?.('Worker exit ' + (signal || code))
      clearTimeout(timer)
      reject(Error('Lokale Dienste wurden beendet (' + category + ').'))
    })
    const lines = createInterface({input: child.stdout})
    lines.once('line', line => {
      clearTimeout(timer)
      try {
        const {address} = JSON.parse(line)
        if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/[0-9a-f]{64}$/.test(address)) throw Error()
        resolve(address)
      } catch {
        reject(Error('Lokale Dienste konnten nicht initialisiert werden.'))
        child.kill()
      }
    })
  })
  function stop() {
    if (windows) child.kill()
    else child.stdin.end()
    return stopped
  }
  return {ready, stopped, stop}
}

export async function makeGateway(directory, address) {
  const { buildGateway } = await import(pathToFileURL(join(directory, 'dist/app.js')).href)
  const { config } = await import(pathToFileURL(join(directory, 'dist/config.js')).href)
  const services = config.services.map(service => ({...service, url: address + service.prefix.slice(4)}))
  process.env.SITE_PASSWORD = secret()
  process.env.SESSION_SECRET = secret()
  const gateway = await buildGateway(services)
  await gateway.ready()

  // Fastify's in-memory request interface has no externally reachable HTTP
  // listener. Only this process holds the session and the worker address.
  function headersFor(request) {
    const expiry = Buffer.from(String(Date.now() + 60_000)).toString('base64url')
    const signature = createHmac('sha256', process.env.SESSION_SECRET).update(expiry).digest('base64url')
    const out = {cookie: 'safair_session=' + expiry + '.' + signature}
    for (const key of ['content-type', 'idempotency-key']) {
      if (request.headers.has(key)) out[key] = request.headers.get(key)
    }
    return out
  }
  async function request(req) {
    const url = new URL(req.url)
    const limit = 21 * 1024 * 1024
    if (Number(req.headers.get('content-length')) > limit) return new Response(null, {status: 413})
    const payload = req.body ? Buffer.from(await req.arrayBuffer()) : undefined
    if (payload?.length > limit) return new Response(null, {status: 413})
    const response = await gateway.inject({
      method: req.method, url: url.pathname + url.search, headers: headersFor(req), payload
    })
    const headers = new Headers({'cache-control': 'no-store', 'x-content-type-options': 'nosniff'})
    for (const key of ['content-type', 'content-security-policy', 'location', 'content-disposition']) {
      if (response.headers[key]) headers.set(key, response.headers[key])
    }
    if (req.method === 'GET' && response.statusCode === 200 &&
        /^\/api\/(?:monitoring|[a-z-]+\/v1\/(?:engines|providers))$/.test(url.pathname)) {
      return Response.json(desktopInventory(response.json()), {headers})
    }
    const empty = req.method === 'HEAD' || [204, 205, 304].includes(response.statusCode)
    return new Response(empty ? null : response.rawPayload, {status: response.statusCode, headers})
  }
  return { request, close: () => gateway.close() }
}
