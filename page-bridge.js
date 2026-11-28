// Compass TRC Toolkit — Page Bridge
// Runs in the PAGE context (not the content script sandbox) so it can reach Vue's $socket.

(() => {
  const TAG = "trc-bridge"
  let overrideSize = 0      // 0 = leave the app's own page size untouched
  let rewritten = 0         // how many app requests were rewritten
  let patched = null

  function getSocket() {
    const app = document.querySelector("#app")
    return (app && app.__vue__ && app.__vue__.$socket) || null
  }

  function report(note, ok = true) {
    window.postMessage({
      tag: TAG, from: "page",
      socketReady: !!getSocket(), overrideSize, rewritten, note, ok
    }, "*")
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
      return original.apply(this, args)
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

  setInterval(patch, 1000)  // the socket may appear (or be replaced) after injection
  report()
})()
