// Compass TRC Toolkit — Page Bridge
// Runs in the PAGE context (not the content script sandbox) so it can reach Vue's $socket.

(() => {
  const TAG = "trc-bridge"
  let overrideSize = 0      // 0 = leave the app's own page size untouched
  let rewritten = 0         // how many app requests were rewritten
  let patched = null
  const TRACE = /trade|reflush|eod/i    // events whose timing goes to the log
  const traced = {}                     // event -> { sentAt, replies, reported, lastAt }

  function getSocket() {
    const app = document.querySelector("#app")
    return (app && app.__vue__ && app.__vue__.$socket) || null
  }

  function report(note, ok = true, trace = false, timing) {
    window.postMessage({
      tag: TAG, from: "page",
      socketReady: !!getSocket(), overrideSize, rewritten, note, ok, trace, timing
    }, "*")
  }

  // Field names and list sizes only, never values
  function shape(data) {
    if (Array.isArray(data)) return `${data.length} item(s)`
    if (!data || typeof data !== "object") return typeof data
    return Object.keys(data).slice(0, 8)
      .map(k => Array.isArray(data[k]) ? `${k}[${data[k].length}]` : k).join(", ")
  }

  const after = (t, at) => t.sentAt ? ` after ${((at - t.sentAt) / 1000).toFixed(1)}s` : ""

  // Many replies to one request (per-trade progress) become one summary line
  function flush(event, quietMs) {
    const t = traced[event]
    if (t.replies <= t.reported || Date.now() - t.lastAt < quietMs) return
    t.reported = t.replies
    report(`← ${event}: ${t.replies} replies, last${after(t, t.lastAt)}`, true, true)
  }

  function sent(event, data) {
    if (typeof event !== "string" || !TRACE.test(event)) return
    if (traced[event]) flush(event, 0)
    traced[event] = { sentAt: Date.now(), replies: 0, reported: 0, lastAt: 0 }
    report(`→ ${event} {${shape(data)}}`, true, true)
  }

  function received(event, data) {
    if (typeof event !== "string" || !TRACE.test(event)) return
    const t = traced[event] || (traced[event] = { sentAt: 0, replies: 0, reported: 0, lastAt: 0 })
    t.replies++
    t.lastAt = Date.now()
    if (t.replies > 1) return
    t.reported = 1
    report(`← ${event}${after(t, t.lastAt)} {${shape(data)}}`, true, true,
      t.sentAt ? { event, ms: t.lastAt - t.sentAt } : undefined)
  }

  // Wrap socket.emit once, so the app's OWN refreshes also use the larger page size
  function patch() {
    const socket = getSocket()
    if (!socket || socket === patched) return socket
    const original = socket.emit
    socket.emit = function (...args) {
      const [event, data] = args
      if (overrideSize && event === "getTradeRegisters" && data && data.pager) {
        args[1] = { ...data, pager: { ...data.pager, pageSize: overrideSize } }
        rewritten++
        report()
      }
      sent(event, args[1])
      return original.apply(this, args)
    }
    // socket.io calls onevent for every message from the server
    const onevent = socket.onevent
    if (typeof onevent === "function") {
      socket.onevent = function (packet) {
        if (packet && packet.data) received(packet.data[0], packet.data[1])
        return onevent.apply(this, arguments)
      }
    }
    patched = socket
    return socket
  }

  // Always today's date (local PC clock), evaluated at the moment of loading
  function getTradeDate() {
    const d = new Date()
    const month = String(d.getMonth() + 1).padStart(2, "0")
    const day = String(d.getDate()).padStart(2, "0")
    return `${d.getFullYear()}${month}${day}`
  }

  function load(pageSize) {
    const tradeDate = getTradeDate()
    const socket = patch()
    if (!socket) return report("Socket not found on this page.", false)
    socket.emit("getTradeRegisters", {
      filter: {
        tradeDate, account: "", exchange: "", product: "", clearFirm: "",
        orderID: "", unregisteredTradeOnly: true, beginIndex: 0
      },
      sort: { prop: "transactTime", order: "ascending" },
      pager: { curPage: 1, pageSize }
    })
    report(`Requested up to ${overrideSize || pageSize} orders for trade date ${tradeDate}.`)
  }

  window.addEventListener("message", (e) => {
    const msg = e.data
    if (e.source !== window || !msg || msg.tag !== TAG || msg.from !== "content") return
    if (msg.cmd === "config") { overrideSize = msg.pageSize; patch(); report() }
    if (msg.cmd === "load")   load(msg.pageSize)
    if (msg.cmd === "ping")   { patch(); report() }
  })

  setInterval(() => {
    patch()                 // the socket may appear (or be replaced) after injection
    Object.keys(traced).forEach(event => flush(event, 2000))
  }, 1000)
  report()
})()
