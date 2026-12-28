import assert from 'node:assert/strict'
import { request } from 'playwright'
import { checkDocumentation } from './documentation.ts'

// Nur in der lokalen Testinstallation aus stack.sh.
const { readme, commands, links } = checkDocumentation()

const web = process.env.SMOKE_URL
const api = process.env.NUXT_PUBLIC_API_BASE
const password = process.env.SITE_PASSWORD
assert.ok(web && api && password && [web, api].every(origin => /^http:\/\/127\.0\.0\.1:\d+$/.test(origin)))
const http = await request.newContext({ maxRedirects: 0 })
try {
  assert.equal((await http.get(api + '/ready')).status(), 200)
  assert.equal((await http.get(api + '/health')).status(), 401)
  const login = await http.post(web + '/auth/login', { form: { password } })
  assert.equal(login.status(), 303)
  const response = await http.get(api + '/openapi.json')
  assert.equal(response.status(), 200)
  const { paths }: { paths: Record<string, object> } = await response.json()
  const operations = new Set(Object.entries(paths).flatMap(([path, item]) =>
    Object.keys(item).filter(method => /^(get|post|put|delete|patch)$/.test(method)).map(method => method.toUpperCase() + ' ' + path)))
  const published = new Set<string>()
  for (const [, methods, path] of readme.matchAll(/^\| ([^|]+) \| `(\/[^\s`]+)` \|/gm)) {
    for (const [, method] of methods!.matchAll(/`(GET|POST|DELETE|PUT|PATCH)`/g)) published.add(method + ' ' + path)
  }
  assert.deepEqual(published, operations, 'API-Tabelle in der README mit /openapi.json abgleichen')
  console.log('Dokumentation geprüft ·', links, 'lokale Verweise,', operations.size, 'API-Operationen und', commands, 'Testbefehle')
} finally {
  await http.dispose()
}
