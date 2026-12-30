(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const db = window.supabase?.createClient && window.KRST_SUPABASE_URL && window.KRST_SUPABASE_PUBLISHABLE_KEY
    ? window.supabase.createClient(window.KRST_SUPABASE_URL, window.KRST_SUPABASE_PUBLISHABLE_KEY)
    : null;
  const state = { user: null, profile: null, workspaces: [], workspace: null, wallets: [], categories: [], transactions: [], members: [], spent: [] };
  let initializingUser = null;
  let initializationTask = null;
  const localDate = (date = new Date()) => { const year=date.getFullYear(), month=String(date.getMonth()+1).padStart(2,'0'), day=String(date.getDate()).padStart(2,'0'); return `${year}-${month}-${day}`; };
  const money = value => `₱${Number(value || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
  let noticeTimer;
  function notice(message, error = false) { const el = $('#app-notice'); el.textContent = message; el.classList.toggle('notice-error', error); el.hidden = false; clearTimeout(noticeTimer); noticeTimer = setTimeout(() => { el.hidden = true; }, 4500); }
  function setSignedIn(yes) { $('#auth-screen').hidden = yes; $('.sidebar').hidden = !yes; $('#app-main').hidden = !yes; $('.mobile-nav').hidden = !yes; $('.add-button').hidden = !yes; }
  function currentName() { return state.profile?.full_name || state.user?.user_metadata?.full_name || 'Kim Reuben Tabanda'; }
  function setGreeting() { $('#greeting').textContent = `Good morning, ${currentName()}`; $('.account strong').textContent = currentName(); $('.account small').textContent = state.user?.email || ''; $('.avatar').textContent = currentName().slice(0,1).toUpperCase(); }
  function makeOption(item, selected = '') { return new Option(item.name, item.id, false, item.id === selected); }
  function checked(result) { if (result.error) throw result.error; return result.data; }
  async function ensureWorkspace(name, type) {
    const result = type === 'individual'
      ? await db.rpc('krst_personal_workspace', { workspace_name: name })
      : await db.rpc('krst_shared_workspace', { workspace_name: name });
    const data = checked(result);
    return type === 'individual' ? data : data?.[0]?.workspace_id;
  }
  const defaultCategories = [
    { name:'Food', icon:'🍜', monthly_limit:0 }, { name:'Groceries', icon:'🛒', monthly_limit:0 },
    { name:'Bills', icon:'🧾', monthly_limit:0 }, { name:'Transport', icon:'🚌', monthly_limit:0 },
    { name:'Savings', icon:'🐷', monthly_limit:0 }
  ];
  async function seedWorkspace(workspaceId) {
    const cats = checked(await db.from('categories').select('name').eq('workspace_id', workspaceId)) || [];
    const categoryNames = new Set(cats.map(c => c.name.toLowerCase()));
    const newCategories = defaultCategories.filter(c => !categoryNames.has(c.name.toLowerCase())).map(c => ({ ...c, workspace_id:workspaceId }));
    if (newCategories.length) checked(await db.from('categories').insert(newCategories));
    const existingWallets = checked(await db.from('wallets').select('name').eq('workspace_id', workspaceId)) || [];
    const present = new Set(existingWallets.map(w => w.name.toLowerCase()));
    // Never invent real-looking opening balances. A new workspace gets one empty cash wallet.
    const starterWallets = present.size ? [] : [{ name:'Cash', type:'cash', balance:0, workspace_id:workspaceId, owner_id:state.user.id }];
    if (starterWallets.length) checked(await db.from('wallets').insert(starterWallets));
  }
  async function initialize(session) {
    if (!session?.user || !db) return;
    if (initializingUser === session.user.id && initializationTask) return initializationTask;
    initializingUser = session.user.id;
    initializationTask = initializeUser(session);
    try { await initializationTask; } finally { initializationTask = null; }
  }
  async function initializeUser(session) {
    state.user = session.user;
    try {
      const profileResult = await db.from('profiles').select('full_name').eq('id', state.user.id).maybeSingle();
      if (profileResult.error) throw profileResult.error;
      state.profile = profileResult.data;
      if (!state.profile) {
        const fullName = state.user.user_metadata?.full_name || 'Kim Reuben Tabanda';
        checked(await db.from('profiles').upsert({ id:state.user.id, full_name:fullName }));
        state.profile = { full_name:fullName };
      }
      let memberRows = checked(await db.from('workspace_members').select('workspace_id,workspaces(id,name,type,invite_code,created_by)').eq('user_id', state.user.id)) || [];
      let workspaces = memberRows.map(row => Array.isArray(row.workspaces) ? row.workspaces[0] : row.workspaces).filter(Boolean);
      let newPersonalWorkspaceId = null;
      if (!workspaces.some(w => w.type === 'individual')) newPersonalWorkspaceId = await ensureWorkspace('Personal Budget', 'individual');
      memberRows = checked(await db.from('workspace_members').select('workspace_id,workspaces(id,name,type,invite_code,created_by)').eq('user_id', state.user.id)) || [];
      state.workspaces = memberRows.map(row => Array.isArray(row.workspaces) ? row.workspaces[0] : row.workspaces).filter(Boolean);
      if (!state.workspaces.length) throw new Error('No workspaces were returned. Check the workspace policies and RPC permissions in Supabase.');
      if (newPersonalWorkspaceId) await seedWorkspace(newPersonalWorkspaceId);
      const saved = sessionStorage.getItem(`krst-active-${state.user.id}`);
      state.workspace = state.workspaces.find(w => w.id === saved) || state.workspaces.find(w => w.type === 'individual') || state.workspaces[0];
      setSignedIn(true); setGreeting(); $('#today-label').textContent = new Date().toLocaleDateString('en-PH',{ weekday:'long', month:'long', day:'numeric' }).toUpperCase(); syncPageFromLocation();
      await loadWorkspace();
    } catch (error) {
      setSignedIn(true); setGreeting(); notice(`Supabase setup could not finish: ${error.message}. Check that supabase/schema.sql has been applied.`, true);
    }
  }
  async function loadWorkspace() {
    if (!state.workspace) return;
    $('#workspace-name').textContent = state.workspace.name; $('#workspace-type').textContent = state.workspace.type === 'shared' ? 'Shared budget' : 'Personal budget';
    const id = state.workspace.id;
    const [wallets, categories, transactions, members] = await Promise.all([
      db.from('wallets').select('id,name,type,balance,is_private,owner_id').eq('workspace_id', id).order('created_at'),
      db.from('categories').select('id,name,icon,monthly_limit').eq('workspace_id', id).order('name'),
      db.from('transactions').select('id,type,amount,note,transfer_id,transaction_date,created_at,logged_by_user_id,wallet_id,category_id').eq('workspace_id', id).order('created_at',{ascending:false}).limit(50),
      db.from('workspace_members').select('user_id,role,profiles!workspace_members_user_id_profiles_fkey(full_name)').eq('workspace_id', id)
    ]);
    state.wallets = checked(wallets) || []; state.categories = checked(categories) || []; state.transactions = checked(transactions) || []; state.members = checked(members) || [];
    const start = new Date(); start.setDate(1); const date = localDate(start);
    const spending = checked(await db.from('transactions').select('category_id,type,amount').eq('workspace_id',id).gte('transaction_date',date).lte('transaction_date',localDate())) || [];
    state.spent = spending.filter(t => t.type === 'expense' && !String(t.note || '').startsWith('[Transfer]'));
    render();
  }
  function spentFor(categoryId) { return state.spent.filter(t => t.category_id === categoryId).reduce((sum,t) => sum + Number(t.amount),0); }
  function budgetRows(items) {
    if (!items.length) return '<p class="empty-state">No categories yet. Add one below.</p>';
    return items.map(c => { const spent=spentFor(c.id), limit=Number(c.monthly_limit); const pct=limit?Math.min(100,spent/limit*100):0; const color=pct>=100?'#c96b5e':pct>=80?'#d6a650':'#6d8b75'; return `<div class="budget-row"><span>${esc(c.icon || '•')}</span><div><div class="budget-line"><b>${esc(c.name)}</b><strong>${money(spent)} <i>/ ${limit?money(limit):'No limit'}</i></strong></div><div class="track"><div style="width:${pct}%;background:${color}"></div></div></div></div>`; }).join('');
  }
  function transactionRows(items) {
    if (!items.length) return '<p class="empty-state">No transactions yet. Use + to add your first one.</p>';
    return items.map(t => { const wallet=state.wallets.find(w=>w.id===t.wallet_id), cat=state.categories.find(c=>c.id===t.category_id); const amount=Number(t.amount); const type=t.type, isTransfer=String(t.note||'').startsWith('[Transfer]'); const title=isTransfer?String(t.note).replace(/^\[Transfer\]\s*/, ''):(t.note || cat?.name || type); return `<div class="transaction"><span class="tx-icon">${isTransfer?'↔️':type==='income'?'💼':'🧾'}</span><div class="tx-info"><b>${esc(title)}</b><small>${isTransfer?'Transfer':esc(cat?.name || type)} · ${esc(wallet?.name || 'Wallet')} · ${t.logged_by_user_id===state.user.id?'You':'Household'} · ${esc(t.transaction_date)}</small></div><strong class="${type==='income'?'income':'expense'}">${type==='income'?'+':'−'}${money(amount)}</strong></div>`; }).join('');
  }
  function render() {
    const total=state.wallets.reduce((sum,w)=>sum+Number(w.balance),0), spent=state.spent.reduce((sum,t)=>sum+Number(t.amount),0), limits=state.categories.reduce((sum,c)=>sum+Number(c.monthly_limit),0);
    $('#total').textContent=money(total); $('#wallet-count').textContent=`${state.wallets.length} ${state.wallets.length===1?'wallet':'wallets'}`;
    $('#monthly-spend').innerHTML=`${money(spent)} <span>${limits?`of ${money(limits)}`:'spent this month'}</span>`; $('#spend-progress').style.width=`${limits?Math.min(100,spent/limits*100):0}%`;
    $('#budget-preview').innerHTML=budgetRows(state.categories.slice(0,3)); $('#transactions').innerHTML=transactionRows(state.transactions.slice(0,8));
    fillTransactionSelectors();
    if (!$('#secondary-view').hidden) renderPage(location.hash.slice(1) || 'home');
  }
  function fillTransactionSelectors() {
    const from=$('#wallet').value, to=$('#to-wallet').value, cat=$('#category').value;
    $('#wallet').replaceChildren(...state.wallets.map(w=>makeOption(w,from))); $('#to-wallet').replaceChildren(...state.wallets.map(w=>makeOption(w,to)));
    $('#category').replaceChildren(...state.categories.map(c=>makeOption(c,cat)));
  }
  function goPage(name) {
    const allowedPages = new Set(['home', 'budgets', 'wallets', 'settings']);
    if (!allowedPages.has(name)) name = 'home';
    const home=name==='home'; $('#home-overview').hidden=!home; $('#home-activity').hidden=!home; $('#secondary-view').hidden=home; $('.add-button').hidden=false;
    document.querySelectorAll('.sidebar nav a,.mobile-nav a').forEach(a=>{ const active=a.getAttribute('href')===`#${name}`; a.classList.toggle(a.closest('.mobile-nav')?'selected':'active',active); if(active)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current'); });
    $('#greeting').textContent=home?`Good morning, ${currentName()}`:name[0].toUpperCase()+name.slice(1);
    if (!home) renderPage(name);
    if (location.hash !== `#${name}`) history.pushState({ page:name },'',`#${name}`);
  }
  function syncPageFromLocation() {
    const requested = location.hash.slice(1).toLowerCase();
    const page = ['home','budgets','wallets','settings'].includes(requested) ? requested : 'home';
    const home=page==='home'; $('#home-overview').hidden=!home; $('#home-activity').hidden=!home; $('#secondary-view').hidden=home;
    document.querySelectorAll('.sidebar nav a,.mobile-nav a').forEach(a=>{ const active=a.getAttribute('href')===`#${page}`; a.classList.toggle(a.closest('.mobile-nav')?'selected':'active',active); if(active)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current'); });
    $('#greeting').textContent=home?`Good morning, ${currentName()}`:page[0].toUpperCase()+page.slice(1);
    if(!home) renderPage(page);
  }
  function renderPage(name) {
    const view=$('#secondary-view');
    if (name==='budgets') {
      view.innerHTML=`<div class="page-heading"><div><h2>Budgets</h2><p>Monthly category limits and spending</p></div><button class="save" data-action="add-category">+ Add Category / Edit Limit</button></div><div class="manager-list">${budgetRows(state.categories)}</div>`;
    } else if (name==='wallets') {
      view.innerHTML=`<div class="page-heading"><div><h2>Wallets</h2><p>Balances in ${esc(state.workspace?.name)}</p></div><button class="save" data-action="add-wallet">+ Add Wallet</button></div><div class="wallet-filter"><button class="small-save wallet-scope active" data-scope="all">All</button><button class="small-save wallet-scope" data-scope="private">Private</button><button class="small-save wallet-scope" data-scope="shared">Shared</button></div><div class="manager-list wallet-manager">${walletRows('all')}</div>`;
    } else if (name==='settings') {
      const invite=state.workspace?.invite_code || 'Personal workspace';
      view.innerHTML=`<div class="page-heading"><div><h2>Settings</h2><p>Profile and household access</p></div></div><section class="settings-form"><h3>Profile</h3><p>${esc(currentName())}<br>${esc(state.user?.email||'')}</p></section><section class="settings-form"><h3>Current workspace invite code</h3><div class="invite-line"><strong>${esc(invite)}</strong><button class="small-save" data-action="copy-code" ${state.workspace?.invite_code?'':'disabled'}>Copy Code</button></div><p>${state.workspace?.invite_code?'Share this code with household members.':'Invite codes are available for shared workspaces.'}</p></section><section class="settings-form"><h3>Household members</h3><div class="member-list">${state.members.map(m=>`<div class="member-row"><span>${esc(m.profiles?.full_name|| (m.user_id===state.user.id?currentName():'KRST member'))}</span><b>${esc(m.role[0].toUpperCase()+m.role.slice(1))}</b></div>`).join('')}</div></section>`;
    } else { view.innerHTML='<p class="empty-state">This page is unavailable.</p>'; }
  }
  function walletRows(scope) { const list=state.wallets.filter(w=>scope==='all'||(scope==='private'?w.is_private:!w.is_private)); return list.length?list.map(w=>`<div class="manager-row"><b>${esc(w.name)} · ${esc(w.type)}</b><strong>${money(w.balance)}</strong><span>${w.is_private?'Private':'Shared'}</span></div>`).join(''):'<p class="empty-state">No wallets in this view.</p>'; }
  function showOverlay(id) { $(`#${id}`).hidden=false; }
  function closeOverlay(id) { $(`#${id}`).hidden=true; }
  function transactionType(type) { document.querySelectorAll('#transaction-types button').forEach(b=>{const selected=b.dataset.type===type;b.classList.toggle('chosen',selected);b.setAttribute('aria-pressed',String(selected));}); const transfer=type==='transfer'; $('#category-wrap').hidden=transfer; $('#to-wallet-wrap').hidden=!transfer; $('#category').required=!transfer; $('#to-wallet').required=transfer; $('#modal-copy').textContent=transfer?'Move funds between two wallets.':`Log an ${type}.`; }
  async function saveTransaction(event) {
    event.preventDefault(); const formElement=event.currentTarget, form=new FormData(formElement), type=$('#transaction-types .chosen').dataset.type, amount=Number(form.get('amount')), walletId=form.get('wallet'), categoryId=form.get('category'), note=String(form.get('note')||'').trim(), date=form.get('date');
    if (!Number.isFinite(amount)||!(amount>0)) return; const button=$('#save-transaction'); button.disabled=true;
    try {
      if (type==='transfer') {
        const toId=form.get('toWallet'); if (toId===walletId) throw new Error('Choose two different wallets for a transfer.');
        const source=state.wallets.find(w=>w.id===walletId), destination=state.wallets.find(w=>w.id===toId);
        const transferNote=`[Transfer] ${note||`${source?.name} → ${destination?.name}`}`;
        const common={ workspace_id:state.workspace.id, logged_by_user_id:state.user.id, amount, transaction_date:date, note:transferNote };
        checked(await db.from('transactions').insert([{...common,wallet_id:walletId,type:'expense'},{...common,wallet_id:toId,type:'income'}]));
      } else checked(await db.from('transactions').insert({workspace_id:state.workspace.id,wallet_id:walletId,category_id:categoryId||null,logged_by_user_id:state.user.id,type,amount,note:note||null,transaction_date:date}));
      formElement.reset(); $('#transaction-date').value=localDate(); transactionType('expense'); closeOverlay('overlay'); await loadWorkspace(); notice('Transaction saved to Supabase.');
    } catch(error) { notice(`Could not save transaction: ${error.message}`,true); }
    finally { button.disabled=false; }
  }
  async function saveCategory() {
    const name=prompt('Category name'); if (!name?.trim()) return; const rawLimit=prompt('Monthly limit','5000'); if(rawLimit===null)return; const limit=Number(rawLimit); if (!Number.isFinite(limit)||limit<0) return notice('Enter a valid monthly limit.',true);
    try { checked(await db.from('categories').insert({workspace_id:state.workspace.id,name:name.trim(),icon:'•',monthly_limit:limit})); await loadWorkspace(); goPage('budgets'); notice('Category saved to Supabase.'); } catch(error) { notice(`Could not save category: ${error.message}`,true); }
  }
  async function saveLimit(category) {
    const value=prompt(`Monthly limit for ${category.name}`,category.monthly_limit); if (value===null) return; const limit=Number(value); if (!Number.isFinite(limit)||limit<0) return notice('Enter a valid monthly limit.',true);
    try { checked(await db.from('categories').update({monthly_limit:limit}).eq('id',category.id)); await loadWorkspace(); notice('Budget limit saved to Supabase.'); } catch(error) { notice(`Could not update limit: ${error.message}`,true); }
  }
  async function addWallet() {
    const name=prompt('Wallet name'); if (!name?.trim()) return; const rawBalance=prompt('Opening balance','0'); if(rawBalance===null)return; const balance=Number(rawBalance); if (!Number.isFinite(balance)||balance<0) return notice('Enter a valid opening balance.',true); const type=(prompt('Type: cash, bank, or ewallet','cash')||'cash').toLowerCase(); if (!['cash','bank','ewallet'].includes(type)) return notice('Wallet type must be cash, bank, or ewallet.',true); const is_private=confirm('Keep this wallet private to you? Choose Cancel for a shared wallet.');
    try { checked(await db.from('wallets').insert({workspace_id:state.workspace.id,owner_id:state.user.id,name:name.trim(),type,balance,is_private})); await loadWorkspace(); goPage('wallets'); notice('Wallet saved to Supabase.'); } catch(error) { notice(`Could not add wallet: ${error.message}`,true); }
  }
  async function createWorkspace(event) {
    event.preventDefault(); const form=event.currentTarget, name=new FormData(form).get('name').trim(); if (!name) return;
    try { const id=await ensureWorkspace(name,'shared'); await seedWorkspace(id); form.reset(); await loadWorkspaces(); state.workspace=state.workspaces.find(w=>w.id===id); sessionStorage.setItem(`krst-active-${state.user.id}`,id); await loadWorkspace(); closeOverlay('workspace-overlay'); notice('Shared workspace created in Supabase.'); } catch(error) { notice(`Could not create workspace: ${error.message}`,true); }
  }
  async function loadWorkspaces() { const rows=checked(await db.from('workspace_members').select('workspace_id,workspaces(id,name,type,invite_code,created_by)').eq('user_id',state.user.id))||[]; state.workspaces=rows.map(r=>Array.isArray(r.workspaces)?r.workspaces[0]:r.workspaces).filter(Boolean); }
  async function joinWorkspace(event) {
    event.preventDefault(); const form=event.currentTarget, code=new FormData(form).get('code').trim().toUpperCase();
    try { const id=checked(await db.rpc('krst_join_workspace',{code})); await loadWorkspaces(); state.workspace=state.workspaces.find(w=>w.id===id); sessionStorage.setItem(`krst-active-${state.user.id}`,id); await loadWorkspace(); closeOverlay('workspace-overlay'); form.reset(); notice('Joined workspace.'); } catch(error) { notice(`Could not join workspace: ${error.message}`,true); }
  }
  function renderWorkspacePicker() { $('#workspace-list').innerHTML=state.workspaces.map(w=>`<button class="manager-row workspace-choice ${w.id===state.workspace?.id?'current':''}" data-workspace-id="${esc(w.id)}"><b>${esc(w.name)}</b><span>${w.type==='shared'?'Shared':'Personal'}${w.invite_code?` · ${esc(w.invite_code)}`:''}</span></button>`).join(''); }
  async function signOut() { if (db) await db.auth.signOut(); }
  document.addEventListener('click', async event => {
    if (event.target.classList.contains('overlay')) { event.target.hidden=true; return; }
    const nav=event.target.closest('.sidebar nav a,.mobile-nav a'); if (nav) { event.preventDefault(); goPage(nav.hash.slice(1)); return; }
    if (event.target.closest('#see-all')) { event.preventDefault(); goPage('budgets'); return; }
    if (event.target.closest('#open-modal')) { transactionType('expense'); $('#transaction-date').value=localDate(); fillTransactionSelectors(); showOverlay('overlay'); $('#amount').focus(); return; }
    if (event.target.closest('#workspace-switcher')) { renderWorkspacePicker(); showOverlay('workspace-overlay'); return; }
    if (event.target.closest('#balance-menu')) { $('#quick-wallet-list').innerHTML=walletRows('all'); showOverlay('balance-overlay'); return; }
    if (event.target.closest('#quick-transfer')) { closeOverlay('balance-overlay'); transactionType('transfer'); $('#transaction-date').value=localDate(); fillTransactionSelectors(); showOverlay('overlay'); return; }
    if (event.target.closest('#close-modal')) { closeOverlay('overlay'); return; }
    const closer=event.target.closest('[data-close]'); if (closer) { closeOverlay(closer.dataset.close); return; }
    const type=event.target.closest('#transaction-types button'); if (type) { transactionType(type.dataset.type); return; }
    const choice=event.target.closest('[data-workspace-id]'); if (choice) { try { state.workspace=state.workspaces.find(w=>w.id===choice.dataset.workspaceId); sessionStorage.setItem(`krst-active-${state.user.id}`,state.workspace.id); await loadWorkspace(); closeOverlay('workspace-overlay'); } catch(error) { notice(`Could not load workspace: ${error.message}`,true); } return; }
    const scope=event.target.closest('.wallet-scope'); if (scope) { document.querySelectorAll('.wallet-scope').forEach(b=>b.classList.toggle('active',b===scope)); $('.wallet-manager').innerHTML=walletRows(scope.dataset.scope); return; }
    const action=event.target.closest('[data-action]')?.dataset.action; if (action==='add-category') return saveCategory(); if (action==='add-wallet') return addWallet();
    if (action==='copy-code' && state.workspace?.invite_code) { try { await navigator.clipboard.writeText(state.workspace.invite_code); notice('Invite code copied.'); } catch { prompt('Copy this invite code',state.workspace.invite_code); } return; }
    if (event.target.closest('#tutorial-close,#tutorial-skip')) $('#tutorial').hidden=true;
  });
  document.addEventListener('click', event => { const row=event.target.closest('.budget-row'); if (row && location.hash==='#budgets') { const index=[...row.parentElement.querySelectorAll('.budget-row')].indexOf(row); const category=state.categories[index]; if(category)saveLimit(category); } });
  document.addEventListener('submit', event => { if (event.target.id==='transaction-form') saveTransaction(event); if (event.target.id==='create-workspace-form') createWorkspace(event); if (event.target.id==='join-workspace-form') joinWorkspace(event); });
  document.addEventListener('keydown', event => { if (event.key==='Escape') document.querySelectorAll('.overlay').forEach(el=>el.hidden=true); });
  window.addEventListener('popstate', syncPageFromLocation);
  window.addEventListener('hashchange', syncPageFromLocation);
  $('#auth-toggle').addEventListener('click', event => window.krstToggleAuth(event));
  $('#auth-form').addEventListener('submit', event => event.preventDefault());
  $('#sign-out').addEventListener('click', signOut); $('#sign-out-mobile').addEventListener('click', signOut);
  db?.auth.onAuthStateChange((_event, session) => { if (session?.user) { setTimeout(()=>initialize(session),0); } else { state.user=null; setSignedIn(false); } });
  if (!db) { $('#auth-error').textContent='Supabase did not load. Check your internet connection and reload.'; }
  else db.auth.getSession().then(({data,error}) => { if (error) notice(error.message,true); if (data?.session) initialize(data.session); }).catch(error=>notice(`Supabase session could not load: ${error.message}`,true));
  window.krstApp={state,loadWorkspace,goPage};
})();
