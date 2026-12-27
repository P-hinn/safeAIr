import Fastify from 'fastify'
import cors from '@fastify/cors'
import proxy from '@fastify/http-proxy'
import { config, type UpstreamService } from './config.js'
import { hasValidSession, protectionConfigured } from './auth.js'
import { getMonitoringSnapshot, isHealthy } from './monitoring.js'
import { registerApiDocumentation } from './swagger.js'

export async function buildGateway(services: UpstreamService[] = config.services, logger = false) {
  const app = Fastify({ logger, bodyLimit: 21 * 1024 * 1024 })

  await app.register(cors, {
    origin: config.corsOrigins,
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'DELETE']
  })

  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet, noimageindex')
    reply.header('X-Content-Type-Options', 'nosniff')
    reply.header('Cache-Control', 'no-store')

    const path = request.url.split('?')[0]
    if (path === '/ready') return

    if (!protectionConfigured()) {
      return reply.code(503).send({
        error: 'protection_not_configured',
        message: 'SITE_PASSWORD (mind. 12 Zeichen) und SESSION_SECRET (mind. 32 Zeichen) müssen konfiguriert sein.'
      })
    }

    if (!hasValidSession(request.headers.cookie)) {
      return reply.code(401).send({ error: 'authentication_required' })
    }
  })

  await registerApiDocumentation(app)

  // Deliberately minimal and unauthenticated so App Platform can check the
  // container without exposing platform or dependency details.
  app.get('/ready', async () => ({ status: 'ok', service: 'gateway' }))

  // Proxy-Routen: /api/<service>/* -> <service-url>/*
  for (const svc of services) {
    await app.register(proxy, {
      upstream: svc.url,
      prefix: svc.prefix,
      rewritePrefix: '',
      replyOptions: {
        rewriteRequestHeaders: (_request, headers) => {
          const { cookie, authorization, ...upstreamHeaders } = headers
          return upstreamHeaders
        }
      }
    })
  }

  // Aggregierter Health-Check
  app.get('/health', async () => {
    const statuses: Record<string, { status: string }> = {}

    await Promise.all(
      services.map(async (svc) => {
        try {
          const res = await fetch(`${svc.url}/health`, {
            signal: AbortSignal.timeout(3000)
          })
          const payload = await res.json().catch(() => null)
          statuses[svc.name] = { status: res.ok && isHealthy(payload) ? 'ok' : 'degraded' }
        } catch {
          statuses[svc.name] = { status: 'down' }
        }
      })
    )

    const allOk = Object.values(statuses).every((s) => s.status === 'ok')
    return { status: allOk ? 'ok' : 'degraded', service: 'gateway', services: statuses }
  })

  // /monitoring bleibt als Alias für bestehende Gateway-Clients erhalten.
  for (const path of ['/api/monitoring', '/monitoring']) {
    app.get(path, async () => getMonitoringSnapshot(services))
    app.post(path + '/refresh', async () => getMonitoringSnapshot(services, true))
  }
  return app
}
