# pi-pocket-rex

A real terminal in Pi Pocket, hosted by [Rex](https://www.superlogical.com/rex/docs/installation), rendered client-side with pre-bundled [`xterm.js`](https://xtermjs.org/) (WebGL with automatic DOM fallback) inside a decoupled `<rex-terminal>` Web Component.

The shell is not this extension's.
It lives in a Rex session, on this machine or on another one over Tailscale, where Rex keeps it and where a person can also reach it from Rex's own app.
This extension is a window onto those terminals: it opens one Rex session of its own, named **Pi Pocket**, gives each conversation a window in it, named after the conversation, streams raw VT bytes directly to the browser for local 60/120fps scrollback and touch scrolling, and sends keys, pastes, mouse events, and resizes back to Rex.

## What it needs

- **Rex**, on this machine or on a machine that this one can reach.
  A server on this machine listens on a Unix socket, which is what the extension uses by default; one on another machine needs a tailnet listener, which is what `rex server run --extra-listen tailnet://:7297` gives it.
- No extra runtime or Bun child process is required — the drop-in runs directly inside Pi Pocket's Node server and serves self-contained ES modules under Pi Pocket's 512 KiB/file gallery cap.

## Install

```bash
bun run scripts/install.ts      # or: mise run ext:install
```

It writes:

| Where | What |
| --- | --- |
| `~/.pi-pocket/extensions/rex.ts` | the owner-only module: host list, raw VT SSE relay, routes, `/rex-*` commands |
| `~/.pi-pocket/extensions/_rex-client.ts` | decoupled Rex control & data WebSocket client |
| `~/.pi-pocket/extensions/rex/` | browser module: `<rex-terminal>`, pre-bundled xterm.js ESM + addons, switcher |

Then turn it on in **Menu → Extensions → Rex**.
It docks beside the conversation where the Browser and Files panels dock, and takes a **tile in the places**. `Control+Backquote` opens and closes it from anywhere.

## The picker

**Rex sessions**, on the rail, is the tree that Rex's own picker shows: a filter, a heading for each machine with the icon that the machine gave itself, the sessions under it, and the panes of each session under those.
One row is one terminal pane, so a window that is split shows one row for each shell in it.
A tap on a session says which machine to open on, and the terminal is this conversation's window in the Pi Pocket session there.
A tap on a **pane** opens the shell that the pane already holds, wherever it is: a shell that a person started in Rex, or the pane of another conversation of Pi Pocket.
That shell keeps its own program, and the terminal only watches it.
A window that holds no terminal, such as one a person split for an editor, stays on the list without a tap, because a page cannot draw one.
Its cross still closes it, which is the way to end a window that a page cannot show.

A **cross** beside a row ends what the row holds, and asks first, because a tap on a list is too small a thing to end a program by.
Closing a **pane** ends the program in it; closing a **window** ends every pane in it; and closing a **session** ends every window in it.
The terminal that showed what was closed opens this conversation's own terminal instead.
Rex closes a window when its last block leaves, and keeps a session that is left with nothing in it.

The machines come from three places, and two entries for one machine are one row:

- **this machine**, when a Rex server is listening on its socket;
- the hosts that this machine's Rex server knows, which is the list Rex.app shows;
- the hosts that the setting names.

A machine that will not answer is a row that says so, rather than a list that fails.

The last two rows are Rex's own: **New shell** starts a shell in the Pi Pocket session on this machine, and **Add
machine…** names a machine that is in no list yet.
A machine is written to this machine's Rex server, which is where Rex keeps its own list, so Rex.app shows it too; with no server here there is nothing to write it to, and the settings are the way in.

The panel is the other way in: `Control+Backquote` opens **this conversation's own terminal**, which is a window in the
Pi Pocket session on this machine, named after the conversation and started in its folder the first time that it is asked for.
A person who comes back to it — after a reload, or from another tab — finds the same window, because the module writes down which window is the conversation's.
The name of a window is not enough for that: two conversations can share a name, such as two worktrees of one branch, and each of them keeps its own shell in its own folder.
The bar also has a **New pane** button, which splits the window to the right of the pane that is shown, in the same folder, running a shell.
When the window has more than one pane, a strip below the bar shows one button for each pane, so that a person can tell what runs in each pane and show another one.
The pane that a fresh open returns to stays the one that it was, until a person taps another pane in the strip: Rex focus does not move it.

A pane belongs to a window, so a pane that goes does not take the panel with it while the window holds another one.
Leave a pane, or close it, and the terminal shows another pane of the same window: the first one that Rex lists.
The panel goes only when the window has no pane left, since Rex closes the window with its last pane.

## Choosing another machine or window

There are two ways to the picker, and either one is two taps:

- the **globe** in the terminal's bar, which puts the terminal away and shows the list;
- **Rex sessions** on the rail, or in the launcher.

The machine that the terminal is on has a **tick** beside it, and so does the pane that it shows.
Tap a session under another machine and the terminal opens this conversation's window there.
Tap a pane and the terminal opens the shell in that pane, and the bar says which machine, session, and window it is.
That choice lasts while the terminal is open, and a reload comes back to it.
A terminal that a person opens again after closing the panel shows this conversation's own window, in the Pi Pocket session on the machine that they chose: a shell that they visited is not a place to come back to, but the machine is.
Tap **This conversation's own terminal**, at the top of the list, to come back to this machine.

The bar's own button opens the same list in place, over the terminal, as **Switch session or pane**: a tap there changes what the terminal shows without leaving it, and a cross there closes a row without leaving it either.
Closing the row that the terminal showed opens this conversation's own terminal.

A pane that a person made in Rex carries the name that the program in it gives itself, such as the file that an editor has open, or the folder that it runs in when the program gives no name.
The folder is short: its last three parts, and a mark that there were more.
A pane that Pi Pocket made carries the label of its block, which a new pane gets from its window.
A window that Pi Pocket made carries the name of its conversation.

A shell that was open before keeps running in Rex when another one is chosen: the terminal only stops watching it.
A window that the terminal only watches is never closed by Pi Pocket, not when the terminal goes, and not when the conversation is archived: that shell belongs to the program that was in it.

The bar names the shell that it shows.
A shell that Pi Pocket made carries the name of its conversation.
A shell that the module only watches carries the name that the program in it gives itself, such as the file that an editor has open, or the folder that it runs in when the program gives no name.
The folder is short: its last three parts, and a mark that there were more.

## How it is put together

- `extensions/rex.ts` — the owner-only drop-in module.
  One Rex connection per machine, coalesced raw VT byte streaming over SSE backed by a 512 KiB replay buffer, OSC 7501 & `ui.input` notifications, `/rex-list`, `/rex-read`, and
  `/rex-send` slash commands, and HTTP routes for hosts, terminals, panes (split right/below, close), input, paste, focus, clipboard, and resize.
- `extensions/_rex-client.ts` — decoupled Rex server connection: control WebSocket, requests/events, and resumable data stream with snapshot/APC filtering.
- `extensions/rex/rex-terminal.js` — decoupled `<rex-terminal>` Web Component wrapping pre-bundled `xterm.js` +
  `FitAddon` + `WebLinksAddon` + `WebglAddon` (with DOM fallback), theme token sync, a finger's pan and throw of the scrollback, two-finger pinch-to-zoom, sticky modifiers, OSC 52 clipboard, and terminal auto-reply suppression.
- `extensions/rex/terminal.js` — thin Pi Pocket controller connecting SSE/API routes to `<rex-terminal>`.
- `extensions/rex/index.js` — panel/page shell, in-place quick-switcher overlay, pane strip (switch/close), and iOS &
  Android touch accessory bar with Paste and combinable modifiers.
- `extensions/rex/picker.js` — the machines and their sessions, in Rex's form, with a rename and a close on each row.
- `extensions/rex/terminal.css` & `extensions/rex/xterm.css` — styling synced to Pi Pocket's theme tokens.

## A terminal's stream

A terminal's data connection carries the bytes that its program writes.
Two kinds of bytes in it are not the program's, and the module drops both:

- the **snapshot** that the stream starts with, in Ghostty's own format, which a screen cannot take.
  The screen that is already there is painted instead with `com.superlogical.terminal.format`, as escape sequences that redraw it;
- Rex's **own messages**, such as a resize or a theme, each an APC sequence that carries the connection's nonce, so that a program that prints the same bytes is not mistaken for Rex.

A dropped connection resumes from the byte that the module has, because the server keeps a stream for a minute after its connection goes.
That is what keeps a phone that lost its signal from losing the screen it was drawing.

The extension's screen only watches: the program talks to **Rex's** terminal, which answers its questions, such as where the cursor is.
An answer from the watching screen would reach the program a second time — `^[[21;1R` at a shell prompt, because by then the shell is no longer waiting for one.

## Settings

In Menu → Extensions: the socket of this machine's Rex server, and the other machines (`label = host`, one for each line).

## Keys

| Key | What it does |
| --- | --- |
| `Control+Backquote` | opens the terminal, or puts it away |
| `Control+Shift+Enter` | zooms the shown pane, or puts it back |
| `Control+Shift+O` | splits the pane to the right (a vertical split) |
| `Control+Shift+E` | splits the pane below (a horizontal split) |

On a phone, the row's Control and Shift held together do the same, and each may now come from a different place -- the row's Control with the glass keyboard's Shift, its letter arriving uppercase, included: type the letter, or Enter, and the chord fires instead of the key going to the shell.

Keys go to Rex as `block.event`, which is the event that a block takes, so the terminal in Pi Pocket and the terminal in
Rex are one program.
Rex encodes them with the modes that the running program set, so `<C-a>`, Alt keys, and the arrows are what the program asked for.
Command belongs to Pi Pocket on an Apple keyboard; Control is the shell's everywhere.

A soft keyboard has no Escape and no Control, so the panel puts a row above it: a round Control, a band of keys that scrolls sideways, and a round arrow-movement pad (hold and drag to step the cursor, or drag farther to repeat while held).
Tapping a modifier arms it for the next key, whether that is one of the row's or a letter of the keyboard below.
The row sits at the bottom of the page, in the page's own flow rather than on top of it, and it is up while the terminal's own field has the focus on a device with a coarse pointer: a browser brings the keyboard up for a field that takes the focus, so the row rides just above the keys.
The app keeps a frame of its own under the page -- 14px, and the home indicator's inset, which a phone keeps reporting while a keyboard is up -- and the page grows by that frame while the row is up, so the space under the row is the space over it; with the frame left in place the row floated a band of nothing above the keys, some six times the gap over it.
It keeps one line of the page while that focus stays, even with the keyboard put away, as the app's own composer takes one.
The keyboard button in the panel's bar decides the row instead, and either choice stands until it is tapped again -- the way to put the row away while typing, or to have it with a keyboard that floats over the window.
Nothing measures the keyboard: Pi Pocket asks the browser to shrink the page for it (`interactive-widget=resizes-content`), so the page is the height of the box above the keys and the terminal refits itself to that box.
Chrome on Android says where its keyboard is, but a page that asks to be resized for the keyboard reads a zero rect under an open one, so this page does not use that answer.

**Where the box ends.** A browser that shrinks the page for its keyboard puts that box's bottom edge on the keyboard's own bar, and the row stands on that edge.
Where a window does not shrink its page for the keyboard, the box keeps the window's height and the bottom of the panel -- the row, and the last lines of the screen -- can stand behind the keys: some iPad windows report no keyboard at all, and neither does a keyboard that floats over the window.
The page does not fake a fix by measuring the visual viewport: a page that set its own height from that measurement disagreed with the app, and a keyboard that floats over the window left it short with nothing under it.
The bar's keyboard button puts the row away wherever a covered row is in the way, and a browser's own scrolling of the focused field is what keeps the line being typed in sight.

A wheel, or a finger that travels down the screen, moves the view through the scrollback.
A finger that leaves quickly throws the view on, and it coasts to a stop.
Typing brings it back to the prompt, since the line that a person types must be the line that they can see.
A program on the other screen, such as `less` or `vim`, has no scrollback to move, so a finger there sends Up and Down, as a wheel does.

A shell that a person leaves says nothing, whatever the status of the last command was: the terminal shows another pane of the window, or its panel goes when that was the window's last pane.
A shell that a signal stopped keeps the panel with what happened and a **New shell** button.

## When the last tab closes

A shell lives in Rex, not in the page, so closing the panel, or reloading the page, leaves it running.
A tab of the app says that it is here, and says goodbye when it goes; when the last tab has gone, the module ends what no tab is watching.
Each block that it opened closes, which is every pane of a window that is being let go, even one that no panel is open on: a pane that stayed would strand in the window forever.
Rex closes a window by itself when its last block leaves, and it keeps an empty session, so the module destroys the Pi Pocket session once no block is left in it; the next terminal makes it again.

**Archiving a conversation** is the other way that a terminal ends, and it does not wait for a tab to go.
That conversation's blocks close rather than being given back, so its window closes with them and the windows of the other conversations stay as they are.
The session goes only if that was its last window.

A session that still holds a block stays: an editor, or a program that a person started in Rex beside the shell.
A reload is a goodbye and a hello a moment apart, so the module waits ten seconds before it ends anything.

A tab that **dies** — a crashed browser, a phone that lost its network — says no goodbye, and would leave its shells behind for good.
So the module writes down the session that it makes, the blocks that it opened in it, and the window that each conversation got, with the name and the folder that it carries and the panes that this module made in that window, in `~/.pi-pocket/rex/made.json`
(`PI_POCKET_DIR` moves the folder), and a tab that says hello is the moment that it looks at them: a block that no conversation owns is closed, and a session in it that no block is left in is destroyed.
Whether a client has the session open says nothing about a person's work, because Rex.app stays attached to every session there is, so an empty one is a leftover.
A look waits a minute before the next one, since a reload is a hello too.

A shell that a conversation owns is not one of those, nor is a pane of its window while the window lives.
They keep running, and the person comes back to them: the next terminal of that conversation opens the shell that was there, with the program that was in it still running.
A restart of
Pi Pocket, or of this extension, loses nothing that a conversation owns.

Nothing outside that file is destroyed on its own: a session that Rex.app made, or that a person made with the Rex CLI, is not the module's to end, however empty it is.
The one exception is a person's own tap: the cross in the picker closes the session, window, or pane that they picked, whether this module made it or not.
A session that an older Pi Pocket made for a conversation is such a session, because the file that it kept was a list of names; `rex session ls` shows it, and `rex session kill <id>` clears it.

A file from a version that kept only the sessions and the blocks says nothing about the windows.
A conversation whose file holds no window comes back to the window that carries its name and runs in its folder, and takes it as its own, rather than starting a second one beside it.
A window that another conversation's entry holds, or whose shell runs in another folder, is not its own, so it gets a window of its own.

## The font

The screen draws with **JetBrains Mono, with Nerd Font's glyphs**, and with the font's ligatures.
Nothing is bundled, because an extension of the gallery may not carry a file over 512 KB.
Pi Pocket serves **`Pocket Mono`** and **`Pocket Nerd Symbols`** to every tab, so the terminal looks the same on a laptop, a phone, and a machine with nothing installed.
A person's own Nerd font is one line away — put its name above `"Pocket Mono"` in `terminal.css`.

## What it does not do

- **No mouse, no images.** Keys and text go in; the screen comes out.
  Kitty graphics and mouse tracking are not wired, so clicking a file name in a full-screen program does nothing.
- **A terminal outlives a panel.** The shell is Rex's, so closing the panel, or restarting the server, leaves it running; closing the last tab of the app, or archiving the conversation, is what ends it (see [When the last tab
  closes](#when-the-last-tab-closes)).
- **The terminals are the owner's.** A drop-in runs with its owner's rights, and so does anything typed in this page.
  The panel and its routes are for the owner alone; guests and viewers get no route at all.

## Development

```bash
mise run preview      # a page with a real Rex terminal at http://127.0.0.1:4711, without Pi Pocket
mise run test         # everything: the runner, the client, the module, and the page in a browser
mise run test:fast    # everything that needs no browser
mise run check        # typecheck, and parse the browser modules as a browser does
```

The same two commands are what CI runs: `.github/workflows/ci.yml` checks and runs `test:fast` on every pull request.
It takes the types of Pi Pocket's extension API from the copy that Pi Pocket publishes, because a checkout has none — Pi
Pocket writes them beside an installed drop-in, not in a repository.

The browser tests are not in CI, and the reason is Rex: they drive the page against a real Rex server, and Rex is not installable without an account.
Run them on a machine that has it, with `mise run test`.

`scripts/preview.ts` starts a Rex server of its own, in a temporary state folder and on a port of its own, creates a session with a shell in it, and serves the module's routes behind a small HTTP server. **It must never use a server that
holds a person's sessions:** a test types `exit` into a shell, and a server started with `--exit-empty` destroys the session that is left with nothing in it.
The preview runs under Bun, which cannot open the Unix socket that a Rex server listens on by default, so it uses a TCP listener that only the machine can reach; `REX_PREVIEW_LOCAL` points it at another server instead.

`test/browser.test.ts` drives the page in Chromium with Puppeteer: a tap is a real touch that puts the focus in the terminal's field, a soft keyboard is a viewport that lost a keyboard's worth of height, and a shell is a real shell in a real Rex. `CHROME_PATH` names the browser; the default is the Chromium that Pi Pocket keeps for its own browser panel.

`test/fake-rex.ts` is a Rex server for tests: the welcome, the hello, the methods these tests use, and a data connection that a test pushes bytes into. `test/fake-web.ts` is the same idea for Pi Pocket's `Web`: it records what the module sends and lets a test call its routes.

## The gallery entry and the sidecar

`docs/gallery-entry.json` is this extension's gallery entry: its `title` is **Rex**, which is the name a person reads, though the module is `rex` and Pi Pocket names a local drop-in after its file.

Pi Pocket reads no entry from a repository.
What puts the title in **Menu → Extensions** is the provenance sidecar that it would write for a gallery install: `rex.gallery.json`, in the drop-in folder, holding that entry and the index it came from.
Write it after the files are installed:

```sh
mise run ext:install   # the module and its browser module
mise run sidecar       # ~/.pi-pocket/extensions/rex.gallery.json
```

`mise run gallery-entry` writes the entry again for `HEAD`, with each file's size and SHA-256 at that commit: run it on the commit you deploy, before the sidecar, since the hashes have to be of the files that are out.
