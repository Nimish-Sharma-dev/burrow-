# Burrow

A shared notes vault, chat, feed and a desktop pet for two people. Built with Tauri 2 (Rust) and plain JavaScript.

**This is Part 7: storage. The server is now a mailbox, deletes really delete, and there is backup and restore. It builds on Part 6, the connected pet. Your partner's commands, nudges, presence, and cosmetics with gifts, on top of the calendar and feed (Part 5), chat (Part 4), sharing (Part 3), the vault (Part 2) and the desktop pet (Part 1).**

| Part | Contents | Status |
|---|---|---|
| 1 | Window shell, desktop pet, activity levels, swappable pets | done |
| 2 | Vault (Obsidian-style notes) | done |
| 3 | Relay server, pairing, live co-editing | done |
| 4 | Chat, voice messages, search | done |
| 5 | Calendar and Feed | done |
| 6 | Pet connection, nudges, cosmetics | done |
| 7 | Storage: mailbox server, real deletes, backup and restore | this folder |

## Set up on Windows (one time)

1. **Node.js** (LTS): https://nodejs.org
2. **Rust**: https://rustup.rs (accept the defaults)
3. **Microsoft C++ Build Tools**: https://visualstudio.microsoft.com/visual-cpp-build-tools/
   Tick **Desktop development with C++** in the installer.
4. **WebView2**: already included in Windows 10 (recent) and Windows 11.

Close and reopen your terminal after installing, then check:

```
node -v
cargo -V
```

## Run it

In this folder:

```
npm install
npm run tauri dev
```

The first run compiles Rust and takes a few minutes. Later runs are fast.
Your hamster appears near the bottom-right of your screen.

Build an installer: `npm run tauri build` (the .exe / .msi lands in `src-tauri/target/release/bundle`).

## Sharing with your partner

Burrow needs a small server that you can both reach. Build and start it first: **docs/SERVER.md** has the steps for Windows (build with `cargo build --release` inside the `server` folder, then run `server\run-server.bat`).

Then, in the app: **Connect** (link icon on the left). One of you chooses **Start a shared space** and sends the other an invite code and the server address. The other chooses **Join with a code**.

After that, notes, folders and attachments stay in step. Edit the same note at the same time and you will see each other's cursors. The status bar shows whether your partner is online, and a coloured dot appears on the tab of the note they have open.

## Storage and backups

Your notes, chat, feed and photos live on **your devices**. The server only holds things until every device has them, then forgets them (after 30 days by default), so a free host is enough and nothing depends on it. Deleting a message or post erases it from the server at once.

Open **Connect**, then **Storage and backup**:

- **See what the server holds** and whether each device has everything.
- **Create a backup**: a zip of your notes, files, chat, feed and the photos and voice messages saved on this computer. Copy it to OneDrive or Google Drive now and then.
- **Restore from a backup**: how a new computer or phone gets old history, since the server forgets it. It only adds what is missing and never overwrites.

The file list marks notes that have not reached the server yet with a small dot. Read **docs/STORAGE.md** for what lives where and the measured numbers, and **docs/DEPLOY.md** for free hosting.

**Update the server again:** `cargo build --release` in `server`. Older apps still work with the new server, but the storage panel needs the new one.

## The connected pet

Open **Pet**. Once you are connected, your pet and your partner's pet are linked.

**What your partner can do to your pet** (you decide, in *Connected pet*):

| Setting | Effect |
|---|---|
| Do not disturb | Nothing reaches your pet: no commands, nudges or gifts. They wait in your inbox. It always wins over every other setting. Switch it on in the Pet page or by right-clicking the pet, for an hour or until you turn it off |
| Let my partner make my pet wave, sleep and walk | Short animations: wave, cheer, sleep, walk. On by default |
| Let my partner call my pet to my cursor | **Come closer** walks your pet to your mouse pointer, **Send home** takes it back to where you put it. Off by default |
| My pet reflects my partner | Your pet naps when they are offline, waves when they come back, and types while they write in chat or a note. A task they tick makes your pet cheer |

Your partner's buttons are greyed out, with the reason, when you have switched something off.

**Nudges.** Your partner can nudge you from the Pet page, from a chat message's menu (*Nudge about this*), or from a note (command palette: *Nudge my partner about this paragraph*). Your pet pops up with a speech bubble. Click it and Burrow opens on that exact message, or on the note with that paragraph selected. Nudges sent while you were away wait for you.

