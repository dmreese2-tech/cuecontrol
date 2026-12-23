# CueControl

**Try it:** the live demo and the download are at https://apps.upstage.systems/cuecontrol/ . The demo runs the real CueControl in your browser with a pretend Companion, so nothing needs installing.

**Install it:** download the latest zip from that page (or `docs/downloads/` in this repo), unzip it and start it as `INSTALL.txt` says. It needs Node.js 22 or newer.

The site in `docs/` is built by `demo/` (`cd demo && npm install && npm run build`). Rebuild it after changing `src/` or `public/`, or after a version bump in `package.json`, so the demo and the download match.

Runs a theatrical show cue by cue for all departments. Optional Bitfocus Companion output.

    npm install
    npm start            # http://localhost:3000  (PORT and SHOW env vars supported)
    npm test

## Phase 1 (this build)
- Standby then GO: clicking a cue only sets standby; GO fires it. BACK and RESET included.
- Departments with per-department numbering (L1, S1, L2 ...) in run order.
- Shows are plain JSON files in `shows/`. CSV/TSV/JSON import with column mapping; CSV/JSON export.
- Companion (optional): each cue can press Companion buttons (`page.row.column[@delayMs]`).
  A Companion failure or timeout never blocks GO; it is reported in the UI.
- Inbound control for Companion buttons: GET or POST `/api/go`, `/api/back`, `/api/reset`.
- Companion 3.x uses `POST /api/location/<page>/<row>/<column>/press`; 2.x (`apiMode: "legacy"`) uses `GET /press/bank/<page>/<bank>`.

Keys on the Run view: Space = GO, Backspace = BACK, Shift+R = RESET.

## Phase 2 (this build)
- **Crew phones:** scan the QR on the Setup tab (same Wi-Fi, no app install) to open `/crew.html`. The 4-digit code changes every launch. Wrong codes lock an address out for a minute after 8 tries.
- **Roles:** new devices join as *viewer*. The booth promotes them to *caller* (GO/BACK) or *operator* (one department, sees only its own cues, gets alerts for its own cues). Only the booth computer (localhost) can edit.
- **Manual cues** (fly, deck, spot) flash a full-screen callout on that department's phones when fired.
- **Group cues:** put cues "in group" and one GO fires them all; they are skipped as run steps.
- **Auto-follow:** set Follow s on a cue and the next cue fires after that many seconds. Any BACK, RESET, standby change or manual GO cancels it.
- **Show mode:** locks all editing; running is unaffected.
- **GO log:** every GO/BACK/RESET/standby with who did it, in `shows/logs/<show>.jsonl`, exportable as CSV from the LOG tab.
- **Companion:** `/api/variables` plus optional push of current/standby into Companion custom variables (`cc_current_label`, `cc_standby_label`, ...). Inbound GO from another machine needs the key shown on startup and in Setup: `/api/go?key=<key>`. (Phase 1 allowed inbound GO from anywhere; it is now booth, caller devices or the key only.)
- **Offline:** no external URLs, no license, no accounts; a test enforces it.

## Phase 3 (this build): failover, report, dry-run, crew messages

Run two nodes (booth A and booth B) on the same LAN. Each shows a banner:
`▲ PRIMARY · IN CONTROL` or `▽ STANDBY · NOT CALLING` (GO and edit controls are disabled on the standby).

```
# Booth A
NODE_NAME="Booth A" ROLE=primary SELF_URL=http://192.168.1.10:3000 PEER=http://192.168.1.11:3000 PEER_SECRET=changeme node src/server.js
# Booth B
NODE_NAME="Booth B" ROLE=standby SELF_URL=http://192.168.1.11:3000 PEER=http://192.168.1.10:3000 PEER_SECRET=changeme node src/server.js
```

Env vars: `NODE_NAME`, `ROLE` (primary|standby), `PEER`, `PEER_SECRET`, `SELF_URL`, `FAILOVER_TIMEOUT_MS` (3000), `HEARTBEAT_MS` (500), `AUTO_FAILOVER` (on), `SHOWS_DIR`, `SHOW`, `PORT`.

