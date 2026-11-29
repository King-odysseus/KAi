import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BENCHMARK_TASKS, benchmarkFiles } from '../apps/desktop/src/main/benchmark-set';

const run = promisify(execFile);

/** One working answer per task, to prove each check can be passed. These are never shipped. */
const ANSWERS: Record<string, Record<string, string>> = {
  '01-paging': { 'paging.js': "export function pageItems(items, page, size) { return items.slice((page - 1) * size, page * size); }\n" },
  '02-slug': { 'slug.js': "export function slugify(text) { return text.normalize('NFD').replace(/\\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); }\n" },
  '03-quantity': { 'quantity.js': "export function parseQuantity(value) { if (typeof value !== 'string' || !/^\\s*\\d+\\s*$/.test(value)) throw new RangeError('bad'); const n = Number(value); if (n < 1 || n > 999) throw new RangeError('bad'); return n; }\n" },
  '04-discount': {
    'price.js': "export function lineTotal(line) { return Math.round(line.unitPrice * line.quantity * (100 - (line.discountPercent ?? 0))) / 100; }\n",
    'invoice.js': "import { lineTotal } from './price.js';\nexport function invoiceText(lines) { const rows = lines.map((l) => l.name + (l.discountPercent ? ' (-' + l.discountPercent + '%)' : '') + ': ' + lineTotal(l).toFixed(2)); return rows.concat('Total: ' + lines.reduce((s, l) => s + lineTotal(l), 0).toFixed(2)).join('\\n'); }\n",
  },
  '05-load-all': { 'loader.js': "export async function loadAll(ids, load) { const all = await Promise.allSettled(ids.map((id) => load(id))); return { loaded: all.filter((r) => r.status === 'fulfilled').map((r) => r.value), failed: ids.filter((_, i) => all[i].status === 'rejected') }; }\n" },
  '06-money': {
    'money.js': "export function formatMoney(cents) { return (cents < 0 ? '-' : '') + '$' + (Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }\n",
    'cart.js': "import { formatMoney } from './money.js';\nexport function cartLine(name, cents) { return name + ' ' + formatMoney(cents); }\n",
    'receipt.js': "import { formatMoney } from './money.js';\nexport function receiptTotal(cents) { return 'Total: ' + formatMoney(cents); }\n",
  },
  '07-days': { 'days.js': "const at = (d) => { const t = Date.parse(d + 'T00:00:00Z'); if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(d) || Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== d) throw new RangeError(d); return t; };\nexport function daysBetween(from, to) { return (at(to) - at(from)) / 86400000; }\n" },
  '08-order-status': { 'order.js': "const NEXT = { new: ['paid', 'cancelled'], paid: ['delivered', 'cancelled', 'refunded'], delivered: ['refunded'], cancelled: [], refunded: [] };\nexport function move(order, status) { if (!NEXT[order.status]?.includes(status)) throw new Error(order.status + ' cannot become ' + status); return { ...order, status, history: [...order.history, status] }; }\nexport function allowed(status) { return NEXT[status]; }\n" },
  '09-api': { 'server.js': "import { createServer } from 'node:http';\nimport { findItem } from './items.js';\nexport function buildServer() { return createServer((request, response) => { const send = (s, b) => { response.writeHead(s, { 'content-type': 'application/json' }); response.end(JSON.stringify(b)); }; if (request.url === '/health') return send(200, { ok: true }); const m = /^\\/items\\/([^/]+)$/.exec(request.url); if (!m) return send(404, { error: 'not found' }); if (!/^\\d+$/.test(m[1])) return send(400, { error: 'bad id' }); const item = findItem(Number(m[1])); return item ? send(200, item) : send(404, { error: 'not found' }); }); }\nexport { findItem };\n" },
  '10-overdue-report': { 'report.js': "import { daysLate } from './dates.js';\nexport function overdueByOwner(tasks, today) { const groups = new Map(); for (const t of tasks.filter((x) => !x.done && x.due && x.due < today).sort((a, b) => a.due.localeCompare(b.due))) { const owner = t.owner ?? 'Unassigned'; const g = groups.get(owner) ?? { owner, count: 0, oldestDays: daysLate(t.due, today), titles: [] }; g.count += 1; g.titles.push(t.title); groups.set(owner, g); } return [...groups.values()].sort((a, b) => b.count - a.count || a.owner.localeCompare(b.owner)); }\n" },
};

describe('the starter benchmark', () => {
  let root = '';
  const write = async (relative: string, content: string) => {
    const target = path.join(root, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, 'utf8');
  };
  const passes = (slug: string) => run(process.execPath, ['--test', 'tasks/' + slug + '/check.test.js'], { cwd: root, timeout: 30_000 }).then(() => true, () => false);

  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'kai-benchmark-'));
    for (const [name, content] of Object.entries(benchmarkFiles())) await write(name, content);
  });
  afterAll(async () => { await fs.rm(root, { recursive: true, force: true, maxRetries: 5 }); });

  it('is ten differently named tasks, each telling the model its check', () => {
    expect(BENCHMARK_TASKS).toHaveLength(10);
    expect(new Set(BENCHMARK_TASKS.map((task) => task.name)).size).toBe(10);
    for (const task of BENCHMARK_TASKS) expect(task.prompt).toContain(task.check);
  });

  it.each(BENCHMARK_TASKS.map((task) => task.slug))('%s fails as shipped and passes once solved', async (slug) => {
    expect(await passes(slug)).toBe(false);
    for (const [name, content] of Object.entries(ANSWERS[slug]!)) await write('tasks/' + slug + '/' + name, content);
    expect(await passes(slug)).toBe(true);
  }, 60_000);
});
