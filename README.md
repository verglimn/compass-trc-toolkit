# Compass TRC Toolkit

A Firefox extension that submits trade registrations in TRC Compass automatically. It ticks the orders in the table, clicks Submit, waits for Compass to finish, and repeats until there is nothing left to send.

Version 1.12.2

## Features

| Feature | Description |
|---|---|
| Auto mode | Waits for orders to appear (for example after mt5sync), submits them page by page, then waits again |
| Refused orders | You choose what happens to orders that stay in the table after a submit (market closed, price mismatch, NACK): untick, untick and use the next page, or keep them ticked |
| Fast selection | When most orders on the page are due, one click on the select-all box of the table header ticks them all and the few refused ones are unticked. Otherwise rows are ticked one by one |
| Auto pause | Pauses when you open another menu or turn `Unregistered Trade Only` off |
| Page size override | You choose the number of orders per page (default 100) |
| Load Trades | Loads unregistered trades for today's date (PC clock) |
| Log | Batch history and the timing of websocket events, with a copy button |

## Requirements

- Firefox.
- Compass opened on `http://localhost` or `https://localhost`. IP addresses, `127.0.0.1`, and other hostnames are not supported.
- The Trade Register menu (`#/dailyoperation/tradeRegister`).
- The `Exec ID` column visible in the table.
- The `Unregistered Trade Only` switch turned on.

## Install

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on**.
3. Select `extension/manifest.json`.
4. Reload the Compass tab.

A temporary add-on is removed when Firefox closes, so repeat these steps after a restart. After changing the code, click **Reload** in `about:debugging` and then reload the Compass tab.

## Usage

1. Open the Trade Register menu in Compass.
2. Click the extension icon. The chips should read `TABLE FOUND` and `SOCKET READY`.
3. Choose what to do **If an order is refused** (see below).
4. Turn the toggle on. You can close the popup, auto mode keeps running in that tab.

Auto mode is always off after the tab is reloaded.

### Status

| Status | Meaning |
|---|---|
| `OFF` | Auto mode is off |
| `WATCHING` | Waiting for orders that can be sent |
| `SELECTING` | Ticking rows |
| `SUBMITTING` | Waiting for Compass to finish |
| `PAUSED` | Sending is not allowed. The reason is shown under the status |
| `ERROR` | Auto mode turned itself off. Check the log |

**Submitted** counts the orders for which Submit was clicked, not the orders confirmed as registered. Verify the result in Compass.

### Refused orders

After a submit, an order that is still in the table was refused (market not open, price mismatch, NACK). It is recognised by its `Exec ID`. The option **If an order is refused** decides what happens next.

| Option | What it does | Use it when |
|---|---|---|
| Untick (skip) | Leaves the refused orders unticked and sends the rest. A batch can be smaller than a page. This is the default | You want the safest behaviour |
| Untick + next page | Same, and a page that contains refused orders is handled last. The extension moves to the next page first, so batches stay as full as possible, then comes back to page 1 for the rest | There are many refused orders and you want full batches |
| Keep ticked | Refused orders stay ticked and are sent again together with the other orders in every batch. They are never sent alone, so nothing loops when only refused orders remain | You want refused orders retried while new ones are sent |

- You can change the option while auto mode runs. The new option applies from the next batch, a batch that is already being processed is not affected. Both the change and the moment it takes effect are written to the log. Switching to **Keep ticked** makes the refused orders on screen part of the next batch.
- There is no timer. Refused orders are not retried later unless you choose **Keep ticked**.
- To send a refused order again (for example after the market opens), turn auto mode off and on again. This clears the refused list. The list is also cleared when the tab is reloaded.
- **Refused** in the popup counts the refused orders currently on screen. It stays at 0 while a batch is still being processed and is filled in once Compass has finished.

### Pause

| Event | Result |
|---|---|
| Another menu is opened | `PAUSED`. Resumes by itself when you return to Trade Register |
| `Unregistered Trade Only` is turned off | `PAUSED`. Resumes after it is turned on and the table content is refreshed |
| The tab is reloaded | Auto mode is off |

