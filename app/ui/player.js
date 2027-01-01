let audio = null
let context = null
let stream = null
const pcmRate = 24000
const seen = new Set()
const notifications = new Set()
const level = percent => Math.max(0, Math.min(1, percent / 100))

function startStream(id, volume) {
  context ??= new AudioContext({ sampleRate: pcmRate, latencyHint: 'interactive' })
  const gain = context.createGain()
  gain.gain.value = level(volume)
  gain.connect(context.destination)
  const current = { id, gain, nodes: new Set(), next: 0, ended: false }
  stream = current
  context.resume().catch(() => {
    if (stream === current) stop()
  })
}

function queuePcm(current, pcm) {
  if (current.ended || typeof pcm !== 'string' || !pcm) return
  let bytes
  try { bytes = atob(pcm) } catch { return }
  if (!bytes.length || bytes.length % 2) return
  const buffer = context.createBuffer(1, bytes.length / 2, pcmRate)
  const samples = buffer.getChannelData(0)
  for (let i = 0; i < samples.length; i++) {
    const word = bytes.charCodeAt(i * 2) | (bytes.charCodeAt(i * 2 + 1) << 8)
    samples[i] = (word >= 32768 ? word - 65536 : word) / 32768
  }
  const source = context.createBufferSource()
  source.buffer = buffer
  source.connect(current.gain)
  current.nodes.add(source)
  source.onended = () => {
    source.disconnect()
    current.nodes.delete(source)
    if (current === stream && current.ended && !current.nodes.size) stop()
  }
  // Отсчитываем позицию в сэмплах. Запас нужен только на старте и после опустошения очереди.
  const now = Math.round(context.currentTime * pcmRate)
  if (current.next <= now) current.next = now + 0.03 * pcmRate
  source.start(current.next / pcmRate)
  current.next += buffer.length
}

function stopNotifications() {
  for (const sound of notifications) sound.pause()
  notifications.clear()
}
function stop() {
  if (stream) {
    for (const source of stream.nodes) {
      source.onended = null
      source.stop()
      source.disconnect()
    }
    stream.gain.disconnect()
    stream = null
    context.suspend().catch(() => {})
  }
  if (audio) {
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
    audio = null
  }
}
function handle(m) {
  if (m.op === 'stop') return stop()
  if (m.op === 'levels') {
    if (audio) audio.volume = level(m.obs)
    if (stream) stream.gain.gain.value = level(m.obs)
    return
  }
  if (m.op === 'pcm' || m.op === 'pcmEnd') {
    if (!stream || stream.id !== m.id) return
    if (m.op === 'pcm') return queuePcm(stream, m.pcm)
    stream.ended = true
    if (!stream.nodes.size) stop()
    return
  }
  if (!['play', 'scoreSound', 'pcmStart'].includes(m.op) || seen.has(m.id)) return
  seen.add(m.id)
  if (seen.size > 512) seen.delete(seen.values().next().value)
  if (m.op === 'scoreSound') {
    const cue = new Audio(m.url)
    notifications.add(cue)
    cue.volume = m.volume / 100
    cue.onended = cue.onerror = () => notifications.delete(cue)
    cue.play().catch(() => notifications.delete(cue))
    return
  }
  stop()
  if (m.op === 'pcmStart') return startStream(m.id, m.volume)
  const sound = (audio = new Audio(m.url))
  sound.volume = m.volume / 100
  if (m.volume === 0) sound.muted = true
  sound.onended = () => {
    if (sound === audio) stop()
  }
  sound.play().catch(() => {
    if (sound === audio) stop()
  })
}
{
  const connect = () => {
    const ws = new WebSocket('ws://' + location.host + '/wire?kind=output')
    ws.onmessage = (e) => handle(JSON.parse(e.data))
    ws.onclose = () => {
      stop()
      stopNotifications()
      setTimeout(connect, 2500)
    }
  }
  connect()
}
