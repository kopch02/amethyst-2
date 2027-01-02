import {
  el,
  tree,
  div,
  span,
  txt,
  sub,
  icon,
  button,
  pressed,
  logo,
  row,
  spread,
  native,
  send,
  onMessage,
} from './ui.js'
import {
  catalog,
  tracks,
  voicePools,
  voiceDevices,
  dockNames,
  active,
  profile,
  Plays,
  planSources,
  visible,
  Emotes,
  subscribe,
} from './core.mjs'
import { chatUI } from './chat.js'
import { appearance } from './chat-style.js'
import { screenPreview } from './screen-chat.js'
import * as editor from './editor.js'

import { playbackClock, youtube } from './video.js'
import { renderTrack } from './track.js'
import { trackSnapshot } from './track-look.mjs'
import { editTrack } from './track-editor.js'
import { musicPage } from './music.js'
import { Recent, rewardKey, classify, videoId, chatRows, raidViewers } from './events.mjs'
import { AlertEvents } from './alert-events.mjs'
import { advanceScore, changeScore, scoreAudio, scorePacket } from './score.mjs'
import { mountScorePanel } from './score-panel.js'
import { editScoreLayout } from './score-layout.js'

const shell = document.querySelector('#shell'),
  toast = document.querySelector('#toast'),
  modal = document.querySelector('#modal')
const links = {
  home: ['Лента', 'home'],
  services: ['Сервисы', 'panels'],
  sound: ['Звук', 'sound'],
  music: ['Музыка', 'music'],
  alerts: ['Донаты', 'heart'],
  chat: ['Чат', 'chat'],
  score: ['Оверлей', 'layers'],
  docks: ['Доки и OBS', 'list'],
  settings: ['Настройки', 'dial'],
}
const notice = el('div', 'notice'),
  content = div('content'),
  title = div('heading'),
  nav = div('navigation'),
  badge = div('badge')
const now = () => new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
let state,
  page = 'home',
  step = 0,
  catName = '',
  lastId = null,
  autoTimer,
  playing = null,
  mute = false,
  videoReceiver = 'offline',
  videoClips = false,
  videoClient,
  outputs = 0,
  docks = 0,
  notifyTimer,
  displayChat,
  chatScope,
  tab = 'all',
  cancel7,
  pendingRefresh
let requests = {},
  statuses = {},
  rows = [],
  sequence = 0,
  emotes = {},
  sampleNumber = 0,
  connectEpoch = 0
const queue = new Plays(updatePlay)
let libraryRoot = '',
  libraryRules = {},
  voices = null, voiceRequest, warmingVoice, voiceStatus = '',
  online = {},
  chatChannelId = '',
  canModerate = false,
  linkMessages = {},
  soundQueue = [],
  orders = [],
  currentVideo = null,
  generation = 0
