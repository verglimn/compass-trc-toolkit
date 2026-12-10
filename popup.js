const $ = id => document.getElementById(id)

const PHASES = {
  idle:      ["OFF",        "Turn on auto mode"],
  watching:  ["WATCHING",   "Sends by itself when new orders appear"],
  selecting: ["SELECTING",  "Selecting rows to send"],
  waiting:   ["SUBMITTING", "Waiting for Compass to finish"],
  paused:    ["PAUSED",     ""],
  retrying:  ["RETRYING",   ""],
  stopped:   ["OFF",        "Turned off by user"],
  error:     ["ERROR",      "Auto mode is off, see the log below"]
}

let lastLogKey = -1
let logText = ""

async function send(message) {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
  return browser.tabs.sendMessage(tab.id, message)
}

const DEFAULT_PAGE_SIZE = 100
const SLOW_PAGE_SIZE = 200              // above this, warn but do not block
const pageSize = () => Math.max(1, parseInt($("pageSize").value, 10) || DEFAULT_PAGE_SIZE)
const warnPageSize = () => { $("sizeWarning").hidden = pageSize() <= SLOW_PAGE_SIZE }
const clock = ms => {                   // mm:ss, and hh:mm:ss from the first hour on
  const s = Math.floor(ms / 1000)
  const two = n => String(n).padStart(2, "0")
  const hours = Math.floor(s / 3600)
  return `${hours ? two(hours) + ":" : ""}${two(Math.floor(s % 3600 / 60))}:${two(s % 60)}`
}

function chip(el, ok, text) {
  el.className = `chip ${ok ? "ok" : "bad"}`
  el.textContent = text
}

const MODE_HELP = {
  skip: "Refused orders are left unticked and not sent again. A batch can be smaller than a page.",
  next: "Refused orders are left unticked. Pages that contain them are handled last, so batches stay full.",
  keep: "Refused orders stay ticked and are sent again with the other orders in every batch."
}
const showModeHelp = pending => {
  $("refusedHelp").textContent = MODE_HELP[$("refused").value] + (pending ? " Applies from the next batch." : "")
}

const ICONS = { info: "•", pending: "⏳", success: "✓", warn: "!", error: "✕", trace: "" }
const time = t => new Date(t).toTimeString().slice(0, 8)

function logLine({ t, msg, type, title, side, detail }) {
  const line = document.createElement("div")
  line.className = `log-line ${type}`
  const cell = (cls, text) => {
    const span = document.createElement("span")
    span.className = cls
    span.textContent = text || ""
    return span
  }
  line.append(cell("ts", time(t)), cell("icon", ICONS[type]), cell("text", title || msg), cell("side", side))
  if (detail) line.append(cell("detail", detail))
  return line
}

function renderLog(log, revision) {
  if (revision === lastLogKey) return
  lastLogKey = revision
  logText = log.map(({ t, msg }) => `${time(t)} ${msg}`).join("\n")   // always includes the websocket lines
  const panel = $("logPanel")
  const atBottom = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 20
  const position = panel.scrollTop
  panel.replaceChildren(...log.map(logLine))
  panel.scrollTop = atBottom ? panel.scrollHeight : position   // do not yank someone reading older lines
}

function render(s) {
  const [title, desc] = PHASES[s.phase]
  chip($("pageChip"), s.pageOk, s.pageOk ? "TABLE FOUND" : "NO ORDER TABLE")
  chip($("socketChip"), s.bridge.socketReady, s.bridge.socketReady ? "SOCKET READY" : "NO SOCKET")

  $("status").dataset.phase = s.phase
  $("statusText").textContent = title
  $("statusDesc").textContent = s.phase === "paused"
    ? `Paused: ${s.pauseReason}`
    : s.phase === "retrying"
    ? `Nothing submitted (${s.pauseReason}). Trying again in ${Math.max(0, Math.ceil((s.retryAt - Date.now()) / 1000))}s, ${s.retryNo} of ${s.retryOf}`
    : s.phase === "waiting"
    ? `${desc} · ${clock(Date.now() - s.waitingSince)}`
    : s.phase === "watching" && s.held
      ? `${s.held} refused on screen`
      : desc
  $("held").textContent = s.held
  if (s.running && document.activeElement !== $("refused")) $("refused").value = s.pendingMode || s.mode   // show what is really in use
  showModeHelp(!!s.pendingMode)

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
  renderLog(s.log, s.logRev)
}

function unreachable() {
  chip($("pageChip"), false, "PAGE NOT REACHABLE")
  chip($("socketChip"), false, "NO SOCKET")
  $("status").dataset.phase = "idle"
  $("statusText").textContent = "OFFLINE"
  $("statusDesc").textContent = "Open Compass on localhost, or reload it once"
  $("toggle").checked = false
  $("toggle").disabled = true
  $("load").disabled = true
  renderLog([], 0)
}

async function refresh() {
  try { render(await send({ action: "getState" })) }
  catch (err) { unreachable() }
}

function applyOverride() {
  $("pageSize").value = pageSize()
  warnPageSize()
  const size = $("override").checked ? pageSize() : 0
  browser.storage.local.set({ overrideSize: size })
  send({ action: "setOverride", pageSize: size }).catch(() => {})
}

$("toggle").addEventListener("change", () => {
  send({ action: $("toggle").checked ? "start" : "stop", mode: $("refused").value })
    .then(refresh, unreachable)
})
$("refused").addEventListener("change", () => {
  showModeHelp()
  browser.storage.local.set({ refusedMode: $("refused").value })
  if ($("toggle").checked) send({ action: "setMode", mode: $("refused").value }).catch(unreachable)
})
$("override").addEventListener("change", applyOverride)
$("pageSize").addEventListener("change", applyOverride)
$("pageSize").addEventListener("input", warnPageSize)
$("details").addEventListener("change", () => {
  $("logPanel").classList.toggle("details", $("details").checked)
  $("logPanel").scrollTop = $("logPanel").scrollHeight
  browser.storage.local.set({ logDetails: $("details").checked })
})
$("load").addEventListener("click", () => {
  send({ action: "load", pageSize: pageSize() }).catch(unreachable)
})

$("copyLog").addEventListener("click", () => navigator.clipboard.writeText(logText))

showModeHelp()
browser.storage.local.get("refusedMode").then(({ refusedMode }) => {
  if (Object.keys(MODE_HELP).includes(refusedMode)) $("refused").value = refusedMode
  showModeHelp()
})

browser.storage.local.get("overrideSize").then(({ overrideSize }) => {
  $("override").checked = !!overrideSize
  if (overrideSize) $("pageSize").value = overrideSize
  warnPageSize()
})

browser.storage.local.get("logDetails").then(({ logDetails }) => {
  $("details").checked = !!logDetails
  $("logPanel").classList.toggle("details", !!logDetails)
})

refresh()
setInterval(refresh, 500)
