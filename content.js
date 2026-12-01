// Compass TRC Toolkit — Content Script
// Runs in the context of the active tab page. Single source of truth for the popup.

const TAG            = "trc-bridge"
const ROW_SELECTOR   = ".el-table__body-wrapper tr.el-table__row"
const UPDATE_TIMEOUT = 10 * 60 * 1000   // large batches can take minutes; never resubmit on timeout
const POLL_MS        = 100
const SETTLE_MS      = 300              // short pause before a new round (sync shows all rows at once)
const QUIET_MS       = 60 * 1000        // idle and unchanged after submit = every row was refused
const RESCAN_MS      = 60 * 1000        // how often to re-check later pages when page 1 only holds refused rows
const ID_COLUMN      = "Exec ID"        // MT5 deal ticket, one per row
const ROUTE          = /#\/dailyoperation\/tradeRegister(?=$|[/?])/i
const FILTER_LABEL   = "Unregistered Trade Only"

let running = false                     // auto mode armed (per tab, off again after a reload)
let runId = 0                           // guarantees only one loop is ever alive

const state = {
  phase: "idle",                        // idle | watching | selecting | waiting | paused | stopped | error
  pauseReason: "",
  rounds: 0, batches: 0, submitted: 0, lastBatchSize: 0,
  startedAt: null, endedAt: null, waitingSince: null,
  bridge: { socketReady: false, overrideSize: 0, rewritten: 0 },
  log: [],
  logRev: 0                             // bumps on every new or updated entry
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function addLog(msg, type = "info") {
  const entry = { t: Date.now(), msg, type }
  state.log.push(entry)
  if (state.log.length > 500) state.log.shift()
  state.logRev++
  console.log(`[TRC] ${msg}`)
  return entry
}

// One entry per batch, updated in place: title and result on top, timings underneath
let batch = null

function updateBatch(changes) {
  if (!batch) return
  const { entry } = batch
  Object.assign(entry, changes)
  entry.msg = [entry.title, entry.side, entry.detail].filter(Boolean).join(" · ")
  state.logRev++
  console.log(`[TRC] ${entry.msg}`)
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`
const timings = () => [
  `select ${batch.select}`,
  batch.register !== undefined && `register ${(batch.register / 1000).toFixed(1)}s`,
  batch.reload !== undefined && `reload ${(batch.reload / 1000).toFixed(1)}s`
].filter(Boolean).join(" · ")

// ─── TABLE HELPERS ───────────────────────────────────────────────────────────

const rows      = () => document.querySelectorAll(ROW_SELECTOR)
const signature = () => Array.from(rows(), r => r.textContent).join("\n")
const isLoading = () => Array.from(document.querySelectorAll(".el-loading-mask"))
  .some(m => m.style.display !== "none")
const rowChecked = r => !!r.querySelector(".el-checkbox__input.is-checked")
const columns = () => Array.from(
  document.querySelectorAll(".el-table__header-wrapper th:not(.gutter)"), th => th.textContent.trim())
// Compass has its own pager: Previous / Next buttons plus a "100/page" select, no page numbers
const pagerButton = icon => {
  const button = document.querySelector(`.pagination-container .${icon}`)?.closest("button")
  return button && !button.disabled ? button : null
}
const fullPage = () => {
  const size = parseInt(document.querySelector(".pagination-container .el-select-dropdown__item.selected")?.textContent, 10)
  return !size || rows().length >= size
}
const nextButton = () => fullPage() ? pagerButton("el-icon-arrow-right") : null   // a half-empty page is the last one
const prevButton = () => pagerButton("el-icon-arrow-left")

// ─── SAFETY CHECKS ───────────────────────────────────────────────────────────

const onTradeRegister = () => ROUTE.test(location.href)

// By label; if the label sits outside the switch, only a lone switch is trusted
function filterSwitch() {
  const all = Array.from(document.querySelectorAll(".el-switch"))
  return all.find(s => s.textContent.includes(FILTER_LABEL)) || (all.length === 1 ? all[0] : null)
}

// Why nothing may be sent right now, "" when it is safe
function blockReason() {
  if (!onTradeRegister()) return "not on the Trade Register menu"
  const toggle = filterSwitch()
  if (!toggle) return `"${FILTER_LABEL}" switch not found`
  if (!toggle.classList.contains("is-checked")) {
    session.staleTable = signature()    // may list registered trades
    return `"${FILTER_LABEL}" is off`
  }
  if (session.staleTable !== null) {
    if (isLoading() || (rows().length && signature() === session.staleTable)) return "table not refreshed yet, press Search"
    session.staleTable = null
  }
  return ""
}

// Holds the loop while sending is not allowed. False when auto mode was stopped.
async function waitUntilReady(active) {
  let paused = false
  while (active()) {
    const reason = blockReason()
    state.pauseReason = reason
    if (!reason) {
      if (paused) addLog("Resumed.", "success")
      return true
    }
    if (!paused) {
      paused = true
      Object.assign(state, { phase: "paused", waitingSince: null })
      addLog(`Paused: ${reason}.`, "warn")
    }
    await sleep(POLL_MS)
  }
  return false
}

// ─── HELD ORDERS ─────────────────────────────────────────────────────────────
// A row that was submitted and is still listed (market closed, wrong price, …)
// is "held": it is left unticked until the retry interval has passed.

const session = { held: new Map(), retryMs: 0, staleTable: null }

function keyOf(row) {
  const col = columns().indexOf(ID_COLUMN)
  return col < 0 ? row.textContent : row.querySelectorAll("td")[col].textContent.trim()
}

const isDue = key => !session.held.has(key) ||
  (session.retryMs > 0 && Date.now() - session.held.get(key) >= session.retryMs)
const dueRows  = () => Array.from(rows()).filter(r => isDue(keyOf(r)))
const heldKeys = () => Array.from(rows(), keyOf).filter(key => !isDue(key))

// "done" as soon as Compass is finished with a submit: not loading, nothing ticked, table refreshed.
// If the table never changes (every row refused) it is "done" after QUIET_MS.
// "left" when the user opens another menu, "busy" after UPDATE_TIMEOUT.
async function waitForTableUpdate(before, active) {
  const deadline = Date.now() + UPDATE_TIMEOUT
  let idleSince = null

  while (active() && Date.now() < deadline) {
    await sleep(POLL_MS)
    if (!onTradeRegister()) return "left"
    if (isLoading() || document.querySelector(".el-checkbox__original:checked")) {
      idleSince = null
      continue
    }
    if (signature() !== before) return "done"
    idleSince = idleSince || Date.now()
    if (Date.now() - idleSince >= QUIET_MS) return "done"
  }
  return "busy"
}

async function turnPage(button, active) {
  const before = signature()
  button.click()
  for (let i = 0; i < 30 && active(); i++) {
    await sleep(500)
    if (!isLoading() && signature() !== before) return true
  }
  return false
}

// ─── AUTOMATION ──────────────────────────────────────────────────────────────

const seconds = since => `${((Date.now() - since) / 1000).toFixed(1)}s`

function finish(phase, msg, type) {
  running = false
  Object.assign(state, { phase, endedAt: Date.now(), waitingSince: null })
  addLog(msg, type)
}

// Resolves true once there is something to send (or later pages worth checking)
async function waitForWork(active, scanned) {
  let last = null
  let stableSince = 0

  while (active() && !blockReason()) {
    const now = signature() + !!nextButton()
    if (!rows().length || isLoading() || now !== last) {
      last = now
      stableSince = Date.now()
    } else if (Date.now() - stableSince >= SETTLE_MS) {
      if (dueRows().length) return true
      if (nextButton() && (now !== scanned.sig || Date.now() - scanned.at >= RESCAN_MS)) return true
    }
    await sleep(POLL_MS)
  }
  return false
}

// Auto mode: watch → send everything that is due → watch again.
// Refused rows stay held. Another menu or the filter off pauses. Real errors turn auto mode OFF.
async function startAutomation({ retryMinutes = 5 } = {}) {
  running = true
  const myRun = ++runId
  const active = () => running && myRun === runId
  const scanned = { sig: null, at: 0 }

  Object.assign(session, { held: new Map(), retryMs: retryMinutes * 60000, staleTable: null })
  Object.assign(state, {
    rounds: 0, batches: 0, submitted: 0, lastBatchSize: 0,
    startedAt: Date.now(), endedAt: null, waitingSince: null
  })
  addLog(`Auto mode on · held orders ${retryMinutes ? `retried every ${retryMinutes} min` : "are not retried"}`, "success")

  while (active()) {
    if (!await waitUntilReady(active)) return
    state.phase = "watching"
    const found = await waitForWork(active, scanned)
    if (!active()) return
    if (!found) continue                // blocked: pause at the top of the loop

    let sentInRound = 0
    const roundSince = Date.now()
    while (active() && !blockReason()) {
      if (rows().length && !columns().includes(ID_COLUMN)) {
        return finish("error", `Column "${ID_COLUMN}" not found (check language and column setting). Nothing submitted.`, "error")
      }
      const keys = Array.from(rows(), keyOf)
      if (new Set(keys).size < keys.length) {
        return finish("error", `Column "${ID_COLUMN}" has repeated values. Nothing submitted.`, "error")
      }

      const due = new Set(dueRows().map(keyOf))   // by ID: survives re-rendering
      if (!due.size) {
        const next = nextButton()
        if (next && rows().length && await turnPage(next, active)) continue
        break
      }

      state.phase = "selecting"
      const selectingSince = Date.now()
      rows().forEach(r => {
        const box = r.querySelector(".el-checkbox__original")
        if (box && rowChecked(r) !== due.has(keyOf(r))) box.click()
      })

      for (let i = 0; i < 100; i++) {   // until ticks show and the button is usable, at most 5 s
        await sleep(50)
        const button = document.querySelector(".save-btn")
        if (!active() || (button && !button.disabled && Array.from(rows()).filter(rowChecked).length >= due.size)) break
      }
      if (!active()) return             // Stop pressed: do NOT submit
      if (blockReason()) break           // menu or filter changed while selecting

      const picked = Array.from(rows()).filter(rowChecked).map(keyOf)
      const submitBtn = document.querySelector(".save-btn")

      if (!submitBtn)                    return finish("error", "Submit button not found. Auto mode turned off.", "error")
      if (submitBtn.disabled)            return finish("error", "Submit button stays disabled, nothing submitted.", "error")
      if (picked.length === 0)           return finish("error", "No rows are selected, nothing submitted.", "error")
      if (picked.some(k => !isDue(k)))   return finish("error", "A held order got selected, nothing submitted.", "error")
      if (picked.length < due.size) addLog(`Only ${picked.length} of ${due.size} rows are selected.`, "warn")

      if (!sentInRound) state.rounds++
      const retries = picked.filter(k => session.held.has(k)).length
      const before = signature()
      submitBtn.click()
      picked.forEach(k => session.held.set(k, Date.now()))
      sentInRound += picked.length
      state.batches++
      state.submitted += picked.length
      state.lastBatchSize = picked.length
      state.phase = "waiting"
      state.waitingSince = Date.now()
      batch = { select: seconds(selectingSince), entry: addLog("", "pending") }
      updateBatch({
        title: `Batch #${state.batches} · ${plural(picked.length, "order")}${retries ? ` (${retries} retried)` : ""}`,
        side: "sending…", detail: timings()
      })

      const result = await waitForTableUpdate(before, active)
      if (!active()) return
      if (result === "left") {
        updateBatch({ type: "warn", side: "interrupted", detail: "Menu changed before it finished. Check Compass. These orders stay held." })
        break
      }
      if (result === "busy") {
        updateBatch({ type: "error", side: "no answer", detail: "Compass still busy after 10 min." })
        return finish("error", "Compass still busy after 10 min. Auto mode turned off. Check order status in Compass first.", "error")
      }
      picked.forEach(k => session.held.set(k, Date.now()))
      const listed = new Set(Array.from(rows(), keyOf))
      const left = picked.filter(k => listed.has(k)).length
      updateBatch({
        type: left ? "warn" : "success",
        side: seconds(state.waitingSince),
        detail: timings() + (left ? ` · ${left} still on screen` : "")
      })
    }
    if (!active()) return
    if (blockReason()) {
      scanned.sig = null
      continue
    }

    for (let i = 0; i < 20 && active() && !blockReason() && prevButton(); i++) await turnPage(prevButton(), active)   // back to page 1
    Object.assign(scanned, { sig: signature() + !!nextButton(), at: Date.now() })

    if (sentInRound) {
      const held = heldKeys().length
      addLog(`Round #${state.rounds} done · ${plural(sentInRound, "order")} sent in ${seconds(roundSince)}`
        + (held ? ` · ${held} held, still listed` : " · waiting for new orders"), held ? "warn" : "success")
    }
  }
}

