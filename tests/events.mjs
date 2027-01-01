// Optional public 7TV test. No credentials or channel changes.
import { subscribe } from '../app/ui/core.mjs'
const response = await fetch('https://api.7tv.app/v3/emote-sets/global', {
  signal: AbortSignal.timeout(10000),
})
if (!response.ok) throw new Error('7TV HTTP ' + response.status)
const { id, emotes } = await response.json()
if (!id || !emotes?.length) throw new Error('No global set')
await new Promise((ok, no) => {
  const end = setTimeout(() => {
    close()
    no(new Error('Subscription timeout'))
  }, 12000)
  const close = subscribe(
    [id],
    () => {},
    (state) => {
      if (state !== 'Обновления подключены') return
      clearTimeout(end)
      close()
      console.log('OK 7TV global snapshot + subscribe acknowledgement')
      ok()
    },
  )
})
