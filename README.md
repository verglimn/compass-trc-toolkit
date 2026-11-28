# Compass TRC Toolkit

A Firefox extension that automates order submission in the TRC Compass web application. When auto mode is on, it watches the order table, selects the orders that are ready, clicks **Submit**, and waits for Compass to finish before sending the next batch.

> **Warning:** This extension submits orders without asking for confirmation. Try it with the included simulator first, and always verify order status in Compass.

## Features

- **Auto mode:** sends new orders as they appear and works through all table pages.
- **Held orders:** orders that stay in the table after submission (for example, because the market is closed) are left unselected and retried after a set interval (5 minutes by default, `0` disables retries).
- **Unique ID column:** tracks each order by a column you choose instead of the whole row text. This is recommended if text in a row, such as its status, can change.
- **Page size override:** requests more rows per page, including when Compass refreshes the table itself.
- **Load today's unregistered:** loads unregistered orders for today, based on your computer's local date.
- **Live status:** the popup shows the current phase, counters, elapsed time, and an activity log.

## Requirements

- Firefox 78 or newer
- Access to the TRC Compass web application (not needed for the simulator)

## Installation

1. Clone or download this repository:
   ```bash
   git clone https://github.com/verglimn/compass-trc-extension.git
   ```
2. In Firefox, open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on** and select `manifest.json`.

Temporary add-ons are removed when Firefox restarts, so you will need to load it again. After installing or reloading the extension, refresh any Compass tab that is already open.

## Usage

1. Open the order table in Compass.
2. Click the extension icon and check that the popup shows **TABLE FOUND**. The **SOCKET READY** indicator is required for the load button.
3. Optional: set the retry interval, unique ID column, and page size.
4. Turn on the auto mode switch.
5. Turn it off at any time. A batch that has already been submitted may still be processing.

Auto mode runs only in the tab where you turned it on, and it is off again after a page reload.

## Safety Stops

Auto mode turns itself off if:

- the page address changes;
- the **Submit** button cannot be found, or no rows can be selected;
- the chosen ID column is missing or contains repeated values;
- the same rows keep being re-sent;
- Compass is still busy 10 minutes after a submission. In this case, check the order status in Compass before starting again.

## Testing with the Simulator

`simulator.html` is a mock order table that uses fake data and does not connect to any server. Its interface is in Indonesian.

1. Start a local web server in the project folder (this example requires Python):
   ```bash
   python -m http.server 8000
   ```
2. Open `http://localhost:8000/simulator.html` in Firefox.
3. Turn on auto mode, then click **Simulasikan sinkronisasi MT5** (simulate MT5 sync) to add orders. Click **Buka market** (open market) to let rejected orders go through on their next retry.

The **Terkirim ganda** (duplicate submissions) counter should stay at `0`.

## Project Structure

| File | Purpose |
| --- | --- |
| `manifest.json` | Extension configuration (Manifest V2) |
| `content.js` | Automation logic and table handling |
| `page-bridge.js` | Connects to the Compass socket from the page context |
| `popup.html`, `popup.js` | Popup interface |
| `simulator.html` | Local test page with fake data |
| `icons/` | Extension icons |

## Notes

- The extension relies on the current structure of Compass (Element UI tables and a Vue socket). Changes to the application may stop it from working.
- The content script is loaded on all websites (`<all_urls>`). To limit it, replace that value in `manifest.json` with the address of your Compass site.
