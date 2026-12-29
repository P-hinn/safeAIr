import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const read = file => readFileSync(file, 'utf8').trim()
const header = [
  'safAIr Desktop – Drittsoftware',
  '=============================',
  '',
  'Der Ordner runtime enthält die lokale Laufzeit und folgende Modelle.',
  '',
  'Qwen3 0.6B Q8_0 · https://huggingface.co/Qwen/Qwen3-0.6B-GGUF (Apache-2.0, Qwen3.txt)',
  'Whisper base Q5_1 · https://huggingface.co/ggerganov/whisper.cpp (MIT, Whisper.txt)',
  'llama.cpp und whisper.cpp · https://github.com/ggml-org (MIT)',
  'spaCy de_core_news_sm und en_core_web_sm 3.8.0 · https://github.com/explosion/spacy-models',
  '',
  'Die Lizenzen der Python-Pakete und der beiden spaCy-Modelle liegen unter',
  'runtime/packages in den jeweiligen .dist-info-Ordnern. python-stdnum 2.2',
  '(LGPL) ist dort mit Quelltext enthalten. CPython enthält seine LICENSE.txt.',
  'Electron und Chromium liefern LICENSE.electron.txt und LICENSES.chromium.html mit.',
  '',
  'JavaScript-Pakete für Oberfläche und Gateway',
  '-------------------------------------------',
  ''
]

export function notices(staging) {
  const licenses = join(staging, 'runtime/licenses')
  const entries = new Map()
  for (const app of ['web','app']) {
    const dir = join(staging, app)
    const {packages} = JSON.parse(read(join(dir, 'package-lock.json')))
    for (const [path, dependency] of Object.entries(packages)) {
      if (!path || dependency.dev) continue
      const root = join(dir, path)
      if (!existsSync(join(root, 'package.json'))) continue
      const pkg = JSON.parse(read(join(root, 'package.json')))
      const name = pkg.name + '@' + pkg.version
      if (entries.has(name)) continue
      const files = readdirSync(root, {withFileTypes:true})
        .filter(file => file.isFile() && /^(?:licen[sc]e|notice|copyright|copying)(?:[.\-_]|$)/i.test(file.name))
        .map(file => read(join(root, file.name)))
      const author = typeof pkg.author === 'string' ? pkg.author : pkg.author?.name
      if (!files.length && pkg.license === 'MIT') {
        files.push(read(join(licenses, 'Presidio.txt')).replace('Presidio Contributors.', author || pkg.name))
      }
      entries.set(name, [name, pkg.homepage, dependency.license || pkg.license, ...files].filter(Boolean).join('\n'))
    }
  }
  writeFileSync(join(licenses, 'ThirdParty.txt'),
    header.join('\n') + [...entries.keys()].sort().map(key => entries.get(key)).join('\n\n-----------------\n\n') + '\n')
}
