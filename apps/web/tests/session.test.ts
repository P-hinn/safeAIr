import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionToken, safeNextPath, SESSION_DURATION_SECONDS, verifySessionToken } from '../server/utils/site-auth'

afterEach(() => vi.unstubAllEnvs())

describe('Browser-Sitzung', () => {
  it('behält interne Sprungziele mit Suchparametern bei', () => {
    expect(safeNextPath('/process-map?process=cs&step=mail#panel')).toBe('/process-map?process=cs&step=mail#panel')
  })
  it.each(['//other.example', '/%2fother.example', '/%5Cother.example', '/x/../login', '/auth/login', '/x/..//other.example', '/%'])('verwirft ungültige Ziele (%s)', value => {
    expect(safeNextPath(value)).toBe('/')
  })
  it('nimmt nur gültige, nicht abgelaufene Sitzungen an', () => {
    vi.stubEnv('SITE_PASSWORD', 'a'.repeat(16))
    vi.stubEnv('SESSION_SECRET', 'b'.repeat(32))
    const token = createSessionToken()
    expect(verifySessionToken(token)).toBe(true)
    expect(verifySessionToken(token + '.')).toBe(false)
    expect(verifySessionToken(createSessionToken(Date.now() - SESSION_DURATION_SECONDS * 1000))).toBe(false)
  })
})
