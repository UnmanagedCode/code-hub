# Features (user-facing)

code-hub is a phone-first UI for opening the apps of your projects. It has a **list** of every servable app, with one button per app that starts and then opens it (on a device that can't reach the app, [through a share](#from-another-device)), and a **page per app** with everything else: links, sharing, versions, Stop, Restart, the log and settings.

Embedded in code-conductor it uses code-conductor's palette and fonts and follows its light/dark theme live (the sidebar toggle, or the OS while code-conductor's theme is "system"); standalone it follows the OS light/dark setting, live. It has no theme toggle of its own. Embedded, the page width follows code-conductor's session-column width up to 45rem; standalone it is a 42rem column. On a [wide screen](#wide-screens) the list and an app's page stand side by side, over the width they need.

## App list

Top to bottom: the search with **Refresh** beside it, the sections, and one quiet line.

### Rows

A row shows a dot, the app's **name** and one **status line**, each cut with "…" where it doesn't fit; the app's page shows them whole. Where a running app is outdated or needs a link, the line starts with the word that matters, and a worktree's project comes after it, so it can be read on a narrow screen. Tapping the row opens the app's page. The **main button** at its right starts or opens the app (see [Main button](#main-button)).

| State | Status line | Button |
|---|---|---|
| Stopped | `Edited 9h ago` (`Not running` without a commit date), with ` · 3 links` when there are several | Start |
| Stopped, its share kept | `Not running, shared` | Start |
| Starting or restarting | `Starting, 4 s`, counting | spinner |
| Up | `Running`; shared: `Shared, running` | Open |
| Up, git HEAD moved since the start | `Older commit, running`, whatever its share or link is: the app's page tells that | as in the other rows |
| Up, auto-share on its way / failed | `Making link` / `No link` | Open |
| Up, and this device [can't reach it](#from-another-device) | `Making link` / `No link` / `Not shared, running` / `Network only, running` | spinner / Share / Share / Share |
| The same, with a link that opens here | `Shared, running`; for a cloudflared link that code-hub didn't see answer, `Link not confirmed` | Open |
| Up, not confirmed ready | `Slow: <reason>` | Open |
| Crashed, start refused, or boot auto-start failed | `Failed: <reason>` | Start |
| Broken manifest, down | `Failed: <what is wrong with it>` | none |
| Source directory gone, still running | `Running, source removed` | Open |
| Source directory gone, down | `Failed: its source was removed` | none |

- **Dot:** a hollow grey ring for stopped, green for running, amber for starting or slow, a red square for failed. The words say the same.
- **No link:** the app's page says why.
- **Worktrees** go by their branch, without code-conductor's fixed `code-conductor/` prefix (by their key when detached), with the project's name before the status, or after it where that is about a failure, a link or an older commit.
- **Several links:** a stopped app is one row. Once it can be opened it unfolds into a tinted group with a row and an **Open** per link. When there are many, the first few show, with **Show N more links** / **Show fewer** (`linksShown`, `frontend/src/lib/appList.ts`).
- A start, its outcome (running, slow or crashed, with the reason), how the link this device needs goes, that it runs an older commit, a refused start and a later crash are announced to screen readers, without the seconds.

### Sections

**This session's worktree** is a tinted box over the sections, inside code-conductor only: one row, the app of the worktree that the open session works in, with the status and button it has anywhere. It is there whatever the app's state, in every layout of code-conductor, and nowhere else in the list. A Start or Stop leaves it on top. It doesn't fold.

- There is none when the session works in a project's main checkout, when no session is open, or when code-hub doesn't know an app for the worktree (its project has no `.hub.json` or registration, or is on a remote system).
- With code-conductor open on several devices, each shows its own open session.

| Section | Holds | Order |
|---|---|---|
| **Pinned** | the pinned apps, running or not | the one you choose (see [Reorder](#reorder)) |
| **Also running** (**Running now** with neither pins nor a session's worktree above it; `… or failed` when one is) | every other app or worktree that is up, starting or crashed, whose start was refused, or whose boot auto-start failed | failed, slow, starting, running, then the always-on code-conductor; within each the last edited first |
| **Other apps** | the other main checkouts, and worktrees whose project isn't listed | last edited first; without a commit date last |

- A stopped worktree of a listed project isn't in the list, unless it is the open session's: the search finds it, and its project's page lists it under **Versions**.
- Tapping a heading folds its section. It says how many apps are in it and how many of them are running, shared and failed, open or folded. A folded section unfolds, and stays unfolded, when an app started here moves into it. It stays folded when the app was started from the results of a search: once that is cleared, the heading counts the app. A Stop unfolds nothing. Which sections are folded is remembered in this browser (`localStorage`, key `code-hub:closedSections`). If the browser refuses storage, or the stored value is damaged, a console warning is logged and the list works with what it has.
- An empty section doesn't show.

### Search

**Find an app** looks in app names, branches and link names, in folded sections and among stopped worktrees too, ignoring case. The results are one section, **Found**. A matching link's name shows on the app's row; in a group too long to show whole only the matching ones show. The open session's worktree comes first when it matches, without its box. Clearing the search brings the sections back as they were.

### What moves, and when

- **Rows keep their places** when apps change elsewhere (a crash, another device, MCP), also on a tab return: only their text and buttons change. The order is worked out anew on a page load, on a **Refresh** that brings a listing, when the search changes, and when you pin, unpin or reorder. An app that newly belongs in a section joins at its end.
- **An app started here moves at once**, at the tap, to the end of Also running (or Running now), and stays there, running, slow or failed, until the order is next worked out anew. No other row changes its section or order. If code-hub answers the start with the [question how to share it](#from-another-device), nothing was started and the row goes back until you choose.
- **An app stopped here** goes to its place by last edit in Other apps, once the listing after the Stop is in; a stopped worktree of a listed project leaves the list.
- **When another session is opened in code-conductor**, its worktree goes to the top. The one that was there goes to the end of Also running if it is up or failed, to its place in Other apps if its project isn't listed, else out of the list. No other row changes its section or order, folded sections stay folded (but for an app that is being started here), an open page stays open, and the results of a search stay as they are. The change waits while a finger or a mouse button is down. The row under the pointer isn't held in place then: the search and Refresh stay where they are, or once scrolled away the first row on screen. The keyboard focus isn't taken from code-conductor.
- **Started or stopped here, a pinned app stays in Pinned**, and the results of a search keep their order until the search changes.
- **The row in use stays where it is on screen** when something above it grows or shrinks: the one just tapped, under the pointer or with the focus. A tap in the question how to share an app counts for that app's row, not for what lies behind the question. A swipe that scrolled leaves none in use. The row of an app you start is in use too, so it stays under the finger while it moves to its section. Where the page can't scroll far enough for that, because few apps are running, the page shows from its top and the row stands higher up, on screen. On an app's page it is the section in use that stays: when what you tapped is replaced, as by **Stop sharing**, the section shows from its heading. In the list, with none in use, the search and Refresh stay where they are while any part of them shows; once they are scrolled away, the first row or heading on screen does.
- **A tap on a control that has only just arrived in its spot does nothing** for a moment (`HOLD_MS`, `frontend/src/lib/hold.ts`), so a double tap never presses what the first tap brought up. The same goes for the whole page behind a dialog that has just closed; a keyboard counts at once.
- A listing that arrives while a finger or a mouse button is down shows once it is lifted.

### Refreshing

- There is **no periodic refresh** of the list; only the open [host relay setup](#host-relay-setup) asks code-hub repeatedly, about the relay. The list reloads on first load, after every action (Start, Stop, Restart, sharing, Stop sharing, Save, a Settings save, a pin, unpin or move), on **Refresh**, whose icon spins meanwhile, and when you **return to the tab** (the page becoming visible again).
- When a session is opened whose worktree isn't in the listing, as one just made, the list reloads once. So does an app's page opened for an app that isn't in it.
- Closing the [host relay setup](#host-relay-setup) reloads the list once, if the relay connected or dropped while it was open.
- While an app is `starting`, or an auto-share is in flight, or a link this device needs is being made or checked, the page waits for code-hub to say that it is over (`GET /api/apps/:id/settled`) and then reloads. A start ends when the app is ready, slow or failed; its auto-share doesn't hold it up. If the wait fails, the page tries again at growing intervals until the app has settled.
- Anything else that changes behind the page — an app crashing later, a cloudflared or funnel dying, a new commit, project or worktree, a start made from another tab or by MCP — shows on the next Refresh or tab return.

### List states

- **Loading:** placeholder rows. If the first load fails, the reason with **Retry**.
- **Nothing servable:** "No apps found. Add a .hub.json to a sibling project." **Nothing found:** "No app has that in its name, branch or links."
- **A later refresh fails:** the list stays, with an amber "Not updated since HH:MM" notice and **Retry**, until a refresh succeeds. It sticks to the foot of the screen, on an app's page and in Reorder too, so it shows at any scroll position. A control focused by keyboard is scrolled clear of it. Notices there show one at a time: a refused move first, and the stale one after its **Dismiss**. Beside a page on a wide screen it shows in the list alone. The room of a one-line notice is always kept under a page's content, so nothing moves when one comes or goes. When a notice that has the keyboard focus goes, the focus stays at the foot, on nothing that Enter would press.

### The line under the list

- **Hub settings** opens a dialog with one checkbox, **Bridge-address fallback** (on by default; see [Links](#links)). **Save** sends only a change (`PUT /api/hub-settings`) and applies it to every app at once, a refusal shows inside the dialog, which stays open, and **Cancel** discards the draft. It is enabled once the first listing is in. In a container or WSL 2 the dialog also has **Set up the host relay** (see [Host relay setup](#host-relay-setup)), which opens over it and leaves its draft as it was.
- `cloudflared ✓` / `no cloudflared` and `tailscale ✓ <used>/<total>` / `no tailscale` say which share backends there are. The tailscale count is of **Funnel ports** in use (a share still coming up counts); hovering it lists each port and the app holding it (`:443 — web`, `:8443 — free`, …), and tapping it (or Enter on it) opens the same list in a popover.
- `updated HH:MM:SS` is the time of the last successful refresh.

## Which apps are listed

- **Running embedded in code-conductor, the list isn't limited to the projects root.** code-hub asks the conductor where each project's tree is, so a project whose checkout lives outside `~/cc-projects/` — or inside a hidden directory such as `.plugins/` — is listed like any other, at its real path. It still needs a `.hub.json` or a machine-local registration to appear; a directory of the projects root with the same name always wins.
- **Worktrees** (`<projects root>/.worktrees/<project>/<key>`) are apps of their own, each with its own status, share and controls, so a worktree can be launched and served on its own. A worktree's id is `<project>:<key>`.
- **A worktree whose main checkout isn't servable is still listed**, under **Other apps** while it is stopped. Embedded in code-conductor that happens only when the conductor can't be reached, doesn't know the project, names a tree that is no longer there, that tree has no `.hub.json` and no registration, or the projects root holds a directory of the same name that is itself unservable: a same-named root directory always wins, and isn't listed without a manifest.
- **Always on** — when code-hub runs embedded inside code-conductor as a plugin, the main `code-conductor` checkout (never its worktrees) reads "always on" on its page. It can be opened, shared and pinned (see [Pins](#pins)) and has Settings, but no Start, Stop, Restart or log: the host conductor is already running and code-hub doesn't own its lifecycle. Its Settings can tick auto-share, which shares it when code-hub boots (see [Settings](#settings) → Auto-share). Standalone (no conductor), this never appears: `code-conductor` behaves like any other app.

## Main button

The one button of an app in the list, and of each link on its page. An app that is down and can't be started (source removed, broken manifest) has none, in either place. It follows the app's state in one place, at one size: **Start** (stopped, crashed), a **spinner** with nothing to press (starting, a Start or Restart just asked for, a link this device needs on its way, or the page still finding out whether it reaches the app), **Open** (running, or slow), **Share** (running, and this device has no way to open it yet). It never offers an Open that isn't known to work on this device. It is a dimmed **Open** when the app is up with no address to open.

- Starting an app never opens it: Open appears when the app can be opened, and one more tap opens it.
- A tap counts only once the button has shown the same action for a moment (`HOLD_MS`, `frontend/src/lib/hold.ts`), so a double tap on Start never opens the app. A held Enter counts once.
- The keyboard focus stays on the button through all its states. When an app unfolds into its links, it goes to the first link's Open.
- **Start** launches the app. An app with a fixed port (its Settings port, else the `port` in its `.hub.json`/registration) always comes up on that port, so its URL stays bookmarkable across restarts; if that port is busy the Start is **refused with an error** rather than quietly moving to a free one. (Worktrees always get a free port, so a worktree and its main checkout can run at the same time.)
- **Open** opens the link's primary address in a new tab: on the computer itself the first, elsewhere the one with the page's own host name (see [Links](#links)). On a device that can't reach the app it opens the share's link for that route, already signed in.
- **Share** makes a link that opens on this device (see [From another device](#from-another-device)).

### From another device

A phone that opened code-hub through a public address, or a computer that isn't the one code-hub runs on, often can't open an app's own address. code-hub tells by the address the page was opened at:

| Page opened at | Opens an app |
|---|---|
| `localhost` | directly. In a container or WSL 2 without the host relay where apps are offered at the bridge address (`docs/host-relay.md`), the page first tries whether it reaches that; a spinner shows for up to `LIMIT_MS` (`frontend/src/lib/bridgeCheck.ts`). When it doesn't, or code-hub can't offer the check, and in a container that has only bridge addresses and doesn't offer apps there: through a share |
| one of the machine's own IPv4 addresses | directly when the app listens there too, else through a share |
| any other address, a machine name included | through a share |

The always-on code-conductor opens directly everywhere.

The first **Start** or **Share** on such a device asks **"This device can't reach <app> directly"**. A tap on a way acts at once: code-hub starts the app when it is down, makes the link, and the button becomes Open. It is one request, so the page can be closed right after.

| Way | Line under it | Link |
|---|---|---|
| **Tailscale** | Anyone with the link, same address each time | The project keeps its Funnel port while that is free, else takes a free one |
| **Cloudflare** | Anyone with the link, new address each time | cloudflared |
| **Lan** | Devices on this network | a LAN share; the browser warns about its certificate the first time. Only on a page opened at an address such a share has |

- A way that can't work now is off and says why.
- **The project remembers the choice**, for all its worktrees and every device, and doesn't ask again. **Start without sharing** (an app that is down) is not remembered. **Cancel** changes nothing.
- It asks again, with the reason first, when the remembered way can't work or when the app already has a link that is of no use on this device. It names that link: choosing ends it. **A choice ends only the link that the question named:** when another tab or device has shared the app meanwhile, code-hub asks again and names the new link. A listing that arrives while the question is open updates it. After any change in it, nothing in it takes a tap for a moment (`CHANGED_HOLD_MS`, `frontend/src/lib/hold.ts`), and a new warning brings it back to its top, so that the warning can be read from its start. A remembered way never ends a link by itself, and code-hub never switches to another way by itself.
- A choice made while the app is being started or its link made for someone else isn't used or remembered: the question returns and says so. A choice whose start is refused (a busy port, a broken manifest) isn't remembered either.
- Only a tap on a device that needs it uses the choice. A start on the computer itself, by MCP or at boot shares nothing because of it. An auto-share that gives this device a link is used as it is.
- At one of the machine's own addresses only a running app can tell whether it is reachable, so a first Start there is a plain one; Open or Share follows. With a remembered way the app is shared only if it turns out unreachable.
- **A new cloudflared address** takes a while to answer. Until it does, or `LIMIT_MS` (`src/linkCheck.js`) has passed, the button is a spinner; then it is **Open** either way. When code-hub didn't see the address answer, the row says `Link not confirmed`, and the app's page and the [direct link](#direct-links) page say "code-hub couldn't confirm that this link works. If it doesn't open, try again in a minute." The note stays until the share ends, also when the link works by then: code-hub doesn't check again.
- A link whose `cloudflared` or funnel process has died is gone at the next listing, and the button makes a new one.
- A double tap neither chooses a way nor closes the question.

**Limits:** a port forwarded by SSH looks like `localhost`, a firewall may block one port, and another process may hold the app's port on the machine's address. In these cases Open can lead nowhere.

## The app's page

`?app=<app id>`, so it can be bookmarked and reloaded. It takes the list's place, or shows beside the list on a [wide screen](#wide-screens); embedded in code-conductor the same, by the width of code-hub's frame.

- **Going back:** **Back to list** stays at the top of the screen; Escape does the same, except in a dialog or a field. Standalone, so does the browser's Back. The list returns as it was: search, folded sections, opened groups, scroll position, and the focus on the row that led away. On a [wide screen](#wide-screens) the same ways close the page beside the list.
- **Pin** / **Unpin**, at the top right, for a project's main checkout, the always-on one included (see [Pins](#pins)); a worktree has none.
- **Title:** the app's name and its status. Under it a worktree's full **branch**, the app id (when it differs from the name), short commit sha, **edited X ago** (hover for the absolute time), **source removed** (still running but its directory is gone: it can still be stopped) and **always on**.
- **Notices:**
  - An app that is down with its source directory gone says "Its source was removed.", followed by why it ended when it crashed.
  - A crashed app (the start command never spawned, or exited, before or after the app was ready) shows why, and its log, opened at the end, with **Copy log**. It is plain text.
  - An app that is alive but not confirmed ready (the readiness limit passed, or the check failed) shows "Slow: <reason>. It is running and may still work.", with every control of a running app. Past the limit code-hub keeps checking; once the check passes the app reads Running on the next Refresh or tab return. A check that itself fails is not retried, and the app stays slow.
  - An app running an older commit than its checkout offers **Restart to update**.
  - A failed **boot auto-start** (see Auto-start) shows as "Auto-start failed: <reason>", kept until the app next starts successfully or code-hub restarts — a Stop can't clear it, since a failed start leaves nothing running to stop, so a broken manifest's failure stays until the manifest is fixed and the app is started.
  - A failed action (Start, Stop, Restart, Stop sharing, Save, pin, unpin) shows its error with a dismiss button; the app's next action clears it.
- **Sections**, in this order: [Link or Links](#links), [On other devices](#share), Versions, Process ([Stop and Restart](#stop-and-restart), while the app is up, with its **port**), [Log](#log), [Settings](#settings).
- **Versions**, when the project has worktrees: the main checkout and every worktree with its status, each leading to its own page. The one on screen is marked.
- An id that code-hub doesn't list says so once a reload didn't bring it either, with Back to list.

### Log

**Show log** loads the end of the app's output (stdout and stderr), opened at its end, with **Copy log**; **Refresh log** loads it again. Nothing follows it by itself. A line says so when only the end is shown. It works whether the app runs or not, and stays through refreshes and a visit to the list. It is left out where a crashed app's notice shows its log already, and for the always-on code-conductor, which code-hub doesn't run.

The output is in the app's log file, `$CONDUCTOR_PLUGIN_DATA_DIR/logs/<encodeURIComponent(id)>.log` (percent-encoded for a worktree id: `app:key` → `app%3Akey.log`), which keeps filling across code-hub restarts; see `docs/protocol.md` → App output logs.

### Stop and Restart

In the **Process** section. On a shared app a line says that Restart keeps the link and Stop ends it.

- **Stop** (red) — kills the app's process group. On a shared app it first asks, naming the share URL that will stop working (**Cancel** / **Stop and end share**). The second tap of a double tap neither confirms nor closes the question. An unshared app stops in one tap.
- **Restart** (outlined) — stops, waits for the old process group to be fully gone, then starts fresh (picks up the latest commit; clears the older-commit notice). A share is kept: same link, login and visitors' sessions (see [Paused share](#paused-share)). A broken manifest or a bad stored port refuses the Restart and leaves the app running. If the old group is still alive after the stop wait (the SIGKILL grace plus a margin), or the fixed port was taken meanwhile, Restart answers `409` — the app is left stopped, and a share it has stays paused. A second Start or Restart while one is under way is refused. **Stop** itself returns as soon as the signal is sent.

### Links

One row per **route** of the app: its name and path, the main button and a **⋮** button (**More for** the link's name), which opens the link's menu (see [Link menu](#link-menu)). While the app is up, a device that reaches it itself also sees the address that **Open** leads to: a single link's in full, in the path's place, and for several the part they have in common, once above them. Elsewhere a line says that this device can't reach the app. The machine's other addresses aren't shown, since code-hub doesn't know whether they work (`GET /api/apps` lists them). While an app with several links is down, one Start above them makes them all available.

The primary URL is chosen as follows, first match wins: while code-hub runs in a container or WSL 2 (NAT) with the host relay up, the app's **loopback mirror** on the Docker or Windows host, `http://127.0.0.1:<host port>`, which a browser on the host can open (see `docs/host-relay.md`); else, in a bridge-networked container or WSL 2 (NAT) with the **Bridge-address fallback** on, the container's **bridge address** (WSL 2: the VM's address) at the app's own port, `http://<bridge ip>:<port>` — **no TLS, no login** — which a browser on a native-Linux Docker host or the Windows host of a WSL 2 VM can open: served by a plain in-process forwarder, or by the app directly when it already listens on that address itself (binds `0.0.0.0`); else `localhost` at the app's port. The bridge address applies once the app is ready (or unconfirmed with its port listening), and is dropped while the app has a LAN share — the primary is then the mirror when one is bound, else `localhost` (the share carries the reachable URLs). Routes come from the manifest `routes` field, or a single implicit `/` when absent. Only `http(s)` URLs become links; with anything else Open is off.

#### Link menu

- **Copy direct link**: the address to bookmark, which opens the app and starts it first when it isn't running (see [Direct links](#direct-links)). The always-on code-conductor, which never needs starting, has none.
- **Copy share link**: the share's signed-in link for this route, only while the app is shared.

With neither, the row has no **⋮**. A copy says **Copied**, then the menu closes. Where the browser refuses the clipboard (a page on plain http), it says **Copy failed**, and the menu stays and shows the address as a link, to select, long-press or right-click. Escape, **⋮** again or a tap outside closes the menu; the tap outside also acts on what it hits.

### Share

The **On other devices** section.

- **Devices that can't reach it** says how the project opens on [another device](#from-another-device): the remembered way, or that it asks the first time. **Change** picks another way, for the project and all its worktrees, or **Ask the next time**; the way set now is marked "Set now". It starts and shares nothing. The network can be picked here even where this page itself isn't on it. The always-on code-conductor has no such line.
- **A link that this device needs and that failed** shows its reason and **Share another way**, which asks as above.
- **The ways to share**, while the app is up and not shared, each with who can open the link and whether its address lasts. A tap shares at once:

  | Way | Line under it | Shares by |
  |---|---|---|
  | **Tailscale** | Anyone with the link, same address each time | [Tailscale](#tailscale). It first unfolds the **Funnel ports** the listing reports; a tap on one shares on it. A port another app holds is off, with ":<port> used by <app>" under them; one this app holds stays usable (sharing on it shares again) |
  | **Cloudflare** | Anyone with the link, new address each time | [cloudflared](#cloudflared) |
  | **Lan** | Devices on this network | [the network](#network) |

  A way that can't be used is off and says why: cloudflared isn't installed; tailscale isn't available (`tailscaled` isn't running, or the node has no MagicDNS name) or has all its Funnel ports in use. The ways can come up under a finger, when an app gets up, a share ends or one fails; like any control that has just arrived they take no tap for a moment.
- An app that is down says "Start it to share it.", one that is starting "You can share it once it is up." While a share starts the section says "Sharing…"; a failed one shows its error above the ways, or, when the app has another share, above that one and without the ways, which would end it.
- code-hub runs one share operation per app at a time: a second share of the running app while one is coming up (from another tab, say) is refused with an error, a share between a restart's two processes is refused, and a Restart abandons a share that is still coming up (a share it was to replace is kept). Ending a share that is still coming up (`DELETE /api/apps/:id/share`) cancels it, and an auto-share cancelled this way is not reported as failed.
- **All ways start authenticated:** code-hub puts a local auth proxy in front of the app; the shared link carries a token that is exchanged for a cookie when opened — no credentials appear in the URL or QR, so the shared app's own relative `fetch()` calls keep working. A username + password are also shown as a fallback for curl/API clients (logging in with them in a browser keeps you logged in): the app's **default share login** where set ([Settings](#settings)), else username `hub` + a strong password generated per share.

#### cloudflared

Points a cloudflared quick tunnel at the proxy — public `*.trycloudflare.com` URL, TLS terminated by Cloudflare. Always gated — auth can't be turned off.

#### Tailscale

Points a **Tailscale Funnel** at the proxy — public `https://<machine>.<tailnet>.ts.net` URL, TLS terminated by `tailscaled` on this machine. Always gated — auth can't be turned off. The draw over cloudflared is that the hostname is **the same for every share** rather than a fresh random one each time. Two caveats: the URL is the node's MagicDNS *name*, so it changes if the node ever re-registers under a suffixed name (a container/VM rebuild — e.g. `<machine>.<tailnet>.ts.net` becomes `<machine>-1.<tailnet>.ts.net`); and each tailscale share runs on one of Tailscale Funnel's public ports — **443**, **8443** or **10000** — with **one share per port**, so up to that many apps can be shared this way at once. 443 gives the plain `https://<machine>.<tailnet>.ts.net` URL; the others add the port (`https://<machine>.<tailnet>.ts.net:8443`). A share on a port another app holds is refused with an error naming that app and the port. Re-sharing an app on another port moves it there and frees the old port. **Known limitation:** code-hub only knows the ports its own shares hold. A Funnel port you serve or funnel outside code-hub (your own `tailscale serve`/`tailscale funnel`) is not shown as held — its button stays enabled and the count under the list leaves it out — and sharing on it fails with tailscale's own message (`listener already exists for port <n>`), leaving no share behind; pick another port. Requires Tailscale already set up and logged in with Funnel permitted for this node; code-hub does no login/cert/ACL setup.

#### Network

A **LAN share** binds the proxy itself to `0.0.0.0` and surfaces the machine's LAN IPv4 URL(s) — reachable from any device on the network, no `cloudflared` needed. **TLS is on by default** (`https://` URLs): the proxy serves HTTPS with the app's self-signed certificate, one per app and kept across shares and code-hub restarts, so the token/cookie/Basic-Auth are encrypted on the LAN hop. Because the cert is self-signed, a browser shows a "your connection is not private" warning on the first visit, which the user clicks through. code-hub serves the same certificate for that app every time, but the browser decides how long it remembers, and it may ask again at a new address or port. The certificate names the addresses known when it was first made (see `docs/protocol.md` → LAN certificates, also for how to get a new one). If the app has a **fixed port**, the LAN share uses that same port when it can — which works when the app binds loopback only, leaving the LAN addresses free. An app that binds all interfaces already holds that port everywhere, so its gated share falls back to a free port. The share then says which port it actually landed on, plus an amber warning that the app is reachable on the LAN at the fixed port with **no authentication** — worded as near-certainty rather than fact, since code-hub can see that *something* holds every interface but can't prove it's your app. The warning also appears when code-hub can't identify the holder at all (which is always the case on macOS and Windows, where the check it relies on can't run): not knowing errs toward telling you. The one case that stays quiet is when code-hub positively establishes that an unrelated process holds that LAN port — then it says so in a neutral note and makes no claim about your app, which in that case isn't LAN-reachable there at all. TLS can be turned off (falling back to plain HTTP, `http://`) from the **Edit** form's **TLS (HTTPS)** toggle (default on) or per share via the API's `tls: false` flag. Unlike the authentication toggle (which flips in place), TLS can't switch on a live proxy, so changing it on Save **re-shares** the app — new URL/QR and a reset password (back to the app's default login if it has one) — which the Edit form warns about before you save. Authentication on/off is controlled from the **Edit** form (see below), not a standalone toggle; switching it off drops the gate entirely — no token, no cookie, no Basic Auth, requests and WebSocket upgrades forward with no gate (`__hubauth` is still removed from upgrade request lines) — and switching it back on re-gates the *same* share URL/port using the same username/password/token (nothing regenerates, so a token link or QR handed out earlier keeps working either way). The displayed links and **QR** do update with the gate — they carry the token when auth turns on and are plain when it turns off, keeping the on-screen QR scannable in both states.

**From a container or WSL 2:** when code-hub runs in a bridge-networked container, or in a WSL 2 distro with NAT networking, the LAN URLs are the container's (or the WSL VM's) own and no other device can reach them. While the **host relay** runs on the Docker host, or on Windows with `--wsl` for WSL 2 (`docs/host-relay.md`; nothing to configure for Docker) the share shows the host's LAN URL instead, with a note "Exposed on the host's LAN through the code-hub relay" (plus which host port it took when the requested one was busy there). A warning replaces the note while the relay isn't usable, saying what code-hub is waiting on — "The host relay isn't connected (<reason>); code-hub keeps retrying" while it retries, "The host relay can't be used (<reason>); code-hub waits for the relay's host.json to change" when the relay's `host.json` is unusable (another version, invalid) and no retry is coming, "The host relay hasn't confirmed this share's port yet" just after connecting — the URLs on the container's meanwhile; or when it couldn't bind the share's port ("Host exposure failed: <reason>" — the share still works on the container's addresses). With no relay running at all there is no relay note. A LAN share closes the app's bridge-address forwarder (see **Open**) for as long as it lasts, so a fixed-port share takes the bridge address at the app's own port, gated; its end reopens it. With only container bridge addresses (or any WSL 2 NAT address), the share warns that they are internal to the container (or the WSL 2 VM) — with no relay, or alongside the relay's warning — and **hides the QR whenever the relay isn't `up`** (a phone couldn't use it); Open and Copy stay. Each of these warnings, the relay's and this one, has **Set up the host relay**. A relay connecting or dropping changes these URLs server-side within seconds; the page shows the change on the next **Refresh** or tab return.

#### Host relay setup

**Set up the host relay** opens one dialog, from a LAN share's warnings about the host relay or internal addresses, and from **Hub settings**. Both are there only when code-hub runs in a container or WSL 2 (NAT).

- **Get it, Run it, Addresses, Limits**: that the relay is part of code-hub and must run from this copy, the Python it needs, the command to run with its **Copy** button (in a container one for macOS and Linux and one for Windows; under WSL 2 one for Windows, with the full Windows path where `wslpath` gives it), which addresses change while it runs, and what it leaves open.
- **No command** where it couldn't work: code-hub runs from outside the projects folder, or its data dir isn't `.code-conductor/plugins/data/code-hub` under it. The dialog says why and what to do instead.
- **Status**, below the commands, changes by itself while the dialog is open: connected (with the LAN addresses, or that the relay found none), no relay running, connecting, why it can't connect and what happens next, or that code-hub doesn't answer. A hidden tab asks nothing.

#### A live share

- **What it means**, at its top: who can open it, whether its address stays the same the next time (a network share's does on the app's fixed port, while this computer keeps its network address), and that the link signs people in until the share ends. A network share without a login says that anyone on the network can open it.
- **Routes:** a share covers every route of the app. With two or more, **The link and the QR code open** lists them with their full names and paths, the first declared one chosen; the address, the machine's other addresses, the QR code, **Open** and **Copy share link** follow the choice. It stays through refreshes and a visit to the list.
- **Links** work any number of times until the share ends, and signing in with one route's link leaves the others' tabs signed in. A link keeps its visitor signed in for up to 30 days or until the share ends, also after closing the browser.
- **QR code:** it encodes the link (the token URL, or the plain URL while ungated), so scanning opens it directly. Tapping it (or Tab to it and Enter) enlarges it in a dialog, as large as the screen shows whole, with **Scan to open <app>**, the route's name when there are several, the address and **Open** under it; Escape or the close button closes it.
- **Address and login:** the clean URL in a row like a [link's](#links), with **Open** and a **⋮** button (**More for** the route's name and "share link") whose menu holds **Copy share link** (plus any extra LAN URLs as secondary links), how it is shared ("via LAN" / "via public tunnel" / "via Tailscale Funnel · port <n> — public URL", or a no-auth note when the gate is off), and — when authenticated — the **username** and **password**, each with a Copy button. Every Copy button says that it copied, or failed (when the browser refuses clipboard access), for a moment.
- **Stop sharing** ends the share; the ways to share come back in its place.
- **Edit:** for a LAN share it is always available, even while authentication is off — it's the only way to turn it back on. Its form shows an **Authentication** checkbox plus username/password fields (fields shown only when checked, pre-filled when auth is currently on — except a default password, see below); leaving the fields blank while turning auth on restores the share's existing, stable credentials instead of requiring new ones. An open form keeps what you typed, and its focus, through refreshes. Edit changes only that share, never the app's stored **default share login** (that lives in [Settings](#settings)). **Save** (the form's filled submit button; Enter in a field saves too, **Cancel** discards the form) applies the auth change first, then the credentials change (only if actually edited) — the share URL never changes. When LAN authentication is being turned off, Save skips the credentials change entirely. When the TLS toggle changes, Save re-shares first and then sends every typed field (edited or not) to the new share. For a tunnel or tailscale share (always gated), Edit shows only when authenticated and edits credentials only. Stopping an app ends its share; restarting it doesn't. Credentials persist server-side (in memory) for the life of the share — a page refresh re-reveals them (along with the links and QRs, rebuilt from the live proxy), and a share's token and generated password are never written to disk (only a default share login is stored); a code-hub restart ends the share entirely (re-share for a fresh URL, starting from the app's default login, else a fresh auto-generated password). A visitor who logged in with a **default share login** stays logged in once the app is shared again at the same address — not on cloudflared, whose address changes, and not with a generated password; it ends when the login changes or after 30 days away.

#### Paused share

A share outlives a Restart or a crash of its app (when it ends: `docs/protocol.md` → Paused shares). While its app isn't serving (starting, restarting, crashed, or not confirmed ready and not listening yet), the link stays but forwards nothing. "Listening" means the app's port has accepted a connection once: an app that stops listening while its process lives is not paused (see the README's trust model):

- A visitor who isn't signed in gets the usual login refusal. One who is gets "This app is not running right now. It may be restarting; this page tries again by itself.", which reloads itself until the app is back, still signed in; anything but a page load gets the same as plain text. Open WebSockets close, and a page that reconnects gets its socket back.
- On a stopped or crashed app the page shows the share's URL with "Not running, so visitors see a 'not running' page. Start brings the same link back." and **Stop sharing**; the second sentence is left out while there is no Start (source removed, broken manifest) and for a LAN share on the app's fixed port, which may be what keeps the app from starting. While the app is starting, or up with nothing listening, the live share says why the link isn't live yet.
- A LAN share on the app's fixed port keeps that port while paused. If the app now binds every interface it can't start; its error then says the share may be what holds the port, and that **Stop sharing** frees it.
- A LAN share's fixed-port notice describes the moment it was shared: after a restart that changes which addresses the app binds, stop sharing and share again to check it anew.

### Settings

On every app's page, in every state.

Closed, the section says the stored values in words: the port, whether the app starts with code-hub, whether and how it is shared on every start, and the login for new shares (that a password is stored, never which).

- **Edit settings** turns the section into a form, seeded with what is stored at that moment. **Save** sends only what you changed in the form (nothing → no request), so a field that another device has changed meanwhile keeps its new value, and closes it; a refused save shows its error in the form, which stays open. **Cancel** discards the draft. The draft stays through refreshes and a visit to the list; Escape in a field leaves neither the form nor the page. Stored per exact app id in `$CONDUCTOR_PLUGIN_DATA_DIR/app-settings.json` (see `docs/protocol.md`, "App settings"); a worktree has its own, never its project's.
  - **Default share login** — a per-app username and/or password that every **new** share of the app starts with, in all three modes; a field left unset falls back to `hub` / a random password per share. The `user` field shows the stored username (blank it to clear it); leading and trailing spaces are trimmed from both fields, and a password of only spaces counts as blank; the `pass` field always starts empty — `•••••••• (stored — type to replace)` when a password is stored, `random per share` when not — and blank keeps the stored one. **Forget stored password** (shown only while one is stored) clears it. A note says it applies to new shares: a live share keeps its login. Offered for every app, worktrees and the always-on host conductor included. The password is stored in **plaintext**, protected only by the file's `0600` mode.
  - **Fixed port** — a numeric field. Its placeholder shows what a blank falls back to: the manifest's port and the file it came from (`.hub.json` or `registrations.json`), else "free port". A set value pins every start of the app to that port and overrides the manifest's; a blank uses the manifest's port when it has one, else a free port. A value outside 1024–65535 (or not a whole number) is flagged and disables **Save**. While the app is running the form notes that a change applies on the next start or restart, and shows the port it is running on now. A busy port refuses the start (an auto-start at boot fails, and the app says so) rather than moving to a free one.
  - **Start automatically when code-hub starts** (**Auto-start**) — when code-hub boots, it starts every ticked app that isn't already running, one at a time, once it is listening. Boot only: an app that crashes later is not restarted. An app still running from before the restart (adopted) is left as it is. A failure (a broken manifest, a busy fixed port) is shown on that app and doesn't stop the others.
  - **Share automatically when started** (**Auto-share**) — every start of a ticked app (Start, Restart, the MCP `start_app` and `restart_app` tools, and a boot auto-start) shares it, with no second click, once the app is **ready**, unless the app had a share when the start began — that one is kept, so a changed mode applies to the next new share, and a share ended during a restart stays in force: with the mode picked under the checkbox (**A Tailscale link** / **A Cloudflare link** / **A link on this network** radios; the network also offers **Authentication** and **TLS (HTTPS)** checkboxes, both on by default; tailscale offers **Funnel port** radios, `:443` by default) and the default login above. A mode that is unavailable now stays selectable, with its reason and a note that the auto-share will fail until it is available. While it runs [On other devices](#share) says "Making the link…"; a failure shows there as a red "Sharing failed: <reason>" alert above the ways to share — an app that crashed, or was not confirmed ready, is not shared (even if it turns ready later), and a tailscale auto-share onto a Funnel port another app holds fails naming that app and the port, like a manual one. While the chosen Funnel port is a port other apps also auto-share on, an amber warning under the radios names every such app: only the first of them to start gets the port, and the others' auto-shares fail. It is only a warning — Save still saves and closes. A failure never stops or rolls back the start, and the next successful share, by hand or automatic, clears it. An app code-hub adopts at boot is never auto-shared. The always-on host conductor's checkbox reads **Share automatically when code-hub starts**: code-hub never starts it, so it is shared each time code-hub boots (a plugin-backend restart included), unless it already has a share; pending and failure show on its page the same way. Ticked for both auto-start and auto-share, an app opens its share **unattended at boot** — for cloudflared or tailscale, a public URL.
  - Auto-start, auto-share and the fixed port are offered only for a project's **main checkout**: a worktree's form shows the login only. The always-on host conductor's form shows auto-share, and auto-start **disabled** (unchecked) with the reason under it — code-conductor runs code-hub, so code-hub never starts it. It has no fixed port field either.
  - **Masking**: while a live share still uses the default password, the share shows `••••••••` in the `pass` row (a fixed width, not the real length) and its **Copy** still copies the real password. In **Edit**, the password field starts empty with a `•••••••• (default — type to replace)` placeholder; blank on Save keeps it. Generated passwords, and any password you change on a live share, show in plain text. The mask is a shoulder-surfing measure, not a boundary: while the share is live, the browser still receives its real password (`GET /api/apps`'s `tunnel.password`), which is what Copy copies.

## Pins

A pinned app is in the **Pinned** section, running or not. The pins and their order are the same in every browser and across code-hub restarts. Embedded in code-conductor, the always-on `code-conductor` app is pinned until you change the pins; unpinning it sticks. A pin list already saved, an empty one included, stays as it is. Standalone, nothing is pinned by default. A new pin goes last. A pin whose project isn't listed (removed, moved, or code-conductor unreachable) is kept without showing, and returns to its place when the project is listed again under the same id. A renamed project is a new id, so it isn't pinned.

### Reorder

With two or more pins the Pinned heading has a **Reorder** button (two arrows). It shows the pinned apps alone, one row each however many links they have, with a **grip** (six dots). **Done**, in the same spot, leads back, as does the browser's Back standalone. The search and Refresh, and the box of the open session's worktree, are off meanwhile.

- **Drag** the grip with a mouse or a finger: the row follows the pointer, the others make room, and on release it lands in the place nearest to it, also when released outside the pinned rows or the window. Moving it to the top or bottom edge scrolls the page, until the first or last place shows whole. A press that does not really move the pointer changes nothing, and one that starts near an edge scrolls only once it moves toward that edge. Swiping anywhere but on a grip scrolls as usual.
- **Keyboard**, on a focused grip: Space or Enter picks the row up, Up and Down move it, Space or Enter drops it. The page keeps the row in view, and a screen reader hears each place (`web: place 2 of 5`).
- **Escape** cancels either kind of move, and so does moving the focus away during a keyboard move. Only a drop is saved, as one change.
- The grip is dimmed and starts nothing while its app is busy and while a drop is being saved (every grip).
- Rows glide to their new places, or jump there when the system asks for reduced motion.
- A drop that is refused, such as for an app that another browser has unpinned, puts the row back, says why in a notice at the foot of the screen, clear of that row, and reloads the list. The notice goes with **Dismiss** or the next drop. An app unpinned elsewhere while it is being moved simply ends its move.

## Direct links

`<code-hub address>/?open=<app id>&route=<route path>` opens one route of an app, and starts the app first when it isn't running. An app's page has one per route, whether the app runs or not: **Copy direct link** in the [link's menu](#link-menu). Without `route` it is the app's first route.

- **The app runs**: the page goes straight on to it.
- **It doesn't**: the page starts it once, counts the seconds, and goes on when it is ready. The tab can be closed meanwhile, and Back from the app doesn't return to this page. **Stop** ends the start.
- **This device can't reach the app**: the same steps, with "Making the link" after the start, and then on to the share's link for that route. The page shares an app that is already up too. Without a remembered way it asks once ([From another device](#from-another-device)); **Cancel** starts nothing and shows the list.
- **A link that code-hub didn't see answer** ([From another device](#from-another-device)): the page doesn't go on by itself but offers **Open**, with the note.
- **The link couldn't be made**: the reason, **Try again** and **Share another way**.
- **A start that is already under way**, here or elsewhere, is followed; no second one is sent.
- **Slow**: the reason, **Open anyway** and **Stop**. It still goes on by itself once the app is ready.
- **It did not start**: the reason, the log, opened at its end, with **Copy log** when the app left one, and **Try again**.
- **It was stopped before it was ready**: the page says so and offers **Start**. It never starts an app again by itself.
- **The app can't be started** (source removed, broken manifest) or **isn't known**: the page says so.
- **It has no such route**: the page says so and links to the routes there are, each a direct link.
- **All apps** leads to the list.
- **code-hub can't be reached**: the page keeps trying.

**One tap on Start or Share is needed** where code-hub can't tell that you opened the link yourself:

- a link on another website, or on another port of the same machine
- a link inside code-conductor's own view (`#plugin/code-hub/?open=…`)
- a plain-http address other than `localhost`, where browsers don't say where a link came from
- a reload, Back, or a tab the browser restored

A link opened from another program, such as a mail client, counts as your own. A link opened in a background tab starts the app once you look at the tab.

**Inside code-conductor's view** the page doesn't turn into the app: it shows **Open**, which opens a new tab.

### From a worktree's menu in code-conductor

**Show app** in a worktree's ⋮ menu opens [the page](#the-apps-page) of that worktree's app in code-hub. It starts nothing: Start or Open is on the page. The item is on every worktree. For one without an app, the page says that code-hub doesn't have it.

## Wide screens

From 56.25rem on (900 px at normal text size), an app's page shows beside the list instead of in its place. In code-conductor the width of code-hub's own frame counts, so its side pane stays one column.

- **Alone** the list, and Reorder, is a centred column of the usual width. With a page open the list is a pane of 340 to 420 px and the page has the rest, its content up to 45rem wide. That is as wide as it needs to be, whatever code-conductor's session width.
- **Each pane scrolls by itself.** The row of the open app is marked, also on top as the open session's worktree. Another row opens that app in the page's pane, from its start.
- **Closing:** [the ways back to the list](#the-apps-page) close the page. The list keeps its scroll position and the focus goes to the row of the app that was open, also where that row is scrolled away. The browser's Back closes the page however many apps were opened one after another.
- **Start and Stop on the page** move the app's row in the list as they do [from the list](#what-moves-and-when), but the list doesn't scroll after it. One row or heading that stays in its section keeps its place on screen: the one in use in the list, else the first on screen. With none in use, and any of the search and Refresh on screen, the scroll position stays instead. Other rows can still shift, where the app's row left a gap or needs room. The page stays still as well, whichever side was pressed.
- **Reorder** closes the page and has the list's place alone; **Done** leads back to the list.
- **When the window gets wider or narrower** across the limit, an open page stays open at the same place, with what is typed in it.

## Narrow screens

Down to 280 px, and with text at 200%, nothing scrolls sideways and every control is at least 44 px tall. In the list an app's name or status that doesn't fit is cut with "…", as names are in Reorder; a link's name wraps in full, so that names which differ only at the end can be told apart. Where a row is narrow for its text size, its main button goes under the name. An app's page never cuts a name: it wraps, in the choice of route and in the enlarged QR code too, and so do its buttons and the bar at its top.

## Installable

Ships a web manifest + SVG icon, so it can be added to a phone home screen as a standalone PWA.
