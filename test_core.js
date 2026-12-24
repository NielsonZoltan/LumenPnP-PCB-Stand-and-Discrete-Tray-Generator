// Smoke test for pnp_stand_core.js + pnp_tray_core.js:
//   node tools/pnp_stand/test_core.js [board.kicad_pcb] [out_dir] [corner board.kicad_pcb] [bom.csv]
// (+ pnp_openpnp_core.js: DigiKey order import and the OpenPnP project, on the corner board if it has placements)
// Checks the grid against the caliper readings, imports a board, auto-places it, writes STL + SCAD.
'use strict';
const fs = require('fs');
const path = require('path');
const S = require('./pnp_stand_core.js');
const jscad = require('./vendor/jscad-modeling.min.js');

function openEdgesOf(b) { // edges not shared by exactly two triangles (0 = closed mesh)
  const dv = new DataView(b), n = dv.getUint32(80, true), e = new Map();
  const K = (o) => [0, 1, 2].map((i) => dv.getFloat32(o + 4 * i, true).toFixed(4)).join();
  for (let t = 0; t < n; t++) {
    const o = 84 + t * 50 + 12, v = [K(o), K(o + 12), K(o + 24)];
    for (let i = 0; i < 3; i++) { const a = v[i], c = v[(i + 1) % 3], k = a < c ? a + '|' + c : c + '|' + a; e.set(k, (e.get(k) || 0) + 1); }
  }
  return [...e.values()].filter((c) => c !== 2).length;
}
const assert = (c, msg) => { if (!c) { console.error('FAIL: ' + msg); process.exitCode = 1; } else console.log('ok   ' + msg); };

const prof = S.PROFILES['v3.1'];
const m = S.buildMachine(prof);
const ko = S.parseKeepouts(m, prof.keepouts);
assert(m.nRows === 39 && m.nCols === 7, `grid 39 rows x 7 letters (got ${m.nRows} x ${m.nCols})`);
const H = (n) => S.findHole(m, n);
assert(H('c1').exists && H('e1').exists && !H('d1').exists && H('b2').exists, 'checkerboard: c1, e1, b2 are holes, d1 is not');
assert(Math.abs(Math.hypot(H('b2').x - H('c3').x, H('b2').y - H('c3').y) - 21.213) < 1e-3, 'diagonal neighbour 21.2 mm (caliper 21.08)');
assert(Math.abs(H('b2').x - H('b4').x) === 30, 'same letter two rows apart 30 mm (caliper 30.3)');
assert(Math.abs(H('G1').y - H('g1').y) === 30, 'upper G sits 30 mm from lower g across the seam');
assert(H('A1').y > H('G1').y, 'upper plate: A at the rear edge');
assert(ko.errors.length === 0 && ko.camera && ko.camera.x === 300, 'camera keep-out at row 20 (x = 300)');

