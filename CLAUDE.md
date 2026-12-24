# Agent rules for this repo

## What this is
- Public (MIT) single-page offline browser tool for Opulo LumenPnP plates: PCB stands, cut-tape trays, OpenPnP starter project, placement map, from a `.kicad_pcb` and BOM. Details: README.md.
- Owner who approves changes: <!-- TODO -->
- CUI: none. Public repo: no customer boards or BOMs in commits or test data.

## Where things are
- `pnp_stand.html`: the GUI. `*_core.js`: logic with no DOM (Node-testable). `pnp_sheet.js`: print sheet. `fit_fiducials.js`: Node CLI.
- `test_core.js` and `tests/`: the checks below. Nothing in `tests/` is published.
- `vendor/jscad-modeling.min.js`: third-party (@jscad/modeling 2.12.5, MIT); never edit.
- `PLANNER_SCOPE.md`: scope for the rev 2 job planner.
- Also a submodule of kicad-design-automation at `pnp_stand/`: change it here, then bump the pointer there.

## How to build, run and check
- Run: open `pnp_stand.html` in a browser (`#demo` for a sample board). No build step.
- Check after every change (CI runs all of these; `live` doesn't move unless they pass):
  - `node test_core.js`: grid, stands, trays, closed meshes, README *Settings reference* vs code defaults. With `tests/fixtures/sample.kicad_pcb <out dir> tests/fixtures/sample-no-holes.kicad_pcb tests/fixtures/sample_bom.csv` it also covers board and BOM import and the OpenPnP project.
  - `node tests/golden.js`: everything exported for the sample board must equal `tests/golden/`. If a change is intended: `--update`, then review `git diff tests/golden` and commit it with the change.
  - `python3 -m unittest discover tests`: the exported merge script on a throwaway OpenPnP config.
  - `cd tests; npm ci; npx playwright install chromium; npm test`: the page in a browser, with only the files a hosted copy gets.
- Fixed a bug? Add the test that would have caught it. The fixtures are invented boards; keep it that way. Never regenerate `tests/fixtures/project-*.json` (they prove old project files still open): add a new one when the format changes.
- Deploy: a push to main that passes the tests moves the `live` branch (`.github/workflows/deploy.yml`), and hosted copies follow `live`. Never push to `live` by hand; to undo a release, revert it on main.
- Tool versions: Node 18+ (CLI and tests), Python 3 (OpenPnP merge script), OpenPnP 2.4.

## Rules
- Commit before every editing batch.
- Keep the core files DOM-free so Node can test them.
- A changed default must change the README *Settings reference* too (`test_core.js` checks they match).
- The OpenPnP merge script is the exported `merge_into_openpnp.py` (`--undo` steps back one run per call). It runs on the PnP host with OpenPnP closed; never run it against a live config without a backup and the owner's go.
- Keep README *Not verified yet* current: say what was tested on the machine and what wasn't.
