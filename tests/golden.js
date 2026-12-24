// Compares everything the tool produces for the sample board with the copies in tests/golden/, so a change in the output
// is always a decision, never a surprise:
//   node tests/golden.js            compare; exit 1 and show the first lines that differ
//   node tests/golden.js --update   accept the current output (review `git diff tests/golden` before committing)
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const S = require('../pnp_stand_core.js'), T = require('../pnp_tray_core.js'), O = require('../pnp_openpnp_core.js');
const jscad = require('../vendor/jscad-modeling.min.js');
const read = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8');
const r = (v, d = 3) => +v.toFixed(d) + 0;

const m = S.buildMachine(S.PROFILES['v3.1']), ko = S.parseKeepouts(m, S.PROFILES['v3.1'].keepouts);
const solid = (g) => {
  const [a, b] = jscad.measurements.measureBoundingBox(g);
  return { size: a.map((v, i) => r(b[i] - v)), volume: r(jscad.measurements.measureVolume(g), 1) };
};
const standOut = (st, sp) => ({ num: st.num, ref: st.ref, bolts: st.bolts.map((b) => b.name), under: st.under, ...solid(S.standSolid(st, sp, jscad)) });

const out = {};
const layouts = {};
const board = S.importKicadPcb(read('sample.kicad_pcb'), 'sample'), noHoles = S.importKicadPcb(read('sample-no-holes.kicad_pcb'), 'sample-no-holes');
out['import.json'] = [board, noHoles].map((b) => ({ ...b, outline: b.outline.length }));
for (const [name, pcb, sp0, flip] of [['holes', board, {}, false], ['corners', noHoles, {}, false], ['bottom side up', board, { underClear: 3 }, true]]) {
  const sp = S.effectiveStand({ ...S.DEFAULT_STAND, ...sp0, pcbThick: pcb.thickness });
  const best = S.autoPlace(m, ko, pcb, sp, { prefer: 'camera', step: 1, rotations: [0, 90], flip }).best;
  layouts[name] = { place: best.place, cost: r(best.result.cost), notes: sp.notes, stands: best.result.stands.map((s) => standOut(s, sp)) };
  if (name === 'holes') layouts.main = { sp, best };
}
const { sp, best } = layouts.main; delete layouts.main;
out['stands.json'] = layouts;
out['stands.scad'] = S.scadSource(best.result.stands, sp, 'sample');

// trays, Opulo feeders and the OpenPnP project for them
const res = best.result, target = { x: best.place.cx, y: best.place.cy };
const obst = { rects: [{ ...res.rect, label: 'board' }], polys: res.stands.map((st) => ({ pts: S.standOutline(st), label: 'stand ' + st.num })) };
const lines = () => { const l = T.parseBom(read('sample_bom.csv')).lines; T.tapeFromBodies(l, O.bodiesOf(board)); return l; };
const h1 = S.findHole(m, 'b2'), h2 = S.findHole(m, 'F36'), turn = Math.PI / 360, dx = h2.x - h1.x, dy = h2.y - h1.y; // plates sit 0.5 deg off
const ref = { hole: 'b2', x: 100, y: 50, flipX: false, flipY: false, hole2: 'F36', x2: 100 + dx * Math.cos(turn) - dy * Math.sin(turn), y2: 50 + dx * Math.sin(turn) + dy * Math.cos(turn) };
{
  const l = lines(), tp = { ...T.DEFAULT_TRAY, holder: 'tray', boards: 2 }, p = T.plan(l, tp, sp, m, ko, obst, target);
  out['trays.csv'] = T.sectionsCsv(l, p.pk, p.pl);
  out['trays.json'] = p.pk.trays.map((t, i) => ({ num: t.num, bolts: p.pl[i].bolts.map((b) => b.name), ...solid(T.traySolid(t, p.pl[i], tp, sp, jscad)) }));
  const prj = O.project({ m, pcb: board, place: best.place, sp, lines: l, trays: p, tp, ref, plateZ: -20, notInTray: 'ignore' });
  for (const f of prj.files) out['openpnp-trays/' + f.name] = f.text;
}
{
  const l = lines(), tp = { ...T.DEFAULT_TRAY, holder: 'opulo', boards: 2 }, op = T.opuloPack(l, tp);
  const pl = T.placeOpulo(m, ko, op.feeders, obst, tp, target);
  out['opulo.csv'] = T.opuloCsv(l, op, pl);
  const prj = O.project({ m, pcb: board, place: best.place, sp, lines: l, opulo: { op, pl }, tp, ref, plateZ: -20, notInTray: 'place' });
  for (const f of prj.files) if (/feeders|job/.test(f.name)) out['openpnp-opulo/' + f.name] = f.text;
}

const dir = path.join(__dirname, 'golden'), text = (v) => (typeof v === 'string' ? v : JSON.stringify(v, null, 1) + '\n').replace(/\r\n/g, '\n');
const files = (d, p = '') => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(d, e.name), p + e.name + '/') : [p + e.name])) : []);
if (process.argv.includes('--update')) {
  fs.rmSync(dir, { recursive: true, force: true });
  for (const [n, v] of Object.entries(out)) { const f = path.join(dir, n); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text(v)); }
  console.log(`${Object.keys(out).length} files written to ${path.relative(root, dir)}; review them with git diff`);
} else {
  let bad = 0;
  for (const n of new Set([...Object.keys(out), ...files(dir)])) {
    const f = path.join(dir, n), was = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n').split('\n') : [], now = n in out ? text(out[n]).split('\n') : [];
    const i = was.length === now.length ? was.findIndex((x, k) => x !== now[k]) : Math.max(0, [...Array(Math.max(was.length, now.length)).keys()].find((k) => was[k] !== now[k]));
    if (i < 0) { console.log('ok   ' + n); continue; }
    bad++;
    console.error(`FAIL: ${n} changed at line ${i + 1}\n  was: ${was[i] ?? '(nothing)'}\n  now: ${now[i] ?? '(nothing)'}`);
  }
  if (bad) { console.error(`${bad} output(s) differ from tests/golden. If that is what you meant: node tests/golden.js --update, then check git diff.`); process.exitCode = 1; }
}
