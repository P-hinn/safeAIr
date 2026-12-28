import { createHistoryPacer } from '~/utils/history'

export default defineNuxtPlugin(() => {
  const router = useRouter()
  const history = router.options.history
  const pacer = createHistoryPacer()
  let position = history.state.position

  router.beforeResolve(to => {
    // Bei Vor und Zurück hat der Browser die URL schon geändert.
    if (history.location === to.fullPath) return
    const delay = pacer.wait(performance.now())
    if (delay) return new Promise<void>(resolve => setTimeout(resolve, delay))
  })
  router.afterEach((_to, _from, failure) => {
    if (failure) return
    const current = history.state.position
    // push sichert zuerst die Scrollposition und legt dann den Eintrag an.
    pacer.record(performance.now(), typeof current === 'number' && current === position ? 1 : 2)
    position = current
  })
})