### Page size

The override is off by default and the field starts at 100. There is no upper limit. Above 200 the popup shows a warning, because large pages are much slower per order:

| Orders per page | Time for one batch | Source |
|---|---|---|
| 100 | 8.4 to 10.7 seconds | user log, v1.8.1 |
| 500 | 3 minutes 30 seconds | user test |

If Compass is still busy 10 minutes after a submit, auto mode turns off and nothing is sent again. Very large pages can reach that limit.

The Compass pager dropdown may still read `100/page` while the override is active.

### Log

Each batch is one entry that updates in place:

```text
19:33:24  ✓ Batch #1 · 100 orders          8.4s
            select 1.0s · register 3.9s · reload 3.5s
```

| Part | Meaning |
|---|---|
| `select` | Time to tick the rows. `(header)` means the select-all box of the table was used |
| `register` | Time until the server replied to the submit |
| `reload` | Time until the table data came back |
| `still on screen` | Orders from this batch that are still listed |

`⏳` means in progress, `✓` finished, `!` needs a look, `✕` error. A `✓` means Compass finished processing, not that every order is confirmed as registered.

Tick **Websocket details** to see each request (`→`) and reply (`←`). **Copy log** always includes them. They hold only field names and item counts, not values. Still, check the log before sharing it.

## Safety rules

- Run it in **one tab on one PC** only. Two senders can submit the same order.
- Do not use it together with the built-in auto-send of Compass.
- Prefer **Untick (skip)** if you are not sure that an order still listed is really unregistered at the exchange. **Keep ticked** submits it again in every batch.
- Check the order status in Compass if the log says `menu changed before it finished` or `still busy after 10 min`.

## Troubleshooting

| Symptom | Action |
|---|---|
| `PAGE NOT REACHABLE` | Make sure the hostname is `localhost`, then reload the tab |
| `NO ORDER TABLE` | Open the Trade Register menu |
| `NO SOCKET` | Reload the tab and wait for Compass to finish loading |
| `switch not found` | Run the command below in the console and send the result to the developer |
| `table not refreshed yet` | Click **Search** in Compass. If the table content really is the same, make sure the switch is on, then turn auto mode off and on again |
| `No rows are selected after …s` | Nothing was submitted. Rows may still be ticked in Compass, untick or submit them yourself, then turn auto mode on again. The extension waits up to 30 seconds for the ticks to show. |
| `Submit button stays disabled` | The ticks were right but Compass kept Submit disabled for the whole 30 second wait. Nothing was submitted. Check in Compass if the last batch is still processing, then turn auto mode on again. |
| `Column "Exec ID" not found` | Show the `Exec ID` column and make sure its name is not translated |
| Sending slows down | Try keeping the Compass tab visible. Firefox throttles timers in background tabs |

```js
copy(document.querySelector(".el-switch").parentElement.outerHTML)
```

## Simulator

`simulator/simulator.html` imitates the Compass order table with fake data, so you can try the extension without touching real data.

Run it from the repository root:

```bash
python -m http.server 8000 --directory simulator
```

1. Load the extension as described under **Install**.
2. Open `http://localhost:8000/simulator.html`.
3. Click the extension icon and turn the toggle on.
4. Click **Simulate MT5 sync** and watch the orders being sent.

Use **Menu: other**, the `Unregistered Trade Only` switch, and **Open market** to try pause and the refused-order options. Try each option with 250 orders of which 2 have the market closed. The **Sent twice** counter should stay at `0`.

The simulator is not Compass, so passing there does not guarantee the same result on the real application.

## Repository layout

```text
compass-trc-toolkit/
├── README.md            documentation
├── manifest.json        extension configuration
├── content.js           auto mode logic and safety checks
├── page-bridge.js       Compass websocket: page size override, Load Trades, timing log
├── popup.html           popup layout
├── popup.js             popup logic
├── icons/               icon files
└── simulator/
    └── simulator.html   fake order table
```
