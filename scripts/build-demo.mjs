#!/usr/bin/env node
// Builds the static GitHub Pages demo into dist-demo/ (no install needed).
//   node scripts/build-demo.mjs                          (site served at /website-build/)
//   DEMO_BASE=/ node scripts/build-demo.mjs              (site served at the domain root)
// The demo uses the real pages from public/ and swaps the Cloudflare Worker for
// demo/mock-api.js, which answers the same API requests in the browser.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const BASE = process.env.DEMO_BASE || '/website-build/';
const OUT = 'dist-demo';
rmSync(OUT, { recursive: true, force: true });
cpSync('public', OUT, { recursive: true });
mkdirSync(join(OUT, 'demo'), { recursive: true });
for (const f of ['mock-api.js', 'demo.css', 'data.json', 'zips.json']) cpSync(join('demo', f), join(OUT, 'demo', f));
for (const f of ['_headers', 'admin/sw.js', 'admin/manifest.webmanifest']) rmSync(join(OUT, f), { force: true });
writeFileSync(join(OUT, '.nojekyll'), '');
writeFileSync(join(OUT, 'robots.txt'), 'User-agent: *\nDisallow: /\n');
rmSync(join(OUT, 'sitemap.xml'), { force: true });

// "/about#faq" → "about.html#faq", "/" → "./", "/css/x.css" → "css/x.css" (resolved against <base>).
const PAGES = ['cart', 'about', 'reviews', 'review', 'thanks'];
function mapPath(p) {
  const m = /^\/([^?#]*)([?#].*)?$/.exec(p);
  if (!m) return p;
  let [, path, rest = ''] = m;
  if (path === '') return `./${rest}`;
  if (PAGES.includes(path)) return `${path}.html${rest}`;
  if (path === 'admin' || path === 'admin/') return `admin/index.html${rest}`;
  return `${path}${rest}`;
}

function walk(dir) {
  return readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
}

let pages = 0;
for (const file of walk(OUT)) {
  if (file.includes(`${OUT}/demo/`)) continue;
  if (file.endsWith('.html')) {
    let s = readFileSync(file, 'utf8');
    s = s.replace(/\s*<link rel="canonical"[^>]*>/g, '').replace(/\s*<link rel="manifest"[^>]*>/g, '').replace(/\s*<meta name="robots"[^>]*>/g, '');
    s = s.replace(/\b(href|src)="(\/[^"]*)"/g, (_, attr, p) => `${attr}="${mapPath(p)}"`);
    s = s.replace(/<head>/, `<head>\n  <base href="${BASE}">\n  <meta name="robots" content="noindex">\n  <link rel="stylesheet" href="demo/demo.css">\n  <script src="demo/mock-api.js"></script>`);
    writeFileSync(file, s);
    pages++;
  } else if (file.endsWith('.js')) {
    let s = readFileSync(file, 'utf8');
    s = s.replace(/href: '\/'/g, "href: './'");
    // Quoted absolute paths like '/cart', `/admin/api/x/${id}`, "/img/a.svg" (not regex literals, not bare '/').
    s = s.replace(/(['"`])\/(?=[a-z#?])([^'"`\s]*)/g, (_, q, rest) => q + mapPath('/' + rest));
    // No service worker in the demo.
    s = s.replace(/if \('serviceWorker' in navigator\) \{\s*navigator\.serviceWorker\.register\([^;]*;\s*\}/, '/* service worker disabled in the demo */');
    writeFileSync(file, s);
  }
}
if (!existsSync(join(OUT, 'index.html'))) throw new Error('index.html missing');
console.log(`Demo built in ${OUT}/ (${pages} pages, base ${BASE})`);