const file = process.argv[2];
const outDir = process.argv[3] || path.join(require('os').tmpdir(), 'pnp_stand_test');
let pcb;
if (file) {
  pcb = S.importKicadPcb(fs.readFileSync(file, 'utf8'), path.basename(file));
  console.log(`board ${pcb.name}: ${pcb.W} x ${pcb.H} mm, holes:`, pcb.holes.map((h) => `${h.ref}@(${h.u},${h.v}) d${h.d}${h.use ? ' *' : ''}`).join('  '));
} else {
  pcb = S.rectPcb(80, 60, [
    { ref: 'H1', u: 4, v: 4, d: 3.2, use: true }, { ref: 'H2', u: 76, v: 4, d: 3.2, use: true },
    { ref: 'H3', u: 76, v: 56, d: 3.2, use: true }, { ref: 'H4', u: 4, v: 56, d: 3.2, use: true }]);
}
const sp = S.effectiveStand({ ...S.DEFAULT_STAND, pcbThick: pcb.thickness || 1.6 });
if (file) assert(pcb.thickness > 0, `board thickness read from the file (${pcb.thickness} mm)`);
assert(Math.abs(sp.pinLen - (sp.pcbThick + sp.pinAbove)) < 1e-9, `pin length = thickness + ${sp.pinAbove} (${sp.pinLen.toFixed(2)} mm)`);
{ // second pass of a double-sided board: 4 mm parts under it
  const e = S.effectiveStand({ ...S.DEFAULT_STAND, underClear: 4, height: 5 });
  assert(e.stepH === 4.5 && e.height === 7 && e.notes.filter((n) => /raised/.test(n)).length === 2 && e.notes.some((n) => /sticks out/.test(n)),
    'under-board clearance raises step-up to 4.5 and height to 7 (and says the nut no longer fits)');
  // flip mirrors u: a hole at the lower-left lands at the lower-right when bottom side up
  const pl = { cx: 100, cy: 60, rot: 0 };
  const a = S.toMachine(pcb, pl, 0, 0), b = S.toMachine(pcb, { ...pl, flip: true }, 0, 0);
  assert(Math.abs(b.x - (a.x + pcb.W)) < 1e-9 && b.y === a.y, 'flip mirrors the board about its vertical axis');
}
const t0 = Date.now();
const res = S.autoPlace(m, ko, pcb, sp, { prefer: 'camera', rotations: [0, 90, 180, 270], step: 1 });
console.log(`autoPlace: tried ${res.tried} positions in ${Date.now() - t0} ms`);
assert(!!res.best, 'auto-place found a position ' + (res.reason || ''));
if (res.best) {
  const { place, result } = res.best;
  console.log(`  centre (${place.cx.toFixed(1)}, ${place.cy.toFixed(1)}) rot ${place.rot}, cost ${result.cost.toFixed(1)}`);
  for (const st of result.stands) console.log(`  ${st.ref}: bolts ${st.bolts.map((b) => b.name).join(' + ')}, under PCB ${st.under}`);
  const used = result.stands.flatMap((s) => s.bolts.map((b) => b.name));
  assert(new Set(used).size === used.length, 'no grid hole used twice');
  assert(!S.evaluate(m, ko, pcb, { cx: 300, cy: 60, rot: 0 }, sp).ok, 'placement over the camera is rejected');
  const geoms = S.printLayout(result.stands, sp, jscad);
  const buf = S.stlBinary(geoms, jscad);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'stands.stl'), Buffer.from(buf));
  fs.writeFileSync(path.join(outDir, 'stands.scad'), S.scadSource(result.stands, sp, pcb.name));
  const bb = jscad.measurements.measureBoundingBox(geoms[0]);
  const vol = jscad.measurements.measureVolume(geoms[0]);
  console.log(`  S1 bbox ${bb[0].map((v) => v.toFixed(1))} .. ${bb[1].map((v) => v.toFixed(1))}, volume ${vol.toFixed(0)} mm^3, STL ${buf.byteLength} bytes`);
  assert(Math.abs(bb[1][2] - (sp.height + sp.pinLen)) < 0.01, 'stand height + pin length');
  assert(vol > 0, 'solid has positive volume');
  assert(result.stands.map((s) => s.num).join() === result.stands.map((s, i) => i + 1).join(), 'stands numbered 1..n');
  assert(result.stands.every((s) => S.labelFace(s, sp)), 'every stand has room for its number');
  { // floor under the nut: probe straight down the first bolt axis, off the bolt hole but inside the hex pocket
    const st = result.stands[0], g = S.standSolid(st, sp, jscad), D = S.derived(sp, st.d);
    const r = (sp.boltD / 2 + D.pocketR * 0.8) / 2; // between the bolt hole and the pocket wall
    const polys = jscad.geometries.geom3.toPolygons(g);
    let topOfFloor = -Infinity; // highest horizontal face (normal up) under the probe point (r, 0), below the body top
    for (const p of polys) {
      const v = p.vertices, n = jscad.maths.vec3.normalize([0, 0, 0], jscad.maths.vec3.cross([0, 0, 0], jscad.maths.vec3.subtract([0, 0, 0], v[1], v[0]), jscad.maths.vec3.subtract([0, 0, 0], v[2], v[0])));
      if (n[2] < 0.999) continue;
      let inside = false; // 2D point-in-polygon at (r, 0)
      for (let i = 0, j = v.length - 1; i < v.length; j = i++) if ((v[i][1] > 0) !== (v[j][1] > 0) && r < ((v[j][0] - v[i][0]) * (0 - v[i][1])) / (v[j][1] - v[i][1]) + v[i][0]) inside = !inside;
      if (inside && v[0][2] < S.bodyTop(sp) - 0.01) topOfFloor = Math.max(topOfFloor, v[0][2]);
    }
    assert(Math.abs(topOfFloor - sp.pocketFloor) < 0.01, `plastic under the nut = ${topOfFloor.toFixed(2)} mm (set ${sp.pocketFloor})`);
    // nut height: the default nut fits the default pocket; a nut 1 mm taller than the pocket is reported as sticking out
    const pocketDepth = S.bodyTop(sp) - sp.pocketFloor, tallNut = +(pocketDepth + 1).toFixed(2);
    const fits = !sp.notes.some((n) => /sticks out/.test(n)), tall = S.effectiveStand({ ...S.DEFAULT_STAND, nutH: tallNut }).notes.some((n) => /sticks out/.test(n));
    assert(fits && tall && Object.values(S.BOLT_PRESETS).every((b) => b.boltD > 0 && b.nutAF > b.boltD && b.nutH > 0), `nut height checked against the pocket (${sp.nutH} mm fits the ${pocketDepth.toFixed(2)} mm pocket, ${tallNut} mm reported); ${Object.keys(S.BOLT_PRESETS).length} bolt presets`);
  }
  // each stand on its own is a closed mesh (every edge shared by exactly 2 triangles), so the slicer needs no repair
  const perStand = result.stands.map((st) => S.stlBinary(S.printLayout([st], sp, jscad), jscad));
  const open = perStand.map(openEdgesOf);
  assert(open.every((c) => c === 0), `every stand STL is closed (open edges per stand: ${open.join(', ')})`);
  const zip = S.zipStore(perStand.map((b, i) => ({ name: `stands/${result.stands[i].num}_${result.stands[i].ref}.stl`, data: new Uint8Array(b) })));
  fs.writeFileSync(path.join(outDir, 'stands.zip'), Buffer.from(zip));
  assert(new DataView(zip.buffer).getUint32(zip.length - 22, true) === 0x06054b50 && zip.length > perStand.reduce((a, b) => a + b.byteLength, 0), 'zip written with one STL per stand');
  // number 1 must be the hole nearest the board's lower-left, whatever the rotation
  const ll = pcb.holes.filter((h) => h.use).sort((a, b) => (a.u + a.v) - (b.u + b.v))[0];
  for (const rot of [0, 90, 180, 270]) {
    const r = S.evaluate(m, ko, pcb, { ...place, rot }, sp);
    if (r.stands.length) assert(r.stands[0].ref === ll.ref, `rot ${rot}: stand 1 is ${ll.ref} (lower-left)`);
  }
}

// corner mode: a board with no mounting holes (or forced)
const cornerFile = process.argv[4];
const cpcb = cornerFile ? S.importKicadPcb(fs.readFileSync(cornerFile, 'utf8'), path.basename(cornerFile)) : { ...S.rectPcb(50.8, 50.8, []), mode: 'corners' };
console.log(`corner board ${cpcb.name}: ${cpcb.W} x ${cpcb.H}, mode ${cpcb.mode}. ${cpcb.report || ''}`);
assert(cpcb.mode === 'corners', 'board without mounting holes switches to corner mode');
const cres = S.autoPlace(m, ko, cpcb, sp, { prefer: 'camera', step: 1 });
assert(!!cres.best && cres.best.result.stands.length === 4, 'corner mode: 4 corner stands placed');
if (cres.best) {
  const st = cres.best.result.stands;
  st.forEach((s) => console.log(`  ${s.num} ${s.ref}: bolts ${s.bolts.map((b) => b.name).join(' + ')}`));
  const geoms = S.printLayout(st, sp, jscad);
  const bb = jscad.measurements.measureBoundingBox(geoms[0]);
  assert(Math.abs(bb[1][2] - (sp.height + sp.cornerLip)) < 0.01, 'corner stand: wall top = height + lip');
  fs.writeFileSync(path.join(outDir, 'corner_stands.stl'), Buffer.from(S.stlBinary(geoms, jscad)));
  fs.writeFileSync(path.join(outDir, 'corner_stands.scad'), S.scadSource(st, sp, cpcb.name));
  const fl = S.evaluate(m, ko, cpcb, { ...cres.best.place, flip: true }, sp);
  assert(fl.ok && fl.stands.length === 4, 'corner mode, bottom side up: 4 stands still fit');
}

