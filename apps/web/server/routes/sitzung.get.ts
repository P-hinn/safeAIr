import { defineEventHandler, setResponseHeader } from 'h3'
import { siteIcon } from '../../shared/icon'

// Die reguläre Anmeldemiddleware schützt auch diesen Rücksprung. Hier
// keinen zweiten Workspace mit eigenen Abfragen und Speicherzugriffen laden.
export default defineEventHandler(event => {
  setResponseHeader(event, 'Content-Type', 'text/html; charset=utf-8')
  setResponseHeader(event, 'Cache-Control', 'no-store, private')
  setResponseHeader(event, 'Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; frame-ancestors 'none'")
  return `<!doctype html>
<html lang="de">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" href="${siteIcon}">
  <title>Angemeldet · safAIr</title>
  <style>
    body{margin:0;display:grid;min-height:100svh;place-items:center;background:#f1efe8;color:#171714;font:1rem/1.5 system-ui,sans-serif}
    main{max-width:30rem;padding:clamp(1.25rem,6vw,3rem)}
    strong{padding:.2em .5em;background:#d8ff55}h1{font-size:clamp(1.75rem,6vw,2.4rem);line-height:1.15;letter-spacing:-.04em}
    a{color:#354dcc;text-underline-offset:.2em}
  </style>
</head>
<body>
  <main>
    <strong>safAIr</strong>
    <h1>Du bist wieder angemeldet.</h1>
    <p>Schließe diesen Tab und kehre zu deiner Arbeit zurück. Wiederhole dort die letzte Aktion, falls sie fehlgeschlagen ist.</p>
    <a href="/">Zum Dashboard</a>
  </main>
</body>
</html>`
})
