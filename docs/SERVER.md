# Running the Burrow server

The server is a small program that lives on one computer both of you can reach. It stores the
shared history of your notes, passes changes between you, and holds attachments. It does not
read your notes: it only forwards and stores opaque sync data.

It is one file plus a database folder. Only one of you needs to run it.

## 1. Build it (once)

You need Rust (installed in the main README). In this project folder:

```
cd server
cargo build --release
```

The program is then `server\target\release\burrow-server.exe` (Windows) or
`server/target/release/burrow-server` (Mac, Linux). You can copy that one file to any machine
of the same kind. The first build takes a few minutes.

## 2. Start it

Double-click `run-server.bat` in the `server` folder, or from a terminal:

```
set PORT=8787
set DATA_DIR=C:\burrow-data
server\target\release\burrow-server.exe
```

| Setting | Default | Meaning |
|---|---|---|
| `PORT` | `8787` | Port to listen on |
| `DATA_DIR` | `./data` | Where the database (`burrow.db`) and attachments live. Back this folder up. |

Check it: open `http://localhost:8787/health` in a browser. It should say `burrow-server ok`.

## 3. Choose where it runs

| Situation | Server address to type in Burrow |
|---|---|
| Both on the same home or office network | `http://<the server computer's local IP>:8787`, for example `http://192.168.1.20:8787`. Allow the port in Windows Firewall when asked. |
| Different places, using a VPN such as Tailscale or ZeroTier | `http://<the server's VPN address>:8787`. Traffic is already encrypted by the VPN. |
| Different places, over the internet | Put the server on a small cloud machine and put HTTPS in front of it (see below). Use `https://your-domain`. |

Find your local IP with `ipconfig` (Windows) and look for "IPv4 Address".

### HTTPS for internet use

The server speaks plain HTTP. Do not expose port 8787 directly to the internet, because notes
and tokens would travel unencrypted. Put a reverse proxy in front of it. With Caddy, which gets
certificates automatically, the whole config is:

```
your-domain.example {
    reverse_proxy localhost:8787
}
```

Cloudflare Tunnel and nginx work as well. WebSockets must be allowed (they are by default).

## 4. Pair the two of you

1. Person A: open Burrow > **Connect** > **Start a shared space**. Enter the server address and a name.
   Burrow uploads A's notes and shows an invite code.
2. Send A's code and the server address to person B (any chat is fine).
3. Person B: **Connect** > **Join with a code**.

A code works once and expires after 7 days. Only two people can be in a space. **New code** makes another.

## How syncing behaves

- Every note is merged character by character, so you can both type in the same note.
  Cursors and names show in each person's colour.
- Offline is fine. Edits are saved on your computer and merged when you reconnect.
- If both of you already had a note with the same name and different text before connecting,
  neither is overwritten: the joiner's version is kept as `Name (conflict <name>).md`.
- Renames and deletes sync. Delete notes **inside Burrow**. A note you delete in Explorer while
  Burrow is closed is restored from the shared history instead of being deleted for both.
- Edits made outside Burrow (for example in Obsidian) are picked up when you switch back to the
  app, and merged in.
- Attachments up to 25 MB sync as files.

## Chat

Messages, reactions, pins and read markers travel through the same ordered log as notes, so catching up after being offline works the same way. Photos, voice messages and files are stored in `DATA_DIR/blobs`. The server never fetches links: the sender's own computer builds link previews.

## Feed

Posts, comments, likes and stories use the same ordered log as chat, and their photos are stored in `DATA_DIR/blobs` like chat attachments. Stories disappear for your partner after 24 hours in the app, but they stay in the log so their author keeps an archive.

## Connected pet

Outfits, gifts and nudges are stored in the same ordered log as chat. Live commands (wave, sleep, come closer, "I am offline") are relayed to your partner and never stored, so a command sent while they are away is simply lost.

## Updating the server

Stop it, run `cargo build --release` in the `server` folder, and start it again. Your database and attachments in `DATA_DIR` are kept. Update the server before (or together with) the apps, since older servers do not know about chat.

## Mailbox rules and settings

The server forgets chat, posts, stories and nudges once every device has confirmed them (30 days by default). Deleting something erases it from the server at once. See `docs/STORAGE.md`, and `docs/DEPLOY.md` for the settings (`RETENTION_DAYS` and others) and free hosting.

## Known limits (version 1)

- **No end-to-end encryption yet.** Whoever runs the server can read the data in `DATA_DIR`.
  Run it yourselves, and use HTTPS or a VPN. End-to-end encryption is planned for later.
- If one of you renames a note at the very moment the other edits it offline, the old name can
  briefly reappear. Delete the stray copy.
- Chat history is never deleted by the server. To clear it, reset the space (below).
- Sign-in tokens are stored in the app. Disconnect on a shared computer.
- To reset everything, stop the server, delete `DATA_DIR`, and use **Disconnect** in both apps.