// ---------------------------------------------------------------- cut-tape trays
const T = require('./pnp_tray_core.js');
const bomFile = process.argv[5];
const bomCsv = bomFile ? fs.readFileSync(bomFile, 'utf8') : [
  '"Designator","Value","Footprint","Qty","DNP"',
  '"C1,C2,C3","100nF X7R","Capacitor_SMD:C_0402_1005Metric","3",""',
  '"C4","0.1uF 16V","Capacitor_SMD:C_0402_1005Metric","1",""', // same reel as 100nF (value normalisation)
  '"R1,R2","4k7","Resistor_SMD:R_0402_1005Metric","2",""',
  '"R3","4.7k","Resistor_SMD:R_0402_1005Metric","1",""',
  '"U1","LM","Package_TO_SOT_SMD:SOT-23-5","1",""',
  '"D1","SMAJ","Diode_SMD:D_SMA","1",""',
  '"U2","MCU","Package_QFP:LQFP-64_10x10mm_P0.5mm","1",""',
  '"R9","DNP","Resistor_SMD:R_0402_1005Metric","1","DNP"',
].join('\n');
const bom = T.parseBom(bomCsv);
console.log(`trays: ${bom.lines.length} BOM lines${bomFile ? ' from ' + path.basename(bomFile) : ' (built-in sample)'}, skipped ${bom.skipped.length}`);
if (!bomFile) {
  assert(bom.lines.length === 5, `grouping: 100nF = 0.1uF, 4k7 = 4.7k, DNP dropped (5 lines, got ${bom.lines.length})`);
  assert(bom.lines.find((l) => /QFP/.test(l.footprint)).use === false, 'QFP left out of the trays by default (JEDEC tray)');
}
{
  // KiCad PCB editor BOM (File > Fabrication Outputs > BOM): ';'-separated, value in "Designation"
  const pcbBom = T.parseBom(['"Id";"Designator";"Footprint";"Quantity";"Designation";"Supplier and ref";',
    '1;"C102, C210";"C_0402_1005Metric";2;"10nF";;;', '2;"R101";"R_0402_1005Metric";1;"5.1k";;;'].join('\r\n'));
  assert(pcbBom.lines.length === 2 && pcbBom.lines[0].refs.join() === 'C102,C210' && pcbBom.lines[0].value === '10nF' && pcbBom.lines[0].qty === 2,
    'KiCad PCB-editor BOM (semicolons, Designation) parsed');
  assert(T.parseCsv('a,"x;y",b\n1,2,3')[0].length === 3, 'comma CSV with a ; inside quotes stays comma-separated');
}
{
  const tsp = S.effectiveStand({});
  const res = S.autoPlace(m, ko, pcb, tsp, { prefer: 'camera', rotations: [0], step: 1 }).best.result;
  const obst = { rects: [{ ...res.rect, label: 'board' }], polys: res.stands.map((st) => ({ pts: S.standOutline(st), label: 'stand ' + st.num })) };
  for (const boards of [1, 3]) {
    const tp = { ...T.DEFAULT_TRAY, boards };
    const target = { x: (res.rect.x0 + res.rect.x1) / 2, y: (res.rect.y0 + res.rect.y1) / 2 };
    const t0 = Date.now(), planned = T.plan(bom.lines, tp, tsp, m, ko, obst, target), pk = planned.pk;
    console.log(`  ${boards} board(s): ${pk.trays.length} tray(s) after ${planned.tried} layout(s), ${Date.now() - t0} ms`);
    const secs = pk.trays.flatMap((t) => t.lanes.flatMap((l) => l.sections.map((s) => ({ t, l, s }))));
    assert(secs.length === bom.lines.filter((l) => l.use).length, `${boards} board(s): every tray line has one section (${secs.length})`);
    assert(secs.every(({ t, s }) => s.a0 >= t.capW - 1e-6 && s.a1 <= t.capW + t.Lc + 1e-6), `${boards} board(s): sections inside their lanes`);
    assert(secs.every(({ s }) => s.count === Math.ceil(s.line.qty * boards) + tp.spares && s.tape >= (s.count + tp.leader) * s.line.pitch - 1e-9), `${boards} board(s): section holds qty x boards + spares`);
    assert(pk.trays.every((t) => t.W <= tp.maxTrayW + 1e-6 && Math.abs(((t.Lc + t.capW) / m.P.pitch) % 1) < 1e-9), `${boards} board(s): trays within max width, caps on grid rows`);
    const pl = planned.pl;
    assert(pl.every((p) => p && p.ok), `${boards} board(s): ${pk.trays.length} tray(s) placed (${pl.map((p) => p.ok ? p.bolts.map((b) => b.name).join('+') : p.why).join(' | ')})`);
    const bolts = pl.flatMap((p) => (p.bolts || []).map((b) => b.name)).concat(res.stands.flatMap((s) => s.bolts.map((b) => b.name)));
    assert(new Set(bolts).size === bolts.length, `${boards} board(s): trays and stands use different grid holes`);
    if (boards === 1) {
      const files = pk.trays.map((t, i) => ({ name: `trays/tray${t.num}.stl`, data: new Uint8Array(S.stlBinary([T.traySolid(t, pl[i], tp, tsp, jscad)], jscad)) }));
      const open = files.map((f) => openEdgesOf(f.data.buffer));
      assert(open.every((c) => c === 0), `tray STLs are closed (open edges: ${open.join(', ')})`);
      files.push({ name: 'trays/sections.csv', data: new TextEncoder().encode(T.sectionsCsv(bom.lines, pk, pl)) });
      fs.writeFileSync(path.join(outDir, 'trays.zip'), Buffer.from(S.zipStore(files)));
      const g = T.traySolid(pk.trays[0], pl[0], tp, tsp, jscad), bb = jscad.measurements.measureBoundingBox(g);
      assert(Math.abs(bb[1][2] - pk.trays[0].Tc) < 0.01 && Math.abs(bb[1][0] - bb[0][0] - pk.trays[0].L) < 0.01, `tray 1 solid ${pk.trays[0].L.toFixed(1)} x ${pk.trays[0].W.toFixed(1)} x ${pk.trays[0].Tc.toFixed(2)} mm`);
    }
  }
}

