# Compass TRC Toolkit

A Firefox extension that submits trade registrations in TRC Compass automatically. It ticks the orders in the table, clicks Submit, waits for Compass to finish, and repeats until there is nothing left to send.

Version 1.9.0

## Features

| Feature | Description |
|---|---|
| Auto mode | Waits for orders to appear (for example after mt5sync), submits them page by page, then waits again |
| Held orders | Orders still listed after a submit are not ticked again right away |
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
3. Adjust **Retry held orders** if needed.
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

### Held orders and retry

An order can stay in the table, for example because the market is not open yet or the price is wrong.

- Such an order is marked **held** by its `Exec ID` and skipped.
- It is retried every 5 minutes. This is the extension's default, not a Compass or exchange rule.
- Set `0` to never retry.
- The held list is reset when auto mode is turned off and on again, or when the tab is reloaded.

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
| `select` | Time to tick the rows |
| `register` | Time until the server replied to the submit |
| `reload` | Time until the table data came back |
| `still on screen` | Orders from this batch that are still listed |

`⏳` means in progress, `✓` finished, `!` needs a look, `✕` error. A `✓` means Compass finished processing, not that every order is confirmed as registered.

Tick **Websocket details** to see each request (`→`) and reply (`←`). **Copy log** always includes them. They hold only field names and item counts, not values. Still, check the log before sharing it.

## Safety rules

- Run it in **one tab on one PC** only. Two senders can submit the same order.
- Do not use it together with the built-in auto-send of Compass.
- Set retry to `0` if you are not sure that an order still listed is really unregistered at the exchange.
- Check the order status in Compass if the log says `menu changed before it finished` or `still busy after 10 min`.

## Troubleshooting

| Symptom | Action |
|---|---|
| `PAGE NOT REACHABLE` | Make sure the hostname is `localhost`, then reload the tab |
| `NO ORDER TABLE` | Open the Trade Register menu |
| `NO SOCKET` | Reload the tab and wait for Compass to finish loading |
| `switch not found` | Run the command below in the console and send the result to the developer |
| `table not refreshed yet` | Click **Search** in Compass. If the table content really is the same, make sure the switch is on, then turn auto mode off and on again |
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

Use **Menu: other**, the `Unregistered Trade Only` switch, and **Open market** to try pause and retry. The **Sent twice** counter should stay at `0`.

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