function stopAutomation() {
  if (!running) return
  const inFlight = state.phase === "waiting"
  runId++
  if (inFlight) updateBatch({ type: "warn", side: "stopped", detail: "Stopped while processing. Check Compass." })
  finish("stopped", inFlight
    ? "Auto mode OFF. The last submitted batch may still be processing."
    : "Auto mode OFF.", "warn")
}

// ─── PAGE BRIDGE ─────────────────────────────────────────────────────────────

let bridgeLoading = null

function ensureBridge() {
  if (!bridgeLoading) {
    bridgeLoading = new Promise((resolve, reject) => {
      const s = document.createElement("script")
      s.src = browser.runtime.getURL("page-bridge.js")
      s.onload = () => { s.remove(); resolve() }
      s.onerror = () => {
        s.remove()
        addLog("Page bridge was blocked (check the page's CSP).", "error")
        reject(new Error("bridge blocked"))
      }
      document.documentElement.appendChild(s)
    })
  }
  return bridgeLoading
}

function toPage(cmd, extra = {}) {
  return ensureBridge()
    .then(() => window.postMessage({ tag: TAG, from: "content", cmd, ...extra }, "*"))
    .catch(() => {})
}

window.addEventListener("message", (e) => {
  const msg = e.data
  if (e.source !== window || !msg || msg.tag !== TAG || msg.from !== "page") return
  const { socketReady, overrideSize, rewritten } = msg
  state.bridge = { socketReady, overrideSize, rewritten }
  // Server timings of the batch in flight; the reload is the table request after the register reply
  if (msg.timing && batch && state.phase === "waiting") {
    const { event: name, ms } = msg.timing
    if (name === "registerTrades2" && batch.register === undefined) batch.register = ms
    else if (name === "getTradeRegisters" && batch.register !== undefined && batch.reload === undefined) batch.reload = ms
  }
  if (msg.note) addLog(msg.note, msg.trace ? "trace" : msg.ok ? "info" : "error")
})

// ─── MESSAGES FROM POPUP ───────────────────────────────────────────

function snapshot() {
  const onPage = onTradeRegister()
  const held = running && onPage ? heldKeys() : []
  return {
    ...state,
    running,
    held: held.length,
    nextRetryAt: held.length && session.retryMs
      ? Math.min(...held.map(k => session.held.get(k) + session.retryMs)) : null,
    rows: onPage ? rows().length : 0,
    pageOk: onPage && !!document.querySelector(".el-table") && !!document.querySelector(".save-btn")
  }
}

browser.runtime.onMessage.addListener((msg) => {
  if (msg.action === "getState") {
    if (document.querySelector("#app")) toPage("ping")
    return Promise.resolve(snapshot())
  }
  if (msg.action === "start" && !running) startAutomation(msg)
  if (msg.action === "stop") stopAutomation()
  if (msg.action === "setOverride") toPage("config", { pageSize: msg.pageSize })
  if (msg.action === "load") toPage("load", { pageSize: msg.pageSize })
})

// Re-apply the saved page size override after a page reload
browser.storage.local.get("overrideSize").then(({ overrideSize }) => {
  if (overrideSize && document.querySelector("#app")) toPage("config", { pageSize: overrideSize })
})
