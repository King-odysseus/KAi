/**
 * The starter benchmark: ten small pieces of ordinary development work, each graded by its own check. They need
 * nothing installed beyond Node, so any model on any computer starts from exactly the same place.
 *
 * Rules for a task here: the check fails on the starting files, a sensible solution passes it, the request says
 * everything the check looks for, and the file contents use no template literals (they are held in one).
 */
export interface BenchmarkTask {
  slug: string;
  name: string;
  prompt: string;
  /** File name inside the task's folder to its starting contents. */
  files: Record<string, string>;
  check: string;
}

const HEAD = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n";

function task(slug: string, name: string, request: string, files: Record<string, string>, check: string): BenchmarkTask {
  return {
    slug,
    name,
    prompt: 'Work only in the folder tasks/' + slug + '. ' + request
      + '\n\nThe check is: node --test tasks/' + slug + '/check.test.js\nDo not change check.test.js.',
    files: { ...files, 'check.test.js': HEAD + check },
    check: 'node --test tasks/' + slug + '/check.test.js',
  };
}

export const BENCHMARK_TASKS: readonly BenchmarkTask[] = [
  task('01-paging', 'Fix a paging bug',
    'pageItems in paging.js returns the wrong items. Pages are numbered from 1. A page past the end is empty.',
    {
      'paging.js': `export function pageItems(items, page, size) {
  const start = page * size;
  return items.slice(start, start + size - 1);
}
`,
    },
    `import { pageItems } from './paging.js';

test('pages are numbered from one and are full', () => {
  assert.deepEqual(pageItems([1, 2, 3, 4, 5], 1, 2), [1, 2]);
  assert.deepEqual(pageItems([1, 2, 3, 4, 5], 3, 2), [5]);
  assert.deepEqual(pageItems([1, 2, 3, 4, 5], 4, 2), []);
});
`),

  task('02-slug', 'Write a function from a description',
    'Write slugify(text) in slug.js: lower case, accents removed, every run of other characters becomes one hyphen, '
    + 'and no hyphen at either end. An empty result is an empty string.',
    {
      'slug.js': `export function slugify(text) {
  return text;
}
`,
    },
    `import { slugify } from './slug.js';

test('makes readable addresses', () => {
  assert.equal(slugify('Hello, World!'), 'hello-world');
  assert.equal(slugify('  Caf\\u00e9 -- Cr\\u00e8me  '), 'cafe-creme');
  assert.equal(slugify('Q3 report (final)'), 'q3-report-final');
  assert.equal(slugify('!!!'), '');
});
`),

  task('03-quantity', 'Reject bad input',
    'parseQuantity in quantity.js accepts nonsense. It must return a whole number from 1 to 999, accept surrounding '
    + 'spaces, and throw a RangeError for anything else, including decimals, signs, empty text and non-strings.',
    {
      'quantity.js': `export function parseQuantity(value) {
  return parseInt(value, 10);
}
`,
    },
    `import { parseQuantity } from './quantity.js';

test('accepts whole numbers in range', () => {
  assert.equal(parseQuantity(' 7 '), 7);
  assert.equal(parseQuantity('999'), 999);
});

test('rejects everything else', () => {
  for (const bad of ['', '0', '1000', '2.5', '3 apples', '-1', '+1', '1e2', 5, null, undefined]) {
    assert.throws(() => parseQuantity(bad), RangeError, String(bad));
  }
});
`),

  task('04-discount', 'Add a feature across two files',
    'Add discounts. In price.js, lineTotal takes an optional discountPercent (0 to 100, default 0) on each line and '
    + 'rounds to 2 decimals. In invoice.js, invoiceText adds " (-10%)" after the item name when a line is discounted.',
    {
      'price.js': `export function lineTotal(line) {
  return Math.round(line.unitPrice * line.quantity * 100) / 100;
}
`,
      'invoice.js': `import { lineTotal } from './price.js';

export function invoiceText(lines) {
  const rows = lines.map((line) => line.name + ': ' + lineTotal(line).toFixed(2));
  const total = lines.reduce((sum, line) => sum + lineTotal(line), 0);
  return rows.concat('Total: ' + total.toFixed(2)).join('\\n');
}
`,
    },
    `import { lineTotal } from './price.js';
import { invoiceText } from './invoice.js';

test('applies the discount', () => {
  assert.equal(lineTotal({ unitPrice: 9.99, quantity: 3, discountPercent: 10 }), 26.97);
  assert.equal(lineTotal({ unitPrice: 5, quantity: 2 }), 10);
});

test('says which lines were discounted', () => {
  const text = invoiceText([{ name: 'Pen', unitPrice: 2, quantity: 5, discountPercent: 10 }, { name: 'Pad', unitPrice: 3, quantity: 1 }]);
  assert.equal(text, 'Pen (-10%): 9.00\\nPad: 3.00\\nTotal: 12.00');
});
`),

  task('05-load-all', 'Fix slow, fragile loading',
    'loadAll in loader.js loads one at a time and gives up on the first failure. Load all at once. Return '
    + '{ loaded: [...values in the order of the ids], failed: [...ids that threw, in order] }.',
    {
      'loader.js': `export async function loadAll(ids, load) {
  const loaded = [];
  for (const id of ids) {
    loaded.push(await load(id));
  }
  return { loaded, failed: [] };
}
`,
    },
    `import { loadAll } from './loader.js';

test('keeps order and reports failures', async () => {
  const result = await loadAll([1, 2, 3, 4], async (id) => {
    await new Promise((resolve) => setTimeout(resolve, (5 - id) * 5));
    if (id % 2 === 0) throw new Error('no');
    return 'item ' + id;
  });
  assert.deepEqual(result, { loaded: ['item 1', 'item 3'], failed: [2, 4] });
});

test('starts every load before any finishes', async () => {
  let started = 0;
  let startedBeforeFirstEnd = 0;
  await loadAll([1, 2, 3], async () => {
    started += 1;
    await new Promise((resolve) => setTimeout(resolve, 10));
    startedBeforeFirstEnd = startedBeforeFirstEnd || started;
  });
  assert.equal(startedBeforeFirstEnd, 3);
});
`),

  task('06-money', 'Remove duplication',
    'cart.js and receipt.js each format money their own way. Create money.js exporting formatMoney(cents), which '
    + 'returns text such as "$1,234.50" and "-$0.05", and make both files use it. Their other output stays the same.',
    {
      'cart.js': `export function cartLine(name, cents) {
  return name + ' ' + '$' + (cents / 100).toFixed(2);
}
`,
      'receipt.js': `export function receiptTotal(cents) {
  return 'Total: $' + cents / 100;
}
`,
    },
    `import { readFileSync } from 'node:fs';
import { formatMoney } from './money.js';
import { cartLine } from './cart.js';
import { receiptTotal } from './receipt.js';

test('formats money one way', () => {
  assert.equal(formatMoney(123450), '$1,234.50');
  assert.equal(formatMoney(-5), '-$0.05');
  assert.equal(formatMoney(0), '$0.00');
  assert.equal(cartLine('Desk', 123450), 'Desk $1,234.50');
  assert.equal(receiptTotal(1250), 'Total: $12.50');
});

test('both files use the shared function', () => {
  for (const file of ['cart.js', 'receipt.js']) {
    assert.match(readFileSync(new URL('./' + file, import.meta.url), 'utf8'), /from '\\.\\/money\\.js'/);
  }
});
`),

  task('07-days', 'Fix a date bug',
    'daysBetween in days.js is wrong around clock changes and gives fractions. Both arguments are dates written as '
    + 'YYYY-MM-DD. Return the whole number of calendar days from the first to the second (negative if it is earlier). '
    + 'Throw a RangeError for a date that does not exist, such as 2026-02-30.',
    {
      'days.js': `export function daysBetween(from, to) {
  return (new Date(to + 'T00:00') - new Date(from + 'T00:00')) / 86400000;
}
`,
    },
    `import { daysBetween } from './days.js';

test('counts calendar days', () => {
  assert.equal(daysBetween('2026-03-01', '2026-04-01'), 31);
  assert.equal(daysBetween('2026-10-01', '2026-11-02'), 32);
  assert.equal(daysBetween('2028-02-28', '2028-03-01'), 2);
  assert.equal(daysBetween('2026-01-02', '2026-01-01'), -1);
});

test('refuses dates that do not exist', () => {
  assert.throws(() => daysBetween('2026-02-30', '2026-03-01'), RangeError);
  assert.throws(() => daysBetween('2026-01-01', 'soon'), RangeError);
});
`),

  task('08-order-status', 'Extend business rules',
    'Add a "refunded" status to order.js. Only a paid or delivered order can be refunded, and nothing can follow '
    + 'refunded. move must not change the order it is given; it returns a new one with the status and an added history '
    + 'entry. An unknown or forbidden move throws an Error naming both statuses.',
    {
      'order.js': `const NEXT = {
  new: ['paid', 'cancelled'],
  paid: ['delivered', 'cancelled'],
  delivered: [],
  cancelled: [],
};

export function move(order, status) {
  order.status = status;
  order.history.push(status);
  return order;
}

export function allowed(status) {
  return NEXT[status];
}
`,
    },
    `import { move, allowed } from './order.js';

const order = (status) => ({ id: 1, status, history: [status] });

test('follows the rules', () => {
  const paid = order('paid');
  const refunded = move(paid, 'refunded');
  assert.equal(refunded.status, 'refunded');
  assert.deepEqual(refunded.history, ['paid', 'refunded']);
  assert.deepEqual(paid, order('paid'));
  assert.equal(move(order('delivered'), 'refunded').status, 'refunded');
  assert.deepEqual(allowed('refunded'), []);
});

test('refuses forbidden moves by name', () => {
  assert.throws(() => move(order('new'), 'refunded'), /new.*refunded/);
  assert.throws(() => move(order('refunded'), 'paid'), /refunded.*paid/);
  assert.throws(() => move(order('paid'), 'lost'), /paid.*lost/);
});
`),

  task('09-api', 'Add routes to a small server',
    'In server.js add two routes. GET /health returns 200 and {"ok":true}. GET /items/:id returns the item, 404 with '
    + '{"error":"not found"} when there is none, and 400 with {"error":"bad id"} when the id is not a whole number. '
    + 'All replies are JSON with a JSON content type; any other route is 404.',
    {
      'server.js': `import { createServer } from 'node:http';
import { findItem } from './items.js';

export function buildServer() {
  return createServer((request, response) => {
    response.writeHead(404);
    response.end();
  });
}

export { findItem };
`,
      'items.js': `const ITEMS = [{ id: 1, name: 'Lamp' }, { id: 2, name: 'Chair' }];

export function findItem(id) {
  return ITEMS.find((item) => item.id === id);
}
`,
    },
    `import { buildServer } from './server.js';

async function get(path) {
  const server = buildServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch('http://127.0.0.1:' + server.address().port + path);
    assert.match(response.headers.get('content-type') ?? '', /application\\/json/);
    return [response.status, await response.json()];
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

test('answers each route', async () => {
  assert.deepEqual(await get('/health'), [200, { ok: true }]);
  assert.deepEqual(await get('/items/2'), [200, { id: 2, name: 'Chair' }]);
  assert.deepEqual(await get('/items/9'), [404, { error: 'not found' }]);
  assert.deepEqual(await get('/items/two'), [400, { error: 'bad id' }]);
  assert.deepEqual(await get('/items/1.5'), [400, { error: 'bad id' }]);
  assert.equal((await get('/nothing'))[0], 404);
});
`),

  task('10-overdue-report', 'Build a report from existing parts',
    'Write overdueByOwner(tasks, today) in report.js. A task is overdue when it is not done and its due date '
    + '(YYYY-MM-DD, may be missing) is before today. Return one entry per owner with overdue work: '
    + '{ owner, count, oldestDays, titles }, with titles oldest first. Unassigned tasks belong to "Unassigned". Sort by '
    + 'count, highest first, then owner name. Use daysLate from dates.js.',
    {
      'dates.js': `export function daysLate(due, today) {
  return Math.round((Date.parse(today + 'T00:00:00Z') - Date.parse(due + 'T00:00:00Z')) / 86400000);
}
`,
      'report.js': `export function overdueByOwner(tasks, today) {
  return [];
}
`,
    },
    `import { overdueByOwner } from './report.js';

const tasks = [
  { title: 'B', owner: 'Sam', due: '2026-01-05', done: false },
  { title: 'A', owner: 'Sam', due: '2026-01-01', done: false },
  { title: 'Done', owner: 'Sam', due: '2026-01-01', done: true },
  { title: 'Today', owner: 'Alex', due: '2026-01-10', done: false },
  { title: 'C', due: '2026-01-09', done: false },
  { title: 'D', owner: 'Alex', due: '2026-01-08', done: false },
  { title: 'No date', owner: 'Alex', done: false },
];

test('groups overdue work by owner', () => {
  assert.deepEqual(overdueByOwner(tasks, '2026-01-10'), [
    { owner: 'Sam', count: 2, oldestDays: 9, titles: ['A', 'B'] },
    { owner: 'Alex', count: 1, oldestDays: 2, titles: ['D'] },
    { owner: 'Unassigned', count: 1, oldestDays: 1, titles: ['C'] },
  ]);
  assert.deepEqual(overdueByOwner([], '2026-01-10'), []);
});
`),
];

/** Every file of the benchmark project, by its path inside it. */
export function benchmarkFiles(): Record<string, string> {
  const files: Record<string, string> = {
    'package.json': JSON.stringify({ name: 'kai-benchmark', private: true, type: 'module' }, null, 2) + '\n',
    'README.md': '# KAI benchmark\n\nTen small tasks KAI uses to measure how well a model does ordinary development work.\nEach run happens in a disposable copy, so these files stay as they are.\n',
  };
  for (const item of BENCHMARK_TASKS) {
    for (const [name, content] of Object.entries(item.files)) files['tasks/' + item.slug + '/' + name] = content;
  }
  return files;
}
