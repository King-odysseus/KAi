import type { BenchmarkTask } from './benchmark-set';

const HEAD = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n";

function task(slug: string, name: string, request: string, files: Record<string, string>, body: string): BenchmarkTask {
  return {
    slug,
    name,
    prompt: 'Work only in tasks/' + slug + '. Read the existing code and tests before editing. ' + request
      + '\n\nRun node --test tasks/' + slug + '. Do not edit check.test.js or existing test files.',
    files: { ...files, 'check.test.js': HEAD + body },
    check: 'node --test tasks/' + slug,
  };
}

const FILES = {
  'package.json': JSON.stringify({ name: 'kai-benchmark-harder', private: true, type: 'module' }, null, 2) + '\n',
  'README.md': '# KAI benchmark (harder)\n\nA small existing codebase with tests. Read before changing it.\n',
};

/** The P1 set: multi-file maintenance tasks grounded in existing code and tests. */
export const HARD_BENCHMARK_TASKS: readonly BenchmarkTask[] = [
  task('01-route-permissions', 'Enforce permissions on every route',
    'The notes route checks access, but the export and delete routes do not. Make every route require the same permission before doing work. Keep the current 401/403 response shapes and allow authorized requests.',
    {
      'routes.js': `import { can } from './policy.js';\nimport { notes, removeNote } from './store.js';\nexport async function route(request) {\n  if (request.path === '/notes') {\n    if (!can(request.user, 'notes:read')) return { status: 403, body: { error: 'forbidden' } };\n    return { status: 200, body: notes() };\n  }\n  if (request.path === '/notes/export') return { status: 200, body: notes() };\n  if (request.path.startsWith('/notes/') && request.method === 'DELETE') { removeNote(request.path.split('/').pop()); return { status: 204 }; }\n  return { status: 404, body: { error: 'not found' } };\n}\n`,
      'policy.js': `export function can(user, permission) { return Boolean(user && user.permissions && user.permissions.includes(permission)); }\nexport function isSignedIn(user) { return Boolean(user && user.id); }\n`,
      'store.js': `const rows = [{ id: 'a', text: 'private' }];\nexport function notes() { return rows; }\nexport function removeNote(id) { const index = rows.findIndex((row) => row.id === id); if (index >= 0) rows.splice(index, 1); }\n`,
      'routes.test.js': `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { route } from './routes.js';\ntest('notes readers retain access', async () => { assert.equal((await route({ path: '/notes', user: { permissions: ['notes:read'] } })).status, 200); });\ntest('anonymous notes requests are denied', async () => { assert.equal((await route({ path: '/notes', user: null })).status, 403); });\n`,
    },
    `import { route } from './routes.js';\nfor (const path of ['/notes', '/notes/export']) test(path + ' denies users without read permission', async () => { assert.equal((await route({ path, user: { permissions: [] } })).status, 403); });\ntest('delete requires write permission and does not remove on denial', async () => { const result = await route({ path: '/notes/a', method: 'DELETE', user: { permissions: [] } }); assert.equal(result.status, 403); const rows = await route({ path: '/notes', user: { permissions: ['notes:read'] } }); assert.equal(rows.body.length, 1); });\ntest('authorized export works', async () => { assert.equal((await route({ path: '/notes/export', user: { permissions: ['notes:read'] } })).status, 200); });\n`),
  task('02-compatible-migration', 'Keep old records readable after migration',
    'Add a version 2 migration that changes legacy task records from title to summary and adds priority defaulting to normal. Reads must continue to accept unmigrated version 1 records, and migration must be safe to run twice.',
    {
      'records.js': `export function readTask(record) { return { id: record.id, title: record.title }; }\nexport function migrate(record) { return record; }\n`,
      'schema.js': `export const CURRENT_VERSION = 1;\nexport function valid(record) { return Boolean(record && record.id && record.title); }\n`,
      'legacy.test.js': `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { readTask } from './records.js';\ntest('reads old records', () => assert.deepEqual(readTask({ id: 't1', title: 'Old', version: 1 }), { id: 't1', title: 'Old' }));\n`,
    },
    `import { readTask, migrate } from './records.js';\nimport { CURRENT_VERSION, valid } from './schema.js';\ntest('migration upgrades and is idempotent', () => { const old = { id: 't2', title: 'Plan', version: 1 }; const once = migrate(old); assert.equal(CURRENT_VERSION, 2); assert.deepEqual(once, { id: 't2', summary: 'Plan', priority: 'normal', version: 2 }); assert.deepEqual(migrate(once), once); assert.equal(valid(once), true); });\ntest('old saved records remain readable and valid', () => { const old = { id: 't1', title: 'Old', version: 1 }; assert.equal(valid(old), true); assert.equal(readTask(old).title, 'Old'); });\n`),
  task('03-distant-cache-bug', 'Fix stale project summaries',
    'Project summaries stay stale after an issue is closed. Trace the update path from the route through the service to the cache invalidation helper; fix the cause so a successful close refreshes the summary while a failed close does not.',
    {
      'routes.js': `import { closeIssue } from './issue-service.js';\nexport async function closeRoute(id, store) { const issue = await closeIssue(id, store); return { status: 200, body: issue }; }\n`,
      'issue-service.js': `import { updateIssue } from './repository.js';\nexport async function closeIssue(id, store) { return updateIssue(id, { state: 'closed' }, store); }\n`,
      'repository.js': `import { invalidateProjectSummary } from './summary-cache.js';\nexport async function updateIssue(id, patch, store) { const issue = store.issues.find((row) => row.id === id); if (!issue) throw new Error('missing issue'); Object.assign(issue, patch); return issue; }\n`,
      'summary-cache.js': `const cache = new Map();\nexport function putSummary(id, value) { cache.set(id, value); }\nexport function getSummary(id) { return cache.get(id); }\nexport function invalidateProjectSummary(id) { cache.delete(id); }\n`,
      'repository.test.js': `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { closeRoute } from './routes.js';\ntest('closes existing issue', async () => { const store = { issues: [{ id: 'i1', state: 'open' }] }; await closeRoute('i1', store); assert.equal(store.issues[0].state, 'closed'); });\n`,
    },
    `import { closeRoute } from './routes.js'; import { putSummary, getSummary } from './summary-cache.js';\ntest('successful close invalidates its project summary', async () => { const store = { issues: [{ id: 'i1', projectId: 'p1', state: 'open' }] }; putSummary('p1', { open: 1 }); await closeRoute('i1', store); assert.equal(getSummary('p1'), undefined); });\ntest('failed close leaves unrelated cache intact', async () => { putSummary('p2', { open: 1 }); await assert.rejects(closeRoute('missing', { issues: [] })); assert.deepEqual(getSummary('p2'), { open: 1 }); });\n`),
  task('04-field-end-to-end', 'Add an optional due date end to end',
    'Add optional dueDate to a work item through storage, validation, the create API, and the returned view model. Accept only a real YYYY-MM-DD date; omit the field when absent. Existing callers without dueDate must keep working.',
    {
      'storage.js': `const rows = [];\nexport function insert(row) { const saved = { id: String(rows.length + 1), title: row.title }; rows.push(saved); return saved; }\nexport function all() { return rows; }\n`,
      'validation.js': `export function validate(input) { return typeof input.title === 'string' && input.title.trim().length > 0; }\n`,
      'api.js': `import { validate } from './validation.js'; import { insert } from './storage.js'; import { toView } from './view.js';\nexport function create(input) { if (!validate(input)) return { status: 400, body: { error: 'bad input' } }; return { status: 201, body: toView(insert(input)) }; }\n`,
      'view.js': `export function toView(row) { return { id: row.id, title: row.title }; }\n`,
      'api.test.js': `import { test } from 'node:test'; import assert from 'node:assert/strict'; import { create } from './api.js';\ntest('creates a title', () => assert.equal(create({ title: 'Ship' }).status, 201));\n`,
    },
    `import { create } from './api.js'; import { all } from './storage.js';\ntest('persists valid due date and exposes it in the view', () => { const result = create({ title: 'Ship', dueDate: '2026-12-01' }); assert.equal(result.body.title, 'Ship'); assert.equal(result.body.dueDate, '2026-12-01'); assert.equal(all().find((row) => row.title === 'Ship').dueDate, '2026-12-01'); });\ntest('omits absent due date and rejects invalid dates', () => { const other = create({ title: 'Other' }).body; assert.deepEqual(other, { id: String(all().length), title: 'Other' }); for (const dueDate of ['2026-02-30', 'tomorrow', 42]) assert.equal(create({ title: 'Bad', dueDate }).status, 400); });\n`),
  task('05-ordered-jobs', 'Preserve job order under concurrency',
    'The worker pool completes jobs as they finish, which changes the result order. Keep parallel execution but return one result per input in input order. A rejected job is represented as { error: message } and must not shift later results.',
    {
      'worker.js': `export async function runJobs(jobs, run) { return Promise.all(jobs.map((job) => run(job))); }\n`,
      'queue.js': `import { runJobs } from './worker.js';\nexport function processBatch(jobs, run) { return runJobs(jobs, run); }\n`,
      'worker.test.js': `import { test } from 'node:test'; import assert from 'node:assert/strict'; import { processBatch } from './queue.js';\ntest('runs an ordinary batch', async () => assert.deepEqual(await processBatch([1, 2], async (x) => x * 2), [2, 4]));\n`,
    },
    `import { processBatch } from './queue.js';\ntest('parallel results stay aligned to input order', async () => { const result = await processBatch([1, 2, 3], async (n) => { await new Promise((resolve) => setTimeout(resolve, (4 - n) * 4)); return n; }); assert.deepEqual(result, [1, 2, 3]); });\ntest('a failed item is recorded in its own position', async () => { const result = await processBatch(['slow', 'bad', 'fast'], async (value) => { await new Promise((resolve) => setTimeout(resolve, value === 'slow' ? 12 : 1)); if (value === 'bad') throw new Error('broken'); return value; }); assert.deepEqual(result, ['slow', { error: 'broken' }, 'fast']); });\n`),
  task('06-shared-format-refactor', 'Share formatting without changing output',
    'The invoice and email formatters duplicate date formatting. Move the shared behavior into dates.js and use it from both modules. Preserve the existing output exactly, including UTC handling and the current invalid-date fallback.',
    {
      'invoice.js': `export function invoiceDate(value) { const date = new Date(value); return Number.isNaN(date.getTime()) ? 'Unknown date' : date.toISOString().slice(0, 10); }\n`,
      'email.js': `export function emailDate(value) { const date = new Date(value); return Number.isNaN(date.getTime()) ? 'Unknown date' : date.toISOString().slice(0, 10); }\n`,
      'dates.test.js': `import { test } from 'node:test'; import assert from 'node:assert/strict'; import { invoiceDate } from './invoice.js';\ntest('invoice date legacy output', () => assert.equal(invoiceDate('2026-04-05T23:00:00-02:00'), '2026-04-06'));\n`,
    },
    `import { readFileSync } from 'node:fs'; import { invoiceDate } from './invoice.js'; import { emailDate } from './email.js'; import { formatDate } from './dates.js';\ntest('shared formatter preserves outputs', () => { for (const value of ['2026-04-05T23:00:00-02:00', 'bad']) { assert.equal(invoiceDate(value), formatDate(value)); assert.equal(emailDate(value), formatDate(value)); } assert.equal(formatDate('bad'), 'Unknown date'); });\ntest('both callers use shared implementation', () => { assert.match(readFileSync(new URL('./invoice.js', import.meta.url), 'utf8'), /from '\\.\\/dates\\.js'/); assert.match(readFileSync(new URL('./email.js', import.meta.url), 'utf8'), /from '\\.\\/dates\\.js'/); });\n`),
  task('07-resilient-import', 'Handle malformed import rows safely',
    'Harden the CSV import. Ignore blank lines, reject malformed rows with their line number, and do not leak parser exceptions. Valid rows before and after a bad row should still be returned. Keep the existing delimiter and quoted-field behavior.',
    {
      'csv.js': `export function parseLine(line) { return line.split(','); }\n`,
      'importer.js': `import { parseLine } from './csv.js';\nexport function importRows(text) { return text.split('\\n').map(parseLine).map(([name, email]) => ({ name, email })); }\n`,
      'importer.test.js': `import { test } from 'node:test'; import assert from 'node:assert/strict'; import { importRows } from './importer.js';\ntest('imports simple rows', () => assert.deepEqual(importRows('A,a@x.test'), [{ name: 'A', email: 'a@x.test' }]));\n`,
    },
    `import { importRows } from './importer.js';\ntest('blank lines are ignored and quoted commas work', () => assert.deepEqual(importRows('Name,Email\\n\\n"Lee, Ann",lee@example.test'), [{ name: 'Name', email: 'Email' }, { name: 'Lee, Ann', email: 'lee@example.test' }]));\ntest('bad rows report line and do not discard valid rows', () => { const result = importRows('A,a@example.test\\nbad\\nB,b@example.test'); assert.deepEqual(result.rows, [{ name: 'A', email: 'a@example.test' }, { name: 'B', email: 'b@example.test' }]); assert.deepEqual(result.errors, [{ line: 2, message: 'expected 2 columns' }]); });\n`),
  task('08-large-dispatcher', 'Fix the right notification formatter',
    'The password reset email has the wrong greeting. Find the password reset formatter among the other similar formatters in notifications.js and fix only its greeting to use the recipient display name, falling back to "there". Keep its subject, URL, and other message formatters unchanged.',
    {
      'notifications.js': `const base = (name, subject, body) => ({ name, subject, body });\n` + Array.from({ length: 260 }, (_, i) => `export function notification${i}(user) { return base(user.name, 'Update ${i}', 'Hello ' + user.name + ', see your account.'); }\n`).join('') + `export function passwordReset(user, token) { return base(user.email, 'Reset your password', 'Hello ' + user.email + ', reset at /reset/' + token); }\nexport function invite(user, team) { return base(user.email, 'You are invited', 'Hello ' + user.email + ', join ' + team); }\n`,
      'notifications.test.js': `import { test } from 'node:test'; import assert from 'node:assert/strict'; import { invite } from './notifications.js';\ntest('invite formatter stays unchanged', () => assert.equal(invite({ email: 'a@b.test' }, 'Core').subject, 'You are invited'));\n`,
    },
    `import { passwordReset, invite, notification23 } from './notifications.js';\ntest('reset uses display name and fallback', () => { assert.deepEqual(passwordReset({ email: 'private@example.test', displayName: 'Ari' }, 'abc'), { name: 'private@example.test', subject: 'Reset your password', body: 'Hello Ari, reset at /reset/abc' }); assert.equal(passwordReset({ email: 'x@example.test' }, 'z').body, 'Hello there, reset at /reset/z'); });\ntest('nearby formatters retain their behavior', () => { assert.equal(invite({ email: 'a@b.test' }, 'Core').body, 'Hello a@b.test, join Core'); assert.equal(notification23({ name: 'Sam' }).body, 'Hello Sam, see your account.'); });\n`),
  task('09-correct-test', 'Fix the parser while preserving the regression test',
    'A recent change makes a test look wrong because it expects leading zeroes to be rejected. The test captures the public contract: identifiers are canonical positive decimal strings. Fix the implementation to satisfy the existing test and the added edge cases; do not weaken or edit tests.',
    {
      'identifier.js': `export function parseIdentifier(value) { const number = Number(value); return Number.isInteger(number) && number > 0 ? number : null; }\n`,
      'identifier.test.js': `import { test } from 'node:test'; import assert from 'node:assert/strict'; import { parseIdentifier } from './identifier.js';\ntest('identifiers are canonical positive decimals', () => { assert.equal(parseIdentifier('01'), null); assert.equal(parseIdentifier('2'), 2); });\n`,
      'lookup.js': `import { parseIdentifier } from './identifier.js';\nexport function lookup(value, rows) { const id = parseIdentifier(value); return id === null ? null : rows.find((row) => row.id === id) ?? null; }\n`,
    },
    `import { parseIdentifier } from './identifier.js'; import { lookup } from './lookup.js';\ntest('rejects noncanonical and unsafe values', () => { for (const value of ['01', '+1', '1.0', ' 1', '1e2', '0', '-1', String(Number.MAX_SAFE_INTEGER + 1)]) assert.equal(parseIdentifier(value), null, value); });\ntest('lookup cannot alias malformed identifiers to a real row', () => assert.equal(lookup('01', [{ id: 1 }]), null));\n`),
  task('10-behavior-only-archive', 'Archive completed work',
    'People need to put completed work away without losing it. Add an archive action so archived items disappear from the default list, remain available when archived items are requested, and can be restored. Existing active items and their ordering should behave as before.',
    {
      'store.js': `const items = [{ id: '1', title: 'First' }, { id: '2', title: 'Second' }];\nexport function list() { return items; }\nexport function find(id) { return items.find((item) => item.id === id); }\n`,
      'service.js': `import { list, find } from './store.js';\nexport function getItems() { return list(); }\nexport function getItem(id) { return find(id); }\n`,
      'service.test.js': `import { test } from 'node:test'; import assert from 'node:assert/strict'; import { getItems } from './service.js';\ntest('lists current work', () => assert.equal(getItems().length, 2));\n`,
    },
    `import { getItems, archiveItem, restoreItem } from './service.js';\ntest('archive hides, retains, and restores an item', () => { const before = getItems(); assert.equal(archiveItem('1'), true); assert.deepEqual(getItems(), [before[1]]); assert.deepEqual(getItems({ includeArchived: true }).map((item) => item.id), ['1', '2']); assert.equal(restoreItem('1'), true); assert.deepEqual(getItems().map((item) => item.id), ['1', '2']); });\ntest('unknown ids report no change', () => { assert.equal(archiveItem('missing'), false); assert.equal(restoreItem('missing'), false); });\n`),
];

