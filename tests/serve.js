// Serves only the files that go on the hosted site (NZ hosting copies pnp_stand.html, the top-level *.js and vendor/, and
// answers / with the page). A page that needs any other file works from a checkout and breaks when hosted: here it breaks too.
const http = require('http');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const ls = (d, keep) => fs.readdirSync(path.join(root, d), { withFileTypes: true }).filter((e) => e.isFile() && keep(e.name)).map((e) => path.posix.join('/', d, e.name));
const site = new Set(['/pnp_stand.html', '/LICENSE', ...ls('.', (n) => n.endsWith('.js') && n !== 'test_core.js'), ...ls('vendor', () => true)]);
http.createServer((req, res) => {
  let p = req.url.split('?')[0];
  if (p === '/') p = '/pnp_stand.html';
  if (!site.has(p)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': p.endsWith('.html') ? 'text/html; charset=utf-8' : p.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/plain' });
  res.end(fs.readFileSync(path.join(root, p)));
}).listen(+process.argv[2] || 8099, '127.0.0.1');
