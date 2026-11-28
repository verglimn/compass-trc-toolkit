// Compass TRC Toolkit — Content Script
// Runs in the context of the active tab page. Single source of truth for the popup.

const TAG            = "trc-bridge"
const ROW_SELECTOR   = ".el-table__body-wrapper tr.el-table__row"
const UPDATE_TIMEOUT = 10 * 60 * 1000   // large batches can take minutes; never resubmit on timeout
const STABLE_MS      = 2000             // table must stay unchanged this long before the next batch
const SETTLE_MS      = 2000             // table must be unchanged this long before sending (sync shows all rows at once)
const QUIET_MS       = 60 * 1000        // idle and unchanged after submit = every row was refused
const RESCAN_MS      = 60 * 1000        // how often to re-check later pages when page 1 only holds refused rows

let running = false                     // auto mode armed (per tab, off again after a reload)
let runId = 0                           // guarantees only one loop is ever alive

const state = {
  phase: "idle",                        // idle | watching | selecting | waiting | stopped | error
  rounds: 0, batches: 0, submitted: 0, lastBatchSize: 0,
  startedAt: null, endedAt: null, waitingSince: null,
  bridge: { socketReady: false, overrideSize: 0, rewritten: 0 },
  log: []
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function addLog(msg, type = "info") {
  state.log.push({ t: Date.now(), msg, type })
  if (state.log.length > 200) state.log.shift()
  console.log(`[TRC] ${msg}`)
}

// ─── TABLE HELPERS ───────────────────────────────────────────────────────────

const rows      = () => document.querySelectorAll(ROW_SELECTOR)
const signature = () => Array.from(rows(), r => r.textContent).join("\n")
const isLoading = () => Array.from(document.querySelectorAll(".el-loading-mask"))
  .some(m => m.style.display !== "none")
const rowChecked = r => !!r.querySelector(".el-checkbox__input.is-checked")
const columns = () => Array.from(
  document.querySelectorAll(".el-table__header-wrapper th:not(.gutter)"), th => th.textContent.trim())
const pagerText  = () => document.querySelector(".el-pagination")?.textContent || ""
const nextButton = () => {
  const b = document.querySelector(".el-pagination .btn-next")
  return b && !b.disabled ? b : null
}

// ─── HELD ORDERS ─────────────────────────────────────────────────────────────
// A row that was submitted and is still listed (market closed, wrong price, …)
// is "held": it is left unticked until the retry interval has passed.

const session = { held: new Map(), column: "", retryMs: 0 }

function keyOf(row) {
  const col = session.column ? columns().indexOf(session.column) : -1
  return col < 0 ? row.textContent : row.querySelectorAll("td")[col].textContent.trim()
}

const isDue = key => !session.held.has(key) ||
  (session.retryMs > 0 && Date.now() - session.held.get(key) >= session.retryMs)
const dueRows  = () => Array.from(rows()).filter(r => isDue(keyOf(r)))
const heldKeys = () => Array.from(rows(), keyOf).filter(key => !isDue(key))

// Waits until the app has finished with a submit
async function waitForTableUpdate(before, active) {
  const deadline = Date.now() + UPDATE_TIMEOUT
  let last = null
  let stableSince = 0

  while (active() && Date.now() < deadline) {
    await sleep(500)
    const now = signature()
    if (isLoading() || document.querySelector(".el-checkbox__original:checked") || now !== last) {
      last = now
      stableSince = Date.now()
      continue
    }
    if (Date.now() - stableSince >= (now !== before ? STABLE_MS : QUIET_MS)) return true
  }
  return false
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

function finish(phase, msg, type) {
  running = false
  Object.assign(state, { phase, endedAt: Date.now(), waitingSince: null })
  addLog(msg, type)
}

// Resolves true once there is something to send (or later pages worth checking)
async function waitForWork(active, page, scanned) {
  let last = null
  let stableSince = 0

  while (active() && location.href === page) {
    const now = signature() + pagerText()
    if (!rows().length || isLoading() || now !== last) {
      last = now
      stableSince = Date.now()
    } else if (Date.now() - stableSince >= SETTLE_MS) {
      if (dueRows().length) return true
      if (nextButton() && (now !== scanned.sig || Date.now() - scanned.at >= RESCAN_MS)) return true
    }
    await sleep(500)
  }
  return false
}

// Auto mode: watch → send everything that is due → watch again.
// Refused rows stay held. Real errors turn auto mode OFF.
async function startAutomation({ retryMinutes = 5, keyColumn = "" } = {}) {
  running = true
  const myRun = ++runId
  const active = () => running && myRun === runId
  const page = location.href            // never act on another screen of the app
  const leftPage = () => finish("error", "Page changed. Auto mode turned off.", "error")
  const scanned = { sig: null, at: 0 }
  let strikes = 0, lastStrikeAt = 0     // guard against re-sending the same rows in a tight loop

  Object.assign(session, { held: new Map(), column: keyColumn, retryMs: retryMinutes * 60000 })
  Object.assign(state, {
    rounds: 0, batches: 0, submitted: 0, lastBatchSize: 0,
    startedAt: Date.now(), endedAt: null, waitingSince: null
  })
  addLog(`Auto mode ON. Row ID: ${keyColumn || "whole row text"}. Held orders ${retryMinutes ? `retried every ${retryMinutes} min` : "are not retried"}.`, "success")
  if (keyColumn && !columns().includes(keyColumn)) return finish("error", `Column "${keyColumn}" not found.`, "error")

  while (active()) {
    state.phase = "watching"
    const found = await waitForWork(active, page, scanned)
    if (!active()) return
    if (!found) return leftPage()

    let sentInRound = 0
    while (active()) {
      if (location.href !== page) return leftPage()
      const keys = Array.from(rows(), keyOf)
      if (keyColumn && new Set(keys).size < keys.length) {
        return finish("error", `Column "${keyColumn}" has repeated values, pick a unique column.`, "error")
      }

      const due = new Set(dueRows().map(keyOf))   // by ID: survives re-rendering
      if (!due.size) {
        const next = nextButton()
        if (next && rows().length && await turnPage(next, active)) continue
        break
      }

      state.phase = "selecting"
      rows().forEach(r => {
        const box = r.querySelector(".el-checkbox__original")
        if (box && rowChecked(r) !== due.has(keyOf(r))) box.click()
      })

      await sleep(500)
      if (!active()) return             // Stop pressed: do NOT submit
      if (location.href !== page) return leftPage()

      const picked = Array.from(rows()).filter(rowChecked).map(keyOf)
      const submitBtn = document.querySelector(".save-btn")

      if (!submitBtn)                    return finish("error", "Submit button not found. Auto mode turned off.", "error")
      if (picked.length === 0)           return finish("error", "No rows are selected, nothing submitted.", "error")
      if (picked.some(k => !isDue(k)))   return finish("error", "A held order got selected, nothing submitted.", "error")
      if (picked.length < due.size) addLog(`Only ${picked.length} of ${due.size} rows are selected.`, "warn")

      if (!sentInRound) state.rounds++
      const retries = picked.filter(k => session.held.has(k)).length
      const count = rows().length
      const before = signature()
      submitBtn.click()
      picked.forEach(k => session.held.set(k, Date.now()))
      sentInRound += picked.length
      state.batches++
      state.submitted += picked.length
      state.lastBatchSize = picked.length
      state.phase = "waiting"
      state.waitingSince = Date.now()
      addLog(`Batch #${state.batches}: submit clicked for ${picked.length} order(s)${retries ? `, ${retries} of them retried` : ""}.`)

      const updated = await waitForTableUpdate(before, active)
      if (!active()) return
      if (!updated) {
        return finish("error", "Compass still busy after 10 min. Auto mode turned off. Check order status in Compass first.", "error")
      }
      picked.forEach(k => session.held.set(k, Date.now()))
      addLog(`Batch #${state.batches}: finished after ${Math.round((Date.now() - state.waitingSince) / 1000)}s.`, "success")

      // Nothing left the table three times within a minute each: row IDs are probably not stable
      if (rows().length >= count && !nextButton()) {
        strikes = Date.now() - lastStrikeAt < 60000 ? strikes + 1 : 1
        lastStrikeAt = Date.now()
        if (strikes >= 3) return finish("error", "Same rows keep being re-sent. Pick a unique ID column. Auto mode turned off.", "error")
      } else strikes = 0
    }
    if (!active()) return

    const first = document.querySelector(".el-pagination .el-pager li.number")
    if (first && !first.classList.contains("active")) await turnPage(first, active)
    Object.assign(scanned, { sig: signature() + pagerText(), at: Date.now() })

    if (sentInRound) {
      const held = heldKeys().length
      addLog(held
        ? `Round #${state.rounds} finished. ${held} order(s) still listed, held.`
        : `Round #${state.rounds} finished.`, held ? "warn" : "success")
    }
  }
}

function stopAutomation() {
  if (!running) return
  const inFlight = state.phase === "waiting"
  runId++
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
  if (msg.note) addLog(msg.note, msg.ok ? "info" : "error")
})

// ─── MESSAGES FROM POPUP ───────────────────────────────────────────

function snapshot() {
  return {
    ...state,
    running,
    columns: columns().filter(Boolean),
    held: running ? heldKeys().length : 0,
    nextRetryAt: running && session.retryMs
      ? Math.min(...heldKeys().map(k => session.held.get(k) + session.retryMs)) : null,
    rows: rows().length,
    pageOk: !!document.querySelector(".el-table") && !!document.querySelector(".save-btn")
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
