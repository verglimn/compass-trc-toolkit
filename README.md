# Compass TRC Toolkit

A Firefox extension that submits trade registrations in TRC Compass automatically. It ticks the orders in the table, clicks Submit, waits for Compass to finish, and repeats until there is nothing left to send.

Version 1.13.0

## Features

| Feature | Description |
|---|---|
| Auto mode | Waits for orders to appear (for example after mt5sync), submits them page by page, then waits again |
| Refused orders | You choose what happens to orders that stay in the table after a submit (market closed, price mismatch, NACK): untick, untick and use the next page, or keep them ticked |
| Fast selection | When most orders on the page are due, one click on the select-all box of the table header ticks them all and the few refused ones are unticked. Otherwise rows are ticked one by one |
| Auto pause | Pauses when you open another menu or turn `Unregistered Trade Only` off, and resumes by itself |
| Auto retry | When something goes wrong and nothing was submitted (rows not ticked, Submit button disabled), it waits a few seconds and tries again by itself, up to 3 times |
| Page size override | You choose the number of orders per page (default 100) |
| Load Trades | Loads unregistered trades for today's date, taken from the clock and time zone of the PC |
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
3. Select `manifest.json` from this folder.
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
| `RETRYING` | Something went wrong but nothing was submitted. A countdown shows when the next try starts. See **Auto retry** |
| `ERROR` | Auto mode turned itself off. The log says why, see **Errors and messages** |

The numbers under the status:

| Number | Meaning |
|---|---|
| On screen | Rows in the table right now |
| Refused | Refused orders currently on screen |
| Last batch | Size of the last batch |
| Batches | Batches submitted since auto mode was turned on |
| Submitted | Orders for which Submit was clicked, not orders confirmed as registered. Verify the result in Compass |
| Rounds | Times the extension found orders and worked through them until the table was empty or only refused orders were left |
| Elapsed | Time since auto mode was turned on, shown as `mm:ss` and as `hh:mm:ss` from the first hour on |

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

### Auto retry

Some problems fix themselves in a few seconds, so auto mode does not give up at the first one. It retries only when **nothing was submitted**:

| Problem | Why it is safe to retry |
|---|---|
| No rows are selected | Nothing was clicked on Submit |
| Submit button stays disabled | Nothing was clicked on Submit |

How it works:

- Each try already waits up to 30 seconds for the ticks or for the button. After that the status becomes `RETRYING` and the extension waits 5, 15, and 30 seconds before the first, second, and third retry.
- After 3 retries without success, auto mode turns off with an error. The worst case is about 3 minutes from the first failure.
- The counter starts again at 0 after every batch that went through, so only a streak of failures turns auto mode off.
- It is a continuation of the same run, not a restart. The refused list and the chosen refused option stay as they are, so refused orders are not sent again.
- The Stop button works during the wait. Auto mode then stays off.
- Errors where the result of a submit is unknown, or where the setup is wrong, are never retried. See **Errors and messages**.

### Pause

| Event | Result |
|---|---|
| Another menu is opened | `PAUSED`. Resumes by itself when you return to Trade Register |
| `Unregistered Trade Only` is turned off | `PAUSED`. Resumes after it is turned on and the table content is refreshed |
| The tab is reloaded | Auto mode is off |

The reason is shown under `PAUSED` and written to the log. See **Errors and messages** for each reason.

### Page size

The override is off by default and the field starts at 100. There is no upper limit. Above 200 the popup shows a warning, because large pages are much slower per order:

| Orders per page | Time for one batch | Source |
|---|---|---|
| 100 | 8.4 to 10.7 seconds | user log, v1.8.1 |
| 200 | 18.4 seconds | user log, v1.11 |
| 500 | 3 minutes 30 seconds for all orders | user test |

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

Tick **Websocket details** to see each request (`→`) and reply (`←`) between the page and the server. **Copy log** always includes them. They hold only field names and item counts, not values. They show how long Compass took for each step, which helps to see whether a slow batch is slow on the server or on the page.

## Safety rules

- Run it in **one tab on one PC** only. Two senders can submit the same order.
- Do not use it together with the built-in auto-send of Compass.
- Prefer **Untick (skip)** if you are not sure that an order still listed is really unregistered at the exchange. **Keep ticked** submits it again in every batch.
- Check the order status in Compass if the log says `Menu changed before it finished` or `Compass still busy after 10 min`.
- Auto retry never repeats a submit. It only tries again after an error where nothing was submitted.

## Errors and messages

