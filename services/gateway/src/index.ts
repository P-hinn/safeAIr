import { buildGateway } from './app.js'
import { config } from './config.js'
import { startMonitoring } from './monitoring.js'

const app = await buildGateway(config.services, true)
startMonitoring(config.services)

try {
  await app.listen({ port: config.port, host: '0.0.0.0' })
} catch (err) {
  app.log.error(err)
  process.exit(1)
}
