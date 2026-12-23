# Agent rules for this repo

## What this is
- Public (MIT) single-page offline browser tool for Opulo LumenPnP plates: PCB stands, cut-tape trays, OpenPnP starter project, placement map, from a `.kicad_pcb` and BOM. Details: README.md.
- Owner who approves changes: <!-- TODO -->
- CUI: none. Public repo: no customer boards or BOMs in commits or test data.

## Where things are
- `pnp_stand.html`: the GUI. `*_core.js`: logic with no DOM (Node-testable). `pnp_sheet.js`: print sheet. `fit_fiducials.js`: Node CLI.
- `vendor/jscad-modeling.min.js`: third-party (@jscad/modeling 2.12.5, MIT); never edit.
- `PLANNER_SCOPE.md`: scope for the rev 2 job planner.
- Also a submodule of kicad-design-automation at `pnp_stand/`: change it here, then bump the pointer there.

## How to build, run and check
- Run: open `pnp_stand.html` in a browser (`#demo` for a sample board). No build step.
- Check after every change: `node test_core.js` (no arguments: grid, stands, trays, closed meshes, README *Settings reference* vs code defaults). Pass `[board.kicad_pcb] [out_dir] [corner board] [bom.csv]` to also cover board import, the OpenPnP project and BOM import. <!-- TODO owner: which reference boards to pass -->
- Deploy: a push to main that passes the tests moves the `live` branch (`.github/workflows/deploy.yml`), and hosted copies follow `live`. Never push to `live` by hand; to undo a release, revert it on main.
- Tool versions: Node 18+ (CLI and tests), Python 3 (OpenPnP merge script), OpenPnP 2.4.

## Rules
- Commit before every editing batch.
- Keep the core files DOM-free so Node can test them.
- A changed default must change the README *Settings reference* too (`test_core.js` checks they match).
- The OpenPnP merge script is the exported `merge_into_openpnp.py` (`--undo` steps back one run per call). It runs on the PnP host with OpenPnP closed; never run it against a live config without a backup and the owner's go.
- Keep README *Not verified yet* current: say what was tested on the machine and what wasn't.
