import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const DIST_DIR = path.resolve('dist');
const ASSETS_DIR = path.join(DIST_DIR, 'assets');
const INDEX_HTML = path.join(DIST_DIR, 'index.html');

const BUDGETS = {
  bootJsGzKb: 110, // baseline: 119.80 KB gz (entry + preloads)
  entryJsGzKb: 28, // baseline: 34.11 KB gz
  routeJsGzKb: 60, // baseline: OrdersView 92.88 KB gz
  cssGzKb: 20, // baseline: 15.65 KB gz
};

const FORBIDDEN_ENTRY_TOKENS = ['bottles_finish', 'box_keyline', 'sticker_labels'];

function gzKb(filePath) {
  const buf = fs.readFileSync(filePath);
  return { rawKb: buf.length / 1024, gzKb: zlib.gzipSync(buf).length / 1024, buf };
}

if (!fs.existsSync(INDEX_HTML) || !fs.existsSync(ASSETS_DIR)) {
  console.error('dist/ not found. Run `npm run build` first.');
  process.exit(1);
}

const html = fs.readFileSync(INDEX_HTML, 'utf8');
const jsRefs = Array.from(
  new Set(
    [...html.matchAll(/(?:src|href)="\/assets\/([^"]+\.js)"/g)].map((m) => m[1])
  )
);
const entryRef = html.match(/<script[^>]+src="\/assets\/([^"]+\.js)"/)?.[1];
const cssRefs = Array.from(
  new Set([...html.matchAll(/href="\/assets\/([^"]+\.css)"/g)].map((m) => m[1]))
);

let bootRaw = 0;
let bootGz = 0;
let entryGz = 0;
let failed = false;

console.log('=== Initial Boot JS ===');
for (const file of jsRefs) {
  const m = gzKb(path.join(ASSETS_DIR, file));
  bootRaw += m.rawKb;
  bootGz += m.gzKb;
  const tag = file === entryRef ? ' (entry)' : ' (preload)';
  console.log(`  ${file}${tag}: ${m.rawKb.toFixed(2)} KB raw | ${m.gzKb.toFixed(2)} KB gz`);
  if (file === entryRef) {
    entryGz = m.gzKb;
    const text = m.buf.toString('utf8');
    const leaked = FORBIDDEN_ENTRY_TOKENS.filter((t) => text.includes(t));
    if (leaked.length > 0) {
      console.error(`FAIL: Entry chunk leaked Orders UI tokens: ${leaked.join(', ')}`);
      failed = true;
    }
  }
}
console.log(`  TOTAL BOOT JS: ${bootRaw.toFixed(2)} KB raw | ${bootGz.toFixed(2)} KB gz (budget <= ${BUDGETS.bootJsGzKb} KB gz)`);

let cssGzTotal = 0;
for (const file of cssRefs) {
  const m = gzKb(path.join(ASSETS_DIR, file));
  cssGzTotal += m.gzKb;
  console.log(`  ${file} (css): ${m.rawKb.toFixed(2)} KB raw | ${m.gzKb.toFixed(2)} KB gz (budget <= ${BUDGETS.cssGzKb} KB gz)`);
}

console.log('=== Primary Route Chunks ===');
for (const file of fs.readdirSync(ASSETS_DIR).sort()) {
  if (!/^(OrdersView|DashboardView|OutwardView|ItemsView)-.*\.js$/.test(file)) continue;
  const m = gzKb(path.join(ASSETS_DIR, file));
  console.log(`  ${file}: ${m.rawKb.toFixed(2)} KB raw | ${m.gzKb.toFixed(2)} KB gz (budget <= ${BUDGETS.routeJsGzKb} KB gz)`);
  if (m.gzKb > BUDGETS.routeJsGzKb) {
    console.error(`FAIL: Route chunk ${file} exceeds ${BUDGETS.routeJsGzKb} KB gz`);
    failed = true;
  }
}

if (bootGz > BUDGETS.bootJsGzKb) {
  console.error(`FAIL: Boot JS ${bootGz.toFixed(2)} KB gz exceeds ${BUDGETS.bootJsGzKb} KB gz`);
  failed = true;
}
if (entryGz > BUDGETS.entryJsGzKb) {
  console.error(`FAIL: Entry JS ${entryGz.toFixed(2)} KB gz exceeds ${BUDGETS.entryJsGzKb} KB gz`);
  failed = true;
}
if (cssGzTotal > BUDGETS.cssGzKb) {
  console.error(`FAIL: CSS ${cssGzTotal.toFixed(2)} KB gz exceeds ${BUDGETS.cssGzKb} KB gz`);
  failed = true;
}

if (failed) process.exit(1);
console.log('OK: All bundle budgets and entry-chunk leak checks passed.');
