import { app, BrowserWindow, dialog, Menu, protocol, safeStorage, session, shell } from 'electron'
import { appendFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { desktopResponse, localUrl, origin, page } from './protocol.mjs'
import { makeGateway, startRuntime } from './runtime.mjs'
import { settingsStore } from './settings.mjs'

const mac = process.platform === 'darwin'
const resources = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), '.stage')
const client = app.isPackaged ? app.getAppPath() : join(resources, 'app')
const web = join(client, 'www')
const background = app.commandLine.hasSwitch('safair-test-hidden')
const windows = new Set()
let worker
let gateway
let settings
let stopping = false
let opening = true

// Packaged GUI processes on Windows do not always have a console. Keep
// startup stages in the disposable test profile only, never provider data.
function diagnostic(stage) {
  if (!background) return
  try {
    appendFileSync(join(app.getPath('userData'), 'startup-test.log'), stage + '\n')
  } catch { /* The temporary profile may already be closing. */ }
}

app.setName('safAIr')
if (process.platform === 'win32') app.setAppUserModelId('org.safair.desktop')
protocol.registerSchemesAsPrivileged([{
  scheme: 'safair',
  privileges: { standard:true, secure:true, supportFetchAPI:true, corsEnabled:true, stream:true }
}])

function focusApp() {
  const window = [...windows][0]
  if (window) {
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  }
}

function openLink(url) {
  if (localUrl(url)) openWindow(url)
  else if (url.startsWith('https://')) {
    void shell.openExternal(url).catch(() => dialog.showErrorBox('safAIr', 'Der Link konnte nicht geöffnet werden.'))
  }
}

function openWindow(url) {
  const window = new BrowserWindow({
    title: 'safAIr', width: 1380, height: 900, minWidth: 720, minHeight: 540,
    show: false, backgroundColor: '#f9f8f3', autoHideMenuBar: !mac,
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      webSecurity: true, webviewTag: false, spellcheck: false, navigateOnDragDrop: false
    }
  })
  windows.add(window)
  window.on('closed', () => windows.delete(window))
  window.webContents.setWindowOpenHandler(({url}) => {
    openLink(url)
    return {action:'deny'}
  })
  window.webContents.on('will-navigate', (event, target) => {
    if (!localUrl(target)) event.preventDefault()
  })
  window.webContents.on('will-prevent-unload', event => {
    const choice = dialog.showMessageBoxSync(window, {
      type:'warning', message:'Ungespeicherte Änderungen verwerfen?',
      detail:'Bleibe in der App, um deine Änderungen zuerst zu sichern.',
      buttons:['In der App bleiben', 'Verwerfen'], defaultId:0, cancelId:0
    })
    if (choice === 1) event.preventDefault()
  })
  window.once('ready-to-show', () => { if (!background) window.show() })
  if (url) void window.loadURL(url)
  return window
}

function configureMenu() {
  const home = () => { if (!opening) openWindow(origin + '/') }
  const goBack = () => BrowserWindow.getFocusedWindow()?.webContents.navigationHistory.goBack()
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{role:'appMenu'}] : []),
    {label:'Datei', submenu:[
      {label:'Neues Fenster', accelerator:'CmdOrCtrl+N', click:home},
      {role:'close', label:'Fenster schließen'},
      ...(!mac ? [{role:'quit', label:'Beenden'}] : [])
    ]},
    {role:'editMenu', label:'Bearbeiten'},
    {label:'Ansicht', submenu:[
      {label:'Zurück', accelerator:mac ? 'Cmd+[' : 'Alt+Left', click:goBack},
      {role:'reload', label:'Neu laden'}, {type:'separator'},
      {role:'resetZoom', label:'Originalgröße'}, {role:'zoomIn', label:'Vergrößern'},
      {role:'zoomOut', label:'Verkleinern'}, {role:'togglefullscreen', label:'Vollbild'}
    ]},
    {label:'Hilfe', submenu:[
      {label:'Anleitung im Browser öffnen', click: () => openLink('https://github.com/P-hinn/safeAIr/blob/main/docs/desktop.md')},
      {label:'Downloads auf GitHub', click: () => openLink('https://github.com/P-hinn/safeAIr/releases/latest')},
      {label:'Datenordner öffnen', click: () => shell.openPath(app.getPath('userData'))},
      {label:'Lizenzen anzeigen', click: () => shell.openPath(join(resources, 'runtime', 'licenses'))},
      {label:'Über safAIr', click: () => app.showAboutPanel()}
    ]}
  ]))
}

function configureSession() {
  const current = session.defaultSession
  const allowed = (permission, url, type) => localUrl(url) && (
    permission === 'clipboard-sanitized-write' || (permission === 'media' && type === 'audio')
  )
  current.setPermissionCheckHandler((_contents, permission, url, details) =>
    allowed(permission, url, details.mediaType))
  current.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(allowed(permission, contents.getURL(), details.mediaTypes?.join(','))))
  // HTTPS links open only in the system browser. The embedded UI uses no
  // remote code, fonts, telemetry or local HTTP APIs.
  current.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !localUrl(details.url) && !/^(?:about:blank|blob:|data:)/.test(details.url) })
  })
  current.protocol.handle('safair', async req => {
    try {
      if (req.url === origin + '/_desktop/loading') {
        return page(await readFile(join(app.getAppPath(), 'src', 'loading.html'), 'utf8'))
      }
      if (opening) return new Response(null, {status:503})
      return await desktopResponse(req, { gateway, web, settings })
    } catch {
      return Response.json({error:'local_service_unavailable'}, {status:503})
    }
  })
}

async function start() {
  if (background && mac) app.dock.hide()
  configureMenu()
  configureSession()
  const window = openWindow()
  await window.loadURL(origin + '/_desktop/loading')
  const directory = app.getPath('userData')
  diagnostic('Opening app profile')
  settings = settingsStore(directory, safeStorage)
  diagnostic('Starting bundled Python')
  worker = startRuntime(join(resources, 'runtime'), join(directory, 'policies'), settings.startup,
    background ? diagnostic : undefined)
  const address = await worker.ready
  diagnostic('Starting internal gateway')
  gateway = await makeGateway(client, address)
  worker.stopped.then(() => {
    if (!stopping) {
      if (background) app.quit()
      else dialog.showErrorBox('safAIr', 'Die lokalen Dienste wurden beendet. Sichere offene Änderungen und starte safAIr neu.')
    }
  })
  diagnostic('Checking local health')
  const check = await gateway.request(new Request(origin + '/health'))
  if (!check.ok || (await check.json()).status !== 'ok') throw Error('Die lokalen Dienste antworten nicht vollständig.')
  opening = false
  diagnostic('Loading dashboard')
  if (!window.isDestroyed()) {
    await window.loadURL(origin + '/')
    window.webContents.navigationHistory.clear()
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', focusApp)
  app.on('activate', focusApp)
  app.on('window-all-closed', () => app.quit())
  app.on('will-quit', () => {
    stopping = true
    session.defaultSession.flushStorageData()
    void worker?.stop()
    void gateway?.close()
  })
  app.whenReady().then(start).catch(error => {
    if (stopping) return
    const hint = /^(Lokale Dienste|Die lokalen Dienste|Die mitgelieferte|Zeitüberschreitung)/.test(error.message) ? error.message :
      'Die App konnte nicht vollständig gestartet werden. Installiere safAIr erneut oder prüfe die Zugriffsrechte auf den Datenordner.'
    if (background) diagnostic([error.name, error.code, hint].filter(Boolean).join(' '))
    else dialog.showErrorBox('safAIr · Start fehlgeschlagen', hint)
    app.quit()
  })
}
