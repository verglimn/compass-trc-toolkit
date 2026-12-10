const TAG            = "trc-bridge"
const ROW_SELECTOR   = ".el-table__body-wrapper tr.el-table__row"
const UPDATE_TIMEOUT = 10 * 60 * 1000   // large batches can take minutes, never resubmit on timeout
const POLL_MS        = 100
const RETRY_SECONDS  = [5, 15, 30]      // waits before trying again after an error where nothing was submitted
const FAST_MS        = 25               // reaction time right after a submit or a page turn
const SETTLE_MS      = 300              // short pause before a new round (sync shows all rows at once)
const QUIET_MS       = 60 * 1000        // idle and unchanged after submit = every row was refused
const RESCAN_MS      = 60 * 1000        // how often to re-check later pages when page 1 only holds refused rows
const ID_COLUMN      = "Exec ID"        // MT5 deal ticket, one per row
const ROUTE          = /#\/dailyoperation\/tradeRegister(?=$|[/?])/i
const FILTER_LABEL   = "Unregistered Trade Only"
const SELECT_WAIT_MS  = 30 * 1000       // ticks can show late when Compass renders a big page
const HEADER_WAIT_MS   = 15 * 1000       // select-all box: then fall back to rows
const STABLE_MS       = 1500            // a tick count that stops moving is final (some rows may not be tickable)
const MODES          = ["skip", "next", "keep"]   // what to do with refused orders
const MODE_TEXT      = { skip: "untick and skip", next: "untick, skip and use next page", keep: "keep ticked and send again" }

let running = false                     // auto mode armed (per tab, off again after a reload)
let runId = 0                           // guarantees only one loop is ever alive

