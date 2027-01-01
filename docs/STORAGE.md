# Where your data lives

**Short version:** everything lives on your own devices. The server is a mailbox that holds things only until
every device has confirmed it, so a free host is enough and your history does not depend on it.

## What is stored where

| Data | On each of your devices | On the server |
|---|---|---|
| Notes | Plain `.md` files in your vault folder (open them in any editor). A hidden `.burrow` folder keeps 60 earlier versions per note and a 30-day trash | A compact copy of each note, kept so a new device can join. Small: 3,000 typed characters leave about 6.6 KB |
| Note attachments | Files in your vault | The files, kept so a new device can join |
| Chat, feed, stories, nudges, gifts | The full history, in the app's local storage | Only what some device has not confirmed yet. Forgotten once all have it (see below) |
| Photos, voice messages, files in chat | A copy saved on every device the moment it arrives | Removed once no remaining message refers to it |
| Settings and sign-in | Local to the device | Your sign-in token (hashed) |

## The mailbox rules

1. Every device tells the server how far it has **safely saved** (after writing to disk, and after downloading the photos and files in those messages).
2. The server forgets chat, posts, stories, nudges and renames once **every active device** has confirmed them and they are older than the retention time (`RETENTION_DAYS`, 30 by default).
3. **Deleting really deletes.** Deleting a message, post, comment or story erases its earlier records from the server at once. The photos in it are removed the next time the server tidies up uploads (after a 24-hour grace).
4. A device that has not been seen for 60 days stops holding things back. If it comes back, the server tells it to catch up from the start and it merges what it finds.
5. A **new device** gets your notes and anything not yet forgotten. For older chat history, photos and voice messages, restore a **backup** made on an existing device (Connect, Storage and backup).

## Measured growth (from the test suite)

| What | Server | A device |
|---|---|---|
| 3,000 characters typed one at a time into one note | 200 small rows, 6.6 KB, because the app folds updates into a snapshot | 41 KB of note state (all notes) |
| 2,000 chat messages | 255 bytes each, 510 KB total while waiting for a device. 0 once everyone has them (with `RETENTION_DAYS=0`) | 579 KB of chat state, about 290 bytes each |
| Twenty 200 KB files | 4.1 MB while waiting | 4.1 MB of saved copies |
| Server database file | 5.0 MB before housekeeping, 0.9 MB after, for about 0.5 MB of content | |

Text is tiny. Photos, voice messages and videos are the only thing that matters for space.

## Staying safe

Free hosting is fine because the server is not your only copy. You have at least one copy per device. For a real
safety net, make a **backup** now and then (Connect, Storage and backup) and copy the zip to OneDrive or Google Drive.
A backup holds your notes, files, chat, feed and the photos and voice messages saved on that device. Restoring never
overwrites what a device already has.

Things that can still lose data, and what to do:

- **Both devices lost at once, with no backup.** Keep a backup.
- **Deleting a note by mistake.** It sits in `.burrow/trash` for 30 days, and the partner's copy goes to their trash, not straight to oblivion.
- **A device offline for more than the retention time.** It catches up from what remains and may miss old, forgotten chat. Restore a backup to fill the gap.
- **Server disk lost.** Your devices keep everything. Start a new server, disconnect and reconnect, and notes sync back up.

## Limits and what is not done yet

- Chat history is saved as one block per device. That is fine into the tens of thousands of messages. A database with search and paging is the next step, and is needed for phones anyway.
- Photos and files are all downloaded when they arrive, with no "thumbnails only" mode yet.
- Nothing is encrypted on the server yet (end-to-end encryption is planned). Use HTTPS or a VPN.
- Phone apps are not built. The app's screens are web pages, so an installable web app is the likely route. Note that iPhones may clear a web app's storage if it is unused for about a week, so a phone needs the backup and mailbox safety net.
