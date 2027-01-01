# End-to-end tests

These drive the real server and real browser pages (with a stand-in for the Rust file commands).
They need Node 22, Python 3 with `playwright` (and its Chromium), and a built server.

```
cd server && cargo build --release && cd ..
npm install
cp tests/e2e/harness.html vtest.html        # the page the tests load (delete it afterwards)
npx vite --port 1420 &                      # serves the app on :1420
```

Start a fresh server for each test, with these settings for the storage tests:

```
DATA_DIR=/tmp/st_data PORT=8787 RETENTION_DAYS=0 PRUNE_EVERY_SECS=1 BLOB_GRACE_SECS=1 server/target/release/burrow-server
python3 tests/e2e/storage_e2e.py            # DATA dir inside the script is /tmp/st_data
```

| File | What it checks |
|---|---|
| `mailbox_test.mjs` | Server only: confirmations, pruning, real deletes, resync, usage report (use `DATA_DIR=/tmp/mb_data`) |
| `storage_e2e.py` | Two devices and a brand new one: the server forgets what everyone has, nothing is lost locally, backup and restore |
| `stores_smoke.py` | Feed and pet: posts, stories, outfits, gifts, nudges, erase on delete (use `DATA_DIR=/tmp/sm_data`, default settings) |
| `bench.py` | Measures how much space notes, chat and files use (use `DATA_DIR=/tmp/bench_data`) |

The paths at the top of each script show which data folder it expects.