const state = {
  phase: "idle",                        // idle | watching | selecting | waiting | paused | retrying | stopped | error
  pauseReason: "",
  retryAt: null, retryNo: 0, retryOf: RETRY_SECONDS.length,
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

// --TABLE HELPERS--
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

// --SAFETY CHECKS--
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

// --REFUSED ORDERS--
// A row that was submitted and is still listed (market closed, wrong price, NACK) is "held".
// What happens to it depends on session.mode:
//   skip: stays unticked and is not sent again until auto mode is restarted
//   next: same, and pages that contain refused rows are handled last so batches stay full
//   keep: stays ticked and is sent again together with the other rows
// The option can be switched while running, see setMode
const session = { held: new Set(), mode: "skip", pendingMode: null, staleTable: null }

// The option can be changed while auto mode runs. It is adopted between batches, never during one.
function setMode(mode) {
  if (!running || !MODES.includes(mode)) return
  session.pendingMode = mode === session.mode ? null : mode
  if (session.pendingMode) addLog(`Refused option changed to "${MODE_TEXT[mode]}". Applies from the next batch.`)
}

function applyMode() {
  if (!session.pendingMode) return false
  session.mode = session.pendingMode
  session.pendingMode = null
  addLog(`Refused option now: ${MODE_TEXT[session.mode]}.`, "success")
  return true
}

function keyOf(row) {
  const col = columns().indexOf(ID_COLUMN)
  return col < 0 ? row.textContent : row.querySelectorAll("td")[col].textContent.trim()
}

const isHeld = key => session.held.has(key)
const heldKeys = () => Array.from(rows(), keyOf).filter(isHeld)

// Rows to tick. "keep" sends the refused rows along, but only while something new is on the page
// (a page of refused rows alone would be sent again and again).
function dueRows() {
  const all = Array.from(rows())
  if (session.mode === "keep") return all.some(r => !isHeld(keyOf(r))) ? all : []
  return all.filter(r => !isHeld(keyOf(r)))
}

// "done" as soon as Compass is finished with a submit: not loading, nothing ticked, table refreshed.
// If the table never changes (every row refused) it is "done" after QUIET_MS.
// "left" when the user opens another menu, "busy" after UPDATE_TIMEOUT.
async function waitForTableUpdate(before, active) {
  const deadline = Date.now() + UPDATE_TIMEOUT
  let idleSince = null

  while (active() && Date.now() < deadline) {
    await sleep(FAST_MS)
    if (!onTradeRegister()) return "left"
    if (isLoading() || document.querySelector(".el-checkbox__original:checked")) {
      idleSince = null
      continue
    }
    if (signature() !== before) {
      await sleep(10)                   // lets the timing message of the reload arrive first, for the log
      return "done"
    }
    idleSince = idleSince || Date.now()
    if (Date.now() - idleSince >= QUIET_MS) return "done"
  }
  return "busy"
}

async function turnPage(button, active) {
  const before = signature()
  const since = Date.now()
  button.click()
  while (active() && Date.now() - since < 15 * 1000) {
    await sleep(FAST_MS)
    // an empty table right after the click is just Vue clearing it, wait for the new rows
    if (!isLoading() && signature() !== before && (rows().length || Date.now() - since >= 1000)) return true
  }
  return false
}

// --SELECTING--
const headerBox = () => document.querySelector(".el-table__header-wrapper .el-checkbox__original")

// Reads the ID of a row, with the column looked up once
function keyReader() {
  const col = columns().indexOf(ID_COLUMN)
  return row => col < 0 ? row.textContent : row.querySelectorAll("td")[col].textContent.trim()
}

// Ticks exactly the rows in `due`. When most rows are due and nothing is ticked yet, one click on the
// select-all box of the table header replaces one click per row, then the few unwanted rows are unticked.
// A click on a box flips what the page SHOWS, so row clicks only happen once the page shows the real state.
// Returns "header" or "rows", for the log.
async function tickRows(due, active, until) {
  const key = keyReader()
  const all = Array.from(rows())
  const unwanted = all.filter(r => !due.has(key(r))).length
  const header = headerBox()
  let method = "rows"

  if (header && !all.some(rowChecked) && 1 + unwanted < all.length - unwanted) {
    method = "header"
    header.click()
    let last = -1
    let since = Date.now()
    for (const stop = Math.min(until, Date.now() + HEADER_WAIT_MS); active() && Date.now() < stop;) {
      const n = Array.from(rows()).filter(rowChecked).length
      if (n === all.length) break
      if (n !== last) {
        last = n
        since = Date.now()
      } else if (n > 0 && Date.now() - since >= STABLE_MS) break
      await sleep(20)
    }
  }
  if (!active()) return method

  const nowKey = keyReader()
  Array.from(rows()).forEach(r => {
    const box = r.querySelector(".el-checkbox__original")
    if (box && rowChecked(r) !== due.has(nowKey(r))) box.click()
  })
  return method
}

// Waits until the page shows exactly the wanted ticks and the Submit button is usable.
// A tick count that stops moving (above 0) ends the wait when every ticked row is wanted (some rows may be untickable).
// A Submit button that is still disabled is waited for until the time budget ends, Compass may still be busy with the last batch.
// Unwanted ticks still showing are waited for, they may just not be rendered yet.
async function waitForTicks(due, active, until) {
  const key = keyReader()
  let last = -1
  let since = Date.now()

  while (active() && Date.now() < until) {
    const picked = Array.from(rows()).filter(rowChecked).map(key)
    const button = document.querySelector(".save-btn")
    if (button && !button.disabled && picked.length >= due.size && picked.every(k => due.has(k))) return true
    if (picked.length !== last) {
      last = picked.length
      since = Date.now()
    } else if (picked.length > 0 && Date.now() - since >= STABLE_MS && picked.every(k => due.has(k)) && !(button && button.disabled)) return false   // partial, but nothing wrong (a disabled Submit button keeps waiting for its turn)
    await sleep(50)
  }
  return false
}

async function toFirstPage(active) {
  for (let i = 0; i < 500 && active() && !blockReason() && prevButton(); i++) await turnPage(prevButton(), active)
}

// --AUTOMATION--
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
    applyMode()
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

// Waits a little and lets the loop try again, for errors where NOTHING was submitted. Keeps the refused list.
// false when the tries are used up (or Stop was pressed), then the caller turns auto mode off.
async function retryLater(active, failures, reason, detail) {
  if (failures >= RETRY_SECONDS.length) return false
  const wait = RETRY_SECONDS[failures] * 1000
  Object.assign(state, { phase: "retrying", pauseReason: reason, retryAt: Date.now() + wait, retryNo: failures + 1 })
  addLog(`${detail} Nothing submitted. Trying again in ${wait / 1000}s (${failures + 1} of ${RETRY_SECONDS.length}).`, "warn")
  while (active() && Date.now() < state.retryAt) await sleep(POLL_MS)
  return active()
}

// Auto mode: watch > send everything that is due > watch again.
// Refused rows stay held. Another menu or the filter off pauses. Real errors turn auto mode OFF.
async function startAutomation({ mode = "skip" } = {}) {
  running = true
  const myRun = ++runId
  const active = () => running && myRun === runId
  const scanned = { sig: null, at: 0 }
  let failures = 0                      // errors since the last finished batch, only those where nothing was submitted

  Object.assign(session, { held: new Set(), mode: MODES.includes(mode) ? mode : "skip", pendingMode: null, staleTable: null })
  Object.assign(state, {
    rounds: 0, batches: 0, submitted: 0, lastBatchSize: 0,
    startedAt: Date.now(), endedAt: null, waitingSince: null
  })
  addLog(`Auto mode on · refused orders: ${MODE_TEXT[session.mode]}`, "success")

  while (active()) {
    if (!await waitUntilReady(active)) return
    state.phase = "watching"
    const found = await waitForWork(active, scanned)
    if (!active()) return
    if (!found) continue                // blocked: pause at the top of the loop

    let sentInRound = 0
    const roundSince = Date.now()
    let defer = session.mode === "next"   // first pass leaves pages with refused rows for later
    let skippedPages = 0
    while (active() && !blockReason()) {
      if (applyMode()) defer = session.mode === "next"
      if (rows().length && !columns().includes(ID_COLUMN)) {
        return finish("error", `Column "${ID_COLUMN}" not found (check language and column setting). Nothing submitted.`, "error")
      }
      const keys = Array.from(rows(), keyOf)
      if (new Set(keys).size < keys.length) {
        return finish("error", `Column "${ID_COLUMN}" has repeated values. Nothing submitted.`, "error")
      }

      const due = new Set(dueRows().map(keyOf))   // by ID: survives re-rendering
      if (defer && heldKeys().length) {
        const next = nextButton()
        if (next && await turnPage(next, active)) {
          skippedPages++
          continue
        }
      }
      if (!due.size) {
        const next = nextButton()
        if (next && rows().length && await turnPage(next, active)) continue
        if (defer) {                      // reached the end: go back for what was left behind
          defer = false
          if (skippedPages) addLog(`Back to page 1 for the rows left behind on ${plural(skippedPages, "skipped page")}.`)
          await toFirstPage(active)
          continue
        }
        break
      }

      state.phase = "selecting"
      const selectingSince = Date.now()
      const until = Date.now() + SELECT_WAIT_MS   // one time budget for ticking and showing
      const method = await tickRows(due, active, until)
      if (!active()) return             // Stop pressed: do NOT submit
      await waitForTicks(due, active, until)
      if (!active()) return
      if (blockReason()) break           // menu or filter changed while selecting

      const picked = Array.from(rows()).filter(rowChecked).map(keyOf)
      const submitBtn = document.querySelector(".save-btn")

      if (!submitBtn)                    return finish("error", "Submit button not found. Auto mode turned off.", "error")
      if (submitBtn.disabled) {
        if (await retryLater(active, failures++, "Submit button disabled", "Submit button stays disabled.")) continue
        if (!active()) return
        return finish("error", `Submit button stays disabled, ${RETRY_SECONDS.length} retries did not help. Nothing submitted. Auto mode turned off.`, "error")
      }
      if (picked.length === 0) {
        const why = `No rows are selected after ${seconds(selectingSince)} (${rows().length} on screen, table ${isLoading() ? "still loading" : "idle"}).`
        if (await retryLater(active, failures++, "no rows selected", why)) continue
        if (!active()) return
        return finish("error", `${why} ${RETRY_SECONDS.length} retries did not help. Nothing submitted. Auto mode turned off, check if rows are left ticked in Compass.`, "error")
      }
      if (picked.some(k => !due.has(k))) return finish("error", "A refused order got selected, nothing submitted.", "error")
      if (picked.length < due.size) addLog(`Only ${picked.length} of ${due.size} rows are selected.`, "warn")

      if (!sentInRound) state.rounds++
      const resent = picked.filter(isHeld).length
      const before = signature()
      submitBtn.click()
      sentInRound += picked.length
      state.batches++
      state.submitted += picked.length
      state.lastBatchSize = picked.length
      state.phase = "waiting"
      state.waitingSince = Date.now()
      batch = { select: seconds(selectingSince) + (method === "header" ? " (header)" : ""), entry: addLog("", "pending") }
      updateBatch({
        title: `Batch #${state.batches} · ${plural(picked.length, "order")}${resent ? ` (${resent} sent again)` : ""}`,
        side: "sending…", detail: timings()
      })

      const result = await waitForTableUpdate(before, active)
      if (!active()) return
      if (result === "left") {
        picked.forEach(k => session.held.add(k))   // outcome unknown, do not send them blindly
        updateBatch({ type: "warn", side: "interrupted", detail: "Menu changed before it finished. Check Compass. These orders count as refused." })
        break
      }
      if (result === "busy") {
        updateBatch({ type: "error", side: "no answer", detail: "Compass still busy after 10 min." })
        return finish("error", "Compass still busy after 10 min. Auto mode turned off. Check order status in Compass first.", "error")
      }
      failures = 0                       // a batch went through, start counting again
      const listed = new Set(Array.from(rows(), keyOf))   // still listed after the submit = refused
      const refused = picked.filter(k => listed.has(k))
      refused.forEach(k => session.held.add(k))
      const left = refused.length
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

    await toFirstPage(active)
    Object.assign(scanned, { sig: signature() + !!nextButton(), at: Date.now() })

    if (sentInRound) {
      const held = heldKeys().length
      addLog(`Round #${state.rounds} done · ${plural(sentInRound, "order")} sent in ${seconds(roundSince)}`
        + (held ? ` · ${held} refused, still listed` : " · waiting for new orders"), held ? "warn" : "success")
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

// --PAGE BRIDGE--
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

// --MESSAGES FROM POPUP--
function snapshot() {
  const onPage = onTradeRegister()
  const held = running && onPage ? heldKeys() : []
  return {
    ...state,
    running,
    held: held.length,
    mode: session.mode,
    pendingMode: session.pendingMode,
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
  if (msg.action === "setMode") setMode(msg.mode)
  if (msg.action === "setOverride") toPage("config", { pageSize: msg.pageSize })
  if (msg.action === "load") toPage("load", { pageSize: msg.pageSize })
})

// Re-apply the saved page size override after a page reload
browser.storage.local.get("overrideSize").then(({ overrideSize }) => {
  if (overrideSize && document.querySelector("#app")) toPage("config", { pageSize: overrideSize })
})
