import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Resvg } from '@resvg/resvg-js'
import { siteIcon } from '../../web/shared/icon.ts'
import { notices } from './notices.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const staging = join(root, '.stage')
const manifest = path => JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'))
const {name, productName, description, main, version, author} = manifest(root)

const env = { ...process.env, NUXT_TELEMETRY_DISABLED: '1', SAFAIR_DESKTOP_BUILD: '1' }
for (const key of Object.keys(env)) {
  if (key.startsWith('NUXT_PUBLIC_') || key.startsWith('NITRO_') || key === 'NODE_ENV') delete env[key]
}

function npm(cwd, ...args) {
  execFileSync(process.execPath, [process.env.npm_execpath, ...args], {cwd, env, stdio: 'inherit'})
}

// Copy only tracked inputs needed at runtime. In particular no server routes,
// environment files, sessions, databases or local build output from the web app.
function stage(name, source, paths) {
  const dest = join(staging, name)
  rmSync(dest, {recursive: true, force: true})
  mkdirSync(dest, {recursive: true})
  for (const file of ['package.json', 'package-lock.json', ...paths]) {
    cpSync(join(root, source, file), join(dest, file), {
      recursive: true,
      filter: file => !/(^|[\\/])(\.env.*|\.DS_Store|node_modules)$/.test(file)
    })
  }
  return dest
}

if (!process.argv.includes('--skip-python')) await import('./python.mjs')
if (!existsSync(join(staging, 'runtime/server.py'))) throw Error('Run npm run prepare:app first.')

const web = stage('web', '../web', ['app', 'public', 'shared', 'nuxt.config.ts', 'tsconfig.json'])
npm(web, 'ci', '--no-fund', '--no-audit')
npm(web, 'exec', '--offline', '--', 'nuxt', 'generate')
const app = stage('app', '../../services/gateway', ['src', 'tsconfig.json'])
npm(app, 'ci', '--no-fund', '--no-audit')
npm(app, 'run', 'build')
npm(app, 'prune', '--omit=dev', '--no-fund', '--no-audit')
const {dependencies} = manifest(app)
writeFileSync(join(app, 'package.json'), JSON.stringify({name, productName, description, main, version, author, type:'module', dependencies}, null, 2))
rmSync(join(app, 'src'), {recursive:true, force:true})
cpSync(join(root, 'src'), join(app, 'src'), {recursive:true, filter: path => !path.endsWith('.py')})
cpSync(join(web, '.output/public'), join(app, 'www'), {recursive:true})
notices(staging)
const html = readFileSync(join(app, 'www/index.html'), 'utf8')
if (html.includes('http://localhost:8080') || !html.includes('desktop:true')) throw Error('Expected the desktop SPA with local API.')

const svg = decodeURIComponent(siteIcon.split(',')[1])
const icon = new Resvg(svg, {fitTo: {mode:'width', value:1024}}).render()
writeFileSync(join(staging, 'icon.png'), icon.asPng())
