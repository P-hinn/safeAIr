import { siteIcon } from './shared/icon'

// Desktop builds use an isolated copy of the client without the Nuxt server.
const desktop = process.env.SAFAIR_DESKTOP_BUILD === '1'

export default defineNuxtConfig({
  ssr: !desktop,
  compatibilityDate: '2026-07-17',
  devtools: { enabled: false },
  typescript: {
    tsConfig: { compilerOptions: { noUnusedLocals: true, noUnusedParameters: true } }
  },
  css: ['~/assets/css/workspace.css'],
  // Seiten erst bei Fokus oder Zeigerkontakt vorladen. In der Navigation sind sonst
  // unter anderem die Prozesskarte und ihre Styles auf jeder Seite sofort sichtbar.
  experimental: {
    defaults: { nuxtLink: { prefetchOn: { visibility: false, interaction: true } } }
  },
  hooks: {
    'build:manifest'(manifest) {
      // Karte, Editor und Layout erst in der jeweiligen Ansicht laden. Nuxt setzt sonst für
      // die dynamischen Imports und sämtliche Fallback-Schriften frühe Resource Hints.
      for (const [id, chunk] of Object.entries(manifest)) {
        if (id.includes('components/LandscapeCanvas.vue') || id.includes('/bpmn-js/lib/') || id === 'utils/bpmnLayout.ts' ||
            /^(elk-worker\.|bpmn\.|LandscapeCanvas\.)/.test(chunk.file)) {
          chunk.prefetch = false
          chunk.preload = false
        }
      }
    }
  },
  app: {
    head: {
      link: [{ rel: 'icon', href: siteIcon }],
      meta: [
        { name: 'robots', content: 'noindex, nofollow, noarchive, nosnippet, noimageindex' },
        { name: 'googlebot', content: 'noindex, nofollow, noarchive, nosnippet, noimageindex' }
      ]
    }
  },
  routeRules: {
    '/**': {
      headers: {
        'X-Robots-Tag': 'noindex, nofollow, noarchive, nosnippet, noimageindex',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff'
      }
    }
  },
  runtimeConfig: {
    public: {
      // Überschreibbar via NUXT_PUBLIC_API_BASE
      apiBase: desktop ? '/' : 'http://localhost:8080',
      desktop
    }
  }
})
