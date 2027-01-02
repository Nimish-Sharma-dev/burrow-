# Test results

Date 2027-01-01 (Windows)

## Summary

The automated functional checks passed. The desktop application launched successfully from a temporary copy with a path that contains no apostrophe. Manual interaction with the native windows was not verified.

## Results

| Check | Result |
| --- | --- |
| `npm install` | Passed. npm reported two dependency advisories (one moderate and one critical). No dependency changes were made. |
| `npm test` | Passed, 20 of 20. |
| `npm run build` | Passed. Vite warned about mixed static/dynamic imports and a JavaScript chunk over 500 kB. |
| `cargo build --release` in `server` | Passed. Rust warned that the `User.name` field is unused. |
| `npm run tauri dev` | Initial build failed because the Windows resource compiler could not resolve the icon path containing an apostrophe. Retried from a temporary copy of the same source in a path without an apostrophe. The build completed and the Burrow Pet window process was responsive. |
| `storage_e2e.py` | Passed, 27 of 27. Checked device sync, offline edits, backup and restore. No browser errors were recorded. |
| `stores_smoke.py` | Passed, 11 of 11. Checked feed and pet synchronization and persistence. No page errors were recorded. |
| `mailbox_test.mjs` | Passed, 15 of 15. Checked delivery confirmation, pruning and resynchronization. Node printed an experimental SQLite warning. |
| `bench.py` | Completed successfully. Measurements are below. |

## Browser test setup

Installed Playwright and Chromium in a temporary test environment. Ran the documented browser harness against Vite and a fresh relay data directory for each test. The test scripts were copied to the temporary directory and their Unix-style data paths were adjusted for Windows. The harness substitutes for native file commands, so these tests do not establish that every native desktop interaction works.

## Benchmark observations

- 3,000 typed characters produced 79,925 bytes of server document payload across 3,011 rows.
- 2,000 messages produced 510,890 bytes of server payload, about 255 bytes per message.
- Twenty 200 KB files occupied 4,096,000 bytes of server blob storage.
- After deletion, the benchmark reported no remaining secret text or deleted file messages on the server.

These are measurements from this run and may vary by environment.

## Scope and changes

No application code was changed. The temporary desktop and relay processes were stopped after testing. Native window interactions, microphone recording and real two-computer use remain unverified.

## Follow-up fixes

### Windows build path

Fixed the resource compiler failure for workspace paths containing apostrophes. The Windows build copies the icon to a temporary path without apostrophes before compiling the resource. If the temporary directory also contains an apostrophe, the build reports that limitation.

Retested `npm run tauri dev` in the original workspace. The build completed and the Burrow Pet window was responsive.

### Frontend build warnings

Removed two ineffective dynamic imports on the Connect and Chat pages. The frontend build and 20 unit checks passed. Storage and feed/pet browser checks passed again (27/27 and 11/11).

Split the editor and Markdown parser dependencies into separate production chunks. The largest generated JavaScript chunk fell from about 923 kB to 370 kB. The production preview loaded both pages without errors using a simulated Tauri bridge.

The relay's unused `User.name` compiler warning remains. No functional failure was observed from it.

## Full build and end-to-end run

Date 2027-01-02 (Windows)

| Check | Result |
| --- | --- |
| `npm test` | Passed, 20 of 20. |
| `npm run tauri build -- --no-bundle` | Passed. Built the optimized Windows executable. |
| `cargo build --release` in `server` | Passed. The unused `User.name` warning remains. |
| Release executable launch | Passed. `Burrow Pet` opened and responded. |
| `mailbox_test.mjs` | Passed, 15 of 15. |
| `storage_e2e.py` | Passed, 28 of 28, including a new-device backup and restore flow. |
| `stores_smoke.py` | Passed, 11 of 11, including feed and connected-pet operations. |
| `bench.py` | Completed successfully. Results were consistent with the earlier measurements. |

The standard `npm run tauri build` compiled `burrow.exe`, then timed out while downloading WiX for MSI packaging. An NSIS packaging attempt also timed out downloading its packaging tools. The executable build passed when run with `--no-bundle`. Installer packages were not produced.

The storage end-to-end check now waits for the server to prune confirmed chat before testing a new device. This avoids a timing dependent assertion while retaining all app behavior and features. A final run used fresh server data for every scenario and passed every assertion.

## Pet page and context menu

Date 2027-01-02 (Windows)

- Removed the wardrobe category tabs, item grid, and mood toggle from the Pet page. The supported choices are listed in `docs/FEATURES.md`. Existing outfit rendering, incoming gift decisions, and sending gifts remain available.
- Limited the pet right-click menu to the window height and enabled scrolling when it does not fit. Verified in a 260 px test window that scrolling reaches **Quit Burrow**.
- Kept the existing color values unchanged.
- `npm test`: 20 passed.
- `npm run build`: passed.
- `cargo check` for the Tauri app and relay: passed.
- `npm run tauri build -- --no-bundle`: passed.
