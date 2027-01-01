# Hosting the server for free

The server is one small program (`burrow-server`). With the mailbox rules it needs very little space, so most
free hosts are enough. **I could not test any of these hosts from here**, so treat the steps as a guide and check each
provider's current terms before relying on them.

## Options

| Option | Good | Watch out |
|---|---|---|
| **Oracle Cloud Always Free** (small ARM server) | Runs this program unchanged. Generous space and bandwidth | Signup asks for a phone number and a card (not charged within the free limits). Servers that stay very idle can be stopped, so check Oracle's current rules |
| **Your own always-on computer** (old PC, Raspberry Pi) with **Tailscale** (free for personal use) | Nothing to sign up for with a host. Traffic is encrypted by the VPN | Both of you must be on Tailscale. It only works while that computer is on |
| **Supabase** | Managed database and storage | This server does not run there. It would need a rewrite of the sync layer. The free plan pauses projects after a week of inactivity and has no automatic backups |
| **Cloudflare R2** | Free media storage | Usage beyond the free amount is billed with no hard cap, so it needs a card and care |

My pick is Oracle with this server, or your own computer with Tailscale.

## Steps for a Linux server (Oracle or any VM)

1. Create the server with Ubuntu. Open ports 80 and 443 in the provider's firewall (on Oracle: the network security list) and on the machine (`sudo ufw allow 80,443/tcp`).
2. Install Rust, then build:
   ```
   sudo apt update && sudo apt install -y build-essential git
   curl https://sh.rustup.rs -sSf | sh
   # copy the burrow "server" folder to the machine, then:
   cd server && cargo build --release
   ```
3. Run it as a service. Create `/etc/systemd/system/burrow.service`:
   ```
   [Unit]
   Description=Burrow server
   After=network.target

   [Service]
   User=ubuntu
   WorkingDirectory=/home/ubuntu/server
   Environment=PORT=8787
   Environment=DATA_DIR=/home/ubuntu/burrow-data
   Environment=RETENTION_DAYS=30
   ExecStart=/home/ubuntu/server/target/release/burrow-server
   Restart=always

   [Install]
   WantedBy=multi-user.target
   ```
   Then `sudo systemctl enable --now burrow`.
4. Add HTTPS. Get a free name (for example from DuckDNS) pointing at the server, install Caddy, and use a `Caddyfile`:
   ```
   your-name.duckdns.org {
       reverse_proxy localhost:8787
   }
   ```
5. In the app, use `https://your-name.duckdns.org` as the server address.

## Backing up the server

The server is not your only copy, but a nightly copy is cheap. Copy the database with SQLite's own backup, not by
copying the live file:

```
sqlite3 /home/ubuntu/burrow-data/burrow.db ".backup /home/ubuntu/burrow-backup.db"
```

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `RETENTION_DAYS` | 30 | Days after every device has confirmed before chat, posts and nudges are forgotten. `0` forgets as soon as everyone has them |
| `DEVICE_TTL_DAYS` | 60 | A device unseen this long stops holding things back |
| `BLOB_GRACE_SECS` | 86400 | Uploads nothing refers to are removed after this long |
| `PRUNE_EVERY_SECS` | 600 | How often the server tidies up |
| `PORT`, `DATA_DIR` | 8787, `./data` | As before |
