// Compass TRC Toolkit — Popup Script
// Renders whatever the content script of the active tab reports.

const $ = id => document.getElementById(id)

const PHASES = {
  idle:      ["OFF",        "Turn on auto mode"],
  watching:  ["WATCHING",   "Sends by itself when new orders appear"],
  selecting: ["SELECTING",  "Selecting rows to send"],
  waiting:   ["SUBMITTING", "Waiting for Compass to finish"],
  stopped:   ["OFF",        "Turned off by user"],
  error:     ["ERROR",      "Auto mode is off, see the log below"]
}

let lastLogKey = ""

async function send(message) {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
  return browser.tabs.sendMessage(tab.id, message)
}

const pageSize = () => Math.max(1, parseInt($("pageSize").value, 10) || 1000)
const clock = ms => {
  const s = Math.floor(ms / 1000)
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`
}

function chip(el, ok, text) {
  el.className = `chip ${ok ? "ok" : "bad"}`
  el.textContent = text
}

let savedColumn = ""
let columnsKey = ""

function renderColumns(columns) {
  const key = JSON.stringify(columns) + savedColumn
  if (key === columnsKey) return
  columnsKey = key
  const names = [...new Set([...columns, savedColumn].filter(Boolean))]
  $("keyColumn").replaceChildren(new Option("(whole row)", ""), ...names.map(n => new Option(n, n)))
  $("keyColumn").value = savedColumn
}

const retryMinutes = () => {
  const n = parseInt($("retry").value, 10)
  return Number.isNaN(n) ? 5 : Math.max(0, n)
}

function renderLog(log) {
  const key = log.length ? `${log.length}:${log[log.length - 1].t}` : ""
  if (key === lastLogKey) return
  lastLogKey = key
  $("logPanel").replaceChildren(...log.map(({ t, msg, type }) => {
    const line = document.createElement("div")
    line.className = `log-line ${type}`
    const ts = document.createElement("span")
    ts.className = "ts"
    ts.textContent = new Date(t).toTimeString().slice(0, 8)
    line.append(ts, msg)
    return line
  }))
  $("logPanel").scrollTop = $("logPanel").scrollHeight
}

function render(s) {
  const [title, desc] = PHASES[s.phase]
  chip($("pageChip"), s.pageOk, s.pageOk ? "TABLE FOUND" : "NO ORDER TABLE")
  chip($("socketChip"), s.bridge.socketReady, s.bridge.socketReady ? "SOCKET READY" : "NO SOCKET")

  $("status").dataset.phase = s.phase
  $("statusText").textContent = title
  $("statusDesc").textContent = s.phase === "waiting"
    ? `${desc} · ${clock(Date.now() - s.waitingSince)}`
    : s.phase === "watching" && s.held
      ? `${s.held} held${s.nextRetryAt ? ` · retry in ${clock(Math.max(0, s.nextRetryAt - Date.now()))}` : ""}`
      : desc
  $("held").textContent = s.held
  renderColumns(s.columns)
  $("retry").disabled = $("keyColumn").disabled = s.running

  const size = s.bridge.overrideSize
  $("rows").textContent = s.rows
  $("lastBatch").textContent = s.lastBatchSize
  $("rounds").textContent = s.rounds
  $("batches").textContent = s.batches
  $("submitted").textContent = s.submitted
  $("elapsed").textContent = s.startedAt ? clock((s.endedAt || Date.now()) - s.startedAt) : "00:00"
  $("capNote").textContent = size && s.rows >= size
    ? "Screen is full: more orders may be waiting."
    : ""
  $("overrideInfo").textContent = size
    ? `Active: ${size} per request · ${s.bridge.rewritten} app request(s) rewritten`
    : "Off: the app uses its own page size"

  $("toggle").checked = s.running
  $("toggle").disabled = !s.pageOk && !s.running
  $("load").disabled = !s.bridge.socketReady || s.running
  renderLog(s.log)
}

function unreachable() {
  chip($("pageChip"), false, "PAGE NOT REACHABLE")
  chip($("socketChip"), false, "NO SOCKET")
  $("status").dataset.phase = "idle"
  $("statusText").textContent = "OFFLINE"
  $("statusDesc").textContent = "Open the Compass tab, or reload it once"
  $("toggle").checked = false
  $("toggle").disabled = true
  $("load").disabled = true
  renderLog([])
}

async function refresh() {
  try { render(await send({ action: "getState" })) }
  catch (err) { unreachable() }
}

function applyOverride() {
  const size = $("override").checked ? pageSize() : 0
  browser.storage.local.set({ overrideSize: size })
  send({ action: "setOverride", pageSize: size }).catch(() => {})
}

$("toggle").addEventListener("change", () => {
  send({ action: $("toggle").checked ? "start" : "stop", retryMinutes: retryMinutes(), keyColumn: savedColumn })
    .then(refresh, unreachable)
})
$("retry").addEventListener("change", () => browser.storage.local.set({ retryMinutes: retryMinutes() }))
$("keyColumn").addEventListener("change", () => {
  savedColumn = $("keyColumn").value
  browser.storage.local.set({ keyColumn: savedColumn })
})
$("override").addEventListener("change", applyOverride)
$("pageSize").addEventListener("change", applyOverride)
$("load").addEventListener("click", () => {
  send({ action: "load", pageSize: pageSize() }).catch(unreachable)
})

browser.storage.local.get(["retryMinutes", "keyColumn"]).then((saved) => {
  if (saved.retryMinutes !== undefined) $("retry").value = saved.retryMinutes
  savedColumn = saved.keyColumn || ""
})

browser.storage.local.get("overrideSize").then(({ overrideSize }) => {
  $("override").checked = !!overrideSize
  if (overrideSize) $("pageSize").value = overrideSize
})

refresh()
setInterval(refresh, 500)