**Wardrobe.** Hats, glasses, neck items, a held prop and body skins. Try things on in the live preview. Your partner sees your outfit on their *Your partner's pet* card. Extras appear automatically: a night cap while your pet sleeps and a party hat when it celebrates (switch off with *Mood items*).

**Gifts.** *Send a gift* in the wardrobe. Your partner's pet announces it, and they choose *Accept and wear*, *Accept* or *No thanks*.

Making your own pet support outfits: see `docs/PET_PACKS.md` (anchors).

**Update the server again** (`cargo build --release` in `server`): the connected pet needs it.

Run `npm test` for the quick rule checks (consent, do-not-disturb, rate limiting, where the pet walks).

## Calendar

Open **Calendar** (calendar icon). Every note appears on the day it was created, and a note can be pinned to another day. Both of you see the same dates and the same author for each note.

| Do this | How |
|---|---|
| Pick a day | Click it, or use the arrow keys |
| Daily note | **Create daily note** in the day panel, or double-click a day. It is saved as `Daily/2026-12-05.md`. Also in the command palette: **Open today's note** |
| Reminder | Type it in the day panel, with an optional time. It is stored as a checklist line: `- [ ] Call the dentist @2026-12-05 09:30` |
| Reminders anywhere | Write that same `@date` line in any note and it shows on the calendar |
| Tick a reminder | The checkbox in the day panel (it edits the note) |
| Pin a note to a day | **Pin a note here** in the day panel. This adds `date: 2026-12-05` to the note's properties |
| Timeline | The **Timeline** tab lists notes newest first (Today, Yesterday, This week...) with filters for tag and author |

When a reminder is due (date-only reminders at 9:00), your pet pops up with the nudge. Click the pet and Burrow opens on that day. Because reminders live in notes, a reminder in a shared note nudges both of you.

A `---` block at the top of a note (date, tags and so on) shows as a tidy properties row in Live Preview. Click it to edit the text.

## Feed

Open **Feed** (the four squares icon). It is a private Instagram for the two of you.

| Do this | How |
|---|---|
| Post | **New post**: choose or drop one or more photos, add a caption. Hashtags are searchable |
| Like, comment | The heart (or double-click a photo) and the comment box under each post |
| Edit or delete | The three dots on your own posts |
| Story | **Add story**: a photo or a text card with a colour. It lasts 24 hours |
| Watch a story | Click the ring at the top. Click the sides or use the arrow keys to move, Space to pause, Esc to close |
| Reply to a story | Type in the box at the bottom. The reply arrives in chat with the story attached |
| See who watched yours | Open your story: "Seen by Bob at 4:06 PM" |
| Profiles | The **Profiles** tab shows each person's posts as a grid. Yours also has the **story archive** with everything that expired |

The Feed icon shows how many new posts and stories you have not seen. **Ctrl+K** now searches captions and comments too (`in:feed`).

**Update the server again.** Run `cargo build --release` in the `server` folder and restart it. The feed needs the new version.

## Chat

Open **Chat** (speech bubble on the left) once you are connected. Everything is saved on your computer, so you can read and search old messages offline, and messages you write while offline send when you reconnect.

| Do this | How |
|---|---|
| Send | Type and press **Enter** (Shift+Enter for a new line) |
| Reply | Hover a message, then the arrow. Click a quote to jump to the original |
| React | Hover, then the smiley. Click a reaction to add or remove yours |
| Edit or delete your message | The three dots, or press **Up** in an empty box to edit your last one |
| Pin | The three dots > Pin. See pins with the pin icon at the top |
| Photos and files | The paperclip, paste an image, or drag files into the chat. Images get a thumbnail, files up to 25 MB |
| Voice message | The microphone: tap to record, then **Send** or **Cancel**. The recipient sees a waveform, can scrub it, and play at 1x, 1.5x or 2x |
| Share a note | The note icon: the other person gets a card that opens the note |
| Links | Paste a link and a preview card is added (your computer fetches it, not the server) |
| Save a message into a note | The three dots > Save to a note |
| See everything shared | The picture icon: Photos, Voice, Files and Links, with a full-screen photo viewer |
| Search this chat | The magnifier: words plus From, Has and date filters |
| Search everything | **Ctrl+K** from anywhere: notes, chat and files together. Filters: `from:me`, `has:photo`, `has:voice`, `has:link`, `before:2026-12-01`, `in:chat` |