let incoming = Promise.resolve()
let alerts = new AlertEvents(), daStatus = 'off', followStatus = 'off', followFile = false
const seen = new Recent()
const videoBox = div('video-box')
videoBox.hidden = true
const recentOrders = []
let musicView, spotifyPlaying = false, spotifyCanSkip = false, spotifyHasPlayer = false
const trackPreview = div('track-preview')
const trackHint = sub('')
const trackIdle = div('track-idle', icon('music', 21), trackHint)
let spotifyTrack = null, shownTrack = null, previewDraft
function drawTrack() {
  renderTrack(trackPreview, shownTrack, state.looks.track)
  trackIdle.hidden = !!shownTrack
  if (shownTrack) return
  if (currentVideo) trackHint.textContent = 'Загрузка заказа YouTube…'
  else if (!active(state, 'spotify') && !active(state, 'music'))
    trackHint.textContent = 'Включите Spotify или YouTube в «Сервисах».'
  else if (!state.live) trackHint.textContent = 'Добавьте заказ на вкладке «Музыка» или подключите Spotify.'
  else trackHint.textContent = 'Сейчас ничего не играет'
}
function updateTrack(force = false) {
  const track = currentVideo ? currentVideo.track || null : spotifyTrack
  if (page === 'music') refreshMusic(track)
  if (track === shownTrack && !force) return
  shownTrack = track
  send('track', { track: trackSnapshot(track, state.looks.track) })
  if (trackPreview.isConnected) drawTrack()
  previewDraft?.(track)
}
function openTrackEditor() {
  previewDraft = editTrack(state.looks.track, shownTrack, (look) => {
    state.looks.track = look
    save()
    updateTrack(true)
    say('Оформление сохранено')
  }, () => { previewDraft = null })
}
const watchClock = playbackClock()
const video = youtube(videoBox, (status, problem) => {
  // Reuse the same request and Spotify state when a video cannot be embedded.
  if (currentVideo && problem && (problem.unconfirmedPlayback || [101, 150].includes(problem.code) ||
      (!currentVideo.started && ![2, 100].includes(problem.code)))) {
    send('video', { action: 'stop' })
    startWatch(currentVideo)
  } else finishVideo(status, problem)
}, progressVideo, recoverVideoSpeed)
function recoverVideoSpeed(position) {
  const item = currentVideo
  if (!item) return
  if (item.watch && item.reloaded) return finishVideo('Ошибка скорости', {
    text: 'После перезапуска YouTube ролик всё ещё идёт слишком быстро.', retry: true,
  })
  if (item.watch) item.reloaded = true
  video.stop()
  send('video', { action: 'stop' })
  say(item.watch ? 'YouTube ускорился. Перезапускаю плеер.' : 'YouTube ускорился. Открываю заказ на странице.')
  startWatch(item, position)
}
function progressVideo(details, playerState) {
  const item = currentVideo
  if (!item) return
  const previousTitle = item.track?.title
  if (playerState === 1 && !item.started) {
    item.started = true
    item.state = 'Воспроизведение'
    syncSpotifyPause()
    refreshHome()
    publish()
  }
  if (playerState === 1 || playerState === 2) setVideoPause(playerState === 2, true)
  if (!item.track && (!details.title || !details.artist)) requestVideoInfo(item)
  item.track = {
    source: 'YouTube',
    title: item.meta?.title || 'Заказ YouTube',
    artist: item.meta?.artist || '',
    by: item.title,
    cover: 'https://i.ytimg.com/vi/' + item.video + '/hqdefault.jpg',
    ...item.track,
    ...details,
  }
  updateTrack()
  if (item.track.title !== previousTitle) publish()
}
function hasRewardsPanel() {
  return ['chat', 'audio', 'tts', 'music'].some((k) => active(state, k))
}
function hasTwitch() {
  return hasRewardsPanel() || active(state, 'follow')
}
function daWidget() {
  return !!(libraryRules.daWidget && state.daWidget && active(state, 'da') && state.services.da.mode === 3)
}
function followLabel() {
  if (!state.live) return 'Подключите Twitch в «Сервисах»'
  if (followStatus === 'active') return 'Подключён · Twitch'
  if (daWidget() && daStatus === 'online') return 'Через DonationAlerts'
  if (followStatus === 'permission') return 'Нужен доступ к фолловерам Twitch'
  if (followStatus === 'error') return 'Twitch временно не передаёт фолловеров'
  return linkMessages.twitch && !online.twitch ? linkMessages.twitch : 'Подключаем…'
}
function daLabel() {
  const api = linkMessages.da || 'Подключаем…'
  if (!daWidget() || !state.live) return api
  const label = { online: 'Виджет подключён', error: 'Ошибка виджета', missing: 'Нет ссылки на виджет' }
  return api + ' · ' + (label[daStatus] || 'Загружаем виджет…')
}
function updateAlertStatus() {
  if (active(state, 'follow')) setStatus('follow', followLabel())
  if (state.live && active(state, 'da')) setStatus('da', daLabel())
}
function banner() {
  const label = state.live
    ? hasTwitch()
      ? 'Twitch · ' + (linkMessages.twitch || 'Подключение…')
      : 'Подключения включены'
    : 'Локальный режим · аккаунты отключены'
  notice.replaceChildren(
    spread(
      row(icon(state.live ? 'check' : 'shield', 15), span(label)),
      button(state.live ? 'Подключения' : 'Подключить сервисы', () => navigate('services'), 'flat'),
    ),
  )
}
function configure() {
  const enabled = Object.fromEntries(Object.keys(catalog).map((k) => [k, active(state, k)]))
  if (!enabled.follow || !state.live) followStatus = 'off'
  if (!state.live || !daWidget()) {
    daStatus = 'off'
    alerts = new AlertEvents()
  }
  send('configure', { live: state.live, login: state.login, enabled, daWidget: daWidget() })
  updateAlertStatus()
  if (!state.live || !enabled.spotify) {
    spotifyTrack = null
    spotifyPlaying = spotifyCanSkip = spotifyHasPlayer = false
    if (currentVideo) currentVideo.restoreSpotify = false
  }
  updateTrack()
  if (!hasTwitch()) {
    delete online.twitch
    delete linkMessages.twitch
  }
  if (!state.live || !enabled.chat) {
    chatChannelId = ''
    canModerate = false
  }
  if (!active(state, 'music')) clearMusic()
  if (enabled.tts) prepareVoice()
  else {
    voiceRequest = warmingVoice = undefined
    voiceStatus = ''
    send('stopVoice')
  }
  for (const k of ['da', 'dx', 'spotify'])
    if (!enabled[k]) {
      delete online[k]
      delete linkMessages[k]
    }
  banner()
  publish()
}
function liveMode(on) {
  generation++
  state.live = on
  if (!on) {
    clearMusic()
    soundQueue = []
    if (playing?.live) stopSound()
    for (const k of ['da', 'dx', 'follow']) queue.disable(k)
  }
  online = {}
  linkMessages = {}
  for (const key of ['twitch', 'da', 'dx', 'spotify', 'chat', 'follow']) delete statuses[key]
  rows = []
  save()
  configure()
  navigate('services')
  checkAll(true)
}
function activation() {
  dialog(
    'Подключить выбранные сервисы?',
    info(
      'Сначала завершите старую панель',
      'Остановите её обработчики наград и дублирующие оповещения OBS. Два слушателя могут воспроизвести одно событие дважды.',
    ),
    info(
      'Доступы на этом компьютере',
      libraryRoot +
        ' · Аметист использует сохранённые доступы выбранных сервисов. Копии защищены в вашем профиле Windows. При обновлении ключа сервис может завершить старую сессию.',
    ),
    sub(
      'После подключения новые события будут попадать в эфир. Если понадобится разрешение, нажмите «Войти» у нужного сервиса.',
    ),
    row(
      button('Пока без входа', () => modal.close()),
      button(
        'Подключить',
        run(() => liveMode(true)),
        'primary',
      ),
    ),
  )
}
function signIn(key) {
  const name = key === 'twitch' ? 'Twitch' : catalog[key][0]
  const [client, c] = edit('Client ID', '', 'Из сохранённых настроек')
  client.maxLength = 128
  const [secret, p] = edit('Секрет приложения', '', 'Из сохранённых настроек')
  secret.type = 'password'
  secret.autocomplete = 'off'
  secret.maxLength = 1000
  const [token, t] = edit('Или API-токен DonateX', '', 'Необязательно')
  token.type = 'password'
  token.autocomplete = 'off'
  token.maxLength = 4096
  const items = [
    sub('Если приложение уже настроено, оставьте поля пустыми. Вход откроется в обычном браузере.'),
    c,
  ]
  if (key === 'twitch' && active(state, 'chat'))
    items.push(sub('Для модерации в карточке зрителя подтвердите право выдавать и снимать баны и тайм-ауты.'))
  if (key === 'da' || key === 'dx') items.push(p)
  if (key === 'dx') items.push(t)
  if (key !== 'twitch')
    items.push(
      sub(
        'Адрес возврата ' +
          (key === 'spotify'
            ? 'http://127.0.0.1:8790/spotify/callback'
            : 'http://127.0.0.1:8787/oauth/' + key),
      ),
    )
  dialog(
    'Войти в ' + name,
    ...items,
    button(
      'Продолжить',
      run(() => {
        send('authorize', { key, client: client.value, secret: secret.value, token: token.value })
        token.value = secret.value = ''
      }),
      'primary',
    ),
  )
}
function connectionPanel() {
  const box = div(
    'section',
    spread(
      info(
        state.live ? 'Подключения включены' : 'Подключения выключены',
        state.live
          ? 'Отключение сохранит доступы и настройки.'
          : 'Выберите сервисы ниже. Аккаунты подключатся только после подтверждения.',
      ),
      button(
        state.live ? 'Отключить все' : 'Подключить выбранные',
        () => (state.live ? liveMode(false) : activation()),
        state.live ? '' : 'primary',
      ),
    ),
  )
  if (!state.live)
    box.append(
      spread(
        info('Папка старых модулей', libraryRoot),
        button('Выбрать папку', () => send('chooseRoot'), 'flat'),
      ),
    )
  if (state.live && hasTwitch()) {
    const status = sub(linkMessages.twitch || 'Подключаем…', 'service-status')
    status.dataset.check = 'twitch'
    box.append(
      spread(
        div('info', txt('Twitch'), status),
        row(
          button('Войти в Twitch', () => signIn('twitch')),
          button('Проверить Twitch', () => send('check', { key: 'twitch' }), 'flat', 'rewind', true),
        ),
      ),
    )
  }
  return box
}
function voiceLabel() {
  const library = voices ? 'Голосов в библиотеке — ' + voices.length : 'Настройки и эффекты из tts-twitch'
  return voiceStatus ? voiceStatus + ' · ' + library : library
}
function setVoiceStatus(text) {
  voiceStatus = text
  for (const n of document.querySelectorAll('.voice-info small')) n.textContent = voiceLabel()
  setStatus('tts', text)
}
const pocketVoices = new Set([
  'Осёл', 'Геральт', 'Ведьма', 'Ли',
  'Дядя Валера', 'Баба Зина', 'Задрот', 'Суккуб', 'Демон',
  'Футбольный комментатор', 'Оператор техподдержки',
].map(name => name + ' (локально)'))
function usesPocket() {
  return state.voice ? pocketVoices.has(state.voice) : state.voicePool !== 'old'
}
function voiceSettings() {
  return {
    voice: state.voice,
    pool: state.voice ? 'old' : state.voicePool,
    device: usesPocket() ? state.voiceDevice : 'cpu',
  }
}
function prepareVoice() {
  const key = JSON.stringify(voiceSettings())
  if (!active(state, 'tts') || warmingVoice === key) return
  warmingVoice = key
  voiceRequest = crypto.randomUUID()
  setVoiceStatus('Загружаем голос…')
  send('warmVoice', { ...voiceSettings(), request: voiceRequest })
}
function voiceChooser() {
  const library = voices ?? []
  const names = ['Случайный из библиотеки', ...library]
  if (state.voice && !library.includes(state.voice)) names.push(state.voice)
  const label = info('Голос озвучки', voiceLabel())
  label.classList.add('voice-info')
  const local = library.filter(name => pocketVoices.has(name)).length
  const counts = { old: library.length - local, new: local, all: library.length }
  const choices = div('row voice-pools')
  choices.setAttribute('role', 'radiogroup')
  choices.setAttribute('aria-label', 'Набор голосов')
  for (const { id, label } of voicePools) {
    const input = el('input')
    input.type = 'radio'
    input.name = 'voice-pool'
    input.value = id
    input.checked = state.voicePool === id
    input.disabled = !!voices && !counts[id]
    input.setAttribute('aria-label', label)
    if (voices) input.setAttribute('aria-description', 'Доступно голосов — ' + counts[id])
    input.onchange = () => chooseVoice('', id)
    choices.append(tree('label', '', input, span(label), voices ? sub(counts[id]) : null))
  }
  const empty = sub('В этом наборе нет голосов. Выберите другой набор.')
  const pool = spread(div('info', txt('Набор голосов'), empty), choices)
  const hint = sub('')
  const deviceTitle = txt('')
  const selectedDevice = () => voiceDevices.findIndex(d => d.id === state.voiceDevice)
  const device = spread(
    div('info', deviceTitle, hint),
    select('Устройство синтеза речи', voiceDevices.map(d => d.label), selectedDevice(), (i) => {
      const next = voiceDevices[i].id
      const changeGpu = (state.voiceDevice === 'cuda') !== (next === 'cuda')
      if (changeGpu && playing?.kind === 'tts') stopSound()
      state.voiceDevice = next
      updateControls()
      save()
      prepareVoice()
    }),
  )
  function updateControls() {
    pool.style.display = state.voice ? 'none' : ''
    empty.style.display = voices && !counts[state.voicePool] ? '' : 'none'
    device.style.display = usesPocket() && (state.voice || !voices || local) ? '' : 'none'
    deviceTitle.textContent = !state.voice && state.voicePool === 'all' ? 'Синтез новых голосов' : 'Синтез речи'
    hint.textContent = voiceDevices[selectedDevice()].hint
  }
  function chooseVoice(voice, voicePool) {
    const wasPocket = usesPocket()
    if (playing?.kind === 'tts') stopSound()
    state.voice = voice
    state.voicePool = voicePool
    if (wasPocket !== usesPocket()) send('stopVoice')
    updateControls()
    save()
    prepareVoice()
  }
  updateControls()
  const chooser = spread(
    label,
    row(
      select('Голос озвучки', names, Math.max(0, names.indexOf(state.voice)),
        (i) => chooseVoice(i ? names[i] : '', state.voicePool)),
      button(
        voices ? 'Обновить голоса' : 'Загрузить голоса',
        () => send('voices'),
        'flat',
        'rewind',
        !!voices,
      ),
    ),
  )
  return div('voice-controls', chooser, pool, device)
}
function rewardsSettings() {
  const box = div(
    'section rewards',
    el('h2', '', 'Награды за баллы'),
    sub('Введите названия точно как в Twitch. Пока поле пустое, действует настройка старого модуля.'),
  )
  for (const key of ['tts', 'audio', 'music']) {
    if (!active(state, key)) continue
    const [field, label] = edit(
      catalog[key][0],
      state.rewards[key] || '',
      libraryRules[key] || 'Укажите название награды',
    )
    field.maxLength = 100
    field.onchange = () => {
      state.rewards[key] = field.value.trim()
      save()
    }
    box.append(label)
  }
  if (active(state, 'tts')) box.append(voiceChooser())
  if (active(state, 'spotify') && active(state, 'music'))
    box.append(autoPauseOption('Ставить Spotify на паузу во время заказов YouTube'))
  return box
}
function donationVoiceOption(key, local = false) {
  const dx = key === 'dx'
  const widget = !dx && !local && libraryRules.daWidget
  const disabled = !active(state, key) || state.services[key].mode !== 3
    ? 'Включите оповещения в OBS для ' + catalog[key][0] + ' в «Сервисах».'
    : !dx && !widget && !active(state, 'tts') ? 'Включите «Озвучку» в «Сервисах».' : ''
  const name = dx ? 'Озвучка DonateX' : widget ? 'Звук DonationAlerts' :
    local ? 'Голос Аметиста' : 'Озвучивать сообщения DonationAlerts'
  const label = checkLabel(name,
    widget ? state.daWidget : state.readDonation[key], (on) => {
      if (widget) {
        state.daWidget = on
        if (on) state.readDonation.da = false
      } else state.readDonation[key] = on
      if (!on || widget) {
        soundQueue = soundQueue.filter(item => item.provider !== key &&
          !(widget && item.kind === 'follow' && item.rule.audio === 'widget'))
        if (playing?.provider === key || (widget && playing?.widget)) stopSound()
      }
      save()
      if (widget) {
        configure()
        if (page === 'services') refreshService('da')
      }
    }, !!disabled)
  label.title = disabled || (dx
    ? 'Готовая озвучка DonateX или запись зрителя. Если файла нет, донат показывается без звука.'
    : widget ? 'Звуки и озвучка из виджета DonationAlerts. Громкость регулируется в микшере в строке «Донаты».'
      : 'Читать сообщения DonationAlerts голосом из библиотеки Аметиста.')
  return label
}
function autoPauseOption(label) {
  return checkLabel(label, state.pauseSpotify, value => {
    state.pauseSpotify = value
    syncSpotifyPause()
    save()
  })
}
function syncSpotifyPause() {
  if (!currentVideo || !state.live || !online.spotify || !!currentVideo.restoreSpotify === state.pauseSpotify) return
  // An iframe can report ready and then reject embedding without ever playing.
  if (state.pauseSpotify && !currentVideo.started) return
  currentVideo.restoreSpotify = state.pauseSpotify
  send('spotify', { action: state.pauseSpotify ? 'duck' : 'restore' })
}
function logEvent(kind, title, text, status, repeat = false) {
  const item = {
    id: crypto.randomUUID(),
    target: 'obs',
    kind,
    title,
    text,
    repeat,
    state: status,
    time: Date.now(),
  }
  queue.history.unshift(item)
  queue.history = queue.history.slice(0, 150)
  refreshHome()
  publish()
  return item
}
function widgetAlert(item) {
  return !!item.da && daWidget() && (item.kind !== 'follow' || item.rule.audio === 'widget')
}
function canPlayAlert(item) {
  if (!item.real || !active(state, item.provider) || state.services[item.provider].mode !== 3 ||
      item.rule.order === 3) return false
  if (item.kind === 'follow')
    return item.rule.sound > 0 && (widgetAlert(item) || item.rule.audio === 'chime' ||
      (item.rule.audio === 'file' && followFile))
  if (widgetAlert(item)) return item.rule.voice > 0 || (item.rule.order < 2 && item.rule.sound > 0)
  if (!state.readDonation[item.provider] || !item.rule.voice) return false
  if (item.provider === 'dx') return !!item.voiceRef
  return active(state, 'tts') && !!item.text.trim()
}
function queueAlertAudio(item) {
  if (!state.live || !item || item !== queue.current || !canPlayAlert(item) ||
      playing?.alertId === item.id || soundQueue.includes(item)) return
  if (widgetAlert(item) && (item.nextClip || 0) >= item.da.clips.length) return
  stopFollowPreview()
  soundQueue.unshift(item)
  pumpAudio()
}
function pumpAudio() {
  if (playing || !soundQueue.length || !state.live) return
  const item = soundQueue.shift()
  const alert = item.kind === 'alert' || item.kind === 'follow'
  if (alert && item.id !== queue.current?.id) {
    pumpAudio()
    return
  }
  const enabled = alert ? canPlayAlert(item) : active(state, item.kind)
  if (!enabled || mute) {
    if (!alert) item.state = 'Пропущено'
    if (item.da) item.nextClip = item.da.clips.length
    refreshHome()
    publish()
    pumpAudio()
    return
  }
  const target = alert && item.target === 'local' ? 'local' : 'live'
  const kind = alert ? 'alert' : item.kind
  const widget = widgetAlert(item)
  let gain = item.kind === 'follow' ? item.rule.sound / 100 : alert ? item.rule.voice / 100 : 1
  let id = item.id, clipRef
  if (widget) {
    // Widget intro and speech arrive separately. OBS deduplicates per playback ID.
    item.nextClip ??= 0
    while (item.nextClip < item.da.clips.length) {
      const clip = item.da.clips[item.nextClip++]
      if (!clip.voice && item.rule.order === 2) continue
      gain = clip.volume * (clip.voice && item.kind !== 'follow' ? item.rule.voice : item.rule.sound) / 100
      if (!gain) continue
      if (!clip.clipRef) {
        item.voiceError = 'Не удалось прочитать аудиофайл DonationAlerts.'
        refreshHome()
        continue
      }
      clipRef = clip.clipRef
      if (item.nextClip > 1) id = crypto.randomUUID()
      break
    }
    if (!clipRef) return pumpAudio()
  }
  const { local, obs } = levels(kind, target, gain)
  playing = { kind, id, target, gain, live: true, provider: item.provider, widget, alertId: alert ? item.id : null }
  if (!alert) item.state = 'Подготовка'
  const audio = { local, obs: outputs ? obs : 0, live: true, id }
  if (widget) return send('daAudio', { ...audio, clipRef })
  if (item.kind === 'follow') return send('followSound', { ...audio, source: item.rule.audio })
  // DonateX owns the voice choice. Its media reference is local to the desktop.
  if (item.provider === 'dx') return send('dxVoice', { ...audio, voiceRef: item.voiceRef })
  send(item.kind === 'audio' ? 'clip' : 'voice', {
    ...audio,
    text: item.text,
    name: item.kind === 'alert' ? '' : item.title,
    ...voiceSettings(),
  })
}
function musicLevels() {
  const [local, obs] = state.levels.music
  video.level(mute ? 0 : local)
  send('video', { action: 'level', local: mute ? 0 : local, volume: mute ? 0 : obs })
}
function refreshMusic(track = shownTrack) {
  if (page !== 'music') return
  musicView.update({
    current: currentVideo, track, orders, recent: recentOrders,
    imported: state.legacyOrders,
    receiver: videoReceiver, videoClips, watchFirst: state.watchFirst, obsClip: state.obsClip,
    enabled: active(state, 'music'), login: state.login, look: state.looks.track,
    spotify: active(state, 'spotify') && state.live && !!online.spotify && spotifyHasPlayer,
    spotifyPlaying, spotifyCanSkip, levels: state.levels.music, mute,
  })
}
function setVideoPause(paused, fromPlayer = false) {
  if (!currentVideo || !!currentVideo.paused === paused) return
  currentVideo.paused = paused
  if (currentVideo.watch) watchClock()
  currentVideo.state = paused ? 'На паузе' : currentVideo.started ? 'Воспроизведение' : 'Загрузка'
  if (!fromPlayer && !currentVideo.watch) video.pause(paused)
  if (currentVideo.watch && currentVideo.track && paused) {
    currentVideo.track = { ...currentVideo.track, paused: true }
    updateTrack()
  }
  send('video', { action: paused ? 'pause' : 'resume' })
  refreshMusic()
  refreshHome()
  publish()
}
function requestVideoInfo(item) {
  if (item.requested || item.meta) return
  item.requested = true
  send('videoInfo', { video: item.video })
}
function addOrder(item, id) {
  recentOrders.unshift(item)
  if (recentOrders.length > 30) recentOrders.pop()
  item.video = id
  if (!id) item.state = 'Нужна ссылка YouTube'
  else if (orders.length >= 50) item.state = 'Очередь заполнена'
  else {
    if (currentVideo) {
      const known = recentOrders.find(entry => entry.video === id && (entry.meta || entry.track?.artist))
      if (known) {
        const { title, artist } = known.meta || known.track
        item.meta = { title, artist }
      } else requestVideoInfo(item)
    }
    orders.push(item)
    nextVideo()
  }
  refreshMusic()
  refreshHome()
  publish()
}
function manualOrder(link, name) {
  if (!active(state, 'music')) return 'Включите YouTube в «Сервисах».'
  const id = videoId(link)
  if (!id) return 'Вставьте ссылку на ролик YouTube.'
  if (orders.length >= 50) return 'В очереди уже 50 заказов. Освободите место для нового.'
  const item = logEvent('music', name.trim() || state.login || 'Стример', 'https://youtu.be/' + id, 'В очереди')
  item.manual = true
  addOrder(item, id)
  return ''
}
function resumeImported() {
  if (!active(state, 'music') || !state.legacyOrders.length) return
  const count = Math.min(50 - orders.length, state.legacyOrders.length)
  if (count < 1) return say('Освободите место в очереди')
  const batch = state.legacyOrders.splice(0, count)
  save()
  for (const track of batch) {
    const item = logEvent('music', track.by || 'Зритель', 'https://youtu.be/' + track.video, 'В очереди')
    item.manual = !!track.manual
    item.video = track.video
    if (track.title) item.meta = { title: track.title, artist: track.artist || '' }
    recentOrders.unshift(item)
    orders.push(item)
  }
  recentOrders.splice(30)
  nextVideo()
  refreshMusic()
  refreshHome()
  publish()
}
function changeOrder(item, next) {
  const i = orders.indexOf(item)
  if (i < 0) return
  orders.splice(i, 1)
  if (next) orders.unshift(item)
  else item.state = 'Убрано'
  refreshMusic()
  refreshHome()
  publish()
}
function clearMusic() {
  for (const item of orders) item.state = 'Отключено'
  orders = []
  finishVideo('Отключено')
}
function controlMusicOrder(message) {
  const [, action, id] = message.split(':')
  const item = currentVideo
  if (!item || item.id !== id) return
  if (action === 'pause' || action === 'resume') setVideoPause(action === 'pause')
  else if (action === 'skip') finishVideo('Пропущено')
  else if (action === 'repeat') {
    const replay = logEvent('music', item.title, item.text, 'Загрузка', true)
    replay.video = item.video
    replay.manual = item.manual
    const track = item.meta || item.track
    if (track) replay.meta = { title: track.title, artist: track.artist }
    recentOrders.unshift(replay)
    recentOrders.splice(30)
    finishVideo('Перезапущено', null, replay)
  }
}
function finishVideo(status, problem, replay = null) {
  if (!currentVideo) return
  const last = currentVideo
  last.state = status
  if (problem) {
    last.problem = problem
    if (!last.track?.artist) requestVideoInfo(last)
  }
  currentVideo = null
  video.stop()
  videoBox.hidden = true
  videoBox.replaceChildren()
  send('video', { action: 'stop' })
  if (replay) return startOrder(replay, last.restoreSpotify, !!last.watch)
  if (state.live && last.restoreSpotify && !orders.length) send('spotify', { action: 'restore' })
  refreshHome()
  publish()
  nextVideo(last.restoreSpotify)
  updateTrack()
}
// "Auto" preserves existing scenes: the embedded player was visible, the watch page was audio-only.
function showObsClip(item) {
  return state.obsClip === 'on' || (state.obsClip === 'auto' && !item.watch)
}
function setObsClip(mode) {
  const item = currentVideo
  const wasVisible = item && showObsClip(item)
  state.obsClip = mode
  const showClip = item && showObsClip(item)
  if (item && wasVisible !== showClip) {
    item.clip = undefined
    // Older sources can stop a player but cannot hide it. Rejoin at the current position when shown.
    if (!item.watch && !videoClips && showClip) startVideoSource(item)
    else send('video', { action: 'clip', id: item.id, showClip })
  }
  save()
  refreshMusic()
}
function startWatch(item, position = 0) {
  const [local, obs] = state.levels.music
  watchClock()
  item.watch = true
  item.clip = undefined
  item.started = false
  item.state = item.paused ? 'На паузе' : 'Загрузка YouTube'
  item.track = null
  requestVideoInfo(item)
  videoBox.hidden = false
  videoBox.replaceChildren(spread(
    button('Показать YouTube', () => send('video', { action: 'show' }), 'flat', 'pop'),
    button('Пропустить видео', () => finishVideo('Пропущено'), 'flat', 'skip', true),
  ))
  send('video', {
    action: 'watch', id: item.id, video: item.video, local: mute ? 0 : local,
    showClip: showObsClip(item),
    volume: mute ? 0 : obs, minutes: libraryRules.minutes, paused: !!item.paused,
    offset: Math.max(0, Math.floor(position / 1000)),
  })
  updateTrack()
  refreshHome()
  publish()
}
function watchState(m) {
  const item = currentVideo
  if (!item?.watch || item.id !== m.id) return
  if (m.state === 'ended') return finishVideo('Завершено')
  if (m.state === 'limit') return finishVideo('Лимит времени')
  if (m.state === 'closed') return finishVideo('Пропущено')
  if (m.state === 'error' || m.state === 'timeout') return finishVideo('Не удалось запустить', {
    text: m.state === 'timeout' ? 'Плеер YouTube не начал воспроизведение за 45 секунд.' :
      'Не удалось воспроизвести ролик на странице YouTube. Проверьте доступ в браузере.',
    retry: true,
  })
  item.watchState = m.state
  item.audio = m.audio
  item.clip = m.clip
  item.ad = m.ad
  const fastAt = watchClock(m.state === 'playing' && !m.ad && !m.seeking && !item.paused ? m.elapsed : undefined)
  if (fastAt !== undefined) return recoverVideoSpeed(fastAt)
  if (m.state === 'playing' || m.state === 'paused' || (item.started && m.state === 'buffering')) {
    progressVideo({ elapsed: m.elapsed, duration: m.duration, at: Date.now(), paused: m.ad || m.state !== 'playing' },
      m.state === 'playing' ? 1 : m.state === 'paused' ? 2 : undefined)
  } else refreshMusic()
}
function startVideoSource(item) {
  const track = item.track
  const elapsed = track ? track.elapsed + (item.paused || track.paused ? 0 : Date.now() - track.at) : 0
  send('video', {
    action: 'start', id: item.id, video: item.video, volume: mute ? 0 : state.levels.music[1],
    showClip: showObsClip(item),
    minutes: libraryRules.minutes, paused: !!item.paused, offset: Math.max(0, Math.floor(elapsed / 1000)),
  })
}
function nextVideo(alreadyPaused = false) {
  if (currentVideo || !orders.length || !active(state, 'music')) return
  startOrder(orders.shift(), alreadyPaused, state.watchFirst)
}
function startOrder(item, alreadyPaused, watch) {
  currentVideo = item
  item.state = 'Загрузка'
  item.restoreSpotify = alreadyPaused
  if (watch) return startWatch(item)
  updateTrack()
  videoBox.replaceChildren(
    spread(
      txt('YouTube · ' + item.title),
      button('Пропустить видео', () => finishVideo('Пропущено'), 'flat', 'skip', true),
    ),
  )
  videoBox.hidden = false
  video.start(item.video, mute ? 0 : state.levels.music[0], libraryRules.minutes)
  startVideoSource(item)
  refreshHome()
  publish()
}
function reward(m) {
  const rules = { ...libraryRules }
  for (const [k, v] of Object.entries(state.rewards))
    if (v) {
      rules[k] = v
      rules[k + 'Id'] = ''
    }
  const kind = rewardKey(m, rules, (k) => active(state, k))
  if (!kind) return
  const item = logEvent(kind, m.name, m.text || m.title, 'В очереди')
  if (kind === 'music') return addOrder(item, videoId(m.text || ''))
  if (soundQueue.length >= 30) item.state = 'Очередь заполнена'
  else {
    soundQueue.push(item)
    pumpAudio()
  }
  refreshHome()
  publish()
}
async function donation(m, epoch, rerun) {
  const amount = Number(String(m.amount).replace(',', '.'))
  if (!Number.isFinite(amount) || amount <= 0 || !active(state, m.key)) return
  const currency = m.currency === 'RUB' ? '₽' : m.currency
  const title = m.name + ' · ' + amount.toLocaleString('ru-RU') + ' ' + currency
  if (state.services[m.key].mode === 2) {
    logEvent('alert', title, m.text, 'Только лента', rerun)
    return
  }
  const rule = editor.eventRule(m.key, Math.round(amount * 100), m.currency)
  let picture = ''
  try {
    picture = await editor.previewPNG(rule)
  } catch {
    say('Не удалось загрузить рисунок доната')
  }
  if (epoch === generation && state.live && active(state, m.key) && state.services[m.key].mode === 3)
    queue.add({
      eventId: m.eventId,
      provider: m.key,
      kind: 'alert',
      target: 'obs',
      real: true,
      voiceRef: m.key === 'dx' ? m.voiceRef : undefined,
      da: m.da,
      title,
      text: m.text,
      picture,
      rule,
      seconds: rule.duration,
    }, { repeat: rerun })
}
async function follow(m, epoch, repeat) {
  const title = m.name || m.login || 'Зритель Twitch'
  const rule = editor.eventRule('follow')
  const text = rule.caption
  if (state.services.follow.mode !== 3) return logEvent('follow', title, text, 'Только лента', repeat)
  const picture = await editor.previewPNG(rule).catch(() => '')
  if (epoch !== generation || !state.live || !active(state, 'follow') || state.services.follow.mode !== 3) return
  const added = queue.add({ eventId: m.eventId, provider: 'follow', kind: 'follow', target: 'obs',
    real: true, da: m.da, title, text, picture, rule, seconds: rule.duration }, { repeat })
  if (!added) logEvent('follow', title, text, 'Только лента', repeat)
}
function alertEvent(m, repeat = false) {
  const widget = m.op === 'daWidget'
  const follower = (widget ? m.kind : m.op) === 'follow'
  if (follower && !active(state, 'follow')) return
  if (widget && !daWidget()) return
  if (widget || (daWidget() && (m.key === 'da' || follower))) {
    const pair = alerts.receive(m)
    if (!pair) return
    if (!pair.fresh) {
      if (queue.current?.da === pair.record) {
        if (m.phase === 'clip' && widgetAlert(queue.current)) queueAlertAudio(queue.current)
        if (m.phase === 'end') refreshHome()
      }
      return
    }
    repeat = pair.repeat
    m = { ...m, key: follower ? 'follow' : 'da', da: pair.record,
      eventId: follower && widget ? 'da:' + m.eventId : m.eventId,
      name: m.name || m.login || (follower ? 'Зритель Twitch' : 'Аноним') }
  }
  const epoch = generation
  incoming = incoming.then(() => {
    if (epoch !== generation || !state.live) return
    if (follower) return active(state, 'follow') && follow(m, epoch, repeat)
    return donation(m, epoch, repeat)
  }).catch(() => say('Не удалось обработать оповещение'))
}
function onLive(m) {
  if (!state?.live && m.op !== 'videoInfo') return
  if (m.op === 'daStatus') {
    if (daWidget()) {
      daStatus = m.status
      updateAlertStatus()
    }
    return
  }
  if (m.op === 'daWidget') return alertEvent(m)
  if (m.op === 'spotifyTrack') {
    if (!active(state, 'spotify') || !online.spotify) return
    spotifyPlaying = m.playing ?? !!m.track
    spotifyHasPlayer = m.hasPlayer ?? true
    spotifyCanSkip = !!m.canSkip
    spotifyTrack = m.track ? { ...m.track, source: 'Spotify', at: Date.now() } : null
    updateTrack()
    return
  }
  if (m.op === 'videoInfo') {
    if (!m.title && !m.artist) return
    const previousTitle = currentVideo?.meta?.title
    for (const item of new Set([currentVideo, ...orders, ...recentOrders])) {
      if (!item || item.video !== m.video) continue
      item.meta = { title: m.title, artist: m.artist }
      if (item.track) item.track = {
        ...item.track, title: m.title || item.track.title, artist: m.artist || item.track.artist,
      }
    }
    updateTrack()
    if (currentVideo?.meta?.title !== previousTitle) publish()
    return
  }
  if (m.op === 'identity') {
    const changed = state.twitchId !== m.id
    if (changed) {
      chatChannelId = ''
      canModerate = false
    }
    // Drop the former channel's panel and any active OBS effect on a Twitch account change.
    if (state.login && state.login !== m.login) send('petsDispose')
    state.login = m.login
    state.twitchId = m.id
    save()
    syncChat()
    const b = badge.querySelector('b')
    if (b) b.textContent = m.login
    const avatar = badge.querySelector('.avatar')
    if (avatar) avatar.textContent = m.login[0].toUpperCase()
    if (changed && active(state, 'seven') && state.services.seven.auto) start7()
    return
  }
  if (m.op === 'connection') {
    if (m.key === 'spotify' && !m.online) {
      spotifyTrack = null
      spotifyPlaying = spotifyCanSkip = spotifyHasPlayer = false
      updateTrack()
    }
    online[m.key] = m.online
    if (m.key === 'twitch') {
      chatChannelId = m.online && m.channelId === state.twitchId ? m.channelId : ''
      canModerate = !!chatChannelId && m.canModerate === true
    }
    if (m.key === 'spotify') {
      syncSpotifyPause()
      refreshMusic()
    }
    linkMessages[m.key] = m.text
    setStatus(m.key, m.key === 'da' ? daLabel() : m.text)
    if (m.key === 'twitch') {
      followStatus = m.follow || 'off'
      if (active(state, 'chat')) setStatus('chat', m.text)
      if (active(state, 'follow')) setStatus('follow', followLabel())
      if (page === 'services') refreshService('follow')
    }
    banner()
    return
  }
  const raid = m.op === 'raid'
  if (raid && (!m.channelId || m.channelId !== state.twitchId || !Number.isSafeInteger(m.viewers) || m.viewers < 0)) return
  // DonateX sends the original payment ID for every requested replay.
  // Remember it even if the replay arrived before the original notification.
  const rerun = m.op === 'donation' && m.key === 'dx' && m.rerun === true && !!m.eventId
  if (!seen.accept(m) && !rerun) return
  if ((m.op === 'message' || m.op === 'reward' || raid) && active(state, 'chat')) {
    rows.push({
      at: Date.now(),
      seq: ++sequence,
      userId: m.userId,
      rewardId: m.rewardId,
      reward: m.op === 'reward' ? { title: m.title, cost: m.cost } : undefined,
      badgeInfo: m.badgeInfo,
      login: m.login,
      name: m.name,
      text: raid ? raidViewers(m.viewers) : m.text,
      viewers: raid ? m.viewers : undefined,
      color: m.color,
      badges: m.badges,
      twitch: m.twitch,
      time: now(),
      kind: raid ? 'raid' : classify(m, state.login, state.bots),
    })
    if (rows.length > 150) rows.shift()
    if (m.op === 'message') publish()
    else syncChat()
  }
  if (m.op === 'reward') reward(m)
  else if (m.op === 'donation' || m.op === 'follow') alertEvent(m, rerun)
}

