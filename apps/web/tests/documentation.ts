import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'

const root = new URL('../../../', import.meta.url)
const read = (file: string) => readFileSync(new URL(file, root), 'utf8')

// Die Anleitungen verwenden einfache Markdown-Überschriften. Eine mit #
// eingeleitete Kommentarzeile in einem Shell-Beispiel erzeugt kein Sprungziel.
export function headingIds(markdown: string) {
  const ids = new Set<string>()
  const body = markdown.replace(/^```[^\n]*\n[\s\S]*?^```[ \t]*$/gm, '')
  for (const match of body.matchAll(/^#{1,6}[ \t]+(.+)$/gm)) {
    const base = match[1]!.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replaceAll(' ', '-')
    let id = base
    for (let n = 1; ids.has(id); n++) id = base + '-' + n
    ids.add(id)
  }
  return ids
}

export function checkDocumentation() {
  const readme = read('README.md')
  const guide = read('docs/testing.md')
  const { scripts }: { scripts: Record<string, string> } = JSON.parse(read('apps/web/package.json'))
  const documented = new Set([...guide.matchAll(/npm run (test:[\w-]+)/g)].map(match => match[1]))
  assert.deepEqual(documented, new Set(Object.keys(scripts).filter(name => name.startsWith('test:'))))

  const suites = Object.entries(scripts).filter(([, command]) => command.startsWith('node tests/'))
    .map(([name]) => 'npm run ' + name)
  assert.deepEqual(scripts['test:browser']?.split(' && ').sort(), suites.sort())

  // Keine externen Verweise aufrufen und keine Shell-Beispiele ausführen.
  const guides = readdirSync(new URL('docs/', root)).filter(name => name.endsWith('.md'))
  let links = 0
  for (const path of ['README.md', ...guides.map(name => 'docs/' + name)]) {
    const file = new URL(path, root)
    for (const [, target] of read(path).matchAll(/\]\(([^)\s]+)\)/g)) {
      const url = new URL(target!, file)
      if (url.protocol !== 'file:') continue
      assert.ok(url.href.startsWith(root.href) && existsSync(url), path + ' · Verweis fehlt · ' + target)
      if (url.hash && url.pathname.endsWith('.md')) {
        const ids = headingIds(readFileSync(url, 'utf8'))
        assert.ok(ids.has(decodeURIComponent(url.hash.slice(1))), path + ' · Abschnitt fehlt · ' + target)
      }
      links++
    }
  }
  return { readme, commands: documented.size, links }
}
