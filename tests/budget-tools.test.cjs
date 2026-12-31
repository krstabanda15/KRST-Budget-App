const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const tools = require('../models/budget-tools.js');

const wallets = [{ id: 'cash-id', name: 'Cash' }, { id: 'bank-id', name: 'Main, Bank' }];
const categories = [{ id: 'food-id', name: 'Food' }];

test('CSV parser handles BOM, quoted commas, escaped quotes and embedded newlines', () => {
  assert.deepEqual(tools.parseCsv('\uFEFFDate,Note\r\n2026-02-01,"Lunch, with ""friends""\nand tea"'), [
    ['Date', 'Note'], ['2026-02-01', 'Lunch, with "friends"\nand tea'],
  ]);
});

test('CSV parser rejects malformed quoted fields', () => {
  assert.throws(() => tools.parseCsv('Date,Note\n2026-02-01,"unfinished'), /never closes/);
  assert.throws(() => tools.parseCsv('Date,Note\n2026-02-01,un"expected'), /Unexpected quote/);
});

test('transaction import maps KRST headers and names and normalizes amounts', () => {
  const result = tools.parseTransactionCsv('Date,Type,Amount,Wallet,Category,Note,Logged by\n2026-02-01,Expense,"₱1,250.50",Cash,Food,"Lunch, outside",You', { wallets, categories });
  assert.equal(result.issues.length, 0);
  assert.equal(result.rows.length, 1);
  assert.deepEqual({ amount: result.rows[0].amount, wallet: result.rows[0].wallet_id, category: result.rows[0].category_id, note: result.rows[0].note }, { amount: 1250.5, wallet: 'cash-id', category: 'food-id', note: 'Lunch, outside' });
});

test('transfer import requires a matching pair on different wallets', () => {
  const csv = 'Date,Type,Amount,Wallet,Category,Note,Transfer ID,Direction\n2026-02-01,Transfer,500,Cash,,Move,move-1,Expense\n2026-02-01,Transfer,500,"Main, Bank",,Move,move-1,Income';
  const result = tools.parseTransactionCsv(csv, { wallets, categories });
  assert.equal(result.issues.length, 0);
  assert.equal(result.rows.length, 2);
  assert.deepEqual(result.rows.map(row => row.type), ['expense', 'income']);
  assert.deepEqual(result.rows.map(row => row.sourceType), ['transfer', 'transfer']);
});

test('transfer import refuses mismatched pairs as a unit', () => {
  const csv = 'Date,Type,Amount,Wallet,Transfer ID,Direction\n2026-02-01,Transfer,500,Cash,t-1,Expense\n2026-02-02,Transfer,400,"Main, Bank",t-1,Income';
  const result = tools.parseTransactionCsv(csv, { wallets, categories });
  assert.equal(result.rows.length, 0);
  assert.match(result.issues[0], /exactly one matching/);
});

test('exact duplicates are skipped and can be kept when requested', () => {
  const csv = 'Date,Type,Amount,Wallet,Category,Note\n2026-02-01,Expense,25,Cash,Food,Snack';
  const row = { transaction_date: '2026-02-01', type: 'expense', amount: 25, wallet_id: 'cash-id', category_id: 'food-id', note: 'Snack' };
  const skipped = tools.parseTransactionCsv(csv, { wallets, categories, existing: [row] });
  assert.equal(skipped.rows.length, 0);
  assert.equal(skipped.duplicates.length, 1);
  const kept = tools.parseTransactionCsv(csv, { wallets, categories, existing: [row], skipDuplicates: false });
  assert.equal(kept.rows.length, 1);
});

test('monthly statistics exclude transfer legs and return income, spending and net', () => {
  const result = tools.summarizeMonths([
    { transaction_date: '2026-01-02', type: 'income', amount: 1000 },
    { transaction_date: '2026-01-03', type: 'expense', amount: 300 },
    { transaction_date: '2026-01-04', type: 'expense', amount: 400, transfer_id: 'pair-1' },
    { transaction_date: '2026-02-02', type: 'expense', amount: 200, note: '[Transfer] Move' },
  ], ['2026-01', '2026-02']);
  assert.deepEqual(result, [
    { month: '2026-01', income: 1000, spending: 300, count: 2, net: 700 },
    { month: '2026-02', income: 0, spending: 0, count: 0, net: 0 },
  ]);
});

test('app wiring protects workspace writes and includes requested feature entry points', () => {
  const root = path.resolve(__dirname, '..');
  const app = fs.readFileSync(path.join(root, 'controllers', 'app.js'), 'utf8');
  const schema = fs.readFileSync(path.join(root, 'supabase', 'schema.sql'), 'utf8');
  const auth = fs.readFileSync(path.join(root, 'controllers', 'auth.js'), 'utf8');
  assert.match(auth, /signInWithPassword/);
  assert.match(auth, /signUp\(/);
  assert.match(auth, /resetPasswordForEmail/);
  assert.match(app, /data-action="edit-transaction"/);
  assert.match(app, /query\.eq\('id',item\.id\)/);
  assert.match(app, /transactionType\('transfer'\)/);
  assert.match(app, /workspace_members/);
  assert.match(app, /exportTransactions\(/);
  assert.match(app, /exportWorkspaceBackup\(/);
  assert.match(app, /parseTransactionCsv/);
  assert.match(app, /summarizeMonths/);
  assert.match(app, /offlineQueueDatabase/);
  assert.match(app, /enqueueOfflineTransaction/);
  assert.match(app, /window\.addEventListener\('online'/);
  assert.match(app, /retry-offline-transaction/);
  assert.match(schema, /create policy p_transaction_insert/);
  assert.match(schema, /create policy p_transaction_update/);
  assert.match(schema, /create policy p_transaction_delete/);
  assert.match(schema, /krst_editor\(workspace_id\)/);
  assert.match(schema, /role in \('admin','contributor'\)/);
  assert.match(schema, /transactions_transfer_leg_unique_idx/);
});
