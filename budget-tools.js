(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.KRSTBudgetTools = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function parseCsv(text) {
    const source = String(text ?? '').replace(/^\uFEFF/, '');
    const rows = [];
    let row = [], field = '', quoted = false;
    for (let i = 0; i < source.length; i++) {
      const char = source[i];
      if (quoted) {
        if (char === '"' && source[i + 1] === '"') { field += '"'; i++; }
        else if (char === '"') quoted = false;
        else field += char;
      } else if (char === '"') {
        if (field.length) throw new Error(`Unexpected quote at character ${i + 1}.`);
        quoted = true;
      } else if (char === ',') {
        row.push(field); field = '';
      } else if (char === '\n' || char === '\r') {
        if (char === '\r' && source[i + 1] === '\n') i++;
        row.push(field); field = '';
        if (row.some(value => value.trim() !== '')) rows.push(row);
        row = [];
      } else field += char;
    }
    if (quoted) throw new Error('The CSV has a quoted field that never closes.');
    row.push(field);
    if (row.some(value => value.trim() !== '')) rows.push(row);
    return rows;
  }

  const headerKey = value => String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  const normalizeName = value => String(value ?? '').trim().toLocaleLowerCase();
  const validDate = value => {
    const date = String(value ?? '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
    const parsed = new Date(`${date}T00:00:00Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
  };
  const normalizeAmount = value => Number(String(value ?? '').replace(/[^\d.-]/g, ''));
  const canonicalNote = (type, note) => {
    const value = String(note ?? '').trim();
    if (type !== 'transfer') return value || null;
    return value.startsWith('[Transfer]') ? value : `[Transfer] ${value || 'Imported transfer'}`;
  };
  const transactionSignature = row => JSON.stringify([
    row.transaction_date, row.type, Number(row.amount), row.wallet_id, row.category_id || null, row.income_source || null,
    row.note || null, row.transfer_id || row.transfer_ref || null,
  ]);

  function parseTransactionCsv(text, { wallets = [], categories = [], existing = [], skipDuplicates = true } = {}) {
    const matrix = parseCsv(text);
    if (matrix.length < 2) throw new Error('The CSV needs a header row and at least one transaction row.');
    const headers = matrix[0].map(headerKey);
    const findColumn = (...names) => headers.findIndex(header => names.includes(header));
    const dateColumn = findColumn('date', 'transactiondate');
    const typeColumn = findColumn('type', 'transactiontype');
    const amountColumn = findColumn('amount', 'value');
    const walletColumn = findColumn('wallet', 'account', 'walletname', 'accountname');
    const categoryColumn = findColumn('category', 'categoryname');
    const incomeSourceColumn = findColumn('incomesource', 'source');
    const noteColumn = findColumn('note', 'description', 'memo');
    const transferIdColumn = findColumn('transferid', 'transfergroup');
    const directionColumn = findColumn('direction', 'transferdirection', 'leg');
    if ([dateColumn, typeColumn, amountColumn, walletColumn].some(index => index < 0)) {
      throw new Error('Required columns are Date, Type, Amount, and Wallet. You can export a KRST CSV to see the supported format.');
    }
    const walletByName = new Map(wallets.filter(wallet => !wallet.archived_at).map(wallet => [normalizeName(wallet.name), wallet]));
    const categoryByName = new Map(categories.map(category => [normalizeName(category.name), category]));
    const issues = [], parsed = [];
    matrix.slice(1).forEach((cells, index) => {
      const rowNumber = index + 2;
      const cell = column => column < 0 ? '' : String(cells[column] ?? '').trim();
      const rawType = cell(typeColumn).toLowerCase();
      const type = rawType === 'expense' || rawType === 'income' || rawType === 'transfer' ? rawType : '';
      const date = cell(dateColumn), amount = normalizeAmount(cell(amountColumn));
      const wallet = walletByName.get(normalizeName(cell(walletColumn)));
      const categoryName = cell(categoryColumn), category = categoryName ? categoryByName.get(normalizeName(categoryName)) : null;
      const note = cell(noteColumn), transferRef = cell(transferIdColumn);
      let direction = cell(directionColumn).toLowerCase();
      if (['from', 'source', 'debit'].includes(direction)) direction = 'expense';
      if (['to', 'destination', 'credit'].includes(direction)) direction = 'income';
      if (!validDate(date)) { issues.push(`Row ${rowNumber}: use a real date in YYYY-MM-DD format.`); return; }
      if (!type) { issues.push(`Row ${rowNumber}: Type must be Expense, Income, or Transfer.`); return; }
      if (!Number.isFinite(amount) || amount <= 0) { issues.push(`Row ${rowNumber}: Amount must be a positive number.`); return; }
      if (!wallet) { issues.push(`Row ${rowNumber}: wallet “${cell(walletColumn)}” was not found or is archived.`); return; }
      if (categoryName && !category) { issues.push(`Row ${rowNumber}: category “${categoryName}” was not found.`); return; }
      if (note.length > 120) { issues.push(`Row ${rowNumber}: Note must be 120 characters or fewer.`); return; }
      if (type === 'transfer' && !transferRef) { issues.push(`Row ${rowNumber}: transfers need a Transfer ID so both wallet entries can be paired.`); return; }
      if (type === 'transfer' && !['expense', 'income'].includes(direction)) { issues.push(`Row ${rowNumber}: transfer Direction must be Expense (from wallet) or Income (to wallet).`); return; }
      if (type !== 'transfer' && direction) { issues.push(`Row ${rowNumber}: Direction is only used for transfers.`); return; }
      const storedType = type === 'transfer' ? direction : type;
      parsed.push({ rowNumber, sourceType: type, transaction_date: date, type: storedType, amount, wallet_id: wallet.id, category_id: type === 'transfer' || type === 'income' ? null : category?.id || null, income_source: type === 'income' ? cell(incomeSourceColumn) || null : null, note: canonicalNote(type, note), transfer_ref: type === 'transfer' ? transferRef : null });
    });

    const transferGroups = new Map();
    for (const row of parsed.filter(item => item.sourceType === 'transfer')) {
      if (!transferGroups.has(row.transfer_ref)) transferGroups.set(row.transfer_ref, []);
      transferGroups.get(row.transfer_ref).push(row);
    }
    const invalidTransfers = new Set();
    for (const [ref, legs] of transferGroups) {
      const [from, to] = legs;
      if (legs.length !== 2 || !from || !to || from.type !== 'expense' || to.type !== 'income' || from.wallet_id === to.wallet_id || from.transaction_date !== to.transaction_date || from.amount !== to.amount || from.note !== to.note) {
        legs.forEach(leg => invalidTransfers.add(leg));
        issues.push(`Transfer “${ref}” needs exactly one matching Expense and Income row with the same date, amount, and note, using different wallets.`);
      }
    }
    const validRows = parsed.filter(row => !invalidTransfers.has(row));
    const existingSignatures = new Set(existing.map(row => transactionSignature({ ...row, transfer_ref: row.transfer_id || null })));
    const inputSignatures = new Set();
    const duplicates = [], rows = [];
    for (const row of validRows) {
      const signature = transactionSignature(row);
      if (skipDuplicates && (existingSignatures.has(signature) || inputSignatures.has(signature))) duplicates.push(row);
      else { rows.push(row); inputSignatures.add(signature); }
    }
    const validTransferRefs = new Set(rows.filter(row => row.sourceType === 'transfer').map(row => row.transfer_ref));
    for (const ref of transferGroups.keys()) {
      const groupRows = validRows.filter(row => row.transfer_ref === ref);
      const groupDuplicates = groupRows.filter(row => duplicates.includes(row));
      if (groupDuplicates.length && groupDuplicates.length !== 2) {
        rows.splice(0, rows.length, ...rows.filter(row => row.transfer_ref !== ref));
        validTransferRefs.delete(ref);
        issues.push(`Transfer “${ref}” was only partly recognized as a duplicate, so neither side will be imported.`);
      }
    }
    return { rows, issues, duplicates, transferRefs: [...validTransferRefs] };
  }

  function summarizeMonths(transactions, monthKeys) {
    const byMonth = new Map(monthKeys.map(month => [month, { month, income: 0, spending: 0, count: 0 }]));
    for (const transaction of transactions) {
      const month = String(transaction.transaction_date || '').slice(0, 7), entry = byMonth.get(month);
      if (!entry || transaction.transfer_id || String(transaction.note || '').startsWith('[Transfer]')) continue;
      if (transaction.type === 'expense') entry.spending += Number(transaction.amount || 0);
      if (transaction.type === 'income') entry.income += Number(transaction.amount || 0);
      if (transaction.type === 'expense' || transaction.type === 'income') entry.count++;
    }
    return [...byMonth.values()].map(entry => ({ ...entry, net: entry.income - entry.spending }));
  }

  return { parseCsv, parseTransactionCsv, summarizeMonths, transactionSignature };
});
