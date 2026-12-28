import Fastify from 'fastify'
import cors from '@fastify/cors'
import proxy from '@fastify/http-proxy'
import { config, type UpstreamService } from './config.js'
import { hasValidSession, protectionConfigured } from './auth.js'
import { createMonitoring, healthStatus, MONITOR_INTERVAL_MS } from './monitoring.js'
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
        // Nur Transportfehler abfangen. Fachliche Antworten der Dienste
        // (z. B. ein Versionskonflikt) müssen unverändert beim Client ankommen.
        onError: (reply, { error }) => {
          const timeout = 'statusCode' in error && error.statusCode === 504
          reply.code(timeout ? 504 : 503).send({
            error: timeout ? 'upstream_timeout' : 'upstream_unavailable',
            message: timeout ? 'Der Dienst hat nicht rechtzeitig geantwortet.' : 'Der Dienst ist momentan nicht erreichbar.'
          })
        },
        rewriteRequestHeaders: (_request, headers) => {
          const { cookie, authorization, ...upstreamHeaders } = headers
          return upstreamHeaders
        }
      }
    })
  }

  // Nur zeitgleich laufende Dienstabfragen teilen. Die Authentifizierung
  // bleibt pro Anfrage, der nächste Abruf erhält einen neuen Messwert.
  async function checkHealth() {
    const statuses: Record<string, { status: string }> = {}

    await Promise.all(services.map(async svc => {
      statuses[svc.name] = { status: await healthStatus(svc) }
    }))

    const allOk = Object.values(statuses).every((s) => s.status === 'ok')
    return { status: allOk ? 'ok' : 'degraded', service: 'gateway', services: statuses }
  }
  let healthInFlight: ReturnType<typeof checkHealth> | undefined
  app.get('/health', async () => {
    healthInFlight ??= checkHealth().finally(() => { healthInFlight = undefined })
    return healthInFlight
  })

  const snapshot = createMonitoring(services)
  let timer: ReturnType<typeof setInterval> | undefined
  app.addHook('onListen', async () => {
    const refresh = () => { void snapshot(true).catch(error => app.log.error(error, 'Monitoring fehlgeschlagen')) }
    refresh()
    timer = setInterval(refresh, MONITOR_INTERVAL_MS)
    timer.unref()
  })
  app.addHook('onClose', async () => { clearInterval(timer) })

  // /monitoring bleibt als Alias für bestehende Gateway-Clients erhalten.
  for (const path of ['/api/monitoring', '/monitoring']) {
    app.get(path, async () => snapshot())
    app.post(path + '/refresh', async () => snapshot(true))
  }
  return app
}
