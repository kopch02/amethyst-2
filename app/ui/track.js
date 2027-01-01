import { div, el, icon } from './ui.js'
import { trackLook } from './track-look.mjs'

function setCover(layer, url) {
  if (layer.dataset.url === url) return
  layer.dataset.url = url
  layer.querySelector('img')?.remove()
  if (!url) return
  const image = el('img')
  image.alt = ''
  image.referrerPolicy = 'no-referrer'
  image.onerror = () => image.remove()
  image.src = url
  layer.append(image)
}

// Keep the cover and the card mounted across progress updates.
export function renderTrack(host, track, values = track?.look) {
  if (!host) return
  host.hidden = !track
  if (!track) {
    host.replaceChildren()
    return
  }
  if (!host.firstChild) {
    const art = div('track-art', icon('music', 40))
    const text = div('track-text', div('track-source'), div('track-title'), div('track-artist'),
      div('track-line', div('track-position')))
    host.append(div('track-card', div('track-back'), art, text))
  }
  const look = trackLook(values)
  const get = (name) => host.querySelector('.track-' + name)
  const card = get('card')
  for (const key of ['background', 'text', 'accent']) card.style.setProperty('--track-' + key, look[key])
  card.style.setProperty('--track-size', look.size / 100)
  card.style.setProperty('--track-radius', look.radius / 4.8 + 'cqw')
  card.style.setProperty('--track-opacity', look.opacity / 100)
  const cover = /^https:\/\/(?:i\.scdn\.co\/image\/[a-zA-Z0-9]+|i\.ytimg\.com\/vi\/[\w-]{11}\/hqdefault\.jpg)$/.test(track.cover)
    ? track.cover : ''
  const art = get('art')
  art.hidden = !look.cover
  setCover(art, look.cover ? cover : '')
  const back = get('back')
  back.classList.toggle('blurred', look.blur)
  setCover(back, look.blur && look.opacity ? cover : '')
  const source = [track.paused && 'Пауза', look.source && track.source, look.requester && track.by]
    .filter(Boolean).join(' · ')
  for (const [name, value] of [['source', source], ['title', track.title], ['artist', look.artist && track.artist]]) {
    const line = get(name)
    line.hidden = !value
    if (line.textContent !== (value || '')) line.title = line.textContent = value || ''
  }
  const line = get('line')
  line.hidden = !look.progress || !(track.duration > 0)
  const bar = get('position')
  for (const animation of bar.getAnimations()) animation.cancel()
  if (!line.hidden) {
    const elapsed = (track.elapsed || 0) + (track.paused || !track.at ? 0 : Date.now() - track.at)
    const start = Math.max(0, Math.min(1, elapsed / track.duration))
    bar.style.transform = 'scaleX(' + start + ')'
    if (!track.paused && track.at && start < 1)
      bar.animate([{ transform: bar.style.transform }, { transform: 'scaleX(1)' }],
        { duration: (1 - start) * track.duration, fill: 'forwards' })
  }
}

export function observeTrack(update) {
  let connected = false
  function connect() {
    const socket = new WebSocket('ws://' + location.host + '/wire?kind=track')
    socket.onopen = () => {
      // OBS can leave the old embedded page open across an application update.
      if (connected && location.pathname === '/track.html') location.reload()
      connected = true
    }
    socket.onmessage = (e) => update(JSON.parse(e.data))
    socket.onclose = () => {
      update(null)
      setTimeout(connect, 2000)
    }
  }
  connect()
}

if (location.pathname === '/track.html') {
  const host = document.querySelector('main')
  observeTrack((track) => renderTrack(host, track))
}