// ---------------------------------------------------------------- DigiKey order + OpenPnP project
const O = require('./pnp_openpnp_core.js');
{
  // a board with parts: the corner board if it was a real file (e.g. a panel with placements + fiducials), else the holes board
  const board = (cpcb.parts && cpcb.parts.length ? cpcb : pcb);
  if (!board.parts || !board.parts.length) console.log('skip OpenPnP checks: no .kicad_pcb with placements given');
  else {
    const fromBoard = T.linesFromParts(board.parts);
    const smd = board.parts.filter((p) => p.smd && !p.excludePos && !p.boardOnly && !p.dnp && !/^#/.test(p.ref) && !/fiducial/i.test(p.footprint)); // fiducials are counted on their own below
    assert(fromBoard.lines.reduce((a, l) => a + l.qty, 0) === smd.length, `board ${board.name}: lines from footprints cover all ${smd.length} SMD placements`);
    // a small DigiKey order: first line by MPN (if the board has MPNs), plus a made-up unmatched part
    const withMpn = fromBoard.lines.find((l) => l.mpn);
    const order = ['Index,DigiKey Part #,Manufacturer Part Number,Manufacturer,Description,Customer Reference,Quantity,Backorder,Unit Price,Extended Price']
      .concat(withMpn ? [`1,X-ND,${withMpn.mpn.split(' / ')[0]},Acme,THING,,7,0,$1,$7`] : [])
      .concat(['2,Y-ND,NOPE-123,Acme,MYSTERY PART,,3,0,$1,$3', ',,,,,,,,Subtotal,$10']).join('\n');
    assert(T.isDigiKeyOrder(order) && !T.isDigiKeyOrder(bomCsv), 'DigiKey order CSV recognised (and a KiCad BOM is not)');
    const ord = T.applyOrder(fromBoard.lines, order);
    if (withMpn) assert(ord.lines.find((l) => l.id === withMpn.id).qty === 7, 'order: qty taken from the order line matched by MPN');
    assert(ord.unmatched.length === 1 && /NOPE-123/.test(ord.unmatched[0]), 'order: unknown part reported as not matched');

    const tsp = S.effectiveStand({ pcbThick: board.thickness || 1.6 });
    const ap = S.autoPlace(m, ko, board, tsp, { prefer: 'camera', step: 1 });
    const res = ap.best.result;
    const lines = fromBoard.lines;
    const tp = { ...T.DEFAULT_TRAY };
    const obst = { rects: [{ ...res.rect, label: 'board' }], polys: res.stands.map((st) => ({ pts: S.standOutline(st), label: 'stand ' + st.num })) };
    const planned = T.plan(lines, tp, tsp, m, ko, obst, { x: ap.best.place.cx, y: ap.best.place.cy });
    const ref = { hole: 'b2', x: 100, y: 50, flipX: false, flipY: false };
    const prj = O.project({ m, pcb: board, place: ap.best.place, sp: tsp, lines, trays: { pk: planned.pk, pl: planned.pl }, tp, ref, plateZ: -20, notInTray: 'ignore' });
    const file = (n) => prj.files.find((f) => f.name === n || f.name.endsWith(n)).text;
    const placements = (file('.board.xml').match(/<placement /g) || []).length;
    const fids = board.parts.filter((p) => /fiducial/i.test(p.footprint)).length;
    assert(placements === smd.length + fids, `OpenPnP board: ${placements} placements = ${smd.length} SMD + ${fids} fiducial(s)`);
    const partIds = new Set([...file('parts.xml').matchAll(/<part id="([^"]+)"/g)].map((x) => x[1]));
    const pkgIds = new Set([...file('packages.xml').matchAll(/<package version="1.1" id="([^"]+)"/g)].map((x) => x[1]));
    const used = [...file('.board.xml').matchAll(/part-id="([^"]+)"/g)].map((x) => x[1]).concat([...file('feeders.xml').matchAll(/part-id="([^"]+)"/g)].map((x) => x[1]));
    assert(used.every((id) => partIds.has(id)), 'OpenPnP: every placement / feeder part-id is in parts.xml');
    assert([...file('parts.xml').matchAll(/package-id="([^"]+)"/g)].every((x) => pkgIds.has(x[1])), 'OpenPnP: every part has its package');
    assert((file('feeders.xml').match(/<feeder /g) || []).length === planned.pk.sections.length, `OpenPnP: one strip feeder per tray section (${planned.pk.sections.length})`);
    // board location: board lower-left via the reference hole b2 -> (100, 50)
    const h = S.findHole(m, 'b2'), o0 = S.toMachine(board, ap.best.place, 0, 0);
    assert(Math.abs(prj.loc.x - (100 + o0.x - h.x)) < 1e-9 && Math.abs(prj.loc.y - (50 + o0.y - h.y)) < 1e-9, 'OpenPnP job: board location through the reference hole');
    assert(Math.abs(prj.loc.z - (-20 + tsp.height + (board.thickness || tsp.pcbThick))) < 1e-9, `OpenPnP job: board Z = plate Z + stand + board (${prj.loc.z.toFixed(2)})`);
    const balanced = (x) => ['openpnp-board', 'placements', 'openpnp-parts', 'openpnp-packages', 'feeders', 'feeder', 'package', 'pipeline'].every((t) =>
      (x.match(new RegExp('<' + t + '[\\s>]', 'g')) || []).length === (x.match(new RegExp('</' + t + '>', 'g')) || []).length);
    assert(prj.files.filter((f) => f.name.endsWith('.xml')).every((f) => balanced(f.text)), 'OpenPnP XML: open / close tags balance');
    // fiducials taught on the machine: a known 0.4 deg + shift is recovered, placements and feeders follow
    {
      const F = require('./fit_fiducials.js');
      const asMap = Object.fromEntries(prj.files.map((f) => [f.name, f.text]));
      const bName = Object.keys(asMap).find((n) => n.endsWith('.board.xml'));
      const loc = (txt, id) => { const m = txt.match(new RegExp(`id="${id}"[^>]*>\\s*<location [^>]*x="([-\\d.]+)" y="([-\\d.]+)"[^>]*rotation="([-\\d.]+)"`)); return m && [+m[1], +m[2], +m[3]]; };
      const fidIds = [...asMap[bName].matchAll(/id="([^"]+)"[^>]*type="Fiducial"/g)].map((x) => x[1]);
      if (fidIds.length >= 2) {
        const a = (0.4 * Math.PI) / 180, mv = (p) => [Math.cos(a) * p[0] - Math.sin(a) * p[1] - 30, Math.sin(a) * p[0] + Math.cos(a) * p[1] + 70];
        const taught = Object.fromEntries(fidIds.map((id) => [id, mv(loc(asMap[bName], id))]));
        const r = F.fitProject(asMap, taught, { z: 16 });
        const some = [...asMap[bName].matchAll(/id="([^"]+)"[^>]*type="Place"/g)].map((x) => x[1])[0];
        const was = loc(asMap[bName], some), now = loc(r.files[bName], some), want = mv(was);
        assert(Math.abs(r.fit.deg - 0.4) < 1e-6 && Math.max(...r.fit.residuals) < 1e-6 && Math.hypot(now[0] - want[0], now[1] - want[1]) < 2e-3 && Math.abs(now[2] - (was[2] + 0.4 > 180 ? was[2] + 0.4 - 360 : was[2] + 0.4)) < 2e-3,
          `fit_fiducials: ${fidIds.length} taught fiducials -> 0.4 deg + shift recovered, ${some} moved with them`);
        assert(/z="16.000"/.test(r.files[Object.keys(asMap).find((n) => n.endsWith('.job.xml'))]), 'fit_fiducials: measured board Z in the job');
      }
    }
    // Opulo LumenPnP printed tray feeders instead of our trays: sections end to end in their channels
    for (const orient of [90, 180]) {
      const otp = { ...T.DEFAULT_TRAY, holder: 'opulo', opOrient: orient };
      const op = T.opuloPack(lines, otp);
      const used = lines.filter((l) => l.use && op.types[l.tapeW]);
      const partsOk = used.every((l) => {
        const ss = op.sections.filter((s) => s.id === l.id);
        // same length rule as the trays for a whole line; a split line's pieces each fit a channel
        const lenOk = ss.length > 1 || Math.abs(ss[0].tape - Math.min(otp.opUsable, T.sectionOf(l, otp).tape)) < 1e-9;
        return ss.reduce((a, s) => a + s.count, 0) === op.counts[l.id] && lenOk;
      });
      const chOk = op.feeders.every((f) => f.channels.length <= f.type.strips && f.channels.every((ch) =>
        ch.used <= f.usable + 1e-9 && ch.sections.every((s, i) => s.tapeW === f.tapeW && s.a1 <= f.usable + 1e-9 && (i === 0 ? s.a0 === 0 : s.a0 >= ch.sections[i - 1].a1 + otp.opGap - 1e-9))));
      assert(partsOk && chOk, `opulo ${orient}°: ${op.sections.length} sections (parts add up, tray length rule) end to end with ${otp.opGap} mm gaps in ${op.feeders.reduce((a, f) => a + f.channels.length, 0)} channels / ${op.feeders.length} feeder(s), none over the channel length`);
      const opl = T.placeOpulo(m, ko, op.feeders, obst, otp, { x: ap.best.place.cx, y: ap.best.place.cy });
      const okp = opl.filter((p) => p.ok);
      let overlap = 0;
      for (let a = 0; a < okp.length; a++) for (let b = a + 1; b < okp.length; b++) {
        const A = okp[a].rect, B = okp[b].rect;
        if (A.x0 < B.x1 - 0.01 && B.x0 < A.x1 - 0.01 && A.y0 < B.y1 - 0.01 && B.y0 < A.y1 - 0.01) overlap++;
      }
      const onePlate = okp.every((p) => m.plates.some((pl) => p.rect.y0 >= pl.y0 - 1e-6 && p.rect.y1 <= pl.y1 + 1e-6));
      const boltsOk = okp.every((p) => p.bolts.length === 2 && Math.hypot(p.bolts[0].x - p.bolts[1].x, p.bolts[0].y - p.bolts[1].y) >= 30 &&
        p.bolts.every((b) => b.x > p.rect.x0 && b.x < p.rect.x1 && b.y > p.rect.y0 && b.y < p.rect.y1));
      assert(okp.length === op.feeders.length && !overlap && onePlate && boltsOk, `opulo ${orient}°: all ${op.feeders.length} feeders placed, on one plate each, no overlap, 2 grid holes ≥ 30 mm apart under each`);
      const oprj = O.project({ m, pcb: board, place: ap.best.place, sp: tsp, lines, trays: null, opulo: { op, pl: opl }, tp: otp, ref: null, plateZ: 0, notInTray: 'ignore' });
      const ids = oprj.feeders.map((f) => f.id);
      const fx = oprj.files.find((f) => f.name === 'feeders.xml').text;
      // each tray feeder: first pick inside its feeder, part count = section count, step = pitch along the channel
      const inside = op.feeders.every((f, i) => T.opuloCoords(f, opl[i], otp).every((c) => {
        const r = opl[i].rect, step = Math.hypot(c.offset.x, c.offset.y), lastX = c.first.x + (c.n - 1) * c.offset.x, lastY = c.first.y + (c.n - 1) * c.offset.y;
        return c.first.x > r.x0 && c.first.x < r.x1 && c.first.y > r.y0 && c.first.y < r.y1 && lastX > r.x0 && lastX < r.x1 && lastY > r.y0 && lastY < r.y1 && step === c.sec.line.pitch;
      }));
      assert(oprj.feeders.length === op.sections.length && new Set(ids).size === ids.length && (fx.match(/ReferenceTrayFeeder/g) || []).length === ids.length && inside,
        `opulo ${orient}°: OpenPnP has one tray feeder per section (${ids.length}, ids unique), first and last pick inside the feeder`);
      // fit_fiducials moves tray feeders with the board: pick location through the fit, offset turned by its angle
      const F = require('./fit_fiducials.js');
      const files = Object.fromEntries(oprj.files.map((f) => [f.name, f.text]));
      const bName = Object.keys(files).find((n) => n.endsWith('.board.xml'));
      const fidIds = [...files[bName].matchAll(/id="([^"]+)"[^>]*type="Fiducial"/g)].map((x) => x[1]);
      if (fidIds.length >= 2) {
        const a = (0.4 * Math.PI) / 180, mv = (p) => [Math.cos(a) * p[0] - Math.sin(a) * p[1] - 30, Math.sin(a) * p[0] + Math.cos(a) * p[1] + 70];
        const at = (txt, id) => { const q = txt.match(new RegExp(`id="${id}"[^>]*>\\s*<location [^>]*x="([-\\d.]+)" y="([-\\d.]+)"`)); return [+q[1], +q[2]]; };
        const taught = Object.fromEntries(fidIds.map((id) => [id, mv(at(files[bName], id))]));
        const r = F.fitProject(files, taught, { z: 16 });
        const B = oprj.loc, f0 = oprj.feeders[0];
        const want = mv([f0.first.x - B.x, f0.first.y - B.y]), got = at(r.files['feeders.xml'], f0.id);
        const off = r.files['feeders.xml'].match(new RegExp(`id="${f0.id}"[\\s\\S]*?<offsets [^>]*x="([-\\d.]+)" y="([-\\d.]+)"`));
        const wOff = [Math.cos(a) * f0.offset.x - Math.sin(a) * f0.offset.y, Math.sin(a) * f0.offset.x + Math.cos(a) * f0.offset.y];
        assert(Math.hypot(got[0] - (B.x + want[0]), got[1] - (B.y + want[1])) < 2e-3 && Math.hypot(+off[1] - wOff[0], +off[2] - wOff[1]) < 2e-3,
          `opulo ${orient}°: fit_fiducials moves the tray feeders with the board (pick location and part offset)`);
      }
    }
    {
      // refill: a line longer than a channel gets exactly one full channel, the rest marked to slide in later
      const otp = { ...T.DEFAULT_TRAY, holder: 'opulo', opRefill: true, boards: 3 };
      const op = T.opuloPack(lines, otp);
      const long = lines.filter((l) => l.use && op.types[l.tapeW] && op.counts[l.id] > Math.floor((otp.opUsable - otp.endClr) / l.pitch) - otp.leader);
      const refillOk = long.every((l) => { const ss = op.sections.filter((s) => s.id === l.id); return ss.length === 1 && ss[0].count + ss[0].refill === op.counts[l.id] && ss[0].tape === otp.opUsable; });
      // busiest first, and the busiest feeder no farther from the bottom camera than the quietest
      const ordered = op.feeders.every((f, i) => i === 0 || op.feeders[i - 1].parts >= f.parts);
      const opl = T.placeOpulo(m, ko, op.feeders, obst, otp, { x: ap.best.place.cx, y: ap.best.place.cy });
      const d = (i) => (opl[i] && opl[i].ok ? Math.hypot(opl[i].xc - ko.camera.x, (opl[i].rect.y0 + opl[i].rect.y1) / 2 - ko.camera.y) : Infinity);
      const near = !ko.camera || op.feeders.length < 2 || d(0) <= d(op.feeders.length - 1) + 1e-9;
      assert(refillOk && ordered && near, `opulo refill (3 boards): ${long.length} long line(s) in one channel each + refill; feeders busiest first, busiest nearest the camera`);
    }
    {
      const op = T.opuloPack(lines, { ...T.DEFAULT_TRAY, holder: 'opulo', opHave: '8:1' });
      assert(op.problems.some((x) => /you have 1/.test(x)) || (op.need[8] || 0) <= 1, 'opulo: a shortage against "feeders you have" is reported');
    }
    fs.mkdirSync(path.join(outDir, 'openpnp'), { recursive: true });
    for (const f of prj.files) fs.writeFileSync(path.join(outDir, 'openpnp', f.name), f.text);
  }
}

// ------------------------------------------------------------ part sizes, two reference holes, fit on a turned board (made-up board)
{
  const F = require('./fit_fiducials.js');
  const near = (a, b, e = 2e-3) => Math.abs(a - b) < e;
  const fpText = (lib, ref, value, x, y, gfx) => `(footprint "${lib}" (layer "F.Cu") (at ${x} ${y} 90) (property "Reference" "${ref}") (property "Value" "${value}") (attr smd) ${gfx})`;
  const rect = (w, h, layer) => `(fp_rect (start ${-w / 2} ${-h / 2}) (end ${w / 2} ${h / 2}) (layer "${layer}"))`;
  const brd = S.importKicadPcb(`(kicad_pcb (general (thickness 1.6)) (gr_rect (start 100 100) (end 160 140) (layer "Edge.Cuts"))
    ${fpText('Diode_SMD:D_SOD-323', 'D1', 'BAT54', 110, 110, rect(1.8, 1.4, 'F.Fab') + rect(3.2, 1.9, 'F.CrtYd'))}
    ${fpText('Lib:SHIELD_FRAME', 'SH1', 'frame', 130, 120, rect(26, 20, 'F.Fab'))}
    ${fpText('Lib:L_ABC123', 'L1', '10uH', 120, 130, rect(5.5, 4.5, 'F.CrtYd'))}
    ${fpText('Lib:MYSTERY', 'U9', 'x', 125, 130, '')}
    ${fpText('Resistor_SMD:R_0402_1005Metric', 'R1', '1k', 140, 130, rect(1, 0.5, 'F.Fab'))}
    ${fpText('Fiducial:Fiducial_1mm_Mask2mm', 'FID1', 'f', 103, 103, '')} ${fpText('Fiducial:Fiducial_1mm_Mask2mm', 'FID2', 'f', 157, 137, '')})`, 'sizes');
  const rows = Object.fromEntries(O.sizeTable(brd, null, 'place', { MYSTERY: undefined }).map((r) => [r.refs[0], r]));
  assert(rows.D1.w === 1.8 && rows.D1.h === 1.4 && rows.D1.from === 'board', 'part size: read from the Fab outline (SOD-323 1.8 x 1.4, was 2 x 2)');
  assert(rows.L1.w === 5 && rows.L1.h === 4 && rows.L1.from === 'courtyard' && rows.L1.tip === 'N14', 'part size: courtyard less its margin when there is no Fab outline');
  assert(rows.U9.from === 'none' && rows.R1.w === 1 && !rows.R1.guess, 'part size: a footprint with nothing drawn is reported, a known chip is not a guess');
  assert(O.sizeTable(brd, null, 'place')[0].fp === 'MYSTERY', 'part size: the one with no size comes first');

  const { lines } = T.linesFromParts(brd.parts);
  T.tapeFromBodies(lines, O.bodiesOf(brd));
  const ln = (r) => lines.find((l) => l.refs.includes(r));
  assert(ln('L1').tapeW === 12 && ln('SH1').use === false && ln('R1').tapeW === 8 && ln('R1').pitch === 2, 'tape: guessed from the body when the name says nothing; a 26 mm frame is left out of the feeders');

  // two reference holes on plates turned by 1 deg: every point lands where the machine has it; one hole is off far away
  const a = Math.PI / 180, hA = S.findHole(m, 'b2'), hB = S.findHole(m, 'F36');
  for (const flip of [false, true]) {
    const fx = flip ? -1 : 1, mach = (p) => ({ x: 40 + Math.cos(a) * fx * p.x - Math.sin(a) * p.y, y: 70 + Math.sin(a) * fx * p.x + Math.cos(a) * p.y });
    const q1 = mach(hA), q2 = mach(hB), far = { x: 500, y: 200 }, want = mach(far);
    const one = S.plateFrame(m, { hole: 'b2', ...q1, flipX: flip }), two = S.plateFrame(m, { hole: 'b2', ...q1, flipX: flip, hole2: 'F36', x2: q2.x, y2: q2.y });
    assert(near(two.map(far).x, want.x) && near(two.map(far).y, want.y) && near(two.deg, 1) && near(two.stretch, 0), `reference holes${flip ? ' (X flipped)' : ''}: two holes recover a 1 deg plate rotation`);
    assert(Math.hypot(one.map(far).x - want.x, one.map(far).y - want.y) > 5, `reference holes${flip ? ' (X flipped)' : ''}: one hole leaves that point more than 5 mm off`);
  }

  // Opulo feeders on a board turned 90 deg, taught fiducials in machine X/Y: placements and feeders land on the machine
  const place = { cx: 150, cy: 60, rot: 90 }, sps = S.effectiveStand({ pcbThick: 1.6 }), tpo = { ...T.DEFAULT_TRAY };
  const op = T.opuloPack(lines, tpo);
  const pl = T.placeOpulo(m, ko, op.feeders, { rects: [{ ...S.pcbRect(brd, place), label: 'board' }], polys: [] }, tpo, { x: 150, y: 60 }, {});
  const build = (ref, sizes) => O.project({ m, pcb: brd, place, sp: sps, lines, opulo: { op, pl }, tp: tpo, ref, plateZ: 0, notInTray: 'place', sizes });
  const plan = build(null), mach = (p) => ({ x: 40 + Math.cos(a) * p.x - Math.sin(a) * p.y, y: 70 + Math.sin(a) * p.x + Math.cos(a) * p.y });
  const taught = {};
  for (const f of brd.parts.filter((p) => /^FID/.test(p.ref))) { const q = mach(S.toMachine(brd, place, f.u, f.v)); taught[f.ref] = [q.x, q.y]; }
  const asMap = Object.fromEntries(plan.files.map((f) => [f.name, f.text]));
  const fitted = F.fitProject(asMap, taught, { machine: true });
  const firsts = (txt) => [...txt.matchAll(/ReferenceTrayFeeder"[\s\S]*?<location units="Millimeters" x="([-\d.]+)" y="([-\d.]+)"[\s\S]*?<offsets units="Millimeters" x="([-\d.]+)" y="([-\d.]+)"/g)].map((x) => x.slice(1).map(Number));
  const ok = (got) => got.length === plan.feeders.length && got.length > 0 && got.every((g, i) => { const f = plan.feeders[i], w = mach(f.first), e = mach({ x: f.first.x + f.offset.x, y: f.first.y + f.offset.y }); return near(g[0], w.x) && near(g[1], w.y) && near(g[2], e.x - w.x) && near(g[3], e.y - w.y); });
  assert(ok(firsts(fitted.files['feeders.xml'])), `fit on a board turned 90 deg: ${plan.feeders.length} feeders land where the machine has them`);
  {
    const bx = fitted.files['sizes.board.xml'].match(/id="D1"[^>]*>\s*<location [^>]*x="([-\d.]+)" y="([-\d.]+)"/).slice(1).map(Number), d1 = brd.parts.find((p) => p.ref === 'D1');
    const w = mach(S.toMachine(brd, place, d1.u, d1.v)), got = { x: plan.loc.x - bx[1], y: plan.loc.y + bx[0] }; // board location at 90 deg
    assert(near(got.x, w.x) && near(got.y, w.y), 'fit on a board turned 90 deg: D1 lands where the machine has it');
  }
  const q1 = mach(hA), q2 = mach(hB);
  const viaHoles = build({ hole: 'b2', ...q1, hole2: 'F36', x2: q2.x, y2: q2.y }, { MYSTERY: { w: 7, h: 6, height: 2, tip: 'N24' } });
  const fx = (n) => viaHoles.files.find((f) => f.name === n).text;
  assert(ok(firsts(fx('feeders.xml'))) && near(viaHoles.loc.rot, 91), 'two reference holes: feeders and the board angle land the same way');
  assert(/id="MYSTERY"[^>]*>\s*<footprint [^>]*body-width="7" body-height="6"/.test(fx('packages.xml')) && /id="MYSTERY-x"[^>]*height="2"/.test(fx('parts.xml')) && !viaHoles.notes.some((n) => /MYSTERY/.test(n)),
    'part size: the edited size is what the export writes, and it is no longer listed as a guess');
  assert(plan.notes.some((n) => /No body size found/.test(n) && /MYSTERY-x/.test(n)), 'part size: without an edit the export note names it');
}

// ------------------------------------------------------------ print sheet (pnp_sheet.js): map + loading list from plain data
{
  const SH = require('./pnp_sheet.js');
  const H2 = (n) => m.byName.get(n);
  const model = {
    title: 'test · placement map', subtitle: 's', date: '2026-11-09',
    plates: m.plates.map((p) => ({ x0: p.x0, y0: p.y0, x1: p.x1, y1: p.y1, name: p.name })),
    holes: m.holes.map((h) => ({ x: h.x, y: h.y, name: h.name, exists: h.exists, k: h.k })), pitch: 15, holeD: 3.4,
    zones: [{ type: 'circle', x: 300, y: 60, r: 26, label: 'camera' }],
    board: { name: 'b<&>', rect: { x0: 349.6, y0: 37.1, x1: 414.4, y1: 101.9 }, outline: [], fids: [{ name: 'FID1', x: 352, y: 90 }], label: 'top side up, 0°' },
    stands: [{ num: 1, bolts: [H2('c23'), H2('b24')].map((h) => ({ name: h.name, x: h.x, y: h.y })), pin: { x: 352, y: 40 } }],
    holders: [{ id: 'O1', title: 'O1 · 8 mm', ok: true, rect: { x0: 220, x1: 260, y0: 0, y1: 120 }, bolts: [{ name: 'a15', x: 225, y: 15 }],
      lanes: [{ name: 'C1', rect: { x0: 221.5, x1: 228.5, y0: 2, y1: 118 } }],
      strips: [{ line: 1, label: '#1 100nF ×56', vertical: true, rect: { x0: 221.5, x1: 228.5, y0: 2, y1: 118 }, firstAt: { x: 225, y: 118, dir: 'down' } }],
      head: '8 mm feeder', rows: [{ lane: 'C1', at: '0', cut: '116', line: 1, value: '100nF', refs: 'C1 C2', qty: 56, tape: '2 mm paper', note: '' }] },
    { id: 'O2', title: 'O2', ok: false, why: 'no free spot', rect: null, bolts: [], lanes: [], strips: [], head: 'x', rows: [] }],
    standRows: [{ num: 1, bolts: 'c23 + b24', where: 'front-left', ref: 'TH3' }], hand: [{ line: 6, value: 'MCU', refs: 'U1' }], steps: ['go'],
  };
  const doc = SH.sheetDocument(model);
  const vb = doc.match(/viewBox="([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+)"/).slice(1).map(Number);
  assert(/^<!doctype html>/.test(doc) && /size: letter landscape/.test(doc) && doc.includes('b&lt;&amp;&gt;') && !doc.includes('b<&>'),
    'sheet: standalone page, letter landscape, text escaped');
  assert(vb[0] <= 220 - 15 && vb[0] + vb[2] >= 414.4 + 15 && vb[0] > 0 && vb[0] + vb[2] < 600, `sheet: map cropped to holders + board (x ${vb[0]}..${(vb[0] + vb[2]).toFixed(0)})`);
  assert(/>a15</.test(doc) && />c23</.test(doc) && />b24</.test(doc) && doc.includes('#1 100nF ×56') && doc.includes('O2: no free spot') && doc.includes('MCU'),
    'sheet: bolt holes, strip labels, unplaced holder warning and hand-place list on it');
}

// README "Settings reference" lists every saved setting with the code's default (keeps the docs in step with the code)
{
  const readme = fs.readFileSync(path.join(__dirname, 'README.md'), 'utf8').replace(/\r\n/g, '\n');
  const part = (from, to) => { const i = readme.indexOf(from), j = readme.indexOf(to, i + 1); return i < 0 || j < 0 ? '' : readme.slice(i, j); };
  const cell = (txt, k) => { const r = txt.match(new RegExp('[|] `' + k + '` [|] ([^|]*) [|]')); return r ? r[1].trim().replace(/`/g, '') : null; };
  const same = (c, v) => c !== null && (typeof v === 'number' ? Number(c) === v : typeof v === 'boolean' ? c === String(v) : v === '' ? /empty/.test(c) : c === v);
  const check = (what, txt, defs) => {
    const bad = Object.entries(defs).filter(([k, v]) => !same(cell(txt, k), v)).map(([k, v]) => `${k} (code ${JSON.stringify(v)}, README ${JSON.stringify(cell(txt, k))})`);
    assert(txt && !bad.length, `README settings reference: ${what} keys and defaults match the code` + (bad.length ? `: ${bad.join(', ')}` : ''));
  };
  check('plate', part('Plate dimensions', '**Stands**'), S.PROFILES['v3.1'].plate);
  check('stand', part('**Stands**', '**Cut tape: common**'), S.DEFAULT_STAND);
  check('cut tape', part('**Cut tape: common**', '**Machine position / OpenPnP**'), T.DEFAULT_TRAY);
}
