// The DA widget and its API can deliver the same payment in either order.
// Twitch follows have a different event ID from DA, so match those by viewer.
export class AlertEvents {
  records = []
  receive(m, now = Date.now()) {
    const widget = !!m.phase
    const follow = (widget ? m.kind : m.op) === 'follow'
    const key = String(m.eventId || '')
    if (!key) return
    const names = [m.login, m.name].filter(Boolean).map(s => s.trim().toLowerCase())
    const list = this.records
    let record = list.find(r => r.follow === follow && (widget ? r.widgetId : r.apiId) === key &&
      (!widget || !m.cycle || m.phase === 'activity' || m.cycle === r.cycle))
    if (widget && m.phase !== 'activity') {
      if (!record) return
      if (m.phase === 'end') record.ended = true
      if (m.phase === 'clip' && record.clips.length < 12)
        record.clips.push({ clipRef: m.clipRef, voice: m.voice, volume: m.volume })
      return { record, fresh: false }
    }
    // The widget starts another presentation of the same event on a manual
    // replay. It might not have sent the end of the last one before reloading.
    const repeat = !!(widget && record && (m.cycle ? m.cycle !== record.cycle : record.ended))
    if (repeat) record = undefined
    else if (!record) {
      record = list.find(r => r.follow === follow && !(widget ? r.widgetId : r.apiId) &&
        (follow ? now - r.at < 120000 && names.some(n => r.names.includes(n)) :
          key === (widget ? r.apiId : r.widgetId)))
    }
    let fresh = !record
    if (!record) {
      record = { at: now, follow, names, clips: [], ended: false }
      list.unshift(record)
      if (list.length > 256) list.pop()
    }
    if (widget) {
      record.widgetId = key
      record.cycle = m.cycle
      if (fresh && m.startup) {
        record.pending = true
        fresh = false
      }
    } else {
      record.apiId = key
      // A new donation from Centrifugo or a live Twitch follow confirms that
      // this early widget event is current. Keep the clips already received.
      if (record.pending) {
        record.pending = false
        fresh = true
      }
    }
    return { record, fresh, repeat }
  }
}
