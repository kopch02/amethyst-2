export const trackRanges = {
  size: [80, 120],
  opacity: [0, 100],
  radius: [0, 32],
}

const defaults = {
  background: '#11131f', text: '#f7fbff', accent: '#86f1d2',
  size: 100, opacity: 96, radius: 19,
  cover: true, source: true, artist: true, requester: true, progress: true, blur: false,
}

// Only these display options may travel with a track to a browser source.
export function trackLook(values) {
  const look = { ...defaults }
  for (const [key, base] of Object.entries(defaults)) {
    const value = values?.[key]
    if (typeof value !== typeof base) continue
    if (typeof base === 'number') {
      const [min, max] = trackRanges[key]
      if (Number.isFinite(value)) look[key] = Math.max(min, Math.min(max, Math.round(value)))
    } else if (typeof base === 'boolean' || /^#[0-9a-f]{6}$/i.test(value)) look[key] = value
  }
  return look
}

// Keep hidden metadata out of the read-only track feed, including for older OBS pages.
export function trackSnapshot(track, values) {
  if (!track) return null
  const look = trackLook(values)
  const snapshot = { title: track.title, paused: track.paused, look }
  if (look.source) snapshot.source = track.source
  if (look.requester && track.by) snapshot.by = track.by
  if (look.artist) snapshot.artist = track.artist
  if (look.cover || (look.blur && look.opacity)) snapshot.cover = track.cover
  if (look.progress) {
    snapshot.duration = track.duration
    snapshot.elapsed = track.elapsed
    snapshot.at = track.at
  }
  return snapshot
}