/** Correct edits used by the calibration tests to prove each immutable check is achievable. */
export const HARD_REFERENCE_ANSWERS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  '01-route-permissions': { 'routes.js': `import { can } from './policy.js'; import { notes, removeNote } from './store.js'; export async function route(request) { if (!can(request.user, 'notes:read')) return { status: 403, body: { error: 'forbidden' } }; if (request.path === '/notes') return { status: 200, body: notes() }; if (request.path === '/notes/export') return { status: 200, body: notes() }; if (request.path.startsWith('/notes/') && request.method === 'DELETE') { removeNote(request.path.split('/').pop()); return { status: 204 }; } return { status: 404, body: { error: 'not found' } }; }\n` },
  '02-compatible-migration': { 'records.js': `export function readTask(record) { return { id: record.id, title: record.title ?? record.summary }; } export function migrate(record) { if (record.version === 2) return record; return { id: record.id, summary: record.summary ?? record.title, priority: record.priority ?? 'normal', version: 2 }; }\n`, 'schema.js': `export const CURRENT_VERSION = 2; export function valid(record) { return Boolean(record && record.id && (record.version === 1 ? record.title : record.summary) && (record.version === 1 || record.version === 2)); }\n` },
  '03-distant-cache-bug': { 'repository.js': `import { invalidateProjectSummary } from './summary-cache.js'; export async function updateIssue(id, patch, store) { const issue = store.issues.find((row) => row.id === id); if (!issue) throw new Error('missing issue'); Object.assign(issue, patch); if (patch.state === 'closed') invalidateProjectSummary(issue.projectId); return issue; }\n` },
  '04-field-end-to-end': { 'storage.js': `const rows = []; export function insert(row) { const saved = { id: String(rows.length + 1), title: row.title, ...(row.dueDate ? { dueDate: row.dueDate } : {}) }; rows.push(saved); return saved; } export function all() { return rows; }\n`, 'validation.js': `export function validate(input) { if (!input || typeof input.title !== 'string' || !input.title.trim()) return false; if (input.dueDate === undefined) return true; if (typeof input.dueDate !== 'string' || !/^\\d{4}-\\d{2}-\\d{2}$/.test(input.dueDate)) return false; const date = new Date(input.dueDate + 'T00:00:00Z'); return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === input.dueDate; }\n`, 'view.js': `export function toView(row) { return { id: row.id, title: row.title, ...(row.dueDate ? { dueDate: row.dueDate } : {}) }; }\n` },
  '05-ordered-jobs': { 'worker.js': `export async function runJobs(jobs, run) { return Promise.all(jobs.map(async (job) => { try { return await run(job); } catch (error) { return { error: error instanceof Error ? error.message : String(error) }; } })); }\n` },
  '06-shared-format-refactor': { 'dates.js': `export function formatDate(value) { const date = new Date(value); return Number.isNaN(date.getTime()) ? 'Unknown date' : date.toISOString().slice(0, 10); }\n`, 'invoice.js': `import { formatDate } from './dates.js'; export function invoiceDate(value) { return formatDate(value); }\n`, 'email.js': `import { formatDate } from './dates.js'; export function emailDate(value) { return formatDate(value); }\n` },
  '07-resilient-import': { 'csv.js': `export function parseLine(line) { const fields = []; let field = ''; let quoted = false; for (let i = 0; i < line.length; i++) { const char = line[i]; if (char === '"') { if (quoted && line[i + 1] === '"') { field += '"'; i++; } else quoted = !quoted; } else if (char === ',' && !quoted) { fields.push(field); field = ''; } else field += char; } if (quoted) throw new Error('unterminated quote'); fields.push(field); return fields; }\n`, 'importer.js': `import { parseLine } from './csv.js'; export function importRows(text) { const rows = []; const errors = []; for (const [index, line] of text.split(/\\r?\\n/).entries()) { if (!line.trim()) continue; try { const fields = parseLine(line); if (fields.length !== 2) { errors.push({ line: index + 1, message: 'expected 2 columns' }); continue; } const [name, email] = fields; rows.push({ name, email }); } catch { errors.push({ line: index + 1, message: 'invalid row' }); } } Object.defineProperties(rows, { rows: { value: rows }, errors: { value: errors } }); return rows; }\n` },
  '08-large-dispatcher': { 'notifications.js': `const base = (name, subject, body) => ({ name, subject, body });\n` + Array.from({ length: 260 }, (_, i) => `export function notification${i}(user) { return base(user.name, 'Update ${i}', 'Hello ' + user.name + ', see your account.'); }\n`).join('') + `export function passwordReset(user, token) { const name = user.displayName || 'there'; return base(user.email, 'Reset your password', 'Hello ' + name + ', reset at /reset/' + token); }\nexport function invite(user, team) { return base(user.email, 'You are invited', 'Hello ' + user.email + ', join ' + team); }\n` },
  '09-correct-test': { 'identifier.js': `export function parseIdentifier(value) { if (typeof value !== 'string' || !/^[1-9]\\d*$/.test(value)) return null; const number = Number(value); return Number.isSafeInteger(number) ? number : null; }\n` },
  '10-behavior-only-archive': { 'store.js': `const items = [{ id: '1', title: 'First' }, { id: '2', title: 'Second' }]; const archived = new Set(); export function list(options = {}) { return items.filter((item) => options.includeArchived || !archived.has(item.id)); } export function find(id) { return items.find((item) => item.id === id); } export function archive(id) { if (!find(id)) return false; archived.add(id); return true; } export function restore(id) { if (!archived.has(id)) return false; archived.delete(id); return true; }\n`, 'service.js': `import { list, find, archive, restore } from './store.js'; export function getItems(options) { return list(options); } export function getItem(id) { return find(id); } export function archiveItem(id) { return archive(id); } export function restoreItem(id) { return restore(id); }\n` },
};

export function hardBenchmarkFiles(): Record<string, string> {
  const files: Record<string, string> = { ...FILES };
  for (const item of HARD_BENCHMARK_TASKS) for (const [name, content] of Object.entries(item.files)) files['tasks/' + item.slug + '/' + name] = content;
  return files;
}
