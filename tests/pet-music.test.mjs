import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { active } from '../app/ui/core.mjs'

// Exercise the real publisher without creating a browser profile or starting any players.
const script = readFileSync(new URL('../app/ui/main.js', import.meta.url), 'utf8')
const publish = script.slice(script.indexOf('function publish()'), script.indexOf('function syncChat()'))
test('only the private publish envelope carries the waiting YouTube count, excluding the current video', () => {
  const state = { configured:true, live:true, looks:{}, services:{ music:{enabled:true}, pets:{enabled:true} } }
  const orders = [], messages = []
  const ctx = {
    state, orders, active, currentVideo:{ video:'private playing video' },
    queue:{history:[]}, publicChatRows:()=>[], appearance:()=>({}), visible:()=>[], syncChat:()=>{},
    catalog:{}, emotes:{}, send:(op, msg)=>messages.push({ op,...msg }),
  }
  const send = runInNewContext(publish + '\npublish', ctx)
  send()
  assert.equal(messages[0].op,'publish')
  assert.equal(messages[0].petMusicWaiting,0)
  const initial = JSON.stringify([messages[0].view,messages[0].overlay])
  for (let count = 1; count <= 50; count++) {
    orders.push({ video:'private identifier', name:'private name', title:'private title' })
    send()
    const m = messages.at(-1)
    assert.equal(m.petMusicWaiting,count)
    assert.equal(JSON.stringify([m.view,m.overlay]),initial)
    assert.doesNotMatch(JSON.stringify(m),/private/)
  }
  orders.shift()
  send()
  assert.equal(messages.at(-1).petMusicWaiting,49)
  for (const key of ['music','pets']) {
    state.services[key].enabled = false
    send()
    assert.equal(messages.at(-1).petMusicWaiting,null)
    state.services[key].enabled = true
  }
  state.live = false
  send()
  assert.equal(messages.at(-1).petMusicWaiting,null)
})
