// The page as people use it: open a board and a BOM, place, export, save, come back later.
const { test: base, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const fx = (n) => path.join(__dirname, 'fixtures', n);

// every test also fails on a script error, a missing file or a request to another site (the tool must work offline)
const test = base.extend({
  page: async ({ page, baseURL }, use) => {
    const bad = [];
    page.on('pageerror', (e) => bad.push('script error: ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/favicon/.test(m.location().url)) bad.push('console: ' + m.text()); });
    page.on('request', (r) => { if (/^https?:/.test(r.url()) && !r.url().startsWith(baseURL)) bad.push('outside request: ' + r.url()); });
    await use(page);
    expect(bad).toEqual([]);
  },
});

const status = (page) => page.locator('#status');
const chip = (page, name) => page.locator('#chips .chip', { hasText: name });
async function openBoard(page, file = 'sample.kicad_pcb') {
  await page.setInputFiles('#pcbFile', fx(file));
  await expect(status(page)).toContainText('✓ placed');
}
async function openBom(page) {
  await page.setInputFiles('#bomFile', fx('sample_bom.csv'));
  await expect(page.locator('#lineTable tbody tr')).toHaveCount(6);
}
async function download(page, button) {
  const [d] = await Promise.all([page.waitForEvent('download'), page.click(button)]);
  return { name: d.suggestedFilename(), data: fs.readFileSync(await d.path()) };
}
function unzip(b) { // the tool writes uncompressed zips
  const out = {};
  for (let o = 0; b.readUInt32LE(o) === 0x04034b50;) {
    const size = b.readUInt32LE(o + 18), n = b.readUInt16LE(o + 26), at = o + 30 + n + b.readUInt16LE(o + 28);
    out[b.toString('utf8', o + 30, o + 30 + n)] = b.subarray(at, at + size);
    o = at + size;
  }
  return out;
}
const triangles = (stl) => { const n = stl.readUInt32LE(80); expect(stl.length).toBe(84 + 50 * n); return n; };

test('#demo places a sample board', async ({ page }) => {
  await page.goto('/#demo');
  await expect(status(page)).toContainText('✓ placed');
  await expect(page.locator('#placeStatus')).toContainText('4 stands fit');
  await expect(page.locator('body')).not.toContainText('old cached copy');
});

test('board without mounting holes gets corner stands', async ({ page }) => {
  await page.goto('/');
  await openBoard(page, 'sample-no-holes.kicad_pcb');
  await expect(page.locator('#pcbMode')).toHaveValue('corners');
  await expect(page.locator('#placeStatus')).toContainText('4 stands fit');
});

test('board + BOM + machine position: Export everything has every file', async ({ page }) => {
  await page.goto('/');
  await openBoard(page);
  await openBom(page);
  await page.selectOption('#tp_holder', 'tray');
  await page.click('#trayPackBtn');
  await expect(chip(page, 'Trays')).toHaveText('✓ Trays');

  // without a machine position the stands and trays still export, and the OpenPnP files are left out
  let zip = await download(page, '#allBtn');
  expect(Object.keys(unzip(zip.data)).filter((n) => n.includes('/openpnp/'))).toEqual([]);

  await page.selectOption('#op_frame', 'hole');
  for (const [id, v] of [['refHole', 'b2'], ['refX', '100'], ['refY', '50']]) await page.fill('#' + id, v);
  await expect(chip(page, 'Machine position')).toHaveText('⚠ Machine position'); // one hole: shift only
  zip = await download(page, '#allBtn');
  expect(zip.name).toBe('sample_all.zip');
  const files = unzip(zip.data), names = Object.keys(files).sort();
  expect(names).toEqual(['openpnp/README.txt', 'openpnp/feeders.xml', 'openpnp/merge_into_openpnp.py', 'openpnp/packages.xml', 'openpnp/parts.xml',
    'openpnp/sample.board.xml', 'openpnp/sample.job.xml', 'sample_project.json', 'setup.csv', 'sheet.html',
    'stands/1_H1.stl', 'stands/2_H2.stl', 'stands/3_H3.stl', 'stands/4_H4.stl', 'trays/tray1.stl'].map((n) => 'sample/' + n).sort());
  for (const n of names.filter((x) => x.endsWith('.stl'))) expect(triangles(files[n]), n).toBeGreaterThan(100);
  expect((files['sample/openpnp/sample.board.xml'].toString().match(/<placement /g) || []).length).toBe(19);
  expect((files['sample/openpnp/feeders.xml'].toString().match(/<feeder /g) || []).length).toBe(6);
  expect(files['sample/sheet.html'].toString()).toContain('100nF');
});

test('OpenPnP export is refused without a machine position', async ({ page }) => {
  await page.goto('/');
  await openBoard(page);
  await page.click('#opBtn');
  await expect(status(page)).toContainText('Machine position');
});

test('Opulo feeders: every line has a channel and the setup CSV lists them', async ({ page }) => {
  await page.goto('/');
  await openBoard(page);
  await openBom(page);
  await page.selectOption('#tp_holder', 'opulo');
  await expect(chip(page, 'Feeders')).toHaveText('✓ Feeders');
  await chip(page, 'Feeders').click(); // selects the feeders: their buttons appear on the right
  const csv = (await download(page, '#trayCsvBtn')).data.toString();
  expect(csv.trim().split('\n').length).toBe(7); // header + 6 lines
});

test('DigiKey order sets the quantities and names what did not match', async ({ page }) => {
  await page.goto('/');
  await openBoard(page);
  await page.setInputFiles('#bomFile', fx('sample_digikey_order.csv'));
  await expect(page.locator('#bomInfo')).toContainText('Not matched: ');
  await expect(page.locator('#bomInfo')).toContainText('NOT-ON-THE-BOARD');
  await expect(page.locator('#tp_boards')).toHaveValue('1');
});

const layout = (page) => page.evaluate(() => ({ x: document.getElementById('pX').value, y: document.getElementById('pY').value, stands: document.getElementById('standList').textContent, lines: document.querySelectorAll('#lineTable tbody tr').length }));

test('a layout survives a reload and moves to another computer as a project file', async ({ page, browser }) => {
  await page.goto('/');
  await openBoard(page);
  await openBom(page);
  await page.fill('#sp_height', '12');
  const want = await layout(page);
  expect(want.stands).toContain('H4');
  await page.reload();
  expect(await layout(page)).toEqual(want);
  const file = await download(page, '#saveBtn');
  expect(JSON.parse(file.data)).toMatchObject({ app: 'pnp_stand', format: 1 });

  const other = await (await browser.newContext()).newPage();
  await other.goto(page.url());
  await other.setInputFiles('#loadFile', { name: file.name, mimeType: 'application/json', buffer: file.data });
  await expect(status(other)).toContainText('loaded');
  expect(await layout(other)).toEqual(want);
  await expect(other.locator('#sp_height')).toHaveValue('12');
  await other.context().close();
});

test('a project saved by an earlier version still opens', async ({ page }) => {
  // saved 2026-12-24. Never regenerate it: people have files like this. Add a new one next to it when the format changes.
  await page.goto('/');
  await page.setInputFiles('#loadFile', fx('project-2026-12-24.json'));
  await expect(status(page)).toContainText('loaded');
  await expect(page.locator('#placeStatus')).toContainText('4 stands fit');
  await expect(page.locator('#lineTable tbody tr')).toHaveCount(6);
  await expect(page.locator('#sp_height')).toHaveValue('12');
  await expect(page.locator('#refHole')).toHaveValue('b2');
});

test('print map builds the sheet', async ({ page }) => {
  await page.addInitScript(() => { window.print = () => { window.top.printed = document.body.innerText; }; });
  await page.goto('/');
  await openBoard(page);
  await openBom(page);
  await page.locator('.printMap').first().click();
  await expect.poll(() => page.evaluate(() => window.printed || '')).toContain('100nF');
});

test('a file that is not a board says so and keeps the page working', async ({ page }) => {
  await page.goto('/');
  await page.setInputFiles('#pcbFile', fx('sample_bom.csv'));
  await expect(status(page)).toContainText('Import failed');
  await openBoard(page);
});