You can see when your partner is typing and when they have read your message ("Seen"). The Chat icon shows how many messages you have not read.

The first time you record, Windows asks for microphone access. If nothing happens, check Settings > Privacy & security > Microphone and allow desktop apps.

**Update the server too.** Chat needs the new server program: stop the old one, run `cargo build --release` in the `server` folder again, and start it (your existing data is kept).

## Using the vault

Your vault is a normal folder (default: `Documents\Burrow Vault`). It opens with two example notes. Change the folder any time: Ctrl+P > **Change vault folder**.

| Do this | How |
|---|---|
| New note / folder | Buttons above the file list, or **Ctrl+N** |
| Jump to a note | **Ctrl+O** (type a name; it offers to create it if missing) |
| Every command | **Ctrl+P** |
| Link notes | Type `[[` and pick a note. `[[Note#Heading]]` and `[[Note\|shown text]]` work |
| Tags | Write `#idea` anywhere. Click one to search it |
| Images and files | Paste or drop them into a note. They are saved in `attachments/` |
| Live preview / raw Markdown | **Ctrl+E** |
| Checklist, bold, italic | **Ctrl+Enter**, **Ctrl+B**, **Ctrl+I** |
| Split into two panes | **Ctrl+\\**, or right-click a tab > Move to other pane |
| Rename a note | Edit its title at the top (links in other notes update) or press **F2** |
| Search all notes | **Ctrl+Shift+F** (or the Search tab). Start with `#` to find a tag |
| Earlier versions | Clock button above the note |
| Graph of links | Ctrl+P > **Open graph view** |
| Tables | Write a Markdown table and it becomes a grid. Click a cell to edit it, **Tab** for the next cell, **+ Row** / **+ Column** below it, **Edit as text** for the source |
| Drag and drop | Drag notes between folders, drag a note into another note to insert a link, drag tabs to reorder them or to the right edge to split, drag files from Windows into a note or a folder |

Deleted notes go to `.burrow/trash` inside the vault, and earlier versions are kept in `.burrow/history`. Both are hidden folders. Notes save automatically as you type, and the app re-reads the folder when you switch back to it, so edits made in Obsidian show up here.

## Using the pet

- **Drag** it anywhere. It remembers where you left it, per monitor.
- **Click** it: it cheers, and the Burrow window unfolds out of it.
- **Right-click** it: open, nap, activity level, keep-on-top, quit.
- **Window dots:** red and yellow fold the window back into the pet (Burrow keeps running as the pet). Green maximises. To quit completely, right-click the pet > Quit Burrow.
- **Pet page** in the app: try every animation, set Calm / Normal / Lively, size, reduce motion, and pick a different pet.

## Swapping the pet

Pets are folders. Use **Pet > Open pets folder**, drop a pack folder in, press **Reload**, and select it.
A starting point is in `pets-template/my-pet`. Format: `docs/PET_PACKS.md`.

## Project layout

```
index.html / pet.html        the two windows
src/app/                     main window (shell, Pet page)
src/app/vault/               the vault: editor, index, explorer, panes, search, graph
src/app/sync/                sharing: sync engine, Connect page
src/app/chat/                chat: store, view, voice recorder
src/app/calendar/            calendar view, reminders
src/app/feed/                feed: store, view (posts, stories, profiles)
src/app/petlink/             connected pet: store, bridge to the pet window, Pet page sections
src/shared/cosmetics.js      hats, glasses, scarves, props and skins (drawn as SVG)
src/shared/petlogic.js       the consent and do-not-disturb rules (tested)
tests/                       unit tests
src/app/notes-api.js         helpers that edit notes from code (daily notes, reminders, pinned dates)
src/app/search.js            Ctrl+K search across notes, chat and files
server/                      the relay server (Rust, separate program)
src/pet/                     desktop pet (behaviour, menu, dragging)
src/shared/                  settings, pet pack loader, sprite renderer, animations
public/pets/hamster/         the bundled pet
src-tauri/src/lib.rs         Rust: pet pack loading, pets folder, quit
src-tauri/src/vault.rs       Rust: vault files, history, trash, attachments
src-tauri/src/linkpreview.rs Rust: link previews for chat
tools/                       scripts that cut the hamster sheet into poses
```

Rename the app any time in `src-tauri/tauri.conf.json` (`productName`, `identifier`).