function say(text) {
  toast.textContent = text
  toast.hidden = false
  clearTimeout(notifyTimer)
  notifyTimer = setTimeout(() => (toast.hidden = true), 4000)
}
function save() {
  send('save', { data: state })
}
function info(label, desc) {
  return div('info', txt(label), sub(desc))
}
function checkLabel(name, on, change, disabled = false) {
  const input = el('input')
  input.type = 'checkbox'
  input.checked = on
  input.disabled = disabled
  input.onchange = () => change(input.checked)
  return tree('label', 'check', input, span(name))
}
function select(label, values, index, change) {
  const input = el('select')
  input.setAttribute('aria-label', label)
  values.forEach((v, n) => input.add(new Option(v, n)))
  input.selectedIndex = index
  input.onchange = () => change(input.selectedIndex)
  return input
}
function edit(label, value, hint) {
  const input = el('input')
  input.value = value
  input.placeholder = hint
  input.maxLength = 25
  input.setAttribute('aria-label', label)
  return [input, tree('label', 'input', sub(label), input)]
}
function dialog(name, ...children) {
  document.querySelector('.twitch-chat-hint[open]')?.close()
  modal.replaceChildren(
    spread(
      el('h2', '', name),
      button('Закрыть', () => modal.close(), 'flat', 'cross', true),
    ),
    ...children,
  )
  if (!modal.open) {
    if (page === 'pets' && petSlot) {
      send('petsHide')
      modal.addEventListener(
        'close',
        () => {
          if (page === 'pets') showPets()
        },
        { once: true },
      )
    }
    modal.showModal()
  }
}
function run(action) {
  return () => {
    modal.close()
    action()
  }
}
function chatData(type) {
  return {
    enabled: active(state, 'chat'),
    live: state.live,
    online: !!online.twitch,
    channel: state.login,
    channelId: chatChannelId,
    canModerate,
    rows: active(state, 'chat') ? chatRows(rows) : [],
    emotes,
    look: state.looks[type] || {},
    overlayLook: state.looks.overlay,
    presets: state.looks.presets,
  }
}
function publicChatRows() {
  // Only actual chat messages belong in the viewer overlay. A redemption can also have its own message.
  return active(state, 'chat') ? rows.filter((m) => !m.reward && m.kind !== 'raid').map(({ userId, rewardId, ...row }) => row) : []
}
let previousChat
function eventStatus(item) {
  return item.repeat ? 'Повтор · ' + item.state : item.state
}
function publish() {
  if (!state.configured) return
  const summarize = (item) => ({
    id: item.id, title: item.title, text: item.text, state: eventStatus(item), kind: item.kind,
  })
  const current = queue.current?.target === 'obs' ? summarize(queue.current) : null
  const history = queue.history
    .filter((e) => e.target === 'obs')
    .map(summarize)
    .slice(0, 40)
  const publicRows = publicChatRows()
  const needed = Object.create(null)
  for (const entry of publicRows)
    for (const word of entry.text.split(/\s+/))
      if (typeof emotes[word] === 'string') needed[word] = emotes[word]
  const alert = current ? { ...current, picture: queue.current.picture, rule: queue.current.rule } : null
  const overlayLook = appearance(state.looks.overlay, true)
  send('publish', {
    // Desktop-only. The playing video has already been removed from orders.
    petMusicWaiting: state.live && active(state, 'music') && active(state, 'pets') ? orders.length : null,
    overlay: {
      current: alert,
      overlay: visible(publicRows, state.filters).slice(-overlayLook.limit),
      look: overlayLook,
      emotes: needed,
    },
    view: {
      current,
      musicOrder: currentVideo && {
        id: currentVideo.id, title: currentVideo.track?.title || currentVideo.meta?.title || 'Заказ YouTube',
        paused: !!currentVideo.paused,
      },
      history,
      rows: publicRows,
      look: state.looks.dock || {},
      emotes,
      levels: state.levels,
      status: Object.keys(catalog)
        .filter((k) => active(state, k))
        .map((key) => ({ key, title: catalog[key][0], text: statuses[key] || 'Нет проверки' })),
    },
  })
  syncChat()
}
function syncChat() {
  if (!state.configured) return
  const chat = chatData('dock')
  const stamp = [
    rows.at(-1),
    rows.length,
    emotes,
    state.looks.window,
    state.looks.dock,
    state.looks.overlay,
    state.looks.presets,
    chat.enabled,
    chat.online,
    chat.live,
    chat.channel,
    chat.channelId,
    chat.canModerate,
  ]
  if (!previousChat || stamp.some((v, i) => previousChat[i] !== v)) {
    previousChat = stamp
    send('chatState', { ...chat, look: state.looks.window || {} })
    displayChat?.(chat)
  }
}
function chatAction(type, action, data) {
  if (!active(state, 'chat')) return
  if (action === 'theme') state.looks[data.overlay && type === 'dock' ? 'overlay' : type] = { ...data.value }
  if (action === 'presets' && Array.isArray(data.value)) state.looks.presets = data.value.slice(0, 12)
  if (action === 'message' && state.live) {
    if (online.twitch && data.text?.trim()) send('postChat', { text: data.text.slice(0, 500) })
    return
  }
  if (action === 'message' && data.text?.trim())
    rows.push({ text: data.text.slice(0, 250), name: state.login || 'Стример', time: now(), at: Date.now(), seq: ++sequence })
  if (rows.length > 150) rows.splice(0, rows.length - 150)
  if (action === 'theme' || action === 'presets') save()
  publish()
}
function addExamples() {
  rows.push(
    ...[
      ['Рыжик', 'За сундуком ещё один проход', 'normal'],
      ['Бот', 'Команды канала', 'bots'],
      ['Лиса', '!покормить', 'commands'],
      [state.login || 'Стример', 'Питомец поел', 'replies'],
      ['Маяк', 'Вот это было красиво! ' + (Object.keys(emotes)[0] || ''), 'normal'],
    ].map(([name, text, kind]) => ({ name, text, kind, time: now(), at: Date.now(), seq: ++sequence })),
  )
  rows = rows.slice(-150)
  publish()
}
function setStatus(key, value) {
  statuses[key] = value
  for (const x of document.querySelectorAll('[data-check="' + key + '"]')) x.textContent = value
  publish()
}
function stop7() {
  ++connectEpoch
  clearTimeout(pendingRefresh)
  cancel7?.()
  cancel7 = null
  for (const key of ['global', 'channel']) {
    send('cancel', { key })
    delete requests[key]
  }
  emotes = {}
}
function start7() {
  stop7()
  if (!active(state, 'seven')) return
  const generation = connectEpoch,
    sets = new Emotes()
  const ids = state.twitchId ? ['global', state.twitchId] : ['global']
  let remaining = ids.length
  function loaded() {
    if (generation !== connectEpoch || --remaining > 0) return
    emotes = sets.merged()
    if (!sets.sets.size) {
      setStatus('seven', 'Нет ответа')
      return
    }
    const count = Object.keys(emotes).length
    const prefix = count + ' смайлов' + (sets.sets.size < ids.length ? ' · без канала' : '')
    setStatus('seven', prefix)
    cancel7 = subscribe(
      [...sets.sets.keys()],
      (event) => {
        if (generation !== connectEpoch) return
        if (sets.delta(event)) {
          emotes = sets.merged()
          setStatus('seven', Object.keys(emotes).length + ' смайлов · обновлено')
        } else if (event.type === 'emote_set.update') {
          clearTimeout(pendingRefresh)
          pendingRefresh = setTimeout(start7, 3500)
        }
      },
      (label) => {
        if (generation === connectEpoch) setStatus('seven', Object.keys(emotes).length + ' · ' + label)
      },
    )
  }
  setStatus('seven', 'Загружаем смайлы')
  for (const channel of ids) {
    const key = channel === 'global' ? 'global' : 'channel',
      id = crypto.randomUUID()
    requests[key] = {
      id,
      done: (m) => {
        if (m.set) sets.snapshot(m.set)
        loaded()
      },
    }
    send('emotes', { key, channel, id })
  }
}
function check(key) {
  if (!active(state, key)) return
  if (key === 'follow') {
    if (state.live) send('check', { key: 'twitch' })
    else setStatus(key, followLabel())
    return
  }
  if (state.live && key === 'chat') {
    send('check', { key: 'twitch' })
    return
  }
  if (state.live && ['da', 'dx', 'spotify'].includes(key)) {
    send('check', { key })
    return
  }
  const id = crypto.randomUUID()
  setStatus(key, 'Проверяем…')
  requests[key] = {
    id,
    done: (m) => {
      if (!active(state, key) || (state.live && ['da', 'dx', 'spotify', 'chat'].includes(key))) return
      if (key === 'cat') updateCatName(m.name)
      setStatus(key, key === 'tts' && voiceStatus ? voiceStatus : m.text + ' · ' + now())
    },
  }
  send('check', { key, id, channel: state.login })
}
function checkAll(auto = false) {
  for (const [key, s] of Object.entries(state.services))
    if (active(state, key) && (!auto || s.check) && !(auto && s.auto && ['seven', 'cat'].includes(key)))
      check(key)
  if (!auto) {
    say('Проверяем доступность без звука и событий')
    if (page === 'home') renderHome()
  }
}
function updateCatName(name) {
  if (typeof name !== 'string' || catName === name) return
  catName = name
  refreshService('cat')
}
function changeService(k, value, mode) {
  const s = state.services[k]
  // Discovery is also available in the wizard. Only begin() and the manual button launch the cat.
  if (k === 'cat' && value && !s.enabled && !catName) send('findCat')
  s.enabled = value
  if (mode) s.mode = mode
  if (state.configured) {
    if (!active(state, k)) {
      send('cancel', { key: k })
      delete requests[k]
      delete statuses[k]
      if (k === 'seven') stop7()
      if (k === 'chat') send('closeChat')
      if (k === 'cat') send('stopCat')
      soundQueue = soundQueue.filter((item) => {
        if (item.kind !== k) return true
        item.state = 'Отключено'
        return false
      })
      if (playing?.kind === k || playing?.provider === k || (k === 'da' && playing?.widget) ||
          (k === 'tts' && playing?.provider === 'da' && !playing.widget))
        stopSound()
      queue.disable(k)
    } else if (k === 'seven' && s.auto) start7()
    else if (mode === 2 && ['da', 'dx', 'follow'].includes(k)) {
      if (k === 'da' && playing?.widget) stopSound()
      queue.disable(k)
    }
    save()
    publish()
    if (k === 'pets') {
      if (!value) send('petsDispose')
      nav.querySelector('[data-pets]')?.remove()
      if (value) addPets()
    }
    configure()
  }
  refreshService(k)
  if (k === 'tts') refreshService('da')
  if (page === 'services' && state.configured) {
    const top = content.scrollTop
    content.firstElementChild.replaceWith(connectionPanel())
    content.querySelector('.rewards')?.remove()
    if (hasRewardsPanel()) content.append(rewardsSettings())
    content.scrollTop = top
  }
}
function refreshService(k) {
  const selector = '[data-service="' + k + '"]'
  const item = shell.querySelector(selector)
  if (!item) return
  const panel = item.parentElement
  const pos = [panel.scrollTop, content.scrollTop, shell.scrollTop]
  const focused = [...item.querySelectorAll('input,select,button')].indexOf(document.activeElement)
  const next = services(!state.configured, k).firstChild
  item.replaceWith(next)
  if (focused >= 0) next.querySelectorAll('input,select,button')[focused]?.focus({ preventScroll: true })
  ;[panel.scrollTop, content.scrollTop, shell.scrollTop] = pos
}
function services(compact = false, only) {
  const body = div('service-list')
  for (const [k, [name, desc, sym]] of Object.entries(catalog)) {
    if (only && k !== only) continue
    const s = state.services[k],
      enabled = active(state, k),
      donation = ['da', 'dx'].includes(k)
    const switcher = checkLabel(name, donation ? enabled : s.enabled, (on) =>
      changeService(k, on, donation && s.mode < 2 ? 3 : undefined),
    )
    const status = sub(statuses[k] || 'Без проверки', 'service-status')
    status.dataset.check = k
    const details = div('info', switcher)
    if (k === 'cat' && enabled) {
      details.append(
        sub(catName ? 'Файл BongoCat.exe найден.' : 'BongoCat.exe не найден. Выберите файл вручную.'),
        sub('При запуске кота Windows может запросить права для помощника «Аметист». При выходе из панели кот закроется.'),
      )
    } else if (donation && compact) {
      details.append(sub(enabled
        ? 'Приём донатов через Аметист. Перед эфиром отключите старый виджет в OBS.'
        : 'Оповещения настраиваете вы. Подключить можно позже в «Сервисах».'))
    } else details.append(sub(desc))
    const label = div('label', icon(sym, 19), details)
    const options = div('options')
    if (k === 'follow' && !compact)
      options.append(button('Оформление и звук', () => navigate('alerts', true), '', 'dial'))
    if (k === 'follow' && !compact && enabled)
      options.append(checkLabel('Оповещения в OBS', s.mode === 3, (on) => changeService(k, true, on ? 3 : 2)))
    if (k === 'follow' && !compact && enabled && state.live && followStatus === 'permission') {
      const authorize = button('Войти в Twitch', () => signIn('twitch'))
      authorize.title = 'Разрешить получение новых фолловеров напрямую от Twitch'
      options.append(authorize)
    }
    if (donation && !compact && enabled)
      options.append(
        checkLabel('Оповещения в OBS', s.mode === 3, (on) => changeService(k, true, on ? 3 : 2)),
        donationVoiceOption(k),
      )
    if (k === 'da' && !compact && enabled && libraryRules.daWidget && !state.daWidget)
      options.append(donationVoiceOption('da', true))
    if (enabled && !compact && state.live && ['da', 'dx', 'spotify'].includes(k))
      options.append(button('Войти', () => signIn(k)))
    if (enabled && k !== 'follow') {
      if (k === 'cat' || (!compact && k === 'seven')) {
        options.append(
          checkLabel(k === 'cat' ? 'Запускать с Аметистом' : 'Запускать', s.auto, (v) => {
            s.auto = v
            if (state.configured) save()
          }),
        )
        if (k === 'cat') {
          options.append(button(catName ? 'Сменить файл' : 'Выбрать файл', () => send('chooseCat'), 'flat'))
          if (!catName) options.append(button('Найти BongoCat', () => send('findCat'), 'flat', 'search', true))
        }
      }
      if (!compact)
        options.append(
          checkLabel('Проверять', s.check, (v) => {
            s.check = v
            if (state.configured) save()
          }),
        )
      if (!compact) {
        if (k === 'cat') options.append(button('Запустить', () => send('startCat')))
        if (k === 'seven') options.append(button('Загрузить смайлы', start7))
        if (k === 'pets') options.append(button('Панель', openPets))
        options.append(button('Проверить ' + name, () => check(k), 'flat', 'rewind', true))
      }
    }
    if (!compact && enabled) details.append(status)
    const entry = div('service' + (enabled ? '' : ' inactive'), label, options)
    entry.dataset.service = k
    body.append(entry)
  }
  return body
}
function wizard() {
  const body = div('setup')
  const names = ['Канал', 'Сервисы', 'Звук и OBS']
  shell.className = 'setup-bg'
  shell.replaceChildren(body)
  body.append(
    spread(row(logo(), el('h2', '', 'Аметист')), sub('Версия 0.4.1')),
    div('steps', ...names.map((n, i) => span(n, i === step ? 'selected' : i < step ? 'done' : ''))),
  )
  let next = () => {
    step++
    wizard()
  }
  const finish = () => {
    state.configured = true
    state.migration = []
    save()
    begin()
    activation()
  }
  const imported = state.migration.length > 0
  if (step === 0) {
    const [login, loginLabel] = edit('Логин Twitch', state.login, 'Название канала')
    const [id, idLabel] = edit('Числовой ID Twitch для смайлов канала', state.twitchId, 'Необязательно')
    body.append(
      el('h1', '', imported ? 'Настройки старой панели перенесены' : 'Подготовка к эфиру'),
      el(
        'p',
        '',
        imported ? 'Проверьте канал. Аккаунты подключатся только после нажатия «Подключить».' :
          'Настройте этот компьютер. У каждого канала будут свои сервисы, оформление и уровни звука.',
      ),
      div(
        'safe',
        icon('shield', 22),
        imported ? tree('details', 'legacy-report',
          el('summary', '', 'Что найдено на этом компьютере'),
          ...state.migration.map(text => sub(text))) : info(
          'Один вход для чата и наград',
          'После настройки включите подключения в разделе «Сервисы». При необходимости подтвердите доступ через обычный браузер.',
        ),
      ),
      div('fields', loginLabel, idLabel),
      sub('Можно пропустить оба поля. После входа Twitch подставит логин и ID для 7TV и питомцев.'),
    )
    next = (useImported = false) => {
      const value = login.value.trim().replace(/^#/, '').toLowerCase(),
        num = id.value.trim()
      if (value && !/^[a-z0-9_]{1,25}$/.test(value)) {
        say('Введите только логин Twitch')
        login.focus()
        return
      }
      if (num && !/^[0-9]{1,20}$/.test(num)) {
        say('ID состоит из цифр')
        id.focus()
        return
      }
      state.login = value
      state.twitchId = num
      if (useImported) return finish()
      step++
      wizard()
    }
  } else if (step === 1) {
    body.append(
      el('h2', '', 'Какие сервисы подключить?'),
      sub('Выбор можно изменить позже. Выключение сохраняет данные сервиса.'),
      services(true),
    )
  } else {
    body.append(
      el('h2', '', 'Уровни звука'),
      sub('Раздельные уровни для вас и зрителей. Предлагаемые дорожки сохраняются только здесь.'),
      mixer(true),
      checkLabel('В следующий раз запускать Аметист в трее', state.tray, (v) => (state.tray = v)),
    )
    next = finish
  }
  const actions = row(button(step === 2 ? 'Открыть Аметист' : 'Далее', () => next(), 'primary'))
  if (imported && !step) {
    actions.replaceChildren(
      button('Настроить сервисы', () => next(), 'flat'),
      button('Открыть с этими настройками', () => next(true), 'primary'),
    )
  }
  if (step)
    actions.prepend(
      button(
        'Назад',
        () => {
          step--
          wizard()
        },
        'flat',
        'back',
      ),
    )
  body.append(spread(sub(step + 1 + ' из 3'), actions))
}
function mixer(first = false) {
  const result = div('mixer')
  const plan = planSources(state)
  if (!plan.length) return sub('Включите сервисы со звуком, чтобы настроить уровни.')
  for (const { key, title } of plan) {
    const levels = state.levels[key]
    const grid = div('mix-grid', txt(title))
    for (let i = 0; i < 2; i++) {
      const name = i ? 'В OBS' : 'У меня',
        value = sub(levels[i] + '%'),
        range = el('input')
      range.type = 'range'
      range.min = 0
      range.max = 100
      range.value = levels[i]
      range.setAttribute('aria-label', title + ' · ' + name)
      range.oninput = () => {
        levels[i] = Number(range.value)
        value.textContent = levels[i] + '%'
        if (playing?.kind === key || key === 'music') adjust()
      }
      range.onchange = () => {
        if (!first) {
          save()
          publish()
        }
      }
      grid.append(tree('label', 'level', spread(sub(name), value), range))
    }
    const bits = row()
    for (let n = 0; n < 6; n++) {
      const bit = 1 << n
      const b = pressed(
        button(String(n + 1), () => {
          levels[2] ^= bit
          pressed(b, !!(levels[2] & bit))
          if (!first) save()
        }),
        !!(levels[2] & bit),
      )
      b.setAttribute('aria-label', title + ' · дорожка ' + (n + 1))
      bits.append(b)
    }
    grid.append(div('level', sub('Дорожки OBS'), bits))
    result.append(grid)
  }
  return result
}
function stopSound() {
  const item = queue.history.find((x) => x.id === playing?.id)
  if (item && item.kind !== 'alert' && ['Звучит', 'Подготовка'].includes(item.state))
    item.state = 'Остановлено'
  send('stop')
  const preview = playing?.preview
  playing = null
  if (preview) editor.updateListening()
  queueMicrotask(pumpAudio)
  refreshHome()
}
function levels(kind, target, gain = 1) {
  const [a, b] = state.levels[kind]
  return {
    local: mute || target === 'obs' ? 0 : Math.round(a * gain),
    obs: mute || target === 'local' ? 0 : Math.round(b * gain),
  }
}
function adjust() {
  if (currentVideo) musicLevels()
  if (playing) send('levels', levels(playing.kind, playing.target, playing.gain))
  else if (mute) send('stop')
}
function play(kind, target = 'local', text = 'Проверка звука. Аметист готов.') {
  if (playing?.live) {
    say('Сначала дождитесь конца награды')
    return
  }
  if (mute) {
    say('Сначала верните звук')
    return
  }
  const vol = levels(kind, target)
  if (!vol.local && !vol.obs) {
    say('Громкость на этом выходе равна нулю')
    return
  }
  if (target === 'obs' && !outputs) {
    say('Сначала подключите звуковой источник из раздела «Доки и OBS»')
    return
  }
  stopSound()
  const id = crypto.randomUUID()
  playing = { kind, target, id }
  send(kind === 'tts' ? 'voice' : 'local', { id, text, ...voiceSettings(), ...vol })
  refreshHome()
}
function stopFollowPreview() {
  if (playing?.preview) stopSound()
}
function previewFollowSound(rule) {
  if (playing?.live) return say('Дождитесь окончания оповещения или награды.')
  if (mute) return say('Сначала верните звук.')
  let gain = rule.sound / 100, clip
  if (rule.audio === 'widget') {
    if (!daWidget()) return say('Включите «Звук DonationAlerts» или выберите другой звук.')
    clip = queue.history.find(item => item.kind === 'follow' && item.da?.clips.some(c => c.clipRef))
      ?.da.clips.find(c => c.clipRef)
    if (!clip) return say('У виджета пока нет записи фоллова. Повторите оповещение в DonationAlerts.')
    gain *= clip.volume
  }
  const { local } = levels('alert', 'local', gain)
  if (!local) return say('Проверьте громкость фоллова и строку «Донаты» в микшере.')
  if (playing) stopSound()
  const id = crypto.randomUUID()
  playing = { kind: 'alert', target: 'local', id, gain, preview: true }
  editor.updateListening()
  const audio = { id, local, obs: 0, live: false }
  if (clip) send('daAudio', { ...audio, clipRef: clip.clipRef })
  else send('followSound', { ...audio, source: rule.audio })
}
function openPets() {
  if (!active(state, 'pets')) return
  if (!state.login) {
    say('Укажите логин Twitch в настройках')
    navigate('settings')
    return
  }
  navigate('pets')
}
let petObserver, petSlot
function showPets() {
  const channel = state.login
  petObserver?.disconnect()
  content.replaceChildren()
  petSlot = div('pet-slot', div('empty', icon('paw', 30), txt('Загружаем панель питомцев…')))
  content.append(petSlot)
  const slot = petSlot
  function place() {
    if (modal.open || page !== 'pets' || slot !== petSlot || !slot.isConnected) return
    const { x, y, width, height } = slot.getBoundingClientRect()
    const scale = window.devicePixelRatio
    send('pets', {
      channel,
      x: Math.round(x * scale),
      y: Math.round(y * scale),
      w: Math.round(width * scale),
      h: Math.round(height * scale),
    })
  }
  petObserver = new ResizeObserver(place)
  petObserver.observe(slot)
  petObserver.observe(title)
  petObserver.observe(notice)
  place()
}
function petError(text) {
  if (page !== 'pets' || !petSlot) return
  petSlot.replaceChildren(
    div(
      'empty',
      icon('paw', 30),
      txt('Панель питомцев недоступна'),
      sub(text),
      button('Повторить', () => navigate('pets'), 'primary', 'rewind'),
    ),
  )
}
function updatePlay(item) {
  if (lastId !== item?.id) {
    clearTimeout(autoTimer)
    if (playing?.kind === 'alert' && playing.alertId === lastId) stopSound()
    lastId = item?.id
    queueAlertAudio(item)
    if (item) {
      const expire = () => {
        const elapsed = Date.now() - started
        const waiting = widgetAlert(item) && !item.da.ended && canPlayAlert(item) &&
          elapsed < (item.da.widgetId ? 30000 : item.provider === 'da' ? 10000 : 0)
        if ((waiting || playing?.alertId === item.id || soundQueue.includes(item)) && elapsed < 90000)
          autoTimer = setTimeout(expire, 250)
        else {
          if (item.provider === 'da' && widgetAlert(item) && !item.da.clips.length && canPlayAlert(item))
            item.voiceError = 'Виджет DonationAlerts не передал звук для этого доната.'
          queue.finish(item.id)
        }
      }
      const started = Date.now()
      autoTimer = setTimeout(expire, item.seconds * 1000)
    }
  }
  refreshHome()
  publish()
}
function addAlert() {
  const providers = ['da', 'dx'].filter((k) => active(state, k))
  const names = providers.length ? providers : ['test']
  let provider = names[0]
  const picker = select(
    'Источник',
    names.map((n) => catalog[n]?.[0] || 'Локальный пример'),
    0,
    (i) => (provider = names[i]),
  )
  const [who, whoLabel] = edit('Отправитель', 'Лиса', 'Имя')
  const [amount, amountLabel] = edit('Рубли', '500', 'Сумма')
  const [body, bodyLabel] = edit('Текст', 'Удачи с последним боссом!', 'Сообщение')
  body.maxLength = 220
  async function add(target) {
    if (!/^\d{1,7}([.,]\d{1,2})?$/.test(amount.value) || Number(amount.value.replace(',', '.')) <= 0) {
      say('Введите сумму больше нуля')
      return
    }
    const value = Math.round(Number(amount.value.replace(',', '.')) * 100)
    const rule = editor.eventRule(provider, value)
    let picture = ''
    if (target === 'obs') {
      try {
        picture = await editor.previewPNG(rule)
      } catch {
        say('Не удалось подготовить рисунок')
        return
      }
      if (!modal.open) return
    }
    queue.add({
      eventId: 'local-' + ++sampleNumber,
      provider,
      kind: 'alert',
      target,
      picture,
      title: (who.value.trim() || 'Гость') + ' · ' + (value / 100).toLocaleString('ru-RU') + ' ₽',
      text: body.value,
      rule,
      seconds: rule.duration,
    })
    modal.close()
    navigate('home')
  }
  dialog(
    'Пробный донат',
    sub('Без оплаты и озвучки. В OBS попадёт только при выборе второго варианта.'),
    picker,
    div('fields', whoLabel, amountLabel),
    bodyLabel,
    row(
      button('Только у меня', () => add('local'), 'primary', 'play'),
      button('Показать в OBS', () => add('obs')),
    ),
  )
}
function donationPreview(item) {
  const preview = div('sample donation-preview', div('info', txt(item.title), el('p', '', item.text)))
  preview.style.setProperty('--tone', item.rule.color)
  if (item.rule.layout !== 2) {
    const art = item.picture ? el('img', 'ar-hero') : editor.illustration(item.rule)
    if (item.picture) {
      art.src = item.picture
      art.alt = ''
    }
    if (item.rule.layout === 1) preview.append(art)
    else preview.prepend(art)
  }
  return preview
}
async function replayDonation(item) {
  const follower = item.kind === 'follow'
  if (follower) {
    // Let a streamer check an edit with the last real follow from the feed.
    const rule = editor.eventRule('follow')
    const picture = await editor.previewPNG(rule).catch(() => '')
    if (page !== 'home' || modal.open) return
    item = { ...item, rule, picture, seconds: rule.duration, text: rule.caption }
  }
  const enabled = () => state.live && active(state, item.provider) && state.services[item.provider].mode === 3
  const replay = (target) => {
    if (target === 'obs' && !enabled()) return say('Включите оповещения в OBS для этого сервиса.')
    const added = queue.add({ ...item, target, nextClip: 0, voiceError: '' }, { repeat: true })
    if (!added) say('Очередь оповещений заполнена')
    else if (added !== queue.current) say('Повтор добавлен в очередь оповещений')
    else content.scrollTop = 0
  }
  const broadcast = button('Повторить в OBS', run(() => replay('obs')), 'primary', 'rewind')
  broadcast.disabled = !enabled()
  const dx = item.provider === 'dx'
  const audio = enabled() && !mute && canPlayAlert(item)
  let note = dx ? 'Озвучка DonateX' : widgetAlert(item) ? 'Звук DonationAlerts' : 'Голос Аметиста'
  if (!enabled()) note = 'Сервис или оповещения в OBS выключены. Доступен просмотр без звука.'
  else if (dx && !item.voiceRef) note = 'Без аудио DonateX. Для этого доната нет доступной записи.'
  else if (mute) note = 'Включена «Тишина»'
  else if (follower && item.voiceError) note = item.voiceError
  else if (follower && !audio) note = 'Показ без звука. Настройки в «Донаты → Фолловеры».'
  else if (widgetAlert(item) && !item.da.clips.length) note = 'Для этого оповещения пока нет звука DonationAlerts.'
  else if (follower) note = { widget: 'Звук DonationAlerts', chime: 'Сигнал', file: 'Свой файл' }[item.rule.audio]
  else if (!widgetAlert(item) && !state.readDonation[item.provider])
    note = dx ? 'Включите «Озвучка DonateX» вверху вкладки «Донаты».' : 'Озвучка выключена в «Сервисах»'
  else if (dx && !audio) note = 'У этого варианта доната выключен голос. Проверьте «Порядок показа».'
  else if (!audio) note = 'Показ без звука'
  else if (item.voiceError) note = item.voiceError
  else if (!outputs) note += ' · Звуковой источник OBS не подключён'
  dialog(
    follower ? 'Повторить фоллов' : 'Повторить донат',
    donationPreview(item),
    row(icon(audio ? 'voice' : 'mute'), sub(note)),
    spread(button('Только у меня', run(() => replay('local')), '', 'play'), broadcast),
  )
}
function renderHome() {
  const item = queue.current
  const feed = div('feed')
  if (item) {
    feed.append(
      spread(
        info(item.title, item.target === 'local' ? 'Только у меня' : 'Показ в OBS'),
        button('Пропустить', () => queue.finish(item.id, 'Пропущено'), 'primary', 'skip'),
      ),
    )
    if (item.target === 'local') feed.append(donationPreview(item))
  }
  const choices = row(
    ...[
      ['all', 'Все'],
      ['alert', 'Донаты'],
      ['follow', 'Фолловеры'],
      ['tts', 'Голос'],
      ['audio', 'Аудио'],
      ['music', 'Заказы'],
    ].map(([key, name]) =>
      pressed(
        button(
          name,
          () => {
            tab = key
            renderHome()
          },
          'flat',
        ),
        tab === key,
      ),
    ),
  )
  feed.append(spread(el('h2', '', 'События'), choices))
  const items = queue.history.filter((e) => tab === 'all' || e.kind === tab)
  if (!items.length)
    feed.append(
      div(
        'empty',
        icon('list', 28),
        txt('Пока нет событий'),
        sub('Здесь появятся донаты, озвучка и награды зрителей.'),
      ),
    )
  for (const m of items) {
    const body = info(m.title, m.text)
    if (m.real && m.provider === 'da' && m.voiceError) {
      const warning = sub('Нет звука DonationAlerts', 'audio-warning')
      warning.title = m.voiceError
      body.append(warning)
    }
    if (m.real && m.provider === 'dx' && (!m.voiceRef || m.voiceError)) {
      const warning = sub(m.voiceError ? 'Ошибка аудио DonateX' : 'Без аудио DonateX', 'audio-warning')
      if (m.voiceError) warning.title = m.voiceError
      body.append(warning)
    }
    const line = div(
      'eventrow',
      sub(new Date(m.time).toLocaleTimeString('ru-RU')),
      icon(m.kind === 'follow' ? 'follow' : m.kind === 'alert' ? 'heart' : m.kind === 'tts' ? 'voice' : m.kind === 'music' ? 'music' : 'sound'),
      body,
      sub(eventStatus(m)),
    )
    if ((m.kind === 'alert' || m.kind === 'follow') && m.rule)
      line.append(
        button(
          m.kind === 'follow' ? 'Повторить фоллов' : m.real ? 'Повторить донат' : 'Повторить у меня',
          () => m.real ? replayDonation(m) : queue.add({ ...m, target: 'local' }, { repeat: true }),
          'flat',
          'rewind',
          true,
        ),
      )
    feed.append(line)
  }
  const aside = div('sidebox')
  const music = div(
    'segment now-playing',
    spread(el('h2', '', 'Сейчас играет'), button('Вид', openTrackEditor, 'flat', 'dial')),
    trackPreview,
    trackIdle,
  )
  drawTrack()
  if (orders.length) music.append(spread(sub('В очереди YouTube'), txt(String(orders.length))))
  if (active(state, 'spotify') && state.live)
    music.append(
      spread(
        txt('Spotify'),
        row(
          button('Включить Spotify', () => send('spotify', { action: 'play' }), 'flat', 'play', true),
          button('Пауза Spotify', () => send('spotify', { action: 'pause' }), 'flat', 'pause', true),
        ),
      ),
    )
  aside.append(music)
  const test = div(
    'segment',
    spread(
      el('h2', '', 'Звук'),
      button('В микшер', () => navigate('sound'), 'flat', 'dial', true),
    ),
  )
  for (const [key, name] of [
    ['tts', 'Проба голоса'],
    ['audio', 'Открыть запись'],
  ]) {
    if (!active(state, key)) continue
    test.append(
      spread(
        info(name, playing?.kind === key ? 'Воспроизведение' : 'У меня · ' + state.levels[key][0] + '%'),
        playing?.kind === key
          ? button('Остановить', stopSound, '', 'stop', true)
          : button(name, () => play(key), '', 'play', true),
      ),
    )
  }
  if (!active(state, 'audio') && !active(state, 'tts')) test.append(sub('Локальные пробы выключены'))
  aside.append(test)
  const list = div(
    'segment',
    spread(
      el('h2', '', 'Сервисы'),
      button('Настроить', () => navigate('services'), 'flat'),
    ),
  )
  for (const [k, [name, desc, sym]] of Object.entries(catalog)) {
    if (!active(state, k)) continue
    const label = sub(statuses[k] || 'Выбрано', 'service-status')
    label.dataset.check = k
    list.append(spread(row(icon(sym), span(name)), label))
  }
  if (list.children.length === 1) list.append(sub('Ни один сервис не выбран'))
  aside.append(
    list,
    div(
      'segment',
      el('h2', '', 'Подключения OBS'),
      spread(sub('Доки'), txt(String(docks))),
      spread(sub('Звуковые источники'), txt(String(outputs))),
      button('Открыть каталог', () => navigate('docks'), 'flat', 'panels'),
    ),
  )
  content.replaceChildren(div('dashboard', div('left', feed), aside))
}
function refreshHome() {
  if (page === 'home' && state?.configured) renderHome()
}
async function copyObsUrl(url) {
  try {
    await navigator.clipboard.writeText(url)
    say('Адрес скопирован')
  } catch {
    dialog('Адрес', el('code', '', url))
  }
}
let scorePanel, layoutEditor
function openScoreLayout() {
  if (layoutEditor) return
  layoutEditor = editScoreLayout(state.score, (command) => {
    layoutEditor = null
    if (!command) return
    scoreCommand(command)
    say('Расположение сохранено')
  })
}
function scoreSound(event) {
  const cue = scoreAudio(state.score.timer, event === 'listen')
  if (!cue) return
  if (mute) return say('Сигналы выключены кнопкой «Тишина»')
  send('scoreSound', { id: crypto.randomUUID(), ...cue })
}
function publishScore(changed) {
  if (changed) save()
  send('score', scorePacket(state.score))
  scorePanel?.(state.score)
  layoutEditor?.refresh()
}
function scoreCommand(command, dock = false) {
  if (!dock && command.op === 'listen') return scoreSound('listen')
  if (!dock && command.op === 'layout') return send('scoreLayout')
  if (changeScore(state.score, command, { dock, sound: scoreSound })) publishScore(true)
}
function showScore() {
  const root = div()
  root.id = 'score-panel'
  content.append(root)
  scorePanel = mountScorePanel(root, { dock: false, command: scoreCommand, copy: copyObsUrl })
  scorePanel(state.score)
}
function showDocks() {
  const box = div(
    'section',
    el('h2', '', 'Источники OBS'),
    sub(
      'Добавьте каждый нужный адрес в OBS как источник «Браузер». Один источник можно использовать в нескольких сценах.',
    ),
  )
  function link(name, desc, path, action) {
    const url = location.origin + path
    const copy = button('Копировать', () => copyObsUrl(url), 'flat', 'copy')
    return spread(info(name, desc), action ? row(action, copy) : copy)
  }
  box.append(
    link('Донаты', 'Рисунок и текст, без звука', '/dock.html?overlay=alert'),
    link('Экранный чат', 'Сообщения с фильтрами для зрителей', '/dock.html?overlay=chat'),
    link('Звук', 'Один источник. Включите управление звуком через OBS.', '/player.html'),
    link('Заказы YouTube', 'Отдельный плеер. Настройте дорожки в OBS.', '/video.html'),
    link('Сейчас играет', 'Трек Spotify или заказ YouTube. Без звука, 480 × 144.', '/track.html',
      button('Вид', openTrackEditor, '', 'dial')),
    trackPreview,
    link('Оверлей', 'Один источник для плашек, счётчиков, таймера и его звука. ' +
      state.score.layout.width + ' × ' + state.score.layout.height + '.', '/score.html',
      button('К оверлею', () => navigate('score'), 'flat', 'layers')),
  )
  drawTrack()
  const list = div(
    'section',
    el('h2', '', 'Браузерные доки'),
    sub('Вставьте адрес в пользовательский док OBS. Для управления подтвердите запрос в «Аметисте».'),
  )
  const descriptions = [
    'Переключение между лентой, чатом, уровнями и состоянием',
    'Пропуск оповещения и управление текущим заказом YouTube',
    'Все события',
    'Лента донатов',
    'Текущий трек и история заказов',
    'Озвученные фразы',
    'Текущие уровни обоих выходов',
    'Чат и открытие окна',
    'Проверка аудионаград',
    'Состояние сервисов',
    'Состояние Гардероба',
  ]
  Object.entries(dockNames).forEach(([k, name], i) =>
    list.append(link(name, descriptions[i], '/dock.html?dock=' + k)),
  )
  list.append(link('Оверлей', 'Ники, видимость, счётчики и таймер. Подтвердите управление в «Аметисте».', '/score.html?dock=1'))
  content.replaceChildren(box, list)
}
function showChat() {
  if (!active(state, 'chat')) {
    content.replaceChildren(
      div(
        'section',
        txt('Чат выключен'),
        button('Чат Twitch', () => send('twitchChat'), 'primary', 'pop'),
        button('Открыть сервисы', () => navigate('services')),
      ),
    )
    return
  }
  const host = div('embedded'),
    side = div('sidebox'),
    stage = div('screen-mini')
  content.replaceChildren(div('dashboard chatting', host, side))
  let editOverlay
  chatScope = new AbortController()
  const mini = screenPreview(stage)
  chatScope.signal.addEventListener('abort', mini.dispose, { once: true })
  displayChat = chatUI(host, {
    sidebar: side,
    currentOverlay: () => ({ rows: visible(publicChatRows(), state.filters), emotes }),
    editOverlay: (open) => { editOverlay = open },
    signal: chatScope.signal,
    open: () => send('chatWindow'),
    onAction: (a, d) => chatAction('dock', a, d),
  })
  function examples() {
    mini.update(visible(publicChatRows(), state.filters), state.looks.overlay, emotes)
  }
  const group = div(
    'segment',
    el('h2', '', 'Экранный чат'),
    stage,
    button('Вид в OBS', () => editOverlay(), '', 'dial'),
    sub('Галочка скрывает сообщения в OBS. В вашем чате они остаются.'),
  )
  for (const [k, name] of [
    ['bots', 'Скрывать сообщения ботов'],
    ['bang', 'Скрывать все команды с !'],
    ['commands', 'Скрывать команды питомцев'],
    ['replies', 'Скрывать ответы питомцев'],
  ]) {
    group.append(
      checkLabel(name, state.filters[k], (v) => {
        state.filters[k] = v
        save()
        publish()
        examples()
      }),
    )
  }
  const [bots, botsLabel] = edit('Другие боты через запятую', state.bots.join(', '), 'Логины Twitch')
  bots.maxLength = 500
  bots.onchange = () => {
    state.bots = bots.value
      .toLowerCase()
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
    for (const r of rows) if (r.login && r.kind !== 'raid') r.kind = classify(r, state.login, state.bots)
    save()
    publish()
  }
  group.append(botsLabel)
  const seven = sub(statuses.seven || 'Смайлы не загружены')
  seven.dataset.check = 'seven'
  if (!state.live) group.append(button('Добавить примеры', addExamples, '', 'plus'))
  side.append(
    group,
    div(
      'segment',
      txt('7TV'),
      seven,
      active(state, 'seven')
        ? button('Обновить', start7, '', 'rewind')
        : button('Подключить в сервисах', () => navigate('services')),
    ),
  )
  const show = displayChat
  displayChat = (data) => {
    show(data)
    examples()
  }
  displayChat(chatData('dock'))
}
let updateState = { text: 'Проверяем обновления при запуске…', busy: false }
function updatePanel() {
  const check = button('Проверить обновления', () => send('checkUpdates'), 'flat', 'rewind')
  check.disabled = updateState.busy
  const panel = spread(info('Аметист 0.4.1', updateState.text), check)
  panel.id = 'app-updates'
  return panel
}
function settings() {
  const [login, l] = edit('Логин Twitch', state.login, 'Логин')
  const [id, n] = edit('Числовой ID канала для 7TV', state.twitchId, 'Необязательно')
  content.replaceChildren(
    div(
      'section',
      el('h2', '', 'Мой канал'),
      div('fields', l, n),
      row(
        button(
          'Сохранить',
          () => {
            const v = login.value.trim().toLowerCase(),
              num = id.value.trim()
            if ((v && !/^[a-z0-9_]{1,25}$/.test(v)) || (num && !/^[0-9]{1,20}$/.test(num)))
              return say('Проверьте логин и числовой ID')
            if (v !== state.login || num !== state.twitchId) {
              if (state.live) {
                say('Для смены канала отключите подключения в сервисах')
                return
              }
              send('petsDispose')
              send('closeChat')
              rows = []
              stop7()
              state.login = v
              state.twitchId = num
              if (active(state, 'seven') && state.services.seven.auto) start7()
            }
            save()
            navigate(page)
            publish()
            say('Профиль сохранён')
          },
          'primary',
        ),
      ),
    ),
    div(
      'section',
      el('h2', '', 'Приложение'),
      checkLabel('Запускать Аметист в трее', state.tray, (v) => {
        state.tray = v
        save()
      }),
      checkLabel('Сворачивать в трей при нажатии на крестик', state.closeToTray, (v) => {
        state.closeToTray = v
        save()
      }),
      sub(
        'По умолчанию крестик завершает работу Аметиста. Кнопка «Выйти» закрывает приложение при любом выборе.',
      ),
      row(
        button('Свернуть в трей', () => send('hide')),
        button('Выйти', () => send('exit'), '', 'exit'),
        button(
          'Лицензии',
          async () => {
            const text = await (await fetch('/notices.txt')).text()
            dialog('Компоненты', el('pre', 'notices', text))
          },
          'flat',
        ),
      ),
    ),
    div('section', updatePanel()),
    div(
      'safe',
      icon('shield', 22),
      info(
        'Аметист 0.4.1',
        'Доступы хранятся на этом ПК в зашифрованном виде. В разделе «Сервисы» можно отключать модули без удаления данных.',
      ),
    ),
  )
}
function addPets() {
  const b = pressed(button('Питомцы', openPets, 'flat', 'paw'), page === 'pets')
  b.dataset.pets = ''
  nav.insertBefore(b, nav.lastChild)
}
async function navigate(name, openFollow = false) {
  layoutEditor?.cancel()
  scorePanel?.dispose()
  scorePanel = null
  if (page === 'alerts') stopFollowPreview()
  if (page === 'pets') {
    petObserver?.disconnect()
    petSlot = null
    send('petsHide')
  }
  page = name
  displayChat = null
  chatScope?.abort()
  nav.replaceChildren()
  for (const [key, [title, sym]] of Object.entries(links))
    nav.append(
      pressed(
        button(title, () => navigate(key), 'flat', sym),
        page === key,
      ),
    )
  if (active(state, 'pets')) addPets()
  title.replaceChildren(el('h1', '', page === 'pets' ? 'Питомцы' : links[page][0]))
  const actions = row()
  if (page === 'score') actions.append(button('Расположение', openScoreLayout, 'primary', 'layers'))
  if (page === 'home' || page === 'services')
    actions.append(button('Проверить всё', () => checkAll(), '', 'rewind'))
  if (page === 'music') {
    if (active(state, 'spotify') && active(state, 'music'))
      actions.append(autoPauseOption('Пауза Spotify при заказах'))
    actions.append(button('Микшер', () => navigate('sound'), 'flat', 'dial'))
  }
  if (page === 'home' || page === 'sound' || page === 'music')
    actions.append(
      pressed(
        button(
          mute ? 'Вернуть звук' : 'Тишина',
          () => {
            mute = !mute
            adjust()
            navigate(page)
          },
          'flat',
          mute ? 'mute' : 'sound',
        ),
        mute,
      ),
    )
  if (page === 'alerts') {
    if (active(state, 'da')) actions.append(donationVoiceOption('da'))
    actions.append(donationVoiceOption('dx'), button('Пробный донат', addAlert, '', 'play'))
  }
  if (page === 'pets') {
    actions.append(
      sub(state.login),
      button('К панели', () => send('petsHome'), 'flat', 'home'),
      button('Обновить', () => send('petsReload'), 'flat', 'rewind'),
    )
  }
  title.append(actions)
  badge.replaceChildren(
    span((state.login || 'А').slice(0, 1).toUpperCase(), 'avatar'),
    info(state.login || 'Мой профиль', 'Аметист 0.4.1'),
  )
  content.scrollTop = 0
  content.replaceChildren()
  content.hidden = page === 'music'
  musicView.show(page === 'music')
  if (page === 'music') refreshMusic()
  if (page === 'home') renderHome()
  if (page === 'services') {
    content.append(connectionPanel(), services())
    if (hasRewardsPanel()) content.append(rewardsSettings())
  }
  if (page === 'chat') showChat()
  if (page === 'score') showScore()
  if (page === 'docks') showDocks()
  if (page === 'settings') settings()
  if (page === 'pets') showPets()
  if (page === 'alerts') {
    const frame = div('editor')
    content.append(frame)
    await editor.mount(frame, state.rules, (r) => {
      state.rules = r
      save()
    }, {
      hasFile: () => followFile, widget: daWidget, listen: previewFollowSound,
      listening: () => !!playing?.preview, stopPreview: stopFollowPreview,
      importFile: () => send('importFollowSound'),
      clearFile: () => dialog('Убрать звук фоллова?', sub('Аметист удалит только копию в профиле. Исходный файл останется на компьютере.'),
        spread(button('Отмена', () => modal.close()), button('Убрать файл', run(() => send('clearFollowSound'))))),
    }, openFollow)
  }
  if (page === 'sound') {
    const body = div(
      'section',
      el('h2', '', 'Микшер'),
      sub('Дорожки сохраняются как план. Эта сборка не меняет настройки OBS.'),
      mixer(),
    )
    const tests = div(
      'section',
      el('h2', '', 'Проверка звука'),
      sub(
        'Для OBS используйте отдельный браузерный источник «Звук». Локальная проба может быть слышна в захвате рабочего стола.',
      ),
    )
    for (const [key, label] of [
      ['tts', 'Озвучка за баллы'],
      ['audio', 'Локальная запись'],
    ]) {
      if (!active(state, key)) continue
      tests.append(
        spread(
          txt(label),
          row(
            button('У меня', () => play(key), '', 'play'),
            button('В OBS', () => play(key, 'obs'), '', 'send'),
          ),
        ),
      )
    }
    tests.append(row(button('Остановить', stopSound, 'flat', 'stop')))
    if (active(state, 'tts')) {
      tests.prepend(voiceChooser())
      if (!voices) send('voices')
    }
    content.append(body, tests)
  }
}
function begin() {
  shell.className = 'app'
  const mark = row(logo(), txt('Аметист'))
  mark.classList.add('brand')
  const rail = div('rail', mark, nav, badge)
  musicView = musicPage(videoBox, {
    resumeImported,
    edit: openTrackEditor,
    add: manualOrder,
    openVideo: video => send('openYouTube', { video }),
    showWatch: () => send('video', { action: 'show' }),
    watchFirst: value => { state.watchFirst = value; save(); refreshMusic() },
    obsClip: setObsClip,
    dialog,
    say,
    change: changeOrder,
    services: () => navigate('services'),
    pause: () => {
      if (currentVideo) setVideoPause(!currentVideo.paused)
      else if (online.spotify) send('spotify', { action: spotifyPlaying ? 'pause' : 'play' })
    },
    skip: () => {
      if (currentVideo) finishVideo('Пропущено')
      else if (online.spotify && spotifyCanSkip) send('spotify', { action: 'next' })
    },
    level: (i, value) => {
      state.levels.music[i] = value
      if (currentVideo) musicLevels()
    },
    saveLevels: () => { save(); publish() },
  })
  shell.replaceChildren(rail, div('workspace', notice, title, content, musicView.root))
  publishScore(false)
  configure()
  navigate('home')
  for (const key of ['cat', 'seven'])
    if (active(state, key) && state.services[key].auto) {
      if (key === 'cat') send('startCat')
      else start7()
    }
  checkAll(true)
  publish()
}
async function prepareDesktop(batch) {
  if (batch && !state.rules) {
    shell.replaceChildren(div('setup', el('h2', '', 'Переносим оформление донатов…')))
    state.rules = await editor.importLegacyAlerts(batch)
    if (state.rules) save()
  }
  await editor.prepare(state.rules)
  if (!state.configured) wizard()
  else begin()
}
function handle(m) {
  switch (m.op) {
    case 'updateStatus':
      updateState = m
      document.getElementById('app-updates')?.replaceWith(updatePanel())
      break
    case 'init':
      state = profile(m.data)
      followFile = !!m.followFile
      libraryRoot = m.root || ''
      libraryRules = m.rules || {}
      for (const key of ['audio', 'music', 'tts']) {
        if (!libraryRules[key] && !libraryRules[key + 'Id']) {
          libraryRules[key] = state.legacyRewards[key] || ''
          libraryRules[key + 'Id'] = state.legacyRewards[key + 'Id'] || ''
        }
      }
      for (const eventId of state.legacySeen) seen.accept({ op: 'reward', eventId })
      catName = m.cat || ''
      if (m.smoke) {
        wizard()
        state.configured = true
        save()
        begin()
        navigate('chat')
        addExamples()
        send('chatWindow')
        send('chatWindow')
        return
      }
      prepareDesktop(m.legacyAlerts)
      break
    case 'followFile':
      stopFollowPreview()
      followFile = !!m.available
      editor.updateFollowFile(m)
      if (m.text && page !== 'alerts') say(m.text)
      break
    case 'notice':
      say(m.text)
      break
    case 'library':
      libraryRoot = m.root
      state.legacyRewards = {}
      save()
      libraryRules = m.rules || {}
      voices = null
      warmingVoice = undefined
      prepareVoice()
      navigate('services')
      break
    case 'voiceReady':
      if (voiceRequest && m.request === voiceRequest) setVoiceStatus(m.text)
      break
    case 'voices':
      voices = m.voices
      if (page === 'services' || page === 'sound') {
        const top = content.scrollTop
        navigate(page)
        content.scrollTop = top
      }
      break
    case 'identity':
    case 'spotifyTrack':
    case 'videoInfo':
    case 'connection':
    case 'message':
    case 'raid':
    case 'reward':
    case 'donation':
    case 'follow':
    case 'daWidget':
    case 'daStatus':
      onLive(m)
      break
    case 'pet-error':
      petError(m.text)
      break
    case 'chat-ready':
      send('smoke')
      break
    case 'counts':
      outputs = m.outputs
      docks = m.docks
      videoReceiver = m.video || 'offline'
      videoClips = m.videoClips === true
      // Rejoin a playing embed at the panel's position. Watch/PCM already
      // restores its own state on the server and never replays old audio.
      if (m.videoClient && m.videoClient !== videoClient && currentVideo && !currentVideo.watch)
        startVideoSource(currentVideo)
      videoClient = m.videoClient
      refreshMusic()
      refreshHome()
      break
    case 'videoFast':
      if (currentVideo && !currentVideo.watch && currentVideo.id === m.id)
        recoverVideoSpeed(currentVideo.track?.elapsed || 0)
      break
    case 'watchState':
      watchState(m)
      break
    case 'checked':
    case 'emotes':
      if (m.id && requests[m.key]?.id === m.id) {
        const { done } = requests[m.key]
        delete requests[m.key]
        done(m)
      }
      break
    case 'cat':
      updateCatName(m.name)
      setStatus('cat', m.text)
      if (!m.quiet) say(m.text)
      break
    case 'problem':
      say(m.text)
      break
    case 'twitchChatError':
      if (displayChat) displayChat(m)
      else say(m.text)
      break
    case 'moderationLogin':
      if (state.live && online.twitch && active(state, 'chat')) signIn('twitch')
      break
    case 'moderationResult':
    case 'viewer':
      displayChat?.(m)
      break
    case 'chatAction':
      chatAction('window', m.action, m)
      break
    case 'scoreTick':
      publishScore(advanceScore(state.score.timer, Date.now(), scoreSound))
      break
    case 'dock':
      if (m.msg === 'pair' || m.msg === 'scorePair') {
        if (!modal.open && !document.querySelector('.twitch-chat-hint[open]'))
          dialog(
            'Разрешить управление?',
            el(
              'p',
              '',
              m.msg === 'scorePair'
                ? 'Док «Оверлей» сможет менять ники, видимость элементов, счётчики и таймер до закрытия соединения.'
                : 'Локальный док запрашивает управление оповещениями, заказной музыкой и окном чата до закрытия соединения.',
            ),
            row(
              button(
                'Отклонить',
                run(() => send('pair', { id: m.id, accept: false })),
              ),
              button(
                'Разрешить',
                run(() => send('pair', { id: m.id, accept: true })),
                'primary',
              ),
            ),
          )
        else send('pair', { id: m.id, accept: false })
      } else if (m.msg === 'openChat' && active(state, 'chat')) send('chatWindow')
      else if (m.msg.startsWith('score:')) scoreCommand(JSON.parse(m.msg.slice(6)), true)
      else if (m.msg.startsWith('skip:')) queue.finish(m.msg.slice(5), 'Пропущено')
      else if (m.msg.startsWith('music:')) controlMusicOrder(m.msg)
      break
    case 'cancelled':
    case 'playing':
    case 'ended':
    case 'sent':
    case 'blocked':
      if (!playing || playing.id !== m.id) break
      if (playing.preview) {
        if (m.op === 'blocked') say(m.text || 'Не удалось прослушать звук фоллова.')
        if (m.op !== 'playing') {
          playing = null
          editor.updateListening()
          pumpAudio()
        }
        break
      }
      if (playing.live) {
        const item = queue.history.find((x) => x.id === (playing.alertId || m.id))
        if (item && playing.alertId && m.op === 'blocked')
          item.voiceError = m.text || 'Не удалось воспроизвести запись.'
        if (item && !playing.alertId)
          item.state = m.op === 'playing' ? 'Звучит' : m.op === 'ended' ? 'Завершено' : 'Пропущено'
      } else if (m.op === 'playing' || m.op === 'sent') {
        queue.history.unshift({
          kind: playing.kind,
          target: playing.target,
          id: m.id,
          title: tracks[playing.kind],
          text: playing.target === 'obs' ? 'Проба в OBS' : 'Локальная проба',
          state: m.op === 'playing' ? 'Звучит' : 'Отправлено',
          time: Date.now(),
        })
        queue.history = queue.history.slice(0, 150)
      } else {
        const item = queue.history.find((x) => x.id === m.id)
        if (item) item.state = m.op === 'ended' ? 'Завершено' : 'Ошибка'
      }
      if (m.op === 'blocked') say(m.text || 'Не удалось воспроизвести запись')
      if (m.op !== 'playing') {
        const next = playing.widget && playing.alertId === queue.current?.id
        playing = null
        if (next) queueAlertAudio(queue.current)
        pumpAudio()
      }
      refreshHome()
      publish()
      break
  }
}
if (!native)
  shell.replaceChildren(
    div(
      'setup',
      txt('Аметист'),
      sub(
        'Для управления откройте приложение Amethyst.exe. Адреса для OBS находятся в разделе «Доки и OBS».',
      ),
    ),
  )
else {
  onMessage(handle)
  send('ready')
}