Everything the extension shows in the status line and the log, grouped by what it does next.

### Pauses (nothing is wrong, resumes by itself)

| Message | Cause | What to do |
|---|---|---|
| `not on the Trade Register menu` | Another menu is open | Return to Trade Register |
| `"Unregistered Trade Only" is off` | The switch was turned off, so the table may list registered trades | Turn it on. The extension also waits until the table content has changed, to be sure the list is fresh |
| `table not refreshed yet, press Search` | The switch is on again but the table still shows the old content | Click **Search** in Compass. If the content really is the same, turn auto mode off and on again |
| `"Unregistered Trade Only" switch not found` | No switch with that label on the page, and more than one other switch (or none). If the page has exactly one switch it is used whatever its label says | Check that the label is not translated or renamed. The console command at the end of this section shows what the switch looks like |

### Retrying (nothing submitted, tries again by itself)

| Message | Cause | What happens |
|---|---|---|
| `No rows are selected after …s (N on screen, table idle or still loading)` | The ticks did not show within 30 seconds. Compass rendered a large page slowly, a click was lost while the table re-rendered, or the table was still loading | Retries after 5, 15, and 30 seconds, then turns off. Rows may stay ticked in Compass, so untick or submit them yourself before turning auto mode on again |
| `Submit button stays disabled` | The ticks were right but Compass kept Submit disabled for the whole 30 second wait, usually because it is still busy with an earlier batch | Same retry schedule. After the last try, check in Compass whether an earlier batch is still processing |

### Errors (auto mode turns off, never retried)

| Message | Cause | Why no retry | What to do |
|---|---|---|---|
| `Column "Exec ID" not found` | The column is hidden or its title is translated | It does not fix itself | Show the column and keep its name `Exec ID` |
| `Column "Exec ID" has repeated values` | Two rows have the same `Exec ID`, so orders cannot be told apart | The extension cannot tell which order is which | Check the table, then turn auto mode on again |
| `Submit button not found` | The page layout is not the Trade Register screen the extension expects | It does not fix itself | Reload the tab and check that the Trade Register menu is open |
| `A refused order got selected, nothing submitted` | A refused order stayed ticked although the chosen option says it must not be sent | A safety check failed, so the extension stops instead of guessing | Untick the refused order in Compass, then turn auto mode on again |
| `Compass still busy after 10 min` | Compass did not finish processing a submit within 10 minutes | The result of that submit is unknown, and sending again could register orders twice | Check the order status in Compass first, then turn auto mode on again |

### Warnings in the log (auto mode keeps running)

| Message | Meaning |
|---|---|
| `Only N of M rows are selected` | Some rows could not be ticked. The rest is submitted and the others are tried again in the next batch |
| `Menu changed before it finished` | You left Trade Register while a batch was processing. The result is unknown, so those orders count as refused and are not sent again. Check them in Compass |
| `Auto mode OFF. The last submitted batch may still be processing` | Stop was pressed during a submit. Check Compass before turning auto mode on again |
| `Round #N done · … · N refused, still listed` | The round ended and refused orders are still in the table. They are handled by the refused option you chose |
| `Refused option changed to …` | The option was changed. It applies from the next batch and is logged again when it takes effect |

### In the popup

| Shown | Meaning | What to do |
|---|---|---|
| `PAGE NOT REACHABLE` and `OFFLINE` | The popup cannot talk to the page. The hostname is not `localhost`, or the tab was opened before the extension was loaded | Use `localhost` and reload the tab |
| `NO ORDER TABLE` | The order table or the Submit button is not on the page | Open the Trade Register menu |
| `NO SOCKET` | The page's websocket is not available yet | Reload the tab and wait until Compass has finished loading |
| `Screen is full: more orders may be waiting` | The rows on screen reach the page size, so there may be more on the next pages | Nothing, auto mode keeps sending until nothing is left |
| Warning under the page size | The page size is above 200, so batches take much longer | Lower the number if sending is too slow |

### Load Trades

- It asks Compass for the unregistered trades of today's date, taken from the PC clock and time zone. If the PC runs on UTC, the date is still yesterday until 07:00 in Jakarta.
- `Socket not found on this page.` means the Compass websocket was not available. Reload the tab.

### Other

| Symptom | Cause |
|---|---|
| Sending slows down | Firefox throttles timers in background tabs. Keep the Compass tab visible |
| Auto mode is off after a reload | Auto mode lives in the tab and is always off after a reload |

To see what the `Unregistered Trade Only` switch looks like on the page, run this in the console and look at the label text:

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
