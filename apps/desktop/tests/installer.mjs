// Run on a clean native machine. Windows registers the real NSIS uninstaller,
// so exercise that installer only on a temporary GitHub-hosted runner.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const windows = process.platform === 'win32'
const smoke = fileURLToPath(new URL('./installed.mjs', import.meta.url))
const run = (binary, args, extra) => execFileSync(binary, args, {stdio:'inherit', ...extra})

function installMac(destination) {
  const image = resolve('release', 'safAIr-macOS-' + process.arch + '.dmg')
  const volume = join(destination, 'Volume')
  const app = join(destination, 'safAIr.app')
  run('hdiutil', ['verify', image])
  run('hdiutil', ['attach', image, '-readonly', '-nobrowse', '-mountpoint', volume])
  try {
    run('ditto', [join(volume, 'safAIr.app'), app])
  } finally {
    run('hdiutil', ['detach', volume])
  }
  run('codesign', ['--verify', '--deep', '--strict', app])
  return join(app, 'Contents', 'MacOS', 'safAIr')
}

function installWindows(destination) {
  if (process.env.RUNNER_ENVIRONMENT !== 'github-hosted') {
    throw Error('Run test:app with an installed executable outside of a disposable GitHub runner.')
  }
  const installer = resolve('release', 'safAIr-Windows-x64.exe')
  const folder = join(destination, 'safAIr')
  run(installer, ['/S', '/D=' + folder], {windowsVerbatimArguments:true})
  return join(folder, 'safAIr.exe')
}

const destination = mkdtempSync(join(tmpdir(), 'safAIr Installation '))
let executable
try {
  executable = windows ? installWindows(destination) : installMac(destination)
  if (!existsSync(executable)) throw Error('Installation failed: ' + executable)
  console.log('Installer finished. Starting installed application.')
  run(process.execPath, [smoke, executable])
} finally {
  // Never recursively delete a still-mounted volume or another installation.
  if (!existsSync(join(destination, 'Volume', 'safAIr.app'))) {
    rmSync(destination, {recursive:true, force:true, maxRetries:10, retryDelay:300})
  }
}
