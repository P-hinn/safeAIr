import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'

export const origin = 'safair://local'

export function localUrl(url) {
  try {
    const uri = new URL(url)
    return uri.protocol === 'safair:' && uri.host === 'local' && !uri.username && !uri.password
  } catch {
    return false
  }
}

const media = new Map([
  ['.css', 'text/css'], ['.js', 'text/javascript'], ['.json', 'application/json'],
  ['.woff', 'font/woff'], ['.woff2', 'font/woff2'], ['.ttf', 'font/ttf'],
  ['.eot', 'application/vnd.ms-fontobject'], ['.svg', 'image/svg+xml'], ['.png', 'image/png']
])

export function page(html) {
  const sources = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)]
    .map(([, text]) => "'sha256-" + createHash('sha256').update(text).digest('base64') + "'")
  return new Response(html, { headers: {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'content-security-policy': [
      "default-src 'self'", "script-src 'self' " + sources.join(' '),
      "style-src 'self' 'unsafe-inline'", "font-src 'self' data:", "img-src 'self' data: blob:",
      "media-src 'self' blob:", "worker-src 'self' blob:", "connect-src 'self'",
      "object-src 'none'", "frame-src 'none'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'"
    ].join('; ')
  }})
}

export async function desktopResponse(request, {gateway, web, settings}) {
  if (!localUrl(request.url)) return new Response(null, {status:403})
  const { pathname } = new URL(request.url)
  if (pathname === '/_desktop/settings') return settings.handle(request)
  if (/^\/(?:api\/|docs(?:\/|$)|health$|ready$|openapi\.json$)/.test(pathname)) {
    return gateway.request(request)
  }
  if (request.method !== 'GET') return new Response(null, {status:405})
  if (/^\/(?:[a-z-]+\/?)?$/.test(pathname)) return page(await readFile(join(web, 'index.html'), 'utf8'))
  const type = media.get(extname(pathname))
  if (type && /^\/_nuxt\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+$/.test(pathname)) {
    try {
      return new Response(await readFile(join(web, pathname)), {
        headers:{'content-type': type, 'x-content-type-options':'nosniff'}
      })
    } catch { /* Missing asset, never serve the SPA in its place. */ }
  }
  return new Response(null, { status: 404 })
}