- **Use LAN addresses for PEER/SELF_URL, never localhost**: phones learn both nodes from them and switch automatically on failover.
- Primary pushes the whole show, devices and log to the standby on every change. The standby auto-promotes after the primary is silent for the timeout (only once it has synced at least once).
- **Forced failover** (if auto fails): Shift+F or the button on the standby, confirm with Enter. **Planned handoff** from the primary uses the same dialog.
- A restarted old primary comes back as standby (epoch check prevents two primaries).
- Peer link is plain HTTP on the LAN with a shared secret and replicates device tokens. Keep it on a trusted network.
- Limits: a pending auto-follow timer is lost on failover; a GO fired in the instant the primary dies may not have replicated.
- Also new: performance report (`/api/report`, `.csv`, from act start/end markers), Companion dry-run (nothing sent, calls listed), crew messages to phones.
- Not built: per-device permission for Companion-driven cues (K10). Companion variable URL is from memory and untested against a real Companion.

## Scenes from the tech desk

Scene data (act, scene number, title, notes or cast) can be uploaded with the cue information:

- **Scenes file** (CSV, TSV or JSON): columns `Act`, `Scene`, `Title`, `Notes` (or `Cast`), and optionally `Start Cue` (a cue label such as `L12`). Each scene gets an id from its act and number (`1-2`).
- **Linking cues to scenes:** either a `Start Cue` per scene (the scene runs from that cue until the next scene's start), or a `Scene` column in the cue file (matches an id, `act-scene`, scene number or title). Cues with no scene carry the previous one forward.
- **Upload:** Setup tab, "Scenes from the tech desk", or `POST /api/import/scenes {text}`; `POST /api/import` also takes `scenesText`, or JSON `{ "scenes": [...], "cues": [...] }`, so both load in one step. `GET /api/scenes.csv` exports; cue CSV export now has a `Scene` column.
- **Live data:** `/api/state` includes `scene: { current, next, cuesToNext }` for every device, which a backstage display can show ("Scene 3: The Storm in 3 cues"). Companion variables `cc_scene` and `cc_next_scene` carry the same.
- Not built yet: the backstage display page itself (design is on the canvas) and manual-cue "Done" taps.

## Backstage display

`/backstage.html` is a read-only wall screen for crew and actors (1920x1080 layout that scales to any display, night theme by default; add `?theme=dark` or `?theme=light` to change). Open it once with `?code=<join code>` on the display's browser; it joins as a viewer, remembers its token, and follows the primary on failover. It shows the current scene and the next scene with cues to go, the running and standby cues, a "Stage crew: do now" card for manual cues, booth messages, and each department's next cue and distance. It never sends commands. The scene list comes from the scene upload (see Scenes from the tech desk); without scenes it falls back to showing the last cue.

## Companion buttons per cue

Every cue can press one or more Companion buttons when it is called. In the Cue List tab, click a cue's **Companion** button to open its editor:

- One row per button: optional label, page, row, column (rows and columns count from 0), and a delay in milliseconds after GO. A cue can press any number of buttons, each with its own delay.
- **Test** presses that button now without saving (it honours dry run). Companion must be switched on in Setup; with it off, cues run normally and nothing is sent.
- Values are validated (page 1+, whole numbers, delay 0 to 600000 ms); a bad entry is refused with a message and nothing changes.
- CSV import and export carry a `Companion` column using `page.row.column[@delayMs]`, comma separated, e.g. `1.0.2, 1.0.3@500`.
- Phones and other crew devices never see or send Companion buttons; only the booth can edit or test them.
- A Companion failure never blocks GO. Press URLs are written from the Companion docs and have not been tried against a real Companion.

## Cue numbers on Companion buttons, and who may call them

**Cue map (K7).** Setup, Companion card: *Check button names* lists every Companion button press that is not named with the cue number it fires (a button labelled "Sunrise look" on cue L1 is flagged; "L1 Sunrise look" is not) and any button shared by several cues. *Add cue numbers to button names* writes the number into those labels ("L1 Sunrise"); buttons shared by several cues are left alone. *Download cue map* gives a CSV of cue, department, scene, page/row/column, delay and label to keep with the Companion config. CueControl cannot rename the buttons inside Companion itself; use the map to name them there so the same number appears on the Stream Deck, the lights, the video and the cue list. Routes: `GET /api/companion/map`, `GET /api/companion/map.csv`, `POST /api/companion/label-buttons`.

**Who may call Companion cues (K10).** In Setup, Crew devices, each caller has a *Companion cues* checkbox. Unchecked ("Booth only"), that caller's GO is refused when the next cue fires Companion buttons (HTTP 403, `COMPANION_DENIED`); their phone shows "Booth calls this cue" with GO disabled and works normally on every other cue. The booth, and Companion's own inbound key, are never blocked. New devices are allowed by default.

## Manual cues: Done tap
A manual cue has no device. When it is called, the crew phone for that department and the backstage display show a DO NOW card with a DONE button. Anyone joined can tap it; the log records who. The card clears on the next GO, BACK or RESET.

## Picking Companion buttons
Setup, Companion, Button list: paste or load your button list (CSV or TSV with Page, Row, Column, Name, or JSON), or use "learn" to collect buttons you have already typed into cues. In a cue's Companion panel, the Pick menu then fills label, page, row and column for you.

## Script prompt book
- **Import:** Setup, Script. Paste text or choose a .txt or .pdf file. A scanned PDF has no text and needs OCR first. Importing again keeps each cue's anchor when its line is still there, moves it if the line has moved, and clears it otherwise; the result says how many.
- **Anchor:** Run view, "Show script beside cues". Choose a cue, click a line number to anchor to the line, or click a word to anchor to that word. The picker moves to the next cue so you can go down the script in one pass.
- **Calling:** the script scrolls to the standby cue's line. Standby is amber, the current cue is blue. Clicking a cue marker sets standby.
- **Show mode:** anchoring and importing are locked, reading is not.

## PDF export
- Run view, "Calling script PDF": the script with each cue in a left column (or inline before its word), and any unanchored cues listed at the end. With no script it prints a plain cue sheet.
- Log, "Report PDF": acts, breaks, GO counts by caller and failovers for the latest run.

Both are booth-only.

## Installable package
`npm run package` builds `dist/cuecontrol-<version>.zip` and `.tar.gz` with the parts included, so it runs offline. Unzip anywhere, then double-click `Start-CueControl.bat` (Windows) or `Start-CueControl.command` (Mac), or run `./start.sh`. Node 22 or newer must be installed; the launchers say so if it is not. See `INSTALL.txt` in the package. To upgrade, copy your old `shows` folder into the new one.

## Update check (optional)
Off by default. Setup, Software updates: give the address of a small JSON file (`{"version":"1.2.0","notes":"...","url":"https://..."}`), then switch it on to check once a few seconds after start, or press Check now. It only reports; it never downloads or installs, and any failure is ignored. The setting is kept per machine in `shows/app-settings.json`, not in the show.

## Companion calls CueControl (GO, BACK, RESET)
Setup, Companion shows three ready-to-copy addresses, one each for GO, BACK and RESET, with the show's key in them. In Companion, make a button whose action is an HTTP request (the Generic HTTP module, GET or POST) to that address. The key can do those three things and nothing else, so it is safe to leave in a button. Calls are logged as "companion". A standby node refuses them, so a button pointed at the wrong node cannot call the show. The key is per show; it does not change between launches.

## Status from Companion (Lighting, Sound, Video)
CueControl reads Companion variables and shows them in boxes on the booth Run view and on crew phones. The primary node reads about once a second (Setup lets you choose 250 ms to 10 s); the standby reads nothing until it takes over.

Setup, "Status from Companion (read back)". Write each variable the way Companion writes it, `$(connection:variable)`. For a custom variable the connection is `custom`, for example `$(custom:lx_cue)`. Find connection labels and variable names on the connection's Variables page in Companion.
- **Lighting:** the active cue number and cue name.
- **Sound:** a list of channels, each with a label, a name (a variable or plain text), a fader level and a mute variable, plus the sound effect currently playing. Mute reads on, true, 1 or muted as muted, and off, false, 0 or unmuted as live. If your module says ON for a live channel, tick "reverse it". Other wording is shown as text, never guessed.
- **Video:** the active (program) and preview inputs from vMix.

"Read now" saves and then reads every variable once and shows exactly what Companion answered, so you can see a wrong name or a wrong connection label straight away. If Companion cannot be reached the boxes dim, show dashes and say so rather than keep showing old values. A GO never waits on this. It is off by default, needs Companion switched on, and does not run in dry-run mode.

Reads use `GET /api/custom-variable/<name>/value` and `GET /api/variable/<connection>/<name>/value`, which are in Companion's HTTP remote control documentation. Companion's reply format is not documented, so CueControl accepts plain text or a JSON `value`. Check it against your Companion with "Read now".

## Crew department
Each crew device can be given a department in Setup, whatever its role. Operators must have one and only see that department's cues. For other roles it is kept for reference.

## Upstage Systems branding

The booth screen and crew phone pages use the Upstage Systems design system:

- **Logo:** lockup in the booth header, the mark on the phone page, as the supplied SVGs (never redrawn). The file switches with the theme: `on-dark` on dark, `color` on light, `mono-white` on night. All logo variants, app icons and the favicon are in `public/brand/`.
- **Themes:** dark (default), light, and night (red on black, for backstage and booth screens, larger type and targets). The THEME button cycles them; `?theme=night` in the address sets one and remembers it on that device, which is how a backstage display should be opened.
- **Type and colour:** Oswald uppercase for headings, buttons and labels; Inter for body; IBM Plex Mono for cue numbers. Amber is the one primary action (GO), signal blue marks what is live (current cue, the node in control), amber tint is standby, red is a fault. Every state also carries a word.
- **Offline:** fonts and logos are served from `public/brand/`, so branding needs no internet.
- Token values live in `public/brand/theme.css`, copied from the design system's `tokens.json`; change them there if the design system changes.


## Companion status and custom variables (1.2.1)

- **"Companion error" after Save** was CueControl pushing `cc_*` values to custom variables that did not exist in Companion. Companion's HTTP API answers 404 for those and cannot create them. That now counts as "Companion reachable": the pill shows `Companion ok · N variables to create`, and only a real outage (refused, timeout, other HTTP error) shows error.
- **Test** now reports Companion's connections (label, enabled, health, from `GET /api/connections`) and lists any custom variables you still need to create, with exact names. Create them under Variables > Custom variables, then press Test again.
- **Status from Companion > Read now** uses the same connection list to say whether a wrong label ("no connection labelled ...") or a wrong variable name is the problem.
- **Companion 5.1.x**: CueControl uses Companion's HTTP remote control (`/api/location/.../press`, `/api/custom-variable/...`, `/api/variable/...`, `/api/connections`). These are unchanged in 5.1.3. The separate REST API v2 (`/api/v2`, off by default) is not used. Pick "Companion 3.2 or newer" for 3.x, 4.x and 5.x; the 2.x bank mode is deprecated.

## Lighting from a Neo console (1.3.0)

CueControl can read the live cue straight from a Vari-Lite Neo over OSC. No Companion is needed, and it follows cues fired from the desk, Companion, MSC or a wing.

1. In Neo: System Properties, OSC. Tick **Enable Open Sound Control (OSC) Interface** and **Send Cue List Events**.
2. Set Neo's **Send IP address** to the CueControl computer (127.0.0.1 if both run on the same PC; the default 255.255.255.255 broadcast also works on the same network) and the send port to match CueControl (default 8002).
3. In CueControl: Setup, **Lighting from the Neo console (OSC)**, tick it, set the port, Save. Optionally name a cue list so cues from other lists are ignored.
4. Fire a cue on Neo. The Setup card shows the last message, and the Lighting box on the Run view and on crew phones shows the cue number and name.

What Neo sends (captured from a real console): address `/NEO/CUE` with three arguments: cue list name, cue number (a 32-bit float, so 9.9 arrives as 9.8999996 and is rounded back), and the cue label. Windows may ask to allow Node through the firewall the first time (private networks). When Neo is on, it replaces the Lighting variables in "Status from Companion"; Sound and Video still come from Companion. `tools/osc-sniff.js` prints raw OSC packets, for troubleshooting.

## Back and Reset press Companion buttons (1.3.1)

Setup, Companion card, **Buttons pressed by Back and Reset**: pick the Companion buttons (page, row, column, optional delay, or choose from your known buttons) to press whenever Back or Reset is used in CueControl, from the booth, a crew phone or an inbound Companion call. Back only fires when it really steps back (not at the start of the show). The primary node does the pressing, and it never delays the Back or Reset itself. Companion must be switched on; dry run records the presses instead of sending them.

## Troubleshooting Companion calling CueControl (1.3.2)

Setup, Companion card, **Recent calls from Companion** lists every GO, BACK or RESET that reached CueControl from outside the booth and phones, with the address it came from and why it was refused: no key, wrong key, standby node, or not allowed. Nothing listed after pressing the button means the call never arrived (wrong address or port, or the Windows firewall). URLs are now shown for every network address on the PC, so pick the one on the same network as Companion, or the localhost one when Companion runs on the same PC. In Companion use a Generic HTTP connection with a GET or POST to that URL and leave the body empty.

## Windows: tray app, desktop icon and firewall (1.4.0)

Double-click `CueControl.vbs` in the unzipped folder. There is no command window: CueControl runs in the background and shows a CueControl icon in the system tray. Right-click it for Open CueControl, View log, Restart, Allow through Windows Firewall, Create desktop icon and Quit CueControl (it saves the show before it stops). On first start it asks once to add Windows Firewall rules (TCP 3000 for the booth, Companion and crew phones, UDP 8002 for the Neo console; Windows asks for administrator approval) and creates a desktop icon whose target is the folder the zip was extracted to. Moving the folder: run `CueControl.vbs` from the new place and the desktop icon is updated. Logs are in the `logs` folder. This is a background app, not a Windows service, so it starts when you start it (not at boot). `Start-CueControl.bat` is still there and shows a window with the messages.

If you use a different port (the PORT setting) or a different Neo OSC port, edit `$Port` / `$OscPort` at the top of `CueControl-Tray.ps1` so the firewall rules match.

## Messages from Companion buttons (1.4.1)

Setup, **Messages from Companion (presets)**: save the crew messages you send often. Each preset gets a numbered address, for example `http://<this-pc>:3000/api/message/preset/1?key=<key>` (Copy address builds it). Point a Companion Generic HTTP button at it and one press sends the message to the crew phones, with no typing. The presets also appear as buttons under the message box on the Run view. To send any text from Companion instead, call `/api/message?key=<key>&text=Standby%20for%20Act%202&dept=lx` (leave out `dept` for everyone). GET and POST both work. The booth log shows who sent it ("companion"). Also fixed: importing a small PDF script could fail with "could not be read".

## 1.4.2

Fixed: the up and down arrows in the Cues tab saved the new order but the list did not redraw until you reloaded. A clicked button now never freezes the editor (only typing in a box or dropdown does), and the arrows ignore the first and last cue.


## 1.5.0 Neo listens from launch, new layout

- The Neo OSC listener now starts with CueControl, on UDP port 8002 (Setup, Lighting from the Neo console, to change or turn off). Shows saved earlier are switched to this once. In Neo, set the OSC send port to 8002 and the send IP to this PC. The Windows firewall rule is now UDP 8002; the tray launcher asks to update it the first time.
- Cues tab: cue options on the left (always visible), the cue list in its own scrolling frame on the right. Click a cue to edit it on the left. Reorder by dragging a cue by its handle (or the up and down arrows); the moved cue is highlighted.
- Run tab: controls (GO, BACK, RESET, messages, status) on the left and always visible; the cue list scrolls on the right and follows standby.

## 1.6.0 Desktop window or web interface

- Windows: CueControl.vbs and the two desktop icons (CueControl Desktop, CueControl Web) choose how the booth computer looks at it. Desktop opens CueControl in its own window (Edge or Chrome app mode, own profile in the `window-profile` folder, no tabs or address bar). Web opens your normal browser. The tray menu has both, double-clicking the tray icon uses the mode you started with, and `wscript CueControl.vbs web` picks Web from the command line.
- Closing the desktop window leaves CueControl running; Quit from the tray menu stops it. Phones, Companion and other computers are unchanged and still use the web interface.
- Mac and Linux still open the browser.

## 1.6.1 Next (selected) cue in the Sound box

- Setup, Status from Companion, Sound now has two optional fields: Next cue number and Next cue name. Point them at the playhead variables of your QLab module (for the QLab modules that offer them, `n_num` and `n_name`; choose them from Companion's variable list). The Sound box then shows Playing and, in amber, Next, so the crew can see what is selected before it fires and fix it in time.
- The Neo box still shows the last cue fired: Neo's OSC output does not report its pending cue.

## 1.7.0 Drive the Upstage Prompter and Cue Flash

CueControl can now run the other Upstage screens from the same GO: the Upstage Prompter (iPad teleprompter) and Cue Flash (the performer message display). Both are optional and off by default. Like Companion, they never hold up a GO: every call is sent in the background with a short timeout, and a screen that is off or unreachable only turns its status light red.

Setup, Prompter and Cue Flash:

- **Prompter:** run the Prompter server on the booth network (Start Prompter Server), open the prompter on the iPad from that server, and type the 8 letter room code the iPad shows. Default port 8420. Choose what every GO, Back and Reset sends (for example Next section on GO, Previous section on Back, Back to the top on Reset). The online Prompter on apps.upstage.systems only obeys its own phone remote, so show control goes through the server.
- **Send the show script to the Prompter:** sends the prompt book (Run show, Show script beside cues) as the Prompter's script. Act and scene lines become Prompter sections, so `next`, `prev` and `section 3` step through scenes. Tick Show cue numbers to put `[L4 Sunrise]` markers in it.
- **Cue Flash:** the Cue Flash address (port 3000 unless changed) and its token if it was started with `CUEFLASH_TOKEN`. Tick Show every cue on GO to send a message from a template (`{label} {name}`, also `{notes}`, `{dept}`, `{scene}`), for all departments or one. Look (dark, light, urgent), flash, clear after seconds, and Clear the display on Reset.
- **Test** checks that each screen answers (and for the Prompter, that an iPad is showing that room). **Send now** tries a command or message straight away. **Dry run** logs the calls without sending them.

Per cue (Cue list, selected cue; the fields appear once a screen is switched on):

- **Prompter command on GO:** `play`, `pause`, `toggle`, `stop`, `top`, `end`, `next`, `prev`, `section 3`, `forward 3`, `back 3`, `jump 50` (percent), `speed 4`, `faster`, `slower`, `font 60`, `bigger`, `smaller`, `mirror on`, `flip off`, `band on`, `countdown 3`. A cue's own command replaces the every-GO command. Cues inside a group send only their own commands.
- **Cue Flash on GO:** show a message (up to 80 characters), start a countdown (seconds and a label), clear the display, or, when every-GO messages are on, skip this cue.

What is sent: Prompter `GET http://<server>:8420/api/<ROOM>/<command>[/<value>]` and `POST /api/<ROOM>/script`; Cue Flash `POST /api/flash`, `/api/timer` and `/api/clear` with the `x-cueflash-token` header when a token is set. Only the primary node sends. Settings are saved in the show file.
