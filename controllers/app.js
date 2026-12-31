(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  document.querySelector('.sidebar nav a[href="#settings"]')?.insertAdjacentHTML('beforebegin','<a href="#analytics">📈 <span>Stats</span></a>');
  const db = window.krstSupabaseClient || (window.supabase?.createClient && window.KRST_SUPABASE_URL && window.KRST_SUPABASE_PUBLISHABLE_KEY
    ? window.supabase.createClient(window.KRST_SUPABASE_URL, window.KRST_SUPABASE_PUBLISHABLE_KEY)
    : null);
  if (db) window.krstSupabaseClient = db;
  const budgetTools=window.KRSTBudgetTools;
  const state = { user: null, profile: null, workspaces: [], workspace: null, wallets: [], categories: [], transactions: [], members: [], spent: [], weekSpent: [], summaryPeriod:'today', goals: [], recurring: [], selectedMonth: '', transactionOffset: 0, transactionHasMore: false, loadingMoreTransactions: false, workspaceLoading: false, memberRole: 'viewer' };
  let initializingUser = null;
  let initializationTask = null;
  let editingTransactionId = null;
  let editingCategoryId = null;
  let editingWalletId = null;
  let pendingTransactionIds = null;
  let transactionImportPreview=null,transactionImportText='',transactionImportExisting=[],transactionImportFileName='';
  let offlineSyncInFlight=false;
  const offlineQueueDatabase='krst-budget-offline-queue-v1';
  const localDate = (date = new Date()) => {
    const parts=new Intl.DateTimeFormat('en-CA',{timeZone:state.profile?.time_zone||'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(date);
    const part=type=>parts.find(item=>item.type===type)?.value;
    return `${part('year')}-${part('month')}-${part('day')}`;
  };
  state.selectedMonth=localDate().slice(0,7);
  function monthBounds(month) { const [year,monthNumber]=month.split('-').map(Number); return { start:`${month}-01`, end:`${month}-${String(new Date(Date.UTC(year,monthNumber,0)).getUTCDate()).padStart(2,'0')}` }; }
  function formatMonth(month=state.selectedMonth) { return new Date(`${month}-01T12:00:00Z`).toLocaleDateString('en-PH',{month:'long',year:'numeric',timeZone:'UTC'}); }
  function dateShift(date,days) { const value=new Date(`${date}T12:00:00Z`);value.setUTCDate(value.getUTCDate()+days);return value.toISOString().slice(0,10); }
  function weekBounds(date=localDate()) { const weekday=new Date(`${date}T12:00:00Z`).getUTCDay(),sinceMonday=(weekday+6)%7;return {start:dateShift(date,-sinceMonday),end:dateShift(date,6-sinceMonday)}; }
  const currencyLocales={PHP:'en-PH',USD:'en-US',SGD:'en-SG',AUD:'en-AU',EUR:'en-IE',GBP:'en-GB',JPY:'ja-JP',MYR:'en-MY',IDR:'id-ID',INR:'en-IN',CAD:'en-CA',CNY:'zh-CN',NZD:'en-NZ'};
  const money = value => new Intl.NumberFormat(currencyLocales[state.workspace?.currency_code]||'en-PH',{style:'currency',currency:state.workspace?.currency_code||'PHP',minimumFractionDigits:2,maximumFractionDigits:2}).format(Number(value||0));
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
  let noticeTimer;
  function notice(message, error = false, retry = null) { const el=$('#app-notice'); el.replaceChildren(); const text=document.createElement('span'); text.textContent=message; el.append(text); if(retry){const button=document.createElement('button');button.type='button';button.className='notice-retry';button.textContent='Retry';button.addEventListener('click',()=>Promise.resolve().then(retry).catch(e=>notice(`Retry failed: ${e.message}`,true,retry)));el.append(button);} el.setAttribute('role',error?'alert':'status'); el.classList.toggle('notice-error',error);el.classList.toggle('notice-success',!error);el.classList.remove('notice-enter');void el.offsetWidth;el.classList.add('notice-enter'); el.hidden=false; if(error&&/network|offline|failed to fetch|load failed|timed out|connection/i.test(String(message)))setConnectionStatus(false,false,true); clearTimeout(noticeTimer); noticeTimer=setTimeout(()=>{el.hidden=true;},retry?20000:5000); }
  function animateMoney(element,value){if(!element)return;const target=Number(value)||0,current=Number(element.dataset.displayedMoney??0);if(element.moneyFrame)cancelAnimationFrame(element.moneyFrame);const reduceMotion=window.matchMedia('(prefers-reduced-motion: reduce)').matches;if(reduceMotion||current===target){element.textContent=money(target);element.dataset.displayedMoney=String(target);return;}const started=performance.now(),duration=520;const draw=now=>{const progress=Math.min(1,(now-started)/duration),eased=1-Math.pow(1-progress,3),shown=current+(target-current)*eased;element.textContent=money(shown);element.dataset.displayedMoney=String(shown);if(progress<1)element.moneyFrame=requestAnimationFrame(draw);else{element.textContent=money(target);element.dataset.displayedMoney=String(target);element.moneyFrame=null;}};element.moneyFrame=requestAnimationFrame(draw);}
  const IDLE_LIMIT_MS=15*60*1000, IDLE_WARNING_MS=60*1000;
  let idleTimer=null,idleCountdownTimer=null,idleLastActivity=0,idleWarningDeadline=0,idleReturnFocus=null,lastPointerActivity=0;
  let pendingConfirmation=null;const confirmedForms=new WeakSet();
  function requestConfirmation({title='Confirm this action?',copy='Please review this change before it is saved.',accept='Confirm',danger=false,onConfirm,onCancel}){if(pendingConfirmation)return;pendingConfirmation={onConfirm,onCancel,returnFocus:document.activeElement};$('#confirm-title').textContent=title;$('#confirm-copy').textContent=copy;$('#confirm-accept').textContent=accept;$('#confirm-accept').classList.toggle('danger-confirm',danger);$('#confirm-mark').textContent=danger?'!':'?';$('#confirm-mark').classList.toggle('danger-confirm',danger);$('#confirm-kicker').textContent=danger?'PLEASE CONFIRM':'CONFIRM ACTION';$('#confirm-overlay').hidden=false;$('#confirm-cancel').focus();}
  function cancelConfirmation(){if(!pendingConfirmation)return;const pending=pendingConfirmation,returnFocus=pending.returnFocus;pendingConfirmation=null;$('#confirm-overlay').hidden=true;pending.onCancel?.();if(returnFocus?.isConnected)returnFocus.focus();}
  async function acceptConfirmation(){if(!pendingConfirmation)return;const action=pendingConfirmation.onConfirm,returnFocus=pendingConfirmation.returnFocus;pendingConfirmation=null;$('#confirm-overlay').hidden=true;if(returnFocus?.isConnected)returnFocus.focus();try{await action();}catch(error){notice(`Could not complete that action: ${error.message}`,true);}}
  function mutationFormDetails(form){const edit=form.id==='transaction-form'?$('#modal-title').textContent.startsWith('Edit'):Boolean(form.querySelector('[name="id"]')?.value);const definitions={
    'transaction-form':{noun:$('#transaction-types .chosen')?.textContent.toLowerCase()||'transaction',verb:edit?'Update':'Add',accept:edit?'Save changes':'Add transaction'},
    'category-form':{noun:'budget category',verb:edit?'Update':'Add',accept:edit?'Save changes':'Add category'},
    'wallet-form':{noun:'wallet',verb:edit?'Update':'Add',accept:edit?'Save changes':'Add wallet'},
    'profile-form':{noun:'profile',verb:'Update',accept:'Save profile'},'email-form':{noun:'account email',verb:'Update',accept:'Save email'},'password-form':{noun:'account password',verb:'Change',accept:'Save password'},
    'delete-account-form':{noun:'KRST Budget account',verb:'Delete',accept:'Delete account',danger:true},'workspace-preferences-form':{noun:'workspace preferences',verb:'Update',accept:'Save preferences'},
    'goal-form':{noun:'savings goal',verb:'Add',accept:'Create goal'},'recurring-form':{noun:'recurring reminder',verb:'Add',accept:'Create reminder'},
    'create-workspace-form':{noun:'shared workspace',verb:'Create',accept:'Create workspace'},'join-workspace-form':{noun:'workspace membership',verb:'Join',accept:'Join workspace'}
  };let detail=definitions[form.id];if(form.classList.contains('goal-contribution-form'))detail={noun:'savings contribution',verb:'Add',accept:'Add savings'};if(!detail)return null;
    let title=`${detail.verb} ${detail.noun}?`,copy=`${detail.verb} this ${detail.noun}?`;if(form.id==='transaction-form'){const amount=Number(new FormData(form).get('amount')),type=$('#transaction-types .chosen')?.dataset.type||'expense',from=$('#wallet option:checked')?.textContent,to=$('#to-wallet option:checked')?.textContent,amountLabel=Number.isFinite(amount)&&amount>0?money(amount):'this amount';title=edit?'Update this transaction?':`Add this ${type}?`;copy=type==='transfer'?`Transfer ${amountLabel} from ${from||'the selected wallet'} to ${to||'the destination wallet'}?`:`${edit?'Save changes to':'Record'} ${amountLabel} ${type}${from?` in ${from}`:''}?`;}
    if(form.id==='delete-account-form')copy='This permanently deletes your account and its associated data. Continue only if you’re sure.';
    return{title:detail.danger?'Delete your account?':title,copy,accept:detail.accept,danger:Boolean(detail.danger)};
  }
  document.addEventListener('submit',event=>{const form=event.target;if(confirmedForms.has(form)){confirmedForms.delete(form);return;}const details=mutationFormDetails(form);if(!details)return;event.preventDefault();event.stopImmediatePropagation();const submitter=event.submitter;requestConfirmation({...details,onConfirm:()=>{confirmedForms.add(form);if(!form.reportValidity()){confirmedForms.delete(form);return;}form.requestSubmit(submitter||undefined);}});},true);
  function clearIdleTimers(){clearTimeout(idleTimer);clearInterval(idleCountdownTimer);idleTimer=null;idleCountdownTimer=null;}
  function updateIdleCountdown(){const remaining=Math.max(0,idleWarningDeadline-Date.now()),seconds=Math.ceil(remaining/1000);$('#idle-countdown').textContent=`${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`;if(remaining<=0){clearIdleTimers();$('#idle-warning').hidden=true;signOut();}}
  function showIdleWarning(){if(!state.user||!$('#idle-warning').hidden)return;const remaining=IDLE_LIMIT_MS-(Date.now()-idleLastActivity);if(remaining<=0){signOut();return;}idleWarningDeadline=idleLastActivity+IDLE_LIMIT_MS;idleReturnFocus=document.activeElement;$('#idle-warning').hidden=false;updateIdleCountdown();idleCountdownTimer=setInterval(updateIdleCountdown,1000);$('#stay-signed-in').focus();}
  function scheduleIdleWarning(){clearTimeout(idleTimer);if(!state.user||!$('#idle-warning').hidden)return;const remaining=IDLE_LIMIT_MS-(Date.now()-idleLastActivity);if(remaining<=IDLE_WARNING_MS){showIdleWarning();return;}idleTimer=setTimeout(showIdleWarning,remaining-IDLE_WARNING_MS);}
  function recordActivity(event){if(!state.user||!$('#idle-warning').hidden)return;if(event?.type==='pointermove'){const now=Date.now();if(now-lastPointerActivity<1200)return;lastPointerActivity=now;}idleLastActivity=Date.now();scheduleIdleWarning();}
  function continueIdleSession(){clearIdleTimers();$('#idle-warning').hidden=true;idleLastActivity=Date.now();scheduleIdleWarning();if(idleReturnFocus?.isConnected)idleReturnFocus.focus();else $('#app-main').focus?.();idleReturnFocus=null;}
  function setSignedIn(yes) { $('#auth-screen').hidden = yes; $('.sidebar').hidden = !yes; $('#app-main').hidden = !yes; $('.mobile-nav').hidden = !yes; $('.add-button').hidden = !yes;$('#budget-helper-open').hidden=!yes;if(!yes)$('#budget-helper-panel').hidden=true;if(yes){idleLastActivity=Date.now();scheduleIdleWarning();}else{clearIdleTimers();$('#idle-warning').hidden=true;} }
  function installHelpNavigation() {
    const side=$('.sidebar nav');
    if(side&&!side.querySelector('[href="#help"]'))side.insertAdjacentHTML('beforeend','<a href="#help">? <span>Help</span></a>');
  }
  installHelpNavigation();
  const tourSteps = [
    { mark:'1', title:'Start with a wallet', copy:'Add the accounts and cash you use. Wallets keep balances and activity in one place.' },
    { mark:'2', title:'Set a monthly budget', copy:'Choose a category and spending limit. The Budgets page tracks your spending for the month.' },
    { mark:'3', title:'Record activity', copy:'Use Add transaction for expenses, income, or transfers. You can also create savings goals and recurring reminders.' }
  ];
  let tourStep = 0, tourReturnFocus=null;
  function finishTour() { $('#tutorial').hidden=true; if(state.user) localStorage.setItem(`krst-tour-complete:${state.user.id}`,'yes');if(tourReturnFocus?.isConnected)tourReturnFocus.focus();tourReturnFocus=null; }
  function renderTour() {
    const step=tourSteps[tourStep];
    $('#tutorial-mark').textContent=step.mark; $('#tutorial-kicker').textContent=`QUICK TOUR · ${tourStep+1} OF ${tourSteps.length}`; $('#tutorial-title').textContent=step.title; $('#tutorial-copy').textContent=step.copy;
    $('#tutorial .tutorial-dots').querySelectorAll('span').forEach((dot,index)=>dot.classList.toggle('active',index===tourStep));
    $('#tutorial-next').textContent=tourStep===tourSteps.length-1?'Finish':'Next';
  }
  function openTour() { tourReturnFocus=document.activeElement;tourStep=0; renderTour(); $('#tutorial').hidden=false; $('#tutorial-next').focus(); }
  function currentName() { return state.profile?.full_name || state.user?.user_metadata?.full_name || 'Kim Reuben Tabanda'; }
  function greetingText() { const zone=state.profile?.time_zone||'Asia/Manila', hour=Number(new Intl.DateTimeFormat('en-GB',{hour:'2-digit',hourCycle:'h23',timeZone:zone}).format(new Date())), greeting=hour<12?'Good morning':hour<18?'Good afternoon':'Good evening'; return `${greeting}, ${currentName()}`; }
  function setGreeting() { $('#greeting').textContent=greetingText(); $('.account strong').textContent = currentName(); $('.account small').textContent = state.user?.email || ''; $('.avatar').textContent = currentName().slice(0,1).toUpperCase(); }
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
    { name:'Food', icon:'●', monthly_limit:0 }, { name:'Groceries', icon:'▦', monthly_limit:0 },
    { name:'Bills', icon:'▤', monthly_limit:0 }, { name:'Transport', icon:'↗', monthly_limit:0 },
    { name:'Savings', icon:'◎', monthly_limit:0 }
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
      const profileResult = await db.from('profiles').select('full_name,time_zone').eq('id', state.user.id).maybeSingle();
      if (profileResult.error) throw profileResult.error;
      state.profile = profileResult.data;
      if (!state.profile) {
        const fullName = state.user.user_metadata?.full_name || 'Kim Reuben Tabanda';
        checked(await db.from('profiles').upsert({ id:state.user.id, full_name:fullName }));
        state.profile = { full_name:fullName, time_zone:'Asia/Manila' };
      }
      state.selectedMonth=localDate().slice(0,7);
      let memberRows = checked(await db.from('workspace_members').select('workspace_id,workspaces(id,name,type,invite_code,created_by,currency_code)').eq('user_id', state.user.id)) || [];
      let workspaces = memberRows.map(row => Array.isArray(row.workspaces) ? row.workspaces[0] : row.workspaces).filter(Boolean);
      let newPersonalWorkspaceId = null;
      if (!workspaces.some(w => w.type === 'individual')) newPersonalWorkspaceId = await ensureWorkspace('Personal Budget', 'individual');
      memberRows = checked(await db.from('workspace_members').select('workspace_id,workspaces(id,name,type,invite_code,created_by,currency_code)').eq('user_id', state.user.id)) || [];
      state.workspaces = memberRows.map(row => Array.isArray(row.workspaces) ? row.workspaces[0] : row.workspaces).filter(Boolean);
      if (!state.workspaces.length) throw new Error('No workspaces were returned. Check the workspace policies and RPC permissions in Supabase.');
      if (newPersonalWorkspaceId) await seedWorkspace(newPersonalWorkspaceId);
      const saved = sessionStorage.getItem(`krst-active-${state.user.id}`);
      state.workspace = state.workspaces.find(w => w.id === saved) || state.workspaces.find(w => w.type === 'individual') || state.workspaces[0];
      setSignedIn(true); setGreeting(); $('#today-label').textContent = new Date().toLocaleDateString('en-PH',{ weekday:'long', month:'long', day:'numeric', timeZone:state.profile.time_zone||'Asia/Manila' }).toUpperCase(); $('#month-select').value=state.selectedMonth; syncPageFromLocation();
      await loadWorkspace();
      await renderOfflineQueueStatus();if(navigator.onLine!==false)syncOfflineQueue();
      if (!localStorage.getItem(`krst-tour-complete:${state.user.id}`)) openTour();
    } catch (error) {
      setSignedIn(true); setGreeting(); $('#home-overview').hidden=true; $('#home-activity').hidden=true; $('#secondary-view').hidden=false; $('#secondary-view').innerHTML=`<section class="settings-form load-error" role="alert"><h2>We couldn’t load this budget</h2><p>${esc(error.message)}</p><p>Check the Supabase schema and project URL, then retry.</p><button class="small-save" type="button" data-action="retry-initialize">Retry connection</button></section>`; notice(`Supabase setup could not finish: ${error.message}.`,true,()=>initialize({user:state.user}));
    }
  }
  async function loadWorkspace() {
    if (!state.workspace) return;
    state.workspaceLoading=true; $('#load-status').hidden=false; $('#app-main').setAttribute('aria-busy','true'); $('#load-status-text').textContent=`Loading ${state.workspace.name}…`;
    $('#workspace-name').textContent = state.workspace.name; $('#workspace-type').textContent = state.workspace.type === 'shared' ? 'Shared budget' : 'Personal budget';
    const currency=state.workspace.currency_code||'PHP'; const currencySymbol=new Intl.NumberFormat(currencyLocales[currency]||'en-PH',{style:'currency',currency,maximumFractionDigits:0}).formatToParts(0).find(part=>part.type==='currency')?.value||currency; const amountWrap=$('.amount-wrap'); if(amountWrap?.firstChild)amountWrap.firstChild.textContent=`${currencySymbol} `;
    const id = state.workspace.id;
    try {
    const [wallets, categories, transactions, members, goals, recurring] = await Promise.all([
      db.from('wallets').select('id,name,type,balance,is_private,owner_id,archived_at').eq('workspace_id', id).order('created_at'),
      db.from('categories').select('id,name,icon,monthly_limit').eq('workspace_id', id).order('name'),
      db.from('transactions').select('id,type,amount,note,income_source,transfer_id,transaction_date,created_at,logged_by_user_id,wallet_id,category_id').eq('workspace_id', id).order('created_at',{ascending:false}).order('id',{ascending:true}).limit(50),
      db.from('workspace_members').select('user_id,role,profiles!workspace_members_user_id_profiles_fkey(full_name)').eq('workspace_id', id),
      db.from('savings_goals').select('id,name,target_amount,saved_amount,target_date,created_by').eq('workspace_id',id).order('created_at',{ascending:false}),
      db.from('recurring_transactions').select('id,wallet_id,category_id,income_source,type,amount,note,cadence,next_run_date,active,created_by').eq('workspace_id',id).order('next_run_date')
    ]);
    state.wallets=checked(wallets)||[];state.categories=checked(categories)||[];state.transactions=checked(transactions)||[];state.transactionOffset=state.transactions.length;state.transactionHasMore=state.transactionOffset===50;state.members=checked(members)||[];state.goals=checked(goals)||[];state.recurring=checked(recurring)||[];state.memberRole=state.members.find(m=>m.user_id===state.user.id)?.role||'viewer';$('.add-button').hidden=state.memberRole==='viewer';
    const {start:date,end:monthEnd}=monthBounds(state.selectedMonth);
    const spending=[]; let spendingOffset=0, spendingPage;
    do {
      spendingPage=checked(await db.from('transactions').select('category_id,type,amount,note').eq('workspace_id',id).gte('transaction_date',date).lte('transaction_date',monthEnd).order('id').range(spendingOffset,spendingOffset+999))||[];
      spending.push(...spendingPage); spendingOffset+=spendingPage.length;
    } while(spendingPage.length===1000);
    state.spent = spending.filter(t => t.type === 'expense' && !String(t.note || '').startsWith('[Transfer]'));
    const today=localDate(),weekStart=weekBounds(today).start,week=[];let weekOffset=0,weekPage;
    do {
      weekPage=checked(await db.from('transactions').select('type,amount,note,transaction_date').eq('workspace_id',id).gte('transaction_date',weekStart).lte('transaction_date',today).order('id').range(weekOffset,weekOffset+999))||[];
      week.push(...weekPage);weekOffset+=weekPage.length;
    } while(weekPage.length===1000);
    state.weekSpent=week.filter(t=>t.type==='expense'&&!String(t.note||'').startsWith('[Transfer]'));
    render();syncPageFromLocation();checkRecurringDueAlerts();renderOfflineQueueStatus();
    } catch(error) { $('#home-overview').hidden=true;$('#home-activity').hidden=true;$('#secondary-view').hidden=false;$('#secondary-view').innerHTML=`<section class="settings-form load-error" role="alert"><h2>Could not load this workspace</h2><p>${esc(error.message)}</p><button class="small-save" type="button" data-action="retry-workspace">Try loading again</button></section>`;notice(`Could not load ${state.workspace.name}: ${error.message}`,true,()=>loadWorkspace());throw error; }
    finally { state.workspaceLoading=false; $('#load-status').hidden=true; $('#app-main').setAttribute('aria-busy','false'); }
  }
  function spentFor(categoryId) { return state.spent.filter(t => t.category_id === categoryId).reduce((sum,t) => sum + Number(t.amount),0); }
  function budgetRows(items, interactive = false) {
    if (!items.length) return `<div class="empty-card"><span class="empty-icon" aria-hidden="true">◫</span><div><b>No budgets yet</b><p>Add a category and monthly limit to start tracking your spending.</p></div>${interactive?(state.memberRole!=='viewer'?'<button type="button" class="small-save" data-action="focus-form" data-form="category-form">Add a budget</button>':''):'<button type="button" class="small-save" data-action="go-page" data-page="budgets">View budgets</button>'}</div>`;
    return items.map(c => { const spent=spentFor(c.id), limit=Number(c.monthly_limit); const pct=limit?Math.min(100,spent/limit*100):0; const color=pct>=100?'#c96b5e':pct>=80?'#d6a650':'#6d8b75'; return `<div class="budget-row"><span>${esc(c.icon || '•')}</span><div><div class="budget-line"><b>${esc(c.name)}</b><strong>${money(spent)} <i>/ ${limit?money(limit):'No limit'}</i></strong></div><div class="track"><div style="width:${pct}%;background:${color}"></div></div></div>${interactive&&state.memberRole!=='viewer'?`<button type="button" class="tx-action" data-action="edit-limit" data-id="${esc(c.id)}">Edit limit</button>`:''}</div>`; }).join('');
  }
  function goalRows() {
    if(!state.goals.length)return `<div class="empty-card"><span class="empty-icon" aria-hidden="true">◎</span><div><b>No savings goals yet</b><p>Set a target and track your progress as you save.</p></div>${state.memberRole!=='viewer'?'<button type="button" class="small-save" data-action="focus-form" data-form="goal-form">Create a goal</button>':''}</div>`;
    return state.goals.map(goal=>{const target=Number(goal.target_amount),saved=Number(goal.saved_amount),pct=Math.min(100,target?Math.round(saved/target*100):0);return `<article class="goal-card"><div class="goal-heading"><div><h3>${esc(goal.name)}</h3><p>${money(saved)} saved of ${money(target)}${goal.target_date?` · target ${esc(goal.target_date)}`:''}</p></div><strong>${pct}%</strong></div><div class="track" role="progressbar" aria-label="${esc(goal.name)} savings progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><div style="width:${pct}%"></div></div><div class="goal-actions"><form class="goal-contribution-form" data-goal-id="${esc(goal.id)}" ${state.memberRole==='viewer'?'hidden':''}><label class="sr-only" for="contribution-${esc(goal.id)}">Add to ${esc(goal.name)}</label><input id="contribution-${esc(goal.id)}" name="amount" type="number" min="0.01" step="0.01" placeholder="Contribution" required><button class="small-save" type="submit">Add savings</button></form>${state.memberRole==='viewer'?'':`<button class="tx-action danger" type="button" data-action="delete-goal" data-id="${esc(goal.id)}">Delete</button>`}</div></article>`;}).join('');
  }
  function recurringRows() {
    if(!state.recurring.length)return `<div class="empty-card"><span class="empty-icon" aria-hidden="true">↻</span><div><b>No recurring reminders yet</b><p>Add regular bills or income so you can record them when they come due.</p></div>${state.memberRole!=='viewer'?'<button type="button" class="small-save" data-action="focus-form" data-form="recurring-form">Add a reminder</button>':''}</div>`;
    return [...state.recurring].sort((a,b)=>a.next_run_date.localeCompare(b.next_run_date)).map(rule=>{const wallet=state.wallets.find(w=>w.id===rule.wallet_id),category=state.categories.find(c=>c.id===rule.category_id),today=localDate(),due=rule.next_run_date<=today,daysLate=due?Math.floor((Date.parse(`${today}T12:00:00Z`)-Date.parse(`${rule.next_run_date}T12:00:00Z`))/86400000):0,status=!rule.active?'Paused':daysLate>0?`Overdue by ${daysLate} ${daysLate===1?'day':'days'}`:due?'Due today':`Due ${rule.next_run_date}`;return `<article class="manager-row recurring-row ${due&&rule.active?'is-due':''}"><div class="recurring-summary"><b>${esc(rule.note||category?.name||rule.income_source||rule.type)} <strong>${money(rule.amount)}</strong></b><span>${esc(rule.cadence)} · ${esc(wallet?.name||'Wallet')} · <em class="recurring-status ${due&&rule.active?'due':''}">${status}</em></span></div><div class="tx-actions">${rule.active?`<button class="small-save recurring-run" type="button" data-action="run-recurring" data-id="${esc(rule.id)}" ${due?'':'disabled'}>${due?'Add to ledger':'Not due yet'}</button>`:''}<button class="tx-action" type="button" data-action="toggle-recurring" data-id="${esc(rule.id)}">${rule.active?'Pause':'Resume'}</button><button class="tx-action danger" type="button" data-action="delete-recurring" data-id="${esc(rule.id)}">Delete</button></div></article>`;}).join('');
  }
  function updateRecurringFields(form) { if(!form)return;const income=form.elements.type.value==='income',other=income&&form.elements.income_source.value==='Other';form.querySelector('#recurring-category-wrap').hidden=income;form.elements.category_id.required=!income;form.querySelector('#recurring-income-source-wrap').hidden=!income;form.elements.income_source.required=income;form.querySelector('#recurring-income-source-other-wrap').hidden=!other;form.elements.income_source_other.required=other; }
  function transactionRows(items, showActions = true) {
    if (!items.length) {const filter=$('#transaction-filter')?.value;const hasFilters=Boolean($('#transaction-search')?.value||(filter&&filter!=='all')||$('#transaction-from')?.value||$('#transaction-to')?.value);return hasFilters?'<div class="empty-card"><span class="empty-icon" aria-hidden="true">⌕</span><div><b>No matching transactions</b><p>Try changing or clearing your search and filters.</p></div><button type="button" class="small-save" data-action="clear-transaction-filters">Clear filters</button></div>':`<div class="empty-card"><span class="empty-icon" aria-hidden="true">↕</span><div><b>No transactions yet</b><p>Record your first expense, income, or wallet transfer.</p></div>${state.memberRole!=='viewer'?'<button type="button" class="save" data-action="open-transaction">Add transaction</button>':''}</div>`;}
    const rows=[], used=new Set();
    for (const item of items) {
      if (used.has(item.id)) continue;
      let t=item, other=null;
      if (item.transfer_id) other=items.find(row=>row.id!==item.id&&row.transfer_id===item.transfer_id);
      if (other) {
        if (item.type==='income'&&other.type==='expense') continue;
        used.add(item.id); used.add(other.id);
        if (item.type==='income') t=other;
      } else used.add(item.id);
      const wallet=state.wallets.find(w=>w.id===t.wallet_id), cat=state.categories.find(c=>c.id===t.category_id), isTransfer=Boolean(t.transfer_id)||String(t.note||'').startsWith('[Transfer]');
      const destination=other?state.wallets.find(w=>w.id===(t.id===item.id?other.wallet_id:item.wallet_id)):null;
      const title=isTransfer?(String(t.note||'').replace(/^\[Transfer\]\s*/, '')||`${wallet?.name||'Wallet'}${destination?` → ${destination.name}`:''}`):(t.note || cat?.name || t.income_source || t.type);
      const sign=isTransfer?'':t.type==='income'?'+':'−', amountClass=t.type==='income'?'income':'expense';
      const controls=!showActions?'':`<div class="tx-actions"><button type="button" class="tx-action" data-action="view-transaction" data-id="${esc(t.id)}">Details</button>${state.memberRole==='viewer'?'':`${isTransfer?'':`<button type="button" class="tx-action" data-action="edit-transaction" data-id="${esc(t.id)}">Edit</button>`}<button type="button" class="tx-action danger" data-action="delete-transaction" data-id="${esc(t.id)}">Delete</button>`}</div>`;
      const loggedBy=t.logged_by_user_id===state.user.id?'You':t.logged_by_user_id?'Household':'Former member';
      rows.push(`<div class="transaction" data-transaction-id="${esc(t.id)}"><span class="tx-icon">${isTransfer?'↔️':t.type==='income'?'💼':'🧾'}</span><div class="tx-info"><b>${esc(title)}</b><small>${isTransfer?'Transfer':esc(cat?.name || t.income_source || t.type)} · ${esc(wallet?.name || 'Wallet')} · ${loggedBy} · ${esc(t.transaction_date)}</small></div><strong class="${amountClass}">${sign}${money(t.amount)}</strong>${controls}</div>`);
    }
    return rows.join('');
  }
  function openTransactionDetails(id) {
    const item=state.transactions.find(transaction=>transaction.id===id);if(!item)return;
    const pair=item.transfer_id?state.transactions.find(transaction=>transaction.id!==item.id&&transaction.transfer_id===item.transfer_id):null;
    const transfer=Boolean(item.transfer_id)||String(item.note||'').startsWith('[Transfer]');
    const expense=transfer?(item.type==='expense'?item:pair):item;
    const income=transfer?(item.type==='income'?item:pair):null;
    const walletFor=transaction=>state.wallets.find(wallet=>wallet.id===transaction?.wallet_id)?.name||'Wallet';
    const category=state.categories.find(entry=>entry.id===item.category_id);
    const recorded=item.created_at?new Date(item.created_at):null;
    const recordedText=recorded&&!Number.isNaN(recorded.getTime())?new Intl.DateTimeFormat('en-PH',{year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short',timeZone:state.profile?.time_zone||'Asia/Manila'}).format(recorded):'Not available';
    const loggedBy=item.logged_by_user_id===state.user.id?'You':item.logged_by_user_id?'Household':'Former member';
    const details=[['Type',transfer?'Transfer':item.type==='income'?'Income':'Expense'],['Amount',money(item.amount)],['Transaction date',item.transaction_date],['Recorded on',recordedText],['Recorded by',loggedBy]];
    if(transfer){details.push(['From',walletFor(expense)],['To',walletFor(income)]);}
    else details.push(['Wallet',walletFor(item)],['Category or source',category?.name||item.income_source||'—']);
    const note=String(item.note||'').replace(/^\[Transfer\]\s*/,'').trim();if(note)details.push(['Note',note]);
    $('#transaction-details-title').textContent=transfer?(note||'Transfer details'):(item.note||category?.name||item.income_source||`${item.type==='income'?'Income':'Expense'} details`);
    $('#transaction-details-content').innerHTML=`<dl class="transaction-details-list">${details.map(([label,value])=>`<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>`;
    showOverlay('transaction-details-overlay');
  }
  function filteredTransactions() {
    const search=$('#transaction-search')?.value.trim().toLowerCase()||'', filter=$('#transaction-filter')?.value||'all', from=$('#transaction-from')?.value||'', to=$('#transaction-to')?.value||'';
    return state.transactions.filter(t=>{
      const isTransfer=Boolean(t.transfer_id)||String(t.note||'').startsWith('[Transfer]');
      const typeMatches=filter==='all'||(filter==='transfer'?isTransfer:!isTransfer&&t.type===filter);
      if(!typeMatches||(from&&t.transaction_date<from)||(to&&t.transaction_date>to))return false;
      if(!search)return true;
      const wallet=state.wallets.find(w=>w.id===t.wallet_id), category=state.categories.find(c=>c.id===t.category_id);
      return [t.note,t.income_source,wallet?.name,category?.name,t.transaction_date,t.type].some(value=>String(value||'').toLowerCase().includes(search));
    });
  }
  async function loadMoreTransactions() {
    if(state.loadingMoreTransactions||!state.transactionHasMore)return false;
    state.loadingMoreTransactions=true; const loadButton=document.querySelector('[data-action="load-more-transactions"]');if(loadButton){loadButton.disabled=true;loadButton.textContent='Loading transactions…';}
    try {
      const rows=checked(await db.from('transactions').select('id,type,amount,note,income_source,transfer_id,transaction_date,created_at,logged_by_user_id,wallet_id,category_id').eq('workspace_id',state.workspace.id).order('created_at',{ascending:false}).order('id',{ascending:true}).range(state.transactionOffset,state.transactionOffset+49))||[];
      const filters=['transaction-search','transaction-filter','transaction-from','transaction-to'].map(id=>document.getElementById(id)?.value||'');
      state.transactions.push(...rows); state.transactionOffset+=rows.length; state.transactionHasMore=rows.length===50;
      renderPage('transactions');
      ['transaction-search','transaction-filter','transaction-from','transaction-to'].forEach((id,index)=>{const field=document.getElementById(id);if(field)field.value=filters[index];});
      $('#transaction-list').innerHTML=transactionRows(filteredTransactions());
      return true;
    } catch(error) { notice(`Could not load more transactions: ${error.message}`,true,()=>loadMoreTransactions()); return false; }
    finally { state.loadingMoreTransactions=false; const button=document.querySelector('[data-action="load-more-transactions"]');if(button){button.disabled=false;button.textContent='Load more';} }
  }
  function drawImportPreview() {
    const box=document.querySelector('#transaction-import-preview');if(!box||!transactionImportPreview)return;
    const result=transactionImportPreview;
    box.innerHTML=`<div class="import-heading"><div><h3>Review CSV import</h3><p>${esc(transactionImportFileName||'CSV file')} · ${result.rows.length} ready · ${result.duplicates.length} duplicates skipped · ${result.issues.length} issues</p></div><button type="button" class="tx-action" data-action="clear-transaction-import">Close</button></div><label class="import-dedupe"><input type="checkbox" id="import-skip-duplicates" checked> Skip exact duplicates</label>${result.issues.length?`<ul class="import-issues" aria-label="Import issues">${result.issues.slice(0,12).map(issue=>`<li>${esc(issue)}</li>`).join('')}${result.issues.length>12?`<li>And ${result.issues.length-12} more…</li>`:''}</ul>`:''}<div class="import-sample">${result.rows.slice(0,5).map(row=>`<div><span>${esc(row.transaction_date)} · ${esc(row.type==='expense'?'Expense':row.type==='income'?'Income':'Transfer')} · ${esc(state.wallets.find(wallet=>wallet.id===row.wallet_id)?.name||'Wallet')}</span><strong>${money(row.amount)}</strong></div>`).join('')||'<p>No valid rows to import.</p>'}</div><button type="button" class="save" data-action="commit-transaction-import" ${result.rows.length?'':'disabled'}>Import ${result.rows.length} transactions</button>`;
    box.hidden=false;
  }
  async function prepareTransactionImport(file) {
    if(!file)return;transactionImportFileName=file.name;
    try {
      transactionImportText=await file.text();
      const existing=[];let offset=0,page=[];
      do{page=checked(await db.from('transactions').select('transaction_date,type,amount,wallet_id,category_id,income_source,note,transfer_id').eq('workspace_id',state.workspace.id).order('id').range(offset,offset+999))||[];existing.push(...page);offset+=page.length;}while(page.length===1000);
      transactionImportExisting=existing.map(row=>({...row,transfer_ref:row.transfer_id||null}));
      transactionImportPreview=budgetTools.parseTransactionCsv(transactionImportText,{wallets:state.wallets,categories:state.categories,existing:transactionImportExisting,skipDuplicates:true});drawImportPreview();
    }catch(error){transactionImportPreview={rows:[],duplicates:[],issues:[error.message]};drawImportPreview();}
  }
  function reparseTransactionImport(skipDuplicates) {
    if(!transactionImportText)return;
    try{transactionImportPreview=budgetTools.parseTransactionCsv(transactionImportText,{wallets:state.wallets,categories:state.categories,existing:transactionImportExisting,skipDuplicates});drawImportPreview();}
    catch(error){transactionImportPreview={rows:[],duplicates:[],issues:[error.message]};drawImportPreview();}
  }
  async function commitTransactionImport(button) {
    if(state.memberRole==='viewer'||!transactionImportPreview?.rows.length)return;
    const rows=transactionImportPreview.rows,groups=new Map();
    rows.forEach(row=>{row.import_id=row.import_id||crypto.randomUUID();if(row.sourceType==='transfer')row.import_transfer_id=row.import_transfer_id||crypto.randomUUID();const group=row.transfer_ref||`row-${row.rowNumber}`;if(!groups.has(group))groups.set(group,[]);groups.get(group).push(row);});
    button.disabled=true;button.setAttribute('aria-busy','true');
    try {
      const batches=[];let batch=[];
      for(const [group,items] of groups){const mapped=items.map(row=>({id:row.import_id,workspace_id:state.workspace.id,type:row.type,amount:row.amount,note:row.note,transaction_date:row.transaction_date,logged_by_user_id:state.user.id,wallet_id:row.wallet_id,category_id:row.category_id,income_source:row.income_source||null,transfer_id:row.sourceType==='transfer'?row.import_transfer_id:null}));if(batch.length+mapped.length>80){batches.push(batch);batch=[];}batch.push(...mapped);}
      if(batch.length)batches.push(batch);
      for(const insertBatch of batches)checked(await db.from('transactions').upsert(insertBatch,{onConflict:'id',ignoreDuplicates:true}));
      transactionImportPreview=null;transactionImportText='';transactionImportExisting=[];transactionImportFileName='';$('#transaction-import-preview').hidden=true;$('#transaction-import-file').value='';await loadWorkspace();goPage('transactions');notice(`Imported ${rows.length} transaction entries.`);
    }catch(error){button.disabled=false;button.removeAttribute('aria-busy');notice(`Import could not finish: ${error.message}. Your preview is still available; retrying uses the same import review.`,true);}
  }
  async function exportTransactions(format='csv',printWindow=null) {
    const buttons=[...document.querySelectorAll('[data-action="export-transactions"]')];buttons.forEach(button=>{button.disabled=true;button.setAttribute('aria-busy','true');});
    try {
      while(state.transactionHasMore) if(!await loadMoreTransactions()) throw new Error('Could not load all transactions. Retry the export.');
      const rows=[['Date','Type','Amount','Wallet','Category','Income source','Note','Logged by','Transfer ID','Direction'],...state.transactions.map(t=>[t.transaction_date,t.transfer_id?'transfer':t.type,t.amount,state.wallets.find(w=>w.id===t.wallet_id)?.name||'',state.categories.find(c=>c.id===t.category_id)?.name||'',t.income_source||'',t.note||'',t.logged_by_user_id===state.user.id?'You':t.logged_by_user_id?'Household':'Former member',t.transfer_id||'',t.transfer_id?(t.type==='expense'?'Expense':'Income'):''])];
      const quote=value=>{let text=String(value??'');if(/^[\s]*[=+\-@]/.test(text))text=`'${text}`;return `"${text.replace(/"/g,'""')}"`;};
      const filename=`krst-transactions-${localDate()}`;
      if(format==='pdf') {
        if(!printWindow)throw new Error('The print window was blocked. Allow pop-ups for this app, then retry.');
        const htmlEscape=value=>String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
        printWindow.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${filename}</title><style>body{font:12px Arial,sans-serif;color:#18251c;margin:28px}h1{font-size:22px;margin:0 0 5px}p{color:#58665c;margin:0 0 18px}table{width:100%;border-collapse:collapse}th,td{padding:7px;border:1px solid #cdd5cc;text-align:left;vertical-align:top;overflow-wrap:anywhere}th{background:#edf2e9}td:nth-child(3){text-align:right;white-space:nowrap}@media print{body{margin:12mm}tr{break-inside:avoid}}</style></head><body><h1>KRST Budget · Transactions</h1><p>${htmlEscape(state.workspace?.name||'Workspace')} · Exported ${htmlEscape(localDate())} · ${rows.length-1} transactions</p><table><thead><tr>${rows[0].map(cell=>`<th>${htmlEscape(cell)}</th>`).join('')}</tr></thead><tbody>${rows.slice(1).map(row=>`<tr>${row.map(cell=>`<td>${htmlEscape(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table><script>window.onload=()=>window.print()<\/script></body></html>`);
        printWindow.document.close();
      } else {
        let blob,extension;
        if(format==='xls') {
          const xmlEscape=value=>String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[ch]));
          const xml=`<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Transactions"><Table>${rows.map((row,rowIndex)=>`<Row>${row.map((cell,index)=>`<Cell><Data ss:Type="${rowIndex>0&&index===2?'Number':'String'}">${xmlEscape(cell)}</Data></Cell>`).join('')}</Row>`).join('')}</Table></Worksheet></Workbook>`;
          blob=new Blob([xml],{type:'application/vnd.ms-excel;charset=utf-8'});extension='xls';
        } else {
          blob=new Blob(['\ufeff',rows.map(row=>row.map(quote).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});extension='csv';
        }
        const link=document.createElement('a');link.href=URL.createObjectURL(blob);link.download=`${filename}.${extension}`;link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000);
      }
    } catch(error) {if(printWindow&&!printWindow.closed)printWindow.close();notice(`Could not export transactions: ${error.message}`,true,()=>exportTransactions(format,format==='pdf'?window.open('','_blank'):null));}
    finally {document.querySelectorAll('[data-action="export-transactions"]').forEach(button=>{button.disabled=false;button.removeAttribute('aria-busy');});}
  }
  async function exportWorkspaceBackup(button) {
    if(!state.workspace)return;
    button.disabled=true;button.setAttribute('aria-busy','true');
    try {
      const transactions=[];let offset=0,page=[];
      do {
        page=checked(await db.from('transactions').select('*').eq('workspace_id',state.workspace.id).order('created_at').order('id').range(offset,offset+999))||[];
        transactions.push(...page);offset+=page.length;
      } while(page.length===1000);
      const backup={format:'krst-budget-workspace-backup',version:1,exported_at:new Date().toISOString(),workspace:{id:state.workspace.id,name:state.workspace.name,type:state.workspace.type,currency_code:state.workspace.currency_code||'PHP'},wallets:state.wallets,categories:state.categories,transactions,savings_goals:state.goals,recurring_transactions:state.recurring,workspace_members:state.members.map(({user_id,role})=>({user_id,role}))};
      const blob=new Blob([JSON.stringify(backup,null,2)],{type:'application/json;charset=utf-8'}),url=URL.createObjectURL(blob),link=document.createElement('a');
      const slug=String(state.workspace.name||'workspace').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')||'workspace';
      link.href=url;link.download=`krst-${slug}-backup-${localDate()}.json`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
      notice(`Workspace backup downloaded with ${transactions.length} transactions.`);
    } catch(error) {notice(`Could not create workspace backup: ${error.message}`,true,()=>exportWorkspaceBackup(button));}
    finally {button.disabled=false;button.removeAttribute('aria-busy');}
  }
  function setConnectionStatus(online,initial=false,requestFailed=false) {
    const banner=$('#connection-status');if(!banner)return;
    clearTimeout(setConnectionStatus.timer);
    if(!online){banner.textContent=requestFailed?'Can’t reach KRST Budget right now. Keep this screen open; typed entries stay in place so you can retry.':'You’re offline. Saves can’t reach the server; keep this screen open and retry when you reconnect.';banner.classList.add('is-offline');banner.hidden=false;return;}
    if(initial){banner.hidden=true;return;}
    banner.textContent='Connection restored. If a save failed, your entry is still open so you can retry.';banner.classList.remove('is-offline');banner.hidden=false;
    setConnectionStatus.timer=setTimeout(()=>{banner.hidden=true;},5000);
  }
  function checkRecurringDueAlerts() {
    if(!state.user||!state.workspace)return;
    const date=localDate(),weekAhead=dateShift(date,7);
    const upcoming=state.recurring.filter(rule=>rule.active&&rule.next_run_date>=date&&rule.next_run_date<=weekAhead);
    const due=state.recurring.filter(rule=>rule.active&&rule.next_run_date<date);
    const alert=$('#due-reminder-alert');
    if(!due.length&&!upcoming.length){alert.hidden=true;return;}
    const reminders=[...due,...upcoming];
    const dismissKey=`krst-reminders-dismissed:${state.user.id}:${state.workspace.id}:${date}`;
    if(sessionStorage.getItem(dismissKey)==='yes'){alert.hidden=true;return;}
    reminders.forEach(rule=>sessionStorage.setItem(`krst-reminder-seen:${state.user.id}:${state.workspace.id}:${rule.id}:${rule.next_run_date}`,'yes'));
    const labelFor=rule=>rule.note||rule.income_source||state.categories.find(category=>category.id===rule.category_id)?.name||(rule.type==='income'?'Income':'Expense');
    const display=due.length?due:upcoming;
    const labels=display.slice(0,2).map(rule=>labelFor(rule));
    const more=display.length>2?` and ${display.length-2} more`:'';
    if(due.length){
      $('#due-reminder-title').textContent=due.length===1?'Reminder due':'Reminders due';
      $('#due-reminder-copy').textContent=`${due.length} recurring ${due.length===1?'reminder is':'reminders are'} due or overdue: ${labels.join(', ')}${more}. If you’ve paid or received it, add it to your ledger.`;
    }else{
      const first=upcoming[0],days=Math.round((Date.parse(`${first.next_run_date}T12:00:00Z`)-Date.parse(`${date}T12:00:00Z`))/86400000);
      $('#due-reminder-title').textContent=upcoming.length===1?`${labelFor(first)} is coming up`:'Reminders coming up this week';
      const dueText=days===0?'due today':`due in ${days===1?'1 day':`${days} days`}`;
      $('#due-reminder-copy').textContent=upcoming.length===1?`${labelFor(first)} is ${dueText} (${first.next_run_date}).`:`${upcoming.length} recurring reminders are due within the next week: ${labels.join(', ')}${more}.`;
    }
    alert.hidden=false;
  }
  function renderSpendingNudge() {
    const alert=$('#spending-nudge-alert');
    if(!alert||!state.user||!state.workspace)return;
    const today=localDate(),month=today.slice(0,7),budgets=state.categories.reduce((sum,category)=>sum+Math.max(0,Number(category.monthly_limit)||0),0);
    if(state.selectedMonth!==month||budgets<=0){alert.hidden=true;return;}
    const dismissKey=`krst-spending-dismissed:${state.user.id}:${state.workspace.id}:${month}`;
    if(sessionStorage.getItem(dismissKey)==='yes'){alert.hidden=true;return;}
    const spent=state.spent.filter(item=>item.type==='expense'&&!String(item.note||'').startsWith('[Transfer]')).reduce((sum,item)=>sum+Number(item.amount||0),0);
    const day=Number(today.slice(8,10)),daysInMonth=new Date(Number(today.slice(0,4)),Number(today.slice(5,7)),0).getDate(),pace=day/daysInMonth;
    alert.classList.remove('is-over');
    if(spent>budgets){
      $('#spending-nudge-title').textContent='Monthly budget exceeded';
      $('#spending-nudge-copy').textContent=`You’re ${money(spent-budgets)} over your combined monthly category budgets. Review your spending and plan what’s left this month.`;
      alert.classList.add('is-over');alert.hidden=false;
    }else if(day>=7&&spent/budgets>pace+0.15){
      $('#spending-nudge-title').textContent='A gentle budget check-in';
      $('#spending-nudge-copy').textContent='Your spending is running ahead of this month’s budget pace. Take a look at your category totals and adjust where you can.';
      alert.hidden=false;
    }else if(day>=14&&spent>0&&spent/budgets<=pace){
      $('#spending-nudge-title').textContent='Nice work staying on track';
      $('#spending-nudge-copy').textContent='Your spending is within your monthly budget pace so far. Keep it up!';
      alert.hidden=false;
    }else alert.hidden=true;
  }
  function addBudgetHelperMessage(text,kind='reply') {
    const item=document.createElement('p');item.className=`budget-helper-bubble budget-helper-${kind}`;item.textContent=text;$('#budget-helper-messages').append(item);$('#budget-helper-messages').scrollTop=$('#budget-helper-messages').scrollHeight;
  }
  function budgetHelperReply(question) {
    const q=question.toLowerCase(),wallets=state.wallets.filter(wallet=>!wallet.archived_at);
    if(/\b(balance|wallets?|cash|money left)\b/.test(q)) {
      if(!wallets.length)return 'There are no active wallets yet. Open Wallets and add one to start tracking balances.';
      const total=wallets.reduce((sum,wallet)=>sum+Number(wallet.balance||0),0);
      return `Your active wallets total ${money(total)}. ${wallets.map(wallet=>`${wallet.name}: ${money(wallet.balance)}`).join('; ')}.`;
    }
    if(/\b(today|this week|weekly|spent|spending|expense|expenses)\b/.test(q)) {
      const rows=/\btoday\b/.test(q)?state.weekSpent.filter(item=>item.transaction_date===localDate()):/\b(week|weekly)\b/.test(q)?state.weekSpent:state.spent;
      const total=rows.filter(item=>item.type==='expense'&&!String(item.note||'').startsWith('[Transfer]')).reduce((sum,item)=>sum+Number(item.amount||0),0);
      const period=/\btoday\b/.test(q)?'today':/\b(week|weekly)\b/.test(q)?'this week':`in ${new Date(`${state.selectedMonth}-01T12:00:00Z`).toLocaleDateString('en',{month:'long',year:'numeric',timeZone:'UTC'})}`;
      return `You’ve recorded ${money(total)} in expenses ${period}.`;
    }
    if(/\b(budget|budgets|category|categories|limit|limits)\b/.test(q)) {
      if(!state.categories.length)return 'There are no budget categories yet. Open Budgets and add a category with a monthly limit.';
      const rows=state.categories.map(category=>{const limit=Number(category.monthly_limit||0),spent=spentFor(category.id);return `${category.name}: ${money(spent)} spent${limit?` of ${money(limit)} (${Math.round(spent/limit*100)}%)`:'; no monthly limit set'}`;});
      return `Your budget categories for the selected month: ${rows.join('; ')}.`;
    }
    if(/\b(transaction|transactions|log|record|income|transfer)\b/.test(q))return 'Tap Add transaction, choose Expense, Income, or Transfer, then enter the amount, wallet, and date. Transfers need both a From wallet and a To wallet.';
    if(/\b(goal|goals|save|savings)\b/.test(q))return state.goals.length?`You have ${state.goals.length} savings ${state.goals.length===1?'goal':'goals'}. Open Budgets → Savings goals to see each target and progress.`:'You haven’t added a savings goal yet. Open Budgets and create one to track a target.';
    if(/\b(recurring|repeat|bill|reminder)\b/.test(q))return 'Open Budgets → Recurring to add a reminder for a regular bill or income.';
    if(/\b(export|backup|download)\b/.test(q))return 'Open Transactions and choose Export, or Full workspace backup (JSON) to download wallets, budgets, and other workspace records.';
    return 'I can help with wallet balances, recorded spending, budgets, transactions, savings goals, recurring reminders, and exports. Try asking “How much have I spent this month?”';
  }
  function askBudgetHelperQuestion(question) {
    if(!question||!state.workspace)return;
    addBudgetHelperMessage(question,'question');addBudgetHelperMessage(budgetHelperReply(question));
  }
  function askBudgetHelper(event) {
    event.preventDefault();const input=$('#budget-helper-question'),question=input.value.trim();if(!question)return;
    input.value='';askBudgetHelperQuestion(question);
  }
  function openBudgetHelper() {const trigger=$('#budget-helper-open');trigger.setAttribute('aria-expanded','true');$('#budget-helper-panel').hidden=false;$('#budget-helper-question').focus();}
  function render() {
    const activeWallets=state.wallets.filter(w=>!w.archived_at), total=activeWallets.reduce((sum,w)=>sum+Number(w.balance),0);
    animateMoney($('#total'),total); $('#wallet-count').textContent=`${activeWallets.length} ${activeWallets.length===1?'wallet':'wallets'}`;
    $('#month-select').value=state.selectedMonth;renderSpendingSummary();renderSpendingNudge();
    $('#budget-preview').innerHTML=budgetRows(state.categories.slice(0,3)); $('#transactions').innerHTML=transactionRows(state.transactions.slice(0,8),false);
    renderSetupChecklist();
    fillTransactionSelectors();
    if (!$('#secondary-view').hidden) renderPage(location.hash.slice(1) || 'home');
  }
  function renderSetupChecklist() {
    const checklist=$('#setup-checklist');if(!checklist)return;
    const complete={wallet:state.wallets.some(w=>!w.archived_at),budget:state.categories.some(c=>Number(c.monthly_limit)>0),transaction:state.transactions.some(t=>!String(t.note||'').startsWith('[Transfer]'))};
    const done=Object.values(complete).filter(Boolean).length;
    checklist.querySelectorAll('[data-setup]').forEach(item=>{const checked=complete[item.dataset.setup];item.classList.toggle('complete',checked);item.querySelector('button').setAttribute('aria-pressed',String(checked));});
    $('#setup-progress').textContent=`${done} of 3 steps complete. ${done===3?'Your budget is ready to use.':'Complete these steps to make your dashboard useful.'}`;
    checklist.hidden=done===3||localStorage.getItem(`krst-setup-hidden:${state.user?.id}`)==='yes';
  }
  function renderSpendingSummary() {
    const today=localDate(),weekStart=weekBounds(today).start,monthLabel=new Date(`${state.selectedMonth}-01T12:00:00Z`).toLocaleDateString('en-PH',{month:'long',year:'numeric',timeZone:'UTC'});
    const rows=state.summaryPeriod==='today'?state.weekSpent.filter(t=>t.transaction_date===today):state.summaryPeriod==='week'?state.weekSpent:state.spent;
    const spent=rows.reduce((sum,t)=>sum+Number(t.amount),0),limits=state.categories.reduce((sum,c)=>sum+Number(c.monthly_limit),0),monthActive=state.summaryPeriod==='month';
    const label=state.summaryPeriod==='today'?'TODAY’S SPENDING':state.summaryPeriod==='week'?'THIS WEEK’S SPENDING':'MONTHLY SPENDING';
    const detail=state.summaryPeriod==='today'?new Date(`${today}T12:00:00Z`).toLocaleDateString('en-PH',{weekday:'long',month:'short',day:'numeric',timeZone:'UTC'}):state.summaryPeriod==='week'?`${weekStart} – ${today}`:(limits?`of ${money(limits)}`:`spent in ${monthLabel}`);
    $('.monthly small').textContent=label;const summaryValue=$('#monthly-spend');summaryValue.innerHTML=`<span class="money-animated" id="spend-value"></span> <span>${esc(detail)}</span>`;animateMoney($('#spend-value'),spent);summaryValue.classList.remove('summary-change');void summaryValue.offsetWidth;summaryValue.classList.add('summary-change');
    const meter=$('#spend-meter'),track=$('#spend-meter-track');meter.hidden=!(monthActive&&limits>0);if(monthActive&&limits>0){const pct=Math.min(100,spent/limits*100);$('#spend-meter-label').textContent=`${money(spent)} of ${money(limits)} budgeted`;$('#spend-progress').style.width=`${pct}%`;track.setAttribute('aria-valuenow',String(Math.round(pct)));track.setAttribute('aria-valuetext',`${money(spent)} of ${money(limits)} budgeted`);}
    document.querySelectorAll('[data-summary-period]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.summaryPeriod===state.summaryPeriod)));
  }
  function fillTransactionSelectors() {
    const from=$('#wallet').value, to=$('#to-wallet').value, cat=$('#category').value;
    const activeWallets=state.wallets.filter(w=>!w.archived_at); $('#wallet').replaceChildren(...activeWallets.map(w=>makeOption(w,from))); $('#to-wallet').replaceChildren(...activeWallets.map(w=>makeOption(w,to)));
    $('#category').replaceChildren(new Option('No category', ''),...state.categories.map(c=>makeOption(c,cat)));
  }
  function goPage(name) {
    const allowedPages = new Set(['home', 'transactions', 'budgets', 'wallets', 'analytics', 'settings', 'help']);
    if (!allowedPages.has(name)) name = 'home';
    document.body.dataset.currentPage=name;
    const home=name==='home'; $('#home-overview').hidden=!home; $('#home-activity').hidden=!home; $('#secondary-view').hidden=home; $('.period-toolbar').hidden=!(home||name==='budgets'||name==='analytics'); $('.add-button').hidden=state.memberRole==='viewer';
    document.querySelectorAll('.sidebar nav a,.mobile-nav a').forEach(a=>{ const active=a.getAttribute('href')===`#${name}`; a.classList.toggle(a.closest('.mobile-nav')?'selected':'active',active); if(active)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current'); });
    $('#greeting').textContent=home?greetingText():name[0].toUpperCase()+name.slice(1);
    if (!home) renderPage(name);
    if (location.hash !== `#${name}`) history.pushState({ page:name },'',`#${name}`);
  }
  function syncPageFromLocation() {
    const requested = location.hash.slice(1).toLowerCase();
    const page = ['home','transactions','budgets','wallets','analytics','settings','help'].includes(requested) ? requested : 'home';
    document.body.dataset.currentPage=page;
    const home=page==='home'; $('#home-overview').hidden=!home; $('#home-activity').hidden=!home; $('#secondary-view').hidden=home; $('.period-toolbar').hidden=!(home||page==='budgets'||page==='analytics');
    document.querySelectorAll('.sidebar nav a,.mobile-nav a').forEach(a=>{ const active=a.getAttribute('href')===`#${page}`; a.classList.toggle(a.closest('.mobile-nav')?'selected':'active',active); if(active)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current'); });
    $('#greeting').textContent=home?greetingText():page[0].toUpperCase()+page.slice(1);
    if(!home) renderPage(page);
  }
  function configureSettingsForms() {
    const forms=[['profile-form','Edit profile'],['workspace-preferences-form','Edit currency'],['email-form','Edit email'],['password-form','Change password'],['delete-account-form','Edit']];
    for(const [id,label] of forms){
      const form=$(`#${id}`);if(!form)continue;
      const fields=[...form.querySelectorAll('input:not([type="hidden"]),select,textarea')];fields.forEach(field=>{field.disabled=true;field.dataset.settingsField='';});
      const save=form.querySelector('button[type="submit"]');if(!save)continue;save.dataset.settingsSave='';save.hidden=true;
      const edit=document.createElement('button');edit.type='button';edit.className='small-save';edit.dataset.action='edit-settings';edit.dataset.form=id;edit.textContent=label;
      const cancel=document.createElement('button');cancel.type='button';cancel.className='small-save';cancel.dataset.action='cancel-settings';cancel.dataset.form=id;cancel.dataset.settingsCancel='';cancel.textContent='Cancel';cancel.hidden=true;
      save.after(edit,cancel);
    }
  }
  function setSettingsFormEditing(formId,editing,reset=false) {
    const form=$(`#${formId}`);if(!form)return;
    if(reset)form.reset();
    form.querySelectorAll('[data-settings-field]').forEach(field=>{field.disabled=!editing;});
    form.querySelector('[data-settings-save]')?.toggleAttribute('hidden',!editing);
    form.querySelector('[data-settings-cancel]')?.toggleAttribute('hidden',!editing);
    form.querySelector('[data-action="edit-settings"]')?.toggleAttribute('hidden',editing);
    if(editing)form.querySelector('[data-settings-field]')?.focus();
  }
  function renderPage(name) {
    const view=$('#secondary-view');
    view.classList.toggle('settings-page',name==='settings');
    if (name==='transactions') {
      view.innerHTML=`<div class="page-heading"><div><h2>Transactions</h2><p>Activity recorded in ${esc(state.workspace?.name)}</p></div><details class="export-menu"><summary class="small-save" aria-label="Export transactions">Export <span aria-hidden="true">⌄</span></summary><div class="export-options"><button type="button" class="export-option" data-action="export-transactions" data-format="csv">CSV</button><button type="button" class="export-option" data-action="export-transactions" data-format="xls">Excel (.xls)</button><button type="button" class="export-option" data-action="export-transactions" data-format="pdf">PDF</button></div></details></div><div class="transaction-filters"><input id="transaction-search" type="search" placeholder="Search notes, wallets, categories" aria-label="Search transactions"><select id="transaction-filter" aria-label="Filter transaction type"><option value="all">All types</option><option value="expense">Expenses</option><option value="income">Income</option><option value="transfer">Transfers</option></select><input id="transaction-from" type="date" aria-label="Transactions from date"><input id="transaction-to" type="date" aria-label="Transactions through date"></div><div class="transactions" id="transaction-list">${transactionRows(filteredTransactions())}</div><button class="small-save load-more" data-action="load-more-transactions" ${state.transactionHasMore?'':'hidden'}>Load more</button><section class="feature-section"><div class="section-head"><div><h2>Recurring reminders</h2><p>Review each reminder and add it to your ledger when it is due.</p></div></div><form id="recurring-form" class="inline-form" ${state.memberRole==='viewer'?'hidden':''}><label class="form-control">Type<select name="type"><option value="expense">Expense</option><option value="income">Income</option></select></label><label class="form-control" id="recurring-category-wrap">Expense category<select name="category_id" required><option value="">Choose a category</option>${state.categories.map(c=>`<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("")}</select></label><label class="form-control" id="recurring-income-source-wrap" hidden>Income source<select name="income_source"><option value="">Choose a source</option><option value="Salary">Salary</option><option value="Business">Business</option><option value="Allowance">Allowance</option><option value="Gift">Gift</option><option value="Interest">Interest</option><option value="Refund">Refund</option><option value="Other">Other</option></select></label><label class="form-control" id="recurring-income-source-other-wrap" hidden>Income source name<input name="income_source_other" maxlength="40" placeholder="e.g. Freelance work"></label><label class="form-control">Amount<input name="amount" type="number" min="0.01" step="0.01" required></label><label class="form-control">Wallet<select name="wallet_id" required>${state.wallets.filter(w=>!w.archived_at).map(w=>`<option value="${esc(w.id)}">${esc(w.name)}</option>`).join('')}</select></label><label class="form-control">Repeats<select name="cadence"><option value="monthly">Monthly</option><option value="weekly">Weekly</option></select></label><label class="form-control">Next date<input name="next_run_date" type="date" value="${localDate()}" required></label><label class="form-control">Note<input name="note" maxlength="120" placeholder="Optional"></label><button class="save" type="submit">Add reminder</button></form><div class="manager-list">${recurringRows()}</div></section>`;
    } else if (name==='analytics') {
      view.innerHTML=`<div class="page-heading"><div><h2>Statistics</h2><p>Income, spending, and category trends over the last six months.</p></div></div><div class="analytics-loading" role="status">Loading your monthly statistics…</div>`;
      renderAnalytics(view);
    } else if (name==='budgets') {
      const editing=state.categories.find(c=>c.id===editingCategoryId);
      view.innerHTML=`<div class="page-heading"><div><h2>Budgets</h2><p>Limits and spending for ${esc(formatMonth(state.selectedMonth))}</p></div></div><form id="category-form" ${state.memberRole==='viewer'?'hidden':''} class="inline-form"><input type="hidden" name="id" value="${esc(editing?.id||'')}"><label class="form-control">Category name<input name="name" maxlength="40" value="${esc(editing?.name||'')}" placeholder="e.g. Dining out" required></label><label class="form-control">Monthly limit<input name="limit" type="number" min="0" step="0.01" value="${esc(editing?.monthly_limit??0)}" required></label><button class="save" type="submit">${editing?'Save limit':'Add category'}</button>${editing?'<button class="small-save" type="button" data-action="cancel-category-edit">Cancel</button>':''}</form><div class="manager-list">${budgetRows(state.categories,true)}</div><section class="feature-section"><div class="section-head"><div><h2>Savings goals</h2><p>Track progress toward something you’re saving for.</p></div></div><form id="goal-form" class="inline-form" ${state.memberRole==='viewer'?'hidden':''}><label class="form-control">Goal name<input name="name" maxlength="50" placeholder="e.g. Emergency fund" required></label><label class="form-control">Target amount<input name="target_amount" type="number" min="0.01" step="0.01" required></label><label class="form-control">Target date<input name="target_date" type="date"></label><button class="save" type="submit">Create goal</button></form><div class="goal-list">${goalRows()}</div></section>`;
    } else if (name==='wallets') {
      const editing=state.wallets.find(w=>w.id===editingWalletId);
      view.innerHTML=`<div class="page-heading"><div><h2>Wallets</h2><p>Balances in ${esc(state.workspace?.name)}</p></div></div><form id="wallet-form" ${state.memberRole==='viewer'?'hidden':''} class="inline-form"><input type="hidden" name="id" value="${esc(editing?.id||'')}"><label class="form-control">Wallet name<input name="name" maxlength="40" value="${esc(editing?.name||'')}" placeholder="e.g. Main bank" required></label><label class="form-control">Type<select name="type"><option value="cash" ${editing?.type==='cash'?'selected':''}>Cash</option><option value="bank" ${editing?.type==='bank'?'selected':''}>Bank</option><option value="ewallet" ${editing?.type==='ewallet'?'selected':''}>E-wallet</option></select></label>${editing?`<p class="form-hint">Current balance: ${money(editing.balance)}. Add a transaction to change it.</p>`:`<label class="form-control">Opening balance<input name="balance" type="number" min="0" step="0.01" value="0" required></label>`}<label class="check-control"><input name="private" type="checkbox" ${editing?.is_private?'checked':''}> Private wallet</label><button class="save" type="submit">${editing?'Save wallet':'Add wallet'}</button>${editing?'<button class="small-save" type="button" data-action="cancel-wallet-edit">Cancel</button>':''}</form><div class="wallet-filter"><button class="small-save wallet-scope active" data-scope="all">Active</button><button class="small-save wallet-scope" data-scope="private">Private</button><button class="small-save wallet-scope" data-scope="shared">Shared</button><button class="small-save wallet-scope" data-scope="archived">Archived</button></div><div class="manager-list wallet-manager">${walletRows('all')}</div>`;
    } else if (name==='settings') {
      const invite=state.workspace?.invite_code || 'Personal workspace';
      view.innerHTML=`<div class="page-heading"><div><h2>Settings</h2><p>Profile and household access</p></div></div><section id="profile-settings" class="settings-form"><h3>Profile</h3><p>${esc(state.user?.email||'')}</p><form id="profile-form" class="inline-form"><label class="form-control">Display name<input name="full_name" maxlength="80" value="${esc(currentName())}" required></label><button class="save" type="submit">Save name</button></form></section><section id="workspace-invite-settings" class="settings-form"><h3>Current workspace invite code</h3><div class="invite-line"><strong>${esc(invite)}</strong><span><button class="small-save" data-action="copy-code" ${state.workspace?.invite_code?'':'disabled'}>Copy Code</button>${state.memberRole==='admin'&&state.workspace?.invite_code?'<button class="small-save" data-action="rotate-invite">New Code</button>':''}</span></div><p>${state.workspace?.invite_code?'Share this code with household members. A new code invalidates the old one.':'Invite codes are available for shared workspaces.'}</p></section><section id="workspace-members-settings" class="settings-form"><h3>Household members</h3><div class="member-list">${state.members.map(m=>{const manageable=state.memberRole==='admin'&&m.user_id!==state.user.id;return `<div class="member-row"><span>${esc(m.profiles?.full_name|| (m.user_id===state.user.id?currentName():'KRST member'))}</span>${manageable?`<select class="member-role-select" data-user-id="${esc(m.user_id)}" aria-label="Role for ${esc(m.profiles?.full_name||'member')}"><option value="admin" ${m.role==='admin'?'selected':''}>Admin</option><option value="contributor" ${m.role==='contributor'?'selected':''}>Contributor</option><option value="viewer" ${m.role==='viewer'?'selected':''}>Viewer</option></select><button class="tx-action danger" data-action="remove-member" data-user-id="${esc(m.user_id)}">Remove</button>`:`<b>${esc(m.role[0].toUpperCase()+m.role.slice(1))}${m.user_id===state.user.id?' · You':''}</b>`}</div>`;}).join('')}</div></section>`;
      view.insertAdjacentHTML('beforeend','<section class="settings-form settings-mobile-actions"><h3>More</h3><div class="settings-shortcuts"><a class="small-save" href="#help">Help &amp; setup</a><button type="button" class="tx-action danger" data-action="sign-out">Sign out</button></div></section>');
      view.insertAdjacentHTML('afterbegin','<section class="settings-form"><h3>Quick tour</h3><p>Review the basics for wallets, budgets, and transactions.</p><button class="small-save" type="button" data-action="show-tour">Show quick tour</button></section>');
      const timezoneOptions=['Asia/Manila','Asia/Singapore','Asia/Kuala_Lumpur','Asia/Jakarta','Asia/Tokyo','Asia/Seoul','Asia/Kolkata','Asia/Dubai','Europe/London','Europe/Paris','Europe/Berlin','America/New_York','America/Toronto','America/Chicago','America/Los_Angeles','Australia/Sydney','Pacific/Auckland','UTC'];
      const profileForm=$('#profile-form');
      profileForm.insertAdjacentHTML('beforeend',`<label class="form-control">Time zone<select name="time_zone">${timezoneOptions.map(zone=>`<option value="${zone}" ${zone===(state.profile?.time_zone||'Asia/Manila')?'selected':''}>${zone.replaceAll('_',' ')}</option>`).join('')}</select></label>`);
      view.insertAdjacentHTML('afterbegin',`<section id="workspace-currency-settings" class="settings-form"><h3>Workspace currency</h3><p>Shared by everyone in this workspace. Changing the currency updates the symbol and number format; it does not convert existing amounts.</p><form id="workspace-preferences-form" class="inline-form"><label class="form-control">Currency<select name="currency_code" ${state.memberRole==='admin'?'':'disabled'}>${[['PHP','Philippine peso'],['USD','US dollar'],['SGD','Singapore dollar'],['AUD','Australian dollar'],['EUR','Euro'],['GBP','British pound'],['JPY','Japanese yen'],['MYR','Malaysian ringgit'],['IDR','Indonesian rupiah'],['INR','Indian rupee'],['CAD','Canadian dollar'],['CNY','Chinese yuan'],['NZD','New Zealand dollar']].map(([code,label])=>`<option value="${code}" ${code===(state.workspace?.currency_code||'PHP')?'selected':''}>${code} · ${label}</option>`).join('')}</select></label>${state.memberRole==='admin'?'<button class="save" type="submit">Save currency</button>':'<p>Ask a workspace admin to change the currency.</p>'}</form></section>`);
      view.insertAdjacentHTML('afterbegin',`<section id="account-security-settings" class="settings-form"><h3>Email address</h3><p>Changing your email may require confirming the new address.</p><form id="email-form" class="inline-form"><label class="form-control">New email<input name="email" type="email" autocomplete="email" value="${esc(state.user?.email||'')}" required></label><label class="form-control">Current password<input name="current_password" type="password" autocomplete="current-password" required></label><button class="save" type="submit">Update email</button></form><h3>Password</h3><form id="password-form" class="inline-form"><label class="form-control">Current password<input name="current_password" type="password" autocomplete="current-password" required></label><label class="form-control">New password<input name="new_password" type="password" autocomplete="new-password" minlength="8" required></label><label class="form-control">Confirm new password<input name="confirm_password" type="password" autocomplete="new-password" minlength="8" required></label><button class="save" type="submit">Update password</button></form></section><section id="account-danger-settings" class="settings-form danger-zone"><h3>Delete account</h3><p>This permanently deletes your personal workspace. Shared household records stay with the remaining members; your transaction attribution is removed.</p><form id="delete-account-form" class="inline-form"><label class="form-control">Type DELETE to confirm<input name="confirmation" autocomplete="off" required></label><label class="form-control">Current password<input name="current_password" type="password" autocomplete="current-password" required></label><button class="danger-button" type="submit">Delete account</button></form></section>`);
      view.insertAdjacentHTML('beforeend',`<small class="app-version settings-app-version">Version ${esc(window.KRST_APP_VERSION||'1.0.0')}</small>`);
      configureSettingsForms();
    } else if (name==='help') {
      view.innerHTML=`<div class="help-page"><div class="page-heading"><div><p>Quick guides for recording spending and using your budget.</p></div></div><section class="help-quickstart"><div><span class="help-kicker">QUICK START</span><h3>Log an unexpected expense</h3><p>For example, add a dinner you paid for today.</p></div><ol><li>Tap <b>Add transaction</b>.</li><li>Choose <b>Expense</b> and enter the amount.</li><li>Choose the wallet you paid from and a category such as <b>Food</b>.</li><li>Check the date, add an optional note, then save.</li></ol><button type="button" class="save" data-action="open-transaction">Add an expense</button></section><section class="help-guides" aria-label="How to use KRST Budget"><details class="help-topic"><summary>Record income or move money between wallets</summary><div class="help-answer"><p>For money received, choose <b>Income</b>, enter the amount, wallet, category, and date, then save.</p><p>For a transfer, choose <b>Transfer</b>, select the source and destination wallets, and enter the amount and date. Transfers are recorded as a matched pair, so deleting one side removes both. To correct a transfer, delete it and enter it again.</p></div></details><details class="help-topic"><summary>Set up wallets</summary><div class="help-answer"><p>Open <a href="#wallets">Wallets</a> to add cash, bank, or e-wallet accounts. Enter an opening balance when creating a wallet; after that, use transactions to change its balance. You can archive a wallet only after its balance is zero. Restore archived wallets from the Archived filter.</p><p>Private wallets are visible only to their owner in a shared workspace.</p></div></details><details class="help-topic"><summary>Categories, budgets, and savings goals</summary><div class="help-answer"><p>Open <a href="#budgets">Budgets</a> to add a category and set a monthly limit. A zero limit means no limit is set. Spending totals follow each transaction’s category and date.</p><p>Create a savings goal with a target amount and optional date, then use <b>Add savings</b> to update its progress. Goal contributions update the goal total; they do not create a wallet transaction.</p></div></details><details class="help-topic"><summary>Recurring reminders</summary><div class="help-answer"><p>On <a href="#transactions">Transactions</a>, create a weekly or monthly reminder and choose its next date, wallet, and amount. Reminders do not post automatically. When one is due, choose <b>Add to ledger</b> to create the transaction. Pause reminders you do not need right now, or delete them; deleting a reminder leaves past transactions intact.</p></div></details><details class="help-topic"><summary>Today, this week, and budget months</summary><div class="help-answer"><p>On Home, use <b>Today</b>, <b>This week</b>, or <b>Month</b> to change the spending summary. Choose a budget month to view that month’s category totals on Home and Budgets. A transaction’s own date determines which period includes it.</p></div></details><details class="help-topic"><summary>Export transactions</summary><div class="help-answer"><p>Open <a href="#transactions">Transactions</a> and choose Export, then CSV, Excel (.xls), or PDF. CSV and Excel download files. PDF opens the print dialog; choose your browser’s Save as PDF option. Exports include all transactions in the selected workspace.</p></div></details><details class="help-topic"><summary>Switch or share a workspace</summary><div class="help-answer"><p>Use the workspace button near the top to switch, create a shared workspace, or join with an invite code. In shared workspaces, admins manage members and workspace currency; contributors can record activity; viewers can look but cannot make changes. Only an admin can change member roles or rotate the invite code.</p></div></details><details class="help-topic"><summary>Email, password, and account recovery</summary><div class="help-answer"><p>Open <a href="#settings">Settings</a> and choose Edit beside the setting you want to change. Email changes may need confirmation. To reset a forgotten password, choose <b>Forgot password?</b> on the sign-in screen and follow the email link. Deleting an account is permanent and requires the current password.</p></div></details><details class="help-topic"><summary>Currency and time zone</summary><div class="help-answer"><p>Workspace currency is shared by its members and changes display formatting only; it does not convert saved amounts. Admins can change it in Settings. Your time zone is personal and can be edited with your profile settings; it affects the app’s current date and recurring due-date checks.</p></div></details><details class="help-topic"><summary>Supabase setup (for the app owner)</summary><div class="help-answer"><p>Apply the latest <code>supabase/schema.sql</code> in the project’s SQL Editor and set the project URL and publishable key in <code>supabase-config.js</code>. Password recovery requires the local and deployed app URLs under Authentication → URL Configuration → Redirect URLs. Account deletion requires the <code>delete-account</code> Edge Function to be deployed.</p></div></details></section></div>`;
    } else { view.innerHTML='<p class="empty-state">This page is unavailable.</p>'; }
    if(name==='transactions'){
      const heading=view.querySelector('.page-heading'),actions=document.createElement('div');actions.className='transaction-page-actions';
      if(state.memberRole!=='viewer'){const importButton=document.createElement('button');importButton.type='button';importButton.className='small-save';importButton.textContent='Import CSV';importButton.dataset.action='choose-transaction-import';actions.append(importButton);}
      const picker=document.createElement('input');picker.type='file';picker.accept='.csv,text/csv';picker.id='transaction-import-file';picker.hidden=true;picker.setAttribute('aria-label','Choose transaction CSV file');actions.append(picker);
      const exportMenu=view.querySelector('.export-menu');if(exportMenu)actions.append(exportMenu);heading?.append(actions);
      const preview=document.createElement('section');preview.id='transaction-import-preview';preview.className='transaction-import-preview';preview.hidden=true;view.querySelector('.transaction-filters')?.before(preview);
      if(transactionImportPreview)drawImportPreview();
      const backup=document.createElement('button');backup.type='button';backup.className='export-option';backup.textContent='Full workspace backup (JSON)';
      backup.addEventListener('click',()=>{view.querySelector('.export-menu')?.removeAttribute('open');exportWorkspaceBackup(backup);});
      view.querySelector('.export-options')?.append(backup);
    }
  }
  async function renderAnalytics(view) {
    const monthKeys=[];const [year,month]=state.selectedMonth.split('-').map(Number);
    for(let offset=5;offset>=0;offset--){const date=new Date(Date.UTC(year,month-1-offset,1));monthKeys.push(`${date.getUTCFullYear()}-${String(date.getUTCMonth()+1).padStart(2,'0')}`);}
    const {start}=monthBounds(monthKeys[0]),{end}=monthBounds(monthKeys.at(-1));
    try {
      const transactions=[];let offset=0,page=[];
      do{page=checked(await db.from('transactions').select('transaction_date,type,amount,note,transfer_id,category_id').eq('workspace_id',state.workspace.id).gte('transaction_date',start).lte('transaction_date',end).order('transaction_date').order('id').range(offset,offset+999))||[];transactions.push(...page);offset+=page.length;}while(page.length===1000);
      if(!view.isConnected||document.body.dataset.currentPage!=='analytics')return;
      const summaries=budgetTools.summarizeMonths(transactions,monthKeys),current=summaries.at(-1),max=Math.max(1,...summaries.map(item=>item.spending));
      const average=summaries.reduce((sum,item)=>sum+item.spending,0)/summaries.length;
      const categories=state.categories.map(category=>({id:category.id,name:category.name,total:transactions.filter(item=>item.category_id===category.id&&item.transaction_date.startsWith(state.selectedMonth)&&item.type==='expense'&&!item.transfer_id&&!String(item.note||'').startsWith('[Transfer]')).reduce((sum,item)=>sum+Number(item.amount||0),0)})).filter(item=>item.total>0).sort((a,b)=>b.total-a.total);
      const flowScale=Math.max(1,...summaries.flatMap(item=>[item.income,item.spending]));
      const budgetActual=state.categories.map(category=>{const spent=categories.find(item=>item.id===category.id)?.total||0,limit=Number(category.monthly_limit)||0;return{name:category.name,spent,limit,pct:limit?spent/limit*100:0};}).filter(item=>item.spent>0||item.limit>0).sort((a,b)=>b.pct-a.pct||b.spent-a.spent);
      view.innerHTML=`<div class="page-heading"><div><h2>Statistics</h2><p>Income, spending, and category trends for ${esc(formatMonth(state.selectedMonth))}.</p></div></div>
        <section class="analytics-summary"><article><small>SPENT THIS MONTH</small><strong>${money(current.spending)}</strong></article><article><small>INCOME THIS MONTH</small><strong>${money(current.income)}</strong></article><article><small>NET THIS MONTH</small><strong>${money(current.net)}</strong></article><article><small>AVERAGE MONTHLY SPENDING (6 MONTHS)</small><strong>${money(average)}</strong></article></section>
        <section class="feature-section analytics-chart"><div class="section-head"><div><h2>Monthly spending</h2><p>Transfers are excluded. Bars share one scale.</p></div></div>${summaries.map(item=>`<div class="analytics-bar-row"><span>${esc(new Date(`${item.month}-01T12:00:00Z`).toLocaleDateString('en',{month:'short',year:'2-digit',timeZone:'UTC'}))}</span><div class="analytics-bar-track" role="img" aria-label="${esc(item.month)} spending ${esc(money(item.spending))}"><div class="analytics-bar-fill" style="width:${Math.max(item.spending?2:0,item.spending/max*100)}%"></div></div><strong>${money(item.spending)}</strong></div>`).join('')}</section>
        <section class="feature-section analytics-flow"><div class="section-head"><div><h2>Income vs. spending</h2><p>Six months · transfers excluded</p></div></div><div class="analytics-flow-legend"><span><i class="income-key"></i>Income</span><span><i class="spending-key"></i>Spending</span></div>${summaries.map(item=>`<div class="analytics-flow-row"><span class="analytics-flow-month">${esc(new Date(`${item.month}-01T12:00:00Z`).toLocaleDateString('en',{month:'short',year:'2-digit',timeZone:'UTC'}))}</span><div class="analytics-flow-bars"><div class="analytics-flow-track" role="img" aria-label="Income ${money(item.income)}"><div class="analytics-flow-fill income-fill" style="width:${item.income?Math.max(2,item.income/flowScale*100):0}%"></div></div><div class="analytics-flow-track" role="img" aria-label="Spending ${money(item.spending)}"><div class="analytics-flow-fill spending-fill" style="width:${item.spending?Math.max(2,item.spending/flowScale*100):0}%"></div></div></div><div class="analytics-flow-values"><strong>${money(item.income)}</strong><strong>${money(item.spending)}</strong></div></div>`).join('')}</section>
        <section class="feature-section analytics-budget-actual"><div class="section-head"><div><h2>Budget vs. actual</h2><p>${esc(formatMonth(state.selectedMonth))} category spending compared with each limit.</p></div></div>${budgetActual.length?`<div class="analytics-budget-list">${budgetActual.map(item=>`<div class="analytics-budget-row ${item.limit&&item.spent>item.limit?'over-budget':''}"><div class="analytics-budget-copy"><b>${esc(item.name)}</b><span>${money(item.spent)} spent <i>/ ${item.limit?`${money(item.limit)} budget`:'No limit'}</i></span></div>${item.limit?`<div class="analytics-budget-track" role="img" aria-label="${esc(item.name)}: ${money(item.spent)} spent of ${money(item.limit)} budget"><div class="analytics-budget-fill" style="width:${Math.min(item.pct,100)}%"></div></div><small>${Math.round(item.pct)}%${item.pct>100?' · over budget':''}</small>`:'<small>No limit</small>'}</div>`).join('')}</div>`:'<div class="empty-card"><div><b>No budgets set</b><p>Add category limits in Budgets to compare actual spending.</p></div><button type="button" class="small-save" data-action="go-page" data-page="budgets">Set a budget</button></div>'}</section>
        <section class="feature-section analytics-category-section"><div class="section-head"><div><h2>Spending by category</h2><p>${esc(formatMonth(state.selectedMonth))} expenses</p></div></div>${categories.length?`<div class="analytics-categories">${categories.map(category=>`<div><span>${esc(category.name)}</span><strong>${money(category.total)}</strong></div>`).join('')}</div>`:'<div class="empty-card"><div><b>No categorized spending</b><p>Expenses with a category will appear here.</p></div></div>'}</section>`;
    } catch(error) { if(view.isConnected&&document.body.dataset.currentPage==='analytics')view.innerHTML=`<section class="settings-form load-error" role="alert"><h2>Could not load statistics</h2><p>${esc(error.message)}</p><button class="small-save" type="button" data-action="go-page" data-page="analytics">Try again</button></section>`; }
  }
  function walletRows(scope, showActions = true) {
    const list=state.wallets.filter(w=>scope==='archived'?Boolean(w.archived_at):!w.archived_at&&(scope==='all'||(scope==='private'?w.is_private:!w.is_private)));
    return list.length?list.map(w=>{const own=showActions&&w.owner_id===state.user.id&&state.memberRole!=='viewer';const actions=own?`<div class="tx-actions"><button class="tx-action" data-action="edit-wallet" data-id="${esc(w.id)}">Edit</button><button class="tx-action" data-action="archive-wallet" data-id="${esc(w.id)}">${w.archived_at?'Restore':'Archive'}</button></div>`:'';return `<div class="manager-row"><b>${esc(w.name)} · ${esc(w.type)}</b><strong>${money(w.balance)}</strong><span>${w.archived_at?'Archived':w.is_private?'Private':'Shared'}</span>${actions}</div>`;}).join(''):`<div class="empty-card"><span class="empty-icon" aria-hidden="true">▣</span><div><b>${scope==='archived'?'No archived wallets':'No wallets yet'}</b><p>${scope==='archived'?'Archived wallets will appear here.':'Add a wallet to track cash, bank, or e-wallet balances.'}</p></div>${scope!=='archived'&&showActions&&state.memberRole!=='viewer'?'<button type="button" class="small-save" data-action="focus-form" data-form="wallet-form">Add a wallet</button>':''}</div>`;
  }
  let overlayReturnFocus=null;
  function showOverlay(id) { overlayReturnFocus=document.activeElement; const overlay=$(`#${id}`); overlay.hidden=false; overlay.querySelector('.close')?.focus(); }
  function closeOverlay(id) { $(`#${id}`).hidden=true; if(id==='overlay'){pendingTransactionIds=null;editingTransactionId=null;} if(overlayReturnFocus?.isConnected)overlayReturnFocus.focus(); }
  function openAddTransaction() { if(!state.wallets.some(w=>!w.archived_at)){notice('Add an active wallet first. The wallet form is ready for you.',true);goPage('wallets');$('#wallet-form [name="name"]')?.focus();return;}editingTransactionId=null;$('#transaction-form').reset();$('#modal-title').textContent='Add transaction';$('#save-transaction').textContent='Save transaction';transactionType('expense');$('#transaction-date').value=localDate();fillTransactionSelectors();$('#wallet').value=state.wallets.find(w=>!w.archived_at)?.id||'';$('#category').value=state.categories[0]?.id||'';['amount-error','wallet-error','to-wallet-error','category-error','income-source-error'].forEach(id=>{$(`#${id}`).textContent='';});showOverlay('overlay');$('#amount').focus(); }
  function updateIncomeSourceOther() { const show=$('#transaction-types .chosen')?.dataset.type==='income'&&$('#income-source').value==='Other';$('#income-source-other-wrap').hidden=!show;$('#income-source-other').required=show; }
  function transactionType(type) { if(type==='transfer'&&state.wallets.filter(w=>!w.archived_at).length<2){notice('Add a second active wallet before recording a transfer.',true);type='expense';} document.querySelectorAll('#transaction-types button').forEach(b=>{const selected=b.dataset.type===type;b.classList.toggle('chosen',selected);b.setAttribute('aria-pressed',String(selected));}); const transfer=type==='transfer',income=type==='income'; $('#category-wrap').hidden=transfer||income; $('#category').required=type==='expense'; $('#income-source-wrap').hidden=!income;$('#income-source').required=income;updateIncomeSourceOther();$('#to-wallet-wrap').hidden=!transfer; $('#to-wallet').required=transfer; $('#wallet-label').textContent=transfer?'From wallet':'Wallet'; $('#modal-copy').textContent=transfer?'Move funds between two wallets.':`Log an ${type}.`;const other=state.wallets.find(w=>!w.archived_at&&w.id!==$('#wallet').value);if(transfer&&other)$('#to-wallet').value=other.id; }
  function offlineQueueStore(mode,operation) {
    return new Promise((resolve,reject)=>{
      if(!window.indexedDB)return reject(new Error('This browser cannot store an offline transaction queue.'));
      const opening=indexedDB.open(offlineQueueDatabase,1);
      opening.onerror=()=>reject(opening.error||new Error('Could not open local transaction storage.'));
      opening.onupgradeneeded=()=>{if(!opening.result.objectStoreNames.contains('transactions'))opening.result.createObjectStore('transactions',{keyPath:'queue_id'});};
      opening.onsuccess=()=>{
        const localDb=opening.result;let request;
        try{const transaction=localDb.transaction('transactions',mode);request=operation(transaction.objectStore('transactions'));transaction.onabort=()=>reject(transaction.error||new Error('Local transaction storage failed.'));}
        catch(error){localDb.close();reject(error);return;}
        request.onsuccess=()=>{const result=request.result;localDb.close();resolve(result);};
        request.onerror=()=>{const error=request.error||new Error('Local transaction storage failed.');localDb.close();reject(error);};
      };
    });
  }
  const offlineQueueGetAll=()=>offlineQueueStore('readonly',store=>store.getAll());
  const offlineQueuePut=record=>offlineQueueStore('readwrite',store=>store.put(record));
  const offlineQueueDelete=id=>offlineQueueStore('readwrite',store=>store.delete(id));
  function isNetworkFailure(error) { return navigator.onLine===false||/network|offline|failed to fetch|load failed|timed out|connection|fetch/i.test(String(error?.message||error)); }
  async function renderOfflineQueueStatus() {
    const panel=$('#offline-queue-status');if(!panel)return;
    if(!state.user){panel.hidden=true;return;}
    try{
      const records=(await offlineQueueGetAll()).filter(record=>record.user_id===state.user.id).sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at)));
      const active=records.filter(record=>record.status!=='synced'),recent=records.filter(record=>record.status==='synced').slice(0,3),visible=[...active,...recent].slice(0,12);
      if(!visible.length){panel.hidden=true;return;}
      const waiting=active.filter(record=>record.status==='waiting').length,attention=active.filter(record=>record.status==='attention').length;
      $('#offline-queue-summary').textContent=waiting?`${waiting} waiting to sync${attention?` · ${attention} need attention`:''}`:attention?`${attention} need attention`:'Recently synced';
      $('#offline-queue-items').innerHTML=visible.map(record=>`<div class="offline-queue-item"><span class="offline-queue-dot ${esc(record.status)}" aria-hidden="true"></span><span class="offline-queue-description"><b>${esc(record.summary||'Transaction')}</b><small>${record.status==='waiting'?'Waiting to sync':record.status==='synced'?'Synced':`Needs attention${record.error?`: ${record.error}`:''}`}</small></span>${record.status==='attention'?`<button type="button" class="offline-queue-retry" data-action="retry-offline-transaction" data-id="${esc(record.queue_id)}">Try again</button>`:''}</div>`).join('');
      panel.hidden=false;
    }catch(error){panel.hidden=true;console.warn('Offline transaction status unavailable:',error);}
  }
  async function enqueueOfflineTransaction(payload,summary,queueId) {
    await offlineQueuePut({queue_id:queueId,user_id:state.user.id,workspace_id:state.workspace.id,summary,payload,status:'waiting',created_at:new Date().toISOString(),attempts:0,error:''});
    await renderOfflineQueueStatus();
    if(navigator.onLine!==false)syncOfflineQueue();
  }
  async function syncOfflineQueue({queueId=null,retryAttention=false}={}) {
    if(offlineSyncInFlight||!state.user||!db||navigator.onLine===false)return;
    offlineSyncInFlight=true;let synced=0;
    try{
      const records=(await offlineQueueGetAll()).filter(record=>record.user_id===state.user.id&&(queueId?record.queue_id===queueId:record.status==='waiting')).sort((a,b)=>String(a.created_at).localeCompare(String(b.created_at)));
      for(const record of records){
        if(record.status==='attention'&&!retryAttention)continue;
        try{
          record.status='waiting';record.error='';record.attempts=(record.attempts||0)+1;await offlineQueuePut(record);await renderOfflineQueueStatus();
          checked(await db.from('transactions').upsert(record.payload,{onConflict:'id',ignoreDuplicates:true}));
          record.status='synced';record.error='';record.synced_at=new Date().toISOString();await offlineQueuePut(record);synced++;
        }catch(error){record.status='attention';record.error=String(error.message||error).slice(0,180);await offlineQueuePut(record);}
      }
      const currentUser=state.user?.id;
      await renderOfflineQueueStatus();
      if(synced){if(state.user?.id===currentUser&&state.workspace?.id)await loadWorkspace();notice(`${synced} queued transaction${synced===1?'':'s'} synced.`);}
      const recordsNow=(await offlineQueueGetAll()).filter(record=>record.user_id===currentUser&&record.status==='synced').sort((a,b)=>String(b.synced_at||'').localeCompare(String(a.synced_at||'')));
      for(const stale of recordsNow.slice(15))await offlineQueueDelete(stale.queue_id);
    }catch(error){console.warn('Offline queue sync failed:',error);}
    finally{offlineSyncInFlight=false;await renderOfflineQueueStatus();}
  }
  function finishTransactionEntry(formElement) {
    editingTransactionId=null;pendingTransactionIds=null;formElement.reset();$('#transaction-date').value=localDate();transactionType('expense');$('#modal-title').textContent='Add transaction';$('#save-transaction').textContent='Save transaction';closeOverlay('overlay');
  }
  async function saveTransaction(event) {
    event.preventDefault(); const formElement=event.target, form=new FormData(formElement), type=$('#transaction-types .chosen').dataset.type, amount=Number(form.get('amount')), walletId=form.get('wallet'), categoryId=form.get('category'), note=String(form.get('note')||'').trim(), date=form.get('date');
    if (!Number.isFinite(amount)||!(amount>0)) return; if(type==='transfer'&&form.get('toWallet')===walletId){$('#to-wallet-error').textContent='Choose a different destination wallet.';$('#to-wallet').setAttribute('aria-invalid','true');$('#to-wallet').focus();return;} ['amount','wallet','to-wallet'].forEach(id=>{$(`#${id}`).removeAttribute('aria-invalid');$(`#${id}-error`).textContent='';});const button=$('#save-transaction'),buttonLabel=button.textContent;button.disabled=true;button.setAttribute('aria-busy','true');button.textContent='Saving…'; if(!editingTransactionId&&!pendingTransactionIds)pendingTransactionIds=[crypto.randomUUID(),crypto.randomUUID()]; let transactionWritten=false,queuedOffline=false,offlinePayload=null,queueSummary='';
    try {
      if (type==='transfer') {
        if (editingTransactionId) throw new Error('Transfers must be deleted and re-entered to change them.');
        const toId=form.get('toWallet');
        const source=state.wallets.find(w=>w.id===walletId), destination=state.wallets.find(w=>w.id===toId);
        const safeTransferNote=(source?.is_private||destination?.is_private)?'Wallet transfer':(note||`${source?.name} → ${destination?.name}`);
        const transferNote=`[Transfer] ${safeTransferNote}`;
        const transferId=crypto.randomUUID(), common={ workspace_id:state.workspace.id, logged_by_user_id:state.user.id, amount, transaction_date:date, note:transferNote, transfer_id:transferId };
        offlinePayload=[{...common,id:pendingTransactionIds[0],wallet_id:walletId,type:'expense'},{...common,id:pendingTransactionIds[1],wallet_id:toId,type:'income'}];queueSummary=`Transfer ${money(amount)} · ${source?.name||'Wallet'} to ${destination?.name||'wallet'}`;
        if(navigator.onLine===false){await enqueueOfflineTransaction(offlinePayload,queueSummary,`transaction:${state.user.id}:${pendingTransactionIds[0]}`);transactionWritten=true;queuedOffline=true;}
        else checked(await db.from('transactions').upsert(offlinePayload,{onConflict:'id',ignoreDuplicates:true}));
      } else {
        const selectedIncomeSource=String(form.get('incomeSource')||''),otherIncomeSource=String(form.get('incomeSourceOther')||'').trim();
        const values={wallet_id:walletId,category_id:type==='expense'?(categoryId||null):null,income_source:type==='income'?(selectedIncomeSource==='Other'?otherIncomeSource:selectedIncomeSource):null,type,amount,note:note||null,transaction_date:date};
        if(editingTransactionId) checked(await db.from('transactions').update(values).eq('id',editingTransactionId));
        else {offlinePayload=[{...values,id:pendingTransactionIds[0],workspace_id:state.workspace.id,logged_by_user_id:state.user.id}];queueSummary=`${type==='expense'?'Expense':'Income'} ${money(amount)} · ${state.wallets.find(wallet=>wallet.id===walletId)?.name||'Wallet'}`;if(navigator.onLine===false){await enqueueOfflineTransaction(offlinePayload,queueSummary,`transaction:${state.user.id}:${pendingTransactionIds[0]}`);transactionWritten=true;queuedOffline=true;}else checked(await db.from('transactions').upsert(offlinePayload[0],{onConflict:'id',ignoreDuplicates:true}));}
      }
      if(!queuedOffline)transactionWritten=true;const wasEditing=Boolean(editingTransactionId);
      if(queuedOffline){finishTransactionEntry(formElement);notice('Saved on this device. It will sync when your connection returns.');return;}
      await loadWorkspace();finishTransactionEntry(formElement);notice(wasEditing?'Transaction updated.':'Transaction saved to Supabase.');
    } catch(error) {
      if(!transactionWritten&&!editingTransactionId&&offlinePayload&&isNetworkFailure(error)){
        try{await enqueueOfflineTransaction(offlinePayload,queueSummary,`transaction:${state.user.id}:${pendingTransactionIds[0]}`);transactionWritten=true;queuedOffline=true;finishTransactionEntry(formElement);notice('Connection dropped. Saved on this device and waiting to sync.');return;}
        catch(queueError){error=queueError;}
      }
      if(transactionWritten)notice(`Transaction saved, but the view could not refresh: ${error.message}`,true,async()=>{await loadWorkspace();finishTransactionEntry(formElement);}); else notice(`Could not save transaction: ${error.message}. Your form is still open; retry is safe.`,true,()=>formElement.requestSubmit());
    }
    finally { button.disabled=false;button.removeAttribute('aria-busy');button.textContent=buttonLabel; }
  }
  function editTransaction(id) {
    const item=state.transactions.find(row=>row.id===id); if(!item||item.transfer_id||String(item.note||'').startsWith('[Transfer]')) return;
    editingTransactionId=item.id; $('#transaction-form').reset(); transactionType(item.type); fillTransactionSelectors();
    $('#amount').value=item.amount; $('#wallet').value=item.wallet_id; $('#category').value=item.category_id||'';const knownSources=['Salary','Business','Allowance','Gift','Interest','Refund','Other'];$('#income-source').value=knownSources.includes(item.income_source)?item.income_source:item.income_source?'Other':'';$('#income-source-other').value=knownSources.includes(item.income_source)?'':item.income_source||'';updateIncomeSourceOther(); $('#note').value=item.note||''; $('#transaction-date').value=item.transaction_date;
    $('#modal-title').textContent='Edit transaction'; $('#save-transaction').textContent='Save changes'; showOverlay('overlay'); $('#amount').focus();
  }
  async function deleteTransaction(id,confirmed=false) {
    const item=state.transactions.find(row=>row.id===id); if(!item)return;
    if(!confirmed)return requestConfirmation({title:item.transfer_id?'Delete this transfer?':'Delete this transaction?',copy:item.transfer_id?'This removes both transfer entries from the wallets.':'This transaction will be permanently removed from this workspace.',accept:'Delete transaction',danger:true,onConfirm:()=>deleteTransaction(id,true)});
    try {
      const query=db.from('transactions').delete().eq('workspace_id',state.workspace.id);
      checked(await (item.transfer_id?query.eq('transfer_id',item.transfer_id):query.eq('id',item.id)));
      await loadWorkspace(); notice(item.transfer_id?'Transfer deleted.':'Transaction deleted.');
    } catch(error) { notice(`Could not delete transaction: ${error.message}`,true,()=>deleteTransaction(id)); }
  }
  async function updateMemberRole(userId, role,confirmed=false) {
    if(state.memberRole!=='admin'||!['admin','contributor','viewer'].includes(role)) return;
    const oldRole=state.members.find(member=>member.user_id===userId)?.role;if(!confirmed&&oldRole!==role)return requestConfirmation({title:'Update member access?',copy:`Change this member’s role from ${oldRole||'current role'} to ${role}?`,accept:'Update access',onConfirm:()=>updateMemberRole(userId,role,true),onCancel:()=>{const select=[...document.querySelectorAll('.member-role-select')].find(el=>el.dataset.userId===userId);if(select)select.value=oldRole||'viewer';}});
    try { checked(await db.from('workspace_members').update({role}).eq('workspace_id',state.workspace.id).eq('user_id',userId)); await loadWorkspace(); notice('Member role updated.'); }
    catch(error) { notice(`Could not update member role: ${error.message}`,true,()=>loadWorkspace()); }
  }
  async function removeMember(userId,confirmed=false) {
    if(state.memberRole!=='admin'||userId===state.user.id)return;if(!confirmed)return requestConfirmation({title:'Remove workspace member?',copy:'This person will lose access to the current shared budget.',accept:'Remove member',danger:true,onConfirm:()=>removeMember(userId,true)});
    try { checked(await db.from('workspace_members').delete().eq('workspace_id',state.workspace.id).eq('user_id',userId)); await loadWorkspace(); notice('Member removed from the workspace.'); }
    catch(error) { notice(`Could not remove member: ${error.message}`,true,()=>loadWorkspace()); }
  }
  async function rotateInviteCode(confirmed=false) {
    if(state.memberRole!=='admin'||!state.workspace?.invite_code)return;
    if(!confirmed)return requestConfirmation({title:'Replace the invite code?',copy:'The current code will stop working. People will need the new code to join this workspace.',accept:'Replace code',danger:true,onConfirm:()=>rotateInviteCode(true)});
    try { checked(await db.rpc('krst_rotate_invite_code',{wid:state.workspace.id})); await loadWorkspaces(); state.workspace=state.workspaces.find(w=>w.id===state.workspace.id); await loadWorkspace(); notice('Invite code replaced.'); }
    catch(error) { notice(`Could not replace invite code: ${error.message}`,true,()=>loadWorkspace()); }
  }
  async function saveProfile(event) {
    event.preventDefault(); const form=event.currentTarget, values=new FormData(form), name=String(values.get('full_name')||'').trim(),timeZone=String(values.get('time_zone')||'Asia/Manila');
    if(!name)return notice('Enter a display name.',true);
    try { checked(await db.from('profiles').update({full_name:name,time_zone:timeZone}).eq('id',state.user.id)); state.profile={...state.profile,full_name:name,time_zone:timeZone}; state.selectedMonth=localDate().slice(0,7); $('#today-label').textContent=new Date().toLocaleDateString('en-PH',{weekday:'long',month:'long',day:'numeric',timeZone}).toUpperCase();setGreeting(); await loadWorkspace();syncPageFromLocation();notice('Profile and time zone updated.'); }
    catch(error) { notice(`Could not save profile: ${error.message}`,true,()=>form.requestSubmit()); }
  }
  async function verifyCurrentPassword(password) {
    const verifier=window.supabase.createClient(window.KRST_SUPABASE_URL,window.KRST_SUPABASE_PUBLISHABLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
    const {error}=await verifier.auth.signInWithPassword({email:state.user.email,password});
    if(error)throw new Error('Current password is incorrect.');
  }
  async function saveEmail(event) {
    event.preventDefault();const form=event.currentTarget,values=new FormData(form),email=String(values.get('email')||'').trim(),password=String(values.get('current_password')||'');
    if(!email||!password)return notice('Enter your new email and current password.',true);
    try{await verifyCurrentPassword(password);checked(await db.auth.updateUser({email}));form.reset();notice('Email change requested. Check your inbox to confirm the new address.');goPage('settings');}
    catch(error){notice(`Could not update email: ${error.message}`,true,()=>form.requestSubmit());}
  }
  async function savePassword(event) {
    event.preventDefault();const form=event.currentTarget,values=new FormData(form),current=String(values.get('current_password')||''),next=String(values.get('new_password')||''),confirmPassword=String(values.get('confirm_password')||'');
    if(next.length<8)return notice('Use a new password with at least 8 characters.',true);
    if(next!==confirmPassword)return notice('The new password fields do not match.',true);
    try{await verifyCurrentPassword(current);checked(await db.auth.updateUser({password:next}));form.reset();notice('Password updated.');goPage('settings');}
    catch(error){notice(`Could not update password: ${error.message}`,true,()=>form.requestSubmit());}
  }
  async function saveWorkspacePreferences(event) {
    event.preventDefault();const form=event.currentTarget;if(state.memberRole!=='admin')return notice('Only a workspace admin can change its currency.',true);
    const currency=String(new FormData(form).get('currency_code')||'PHP');
    if(!currencyLocales[currency])return notice('Choose a supported currency.',true);
    try{checked(await db.from('workspaces').update({currency_code:currency}).eq('id',state.workspace.id));state.workspace.currency_code=currency;await loadWorkspace();goPage('settings');notice('Workspace currency updated. Amounts were not converted.');}
    catch(error){notice(`Could not update workspace currency: ${error.message}`,true,()=>form.requestSubmit());}
  }
  async function deleteAccount(event) {
    event.preventDefault();const form=event.currentTarget,values=new FormData(form),confirmation=String(values.get('confirmation')||''),password=String(values.get('current_password')||'');
    if(confirmation!=='DELETE')return notice('Type DELETE exactly to confirm account removal.',true);
    try{
      await verifyCurrentPassword(password);
      const {error}=await db.functions.invoke('delete-account',{body:{confirmation}});
      if(error)throw error;
      await db.auth.signOut({scope:'local'});state.user=null;setSignedIn(false);notice('Account deleted.');
    }catch(error){notice(`Could not delete account: ${error.message||'Check that the delete-account Edge Function is deployed.'}`,true);}
  }
  async function saveCategory(event) {
    event.preventDefault(); const form=event.currentTarget, values=new FormData(form), name=String(values.get('name')||'').trim(), limit=Number(values.get('limit')), id=String(values.get('id')||'');
    if(!name||!Number.isFinite(limit)||limit<0)return notice('Enter a category name and a valid monthly limit.',true);
    const operationId=form.dataset.operationId||(form.dataset.operationId=crypto.randomUUID());let saved=false;
    try {
      if(id) checked(await db.from('categories').update({name,monthly_limit:limit}).eq('id',id));
      else checked(await db.from('categories').upsert({id:operationId,workspace_id:state.workspace.id,name,icon:'•',monthly_limit:limit},{onConflict:'id',ignoreDuplicates:true}));
      saved=true;await loadWorkspace();delete form.dataset.operationId;editingCategoryId=null;goPage('budgets');notice(id?'Budget updated.':'Category added.');
    } catch(error) { notice(saved?`Saved, but the view could not refresh: ${error.message}`:`Could not save category: ${error.message}`,true,saved?async()=>{await loadWorkspace();delete form.dataset.operationId;editingCategoryId=null;goPage('budgets');}:()=>form.requestSubmit()); }
  }
  async function saveGoal(event) {
    event.preventDefault();const form=event.currentTarget,values=new FormData(form),name=String(values.get('name')||'').trim(),target=Number(values.get('target_amount')),targetDate=String(values.get('target_date')||'')||null;
    if(!name||!Number.isFinite(target)||target<=0)return notice('Enter a goal name and a positive target.',true);
    const id=form.dataset.operationId||(form.dataset.operationId=crypto.randomUUID());let saved=false;
    try{checked(await db.from('savings_goals').upsert({id,workspace_id:state.workspace.id,name,target_amount:target,target_date:targetDate,created_by:state.user.id},{onConflict:'id',ignoreDuplicates:true}));saved=true;await loadWorkspace();delete form.dataset.operationId;form.reset();goPage('budgets');notice('Savings goal created.');}
    catch(error){notice(saved?`Goal saved, but the view could not refresh: ${error.message}`:`Could not create goal: ${error.message}`,true,saved?async()=>{await loadWorkspace();delete form.dataset.operationId;form.reset();goPage('budgets');}:()=>form.requestSubmit());}
  }
  async function contributeToGoal(event) {
    event.preventDefault();const form=event.currentTarget,amount=Number(new FormData(form).get('amount')),id=form.dataset.goalId;
    if(!Number.isFinite(amount)||amount<=0)return notice('Enter a positive contribution.',true);
    try{checked(await db.rpc('krst_add_goal_savings',{gid:id,contribution:amount}));await loadWorkspace();goPage('budgets');notice('Savings added to your goal.');}
    catch(error){notice(`Could not update savings goal: ${error.message}. Reload the goal before trying again.`,true,()=>loadWorkspace());}
  }
  async function deleteGoal(id,confirmed=false) {
    if(!confirmed)return requestConfirmation({title:'Delete this savings goal?',copy:'Its saved progress will be removed from the workspace.',accept:'Delete goal',danger:true,onConfirm:()=>deleteGoal(id,true)});
    try{checked(await db.from('savings_goals').delete().eq('id',id).eq('workspace_id',state.workspace.id));await loadWorkspace();goPage('budgets');notice('Savings goal deleted.');}
    catch(error){notice(`Could not delete goal: ${error.message}`,true,()=>loadWorkspace());}
  }
  async function saveRecurring(event) {
    event.preventDefault();const form=event.target,values=new FormData(form),amount=Number(values.get('amount')),walletId=String(values.get('wallet_id')||'');
    if(!Number.isFinite(amount)||amount<=0||!walletId)return notice('Choose a wallet and enter a positive amount.',true);
    const id=form.dataset.operationId||(form.dataset.operationId=crypto.randomUUID());
    const type=String(values.get('type')),source=String(values.get('income_source')||''),customSource=String(values.get('income_source_other')||'').trim();
    const rule={id,workspace_id:state.workspace.id,wallet_id:walletId,category_id:type==='expense'?String(values.get('category_id')||'')||null:null,income_source:type==='income'?(source==='Other'?customSource:source):null,created_by:state.user.id,type,amount,note:String(values.get('note')||'').trim()||null,cadence:String(values.get('cadence')),next_run_date:String(values.get('next_run_date'))};
    let saved=false;try{checked(await db.from('recurring_transactions').upsert(rule,{onConflict:'id',ignoreDuplicates:true}));saved=true;await loadWorkspace();delete form.dataset.operationId;form.reset();form.elements.next_run_date.value=localDate();updateRecurringFields(form);goPage('transactions');notice('Recurring reminder created.');}
    catch(error){notice(saved?`Reminder saved, but the view could not refresh: ${error.message}`:`Could not create reminder: ${error.message}`,true,saved?async()=>{await loadWorkspace();delete form.dataset.operationId;form.reset();form.elements.next_run_date.value=localDate();updateRecurringFields(form);goPage('transactions');}:()=>form.requestSubmit());}
  }
  async function processRecurring(id,confirmed=false) {
    const rule=state.recurring.find(row=>row.id===id);if(!rule)return;if(!confirmed)return requestConfirmation({title:'Add this recurring item?',copy:`Record ${money(rule.amount)} in the ledger now?`,accept:'Add to ledger',onConfirm:()=>processRecurring(id,true)});
    try{checked(await db.rpc('krst_process_recurring',{rid:id}));await loadWorkspace();goPage('transactions');notice('Recurring item added to the ledger.');}
    catch(error){notice(`Could not add recurring item: ${error.message}`,true,()=>loadWorkspace());}
  }
  async function toggleRecurring(id,confirmed=false) {
    const rule=state.recurring.find(row=>row.id===id);if(!rule)return;
    if(!confirmed)return requestConfirmation({title:rule.active?'Pause this reminder?':'Resume this reminder?',copy:rule.active?'This reminder will stop appearing as due until you resume it.':'This reminder will become active again.',accept:rule.active?'Pause reminder':'Resume reminder',onConfirm:()=>toggleRecurring(id,true)});
    try{checked(await db.from('recurring_transactions').update({active:!rule.active}).eq('id',id));await loadWorkspace();goPage('transactions');notice(rule.active?'Recurring reminder paused.':'Recurring reminder resumed.');}
    catch(error){notice(`Could not update reminder: ${error.message}`,true,()=>loadWorkspace());}
  }
  async function deleteRecurring(id,confirmed=false) {
    if(!confirmed)return requestConfirmation({title:'Delete this reminder?',copy:'Existing ledger entries will stay. Only the recurring reminder will be removed.',accept:'Delete reminder',danger:true,onConfirm:()=>deleteRecurring(id,true)});
    try{checked(await db.from('recurring_transactions').delete().eq('id',id));await loadWorkspace();goPage('transactions');notice('Recurring reminder deleted.');}
    catch(error){notice(`Could not delete reminder: ${error.message}`,true,()=>loadWorkspace());}
  }
  async function saveWallet(event) {
    event.preventDefault(); const form=event.currentTarget, values=new FormData(form), name=String(values.get('name')||'').trim(), balance=Number(values.get('balance')), type=String(values.get('type')||''), is_private=values.get('private')==='on';
    const id=String(values.get('id')||'');
    if(!name||(!id&&(!Number.isFinite(balance)||balance<0))||!['cash','bank','ewallet'].includes(type))return notice('Enter valid wallet details.',true);
    const operationId=form.dataset.operationId||(form.dataset.operationId=crypto.randomUUID());let saved=false;
    try {
      if(id) checked(await db.from('wallets').update({name,type,is_private}).eq('id',id));
      else checked(await db.from('wallets').upsert({id:operationId,workspace_id:state.workspace.id,owner_id:state.user.id,name,type,balance,is_private},{onConflict:'id',ignoreDuplicates:true}));
      saved=true;await loadWorkspace();delete form.dataset.operationId;editingWalletId=null;form.reset();goPage('wallets');notice(id?'Wallet updated.':'Wallet added.');
    }
    catch(error) { notice(saved?`Saved, but the view could not refresh: ${error.message}`:`Could not save wallet: ${error.message}`,true,saved?async()=>{await loadWorkspace();delete form.dataset.operationId;editingWalletId=null;form.reset();goPage('wallets');}:()=>form.requestSubmit()); }
  }
  function editWallet(id) { const wallet=state.wallets.find(w=>w.id===id);if(!wallet||wallet.owner_id!==state.user.id)return;editingWalletId=id;document.querySelectorAll('.wallet-scope').forEach(b=>b.classList.toggle('active',b.dataset.scope==='all'));renderPage('wallets'); }
  async function archiveWallet(id,confirmed=false) {
    const wallet=state.wallets.find(w=>w.id===id);if(!wallet||wallet.owner_id!==state.user.id)return;
    const restoring=Boolean(wallet.archived_at);
    if(!restoring&&Number(wallet.balance)!==0)return notice('Move or spend this wallet’s remaining balance before archiving it.',true);
    if(!confirmed)return requestConfirmation({title:restoring?'Restore this wallet?':'Archive this wallet?',copy:restoring?'This wallet will become active again.':'Its transaction history will remain available, and it can be restored later.',accept:restoring?'Restore wallet':'Archive wallet',onConfirm:()=>archiveWallet(id,true)});
    try { checked(await db.from('wallets').update({archived_at:restoring?null:new Date().toISOString()}).eq('id',id)); editingWalletId=null; await loadWorkspace(); goPage('wallets'); notice(restoring?'Wallet restored.':'Wallet archived.'); }
    catch(error) { notice(`Could not update wallet: ${error.message}`,true,()=>loadWorkspace()); }
  }
  function editLimit(id) { if(state.memberRole==='viewer')return; editingCategoryId=id; renderPage('budgets'); }
  async function createWorkspace(event) {
    event.preventDefault(); const form=event.currentTarget, name=new FormData(form).get('name').trim(); if (!name) return;
    try { const id=await ensureWorkspace(name,'shared'); await seedWorkspace(id); form.reset(); await loadWorkspaces(); state.workspace=state.workspaces.find(w=>w.id===id); sessionStorage.setItem(`krst-active-${state.user.id}`,id); await loadWorkspace(); closeOverlay('workspace-overlay'); notice('Shared workspace created in Supabase.'); } catch(error) { notice(`Could not create workspace: ${error.message}`,true,()=>loadWorkspaces()); }
  }
  async function loadWorkspaces() { const rows=checked(await db.from('workspace_members').select('workspace_id,workspaces(id,name,type,invite_code,created_by,currency_code)').eq('user_id',state.user.id))||[]; state.workspaces=rows.map(r=>Array.isArray(r.workspaces)?r.workspaces[0]:r.workspaces).filter(Boolean); }
  async function joinWorkspace(event) {
    event.preventDefault(); const form=event.currentTarget, code=new FormData(form).get('code').trim().toUpperCase();
    try { const id=checked(await db.rpc('krst_join_workspace',{code})); await loadWorkspaces(); state.workspace=state.workspaces.find(w=>w.id===id); sessionStorage.setItem(`krst-active-${state.user.id}`,id); await loadWorkspace(); closeOverlay('workspace-overlay'); form.reset(); notice('Joined workspace.'); } catch(error) { notice(`Could not join workspace: ${error.message}`,true,()=>form.requestSubmit()); }
  }
  function renderWorkspacePicker() { $('#workspace-list').innerHTML=state.workspaces.map(w=>`<button class="manager-row workspace-choice ${w.id===state.workspace?.id?'current':''}" data-workspace-id="${esc(w.id)}"><b>${esc(w.name)}</b><span>${w.type==='shared'?'Shared':'Personal'}${w.invite_code?` · ${esc(w.invite_code)}`:''}</span></button>`).join(''); }
  async function signOut() { clearIdleTimers();$('#idle-warning').hidden=true;if(!db)return;try{const {error}=await db.auth.signOut();if(error)throw error;}catch(error){notice(`Could not sign out: ${error.message}`,true);if(state.user){idleLastActivity=Date.now();scheduleIdleWarning();}} }
  document.addEventListener('click', async event => {
    if(event.target.closest('#confirm-cancel,#confirm-close')){cancelConfirmation();return;}
    if(event.target.closest('#confirm-accept')){await acceptConfirmation();return;}
    if(event.target.id==='confirm-overlay'){cancelConfirmation();return;}
    if(event.target.closest('#stay-signed-in')){continueIdleSession();return;}
    if(event.target.closest('#idle-sign-out')){clearIdleTimers();$('#idle-warning').hidden=true;await signOut();return;}
    if (event.target.classList.contains('overlay')) { closeOverlay(event.target.id); return; }
    const nav=event.target.closest('.sidebar nav a,.mobile-nav a'); if (nav) { event.preventDefault(); goPage(nav.hash.slice(1)); return; }
    if (event.target.closest('#see-all')) { event.preventDefault(); goPage('budgets'); return; }
    const summaryButton=event.target.closest('[data-summary-period]');if(summaryButton){state.summaryPeriod=summaryButton.dataset.summaryPeriod;renderSpendingSummary();return;}
    const setupAction=event.target.closest('[data-setup-action]');if(setupAction){const target=setupAction.dataset.setupAction;if(target==='transaction')openAddTransaction();else{goPage(target==='wallet'?'wallets':'budgets');const field=target==='wallet'?'#wallet-form [name="name"]':'#category-form [name="name"]';requestAnimationFrame(()=>$(field)?.focus());}return;}
    if(event.target.closest('#dismiss-setup')){localStorage.setItem(`krst-setup-hidden:${state.user.id}`,'yes');renderSetupChecklist();return;}
    if (event.target.closest('#open-modal')) { openAddTransaction(); return; }
    if (event.target.closest('#workspace-switcher')) { renderWorkspacePicker(); showOverlay('workspace-overlay'); return; }
    if (event.target.closest('#balance-menu')) { $('#quick-wallet-list').innerHTML=walletRows('all',false); showOverlay('balance-overlay'); return; }
    if (event.target.closest('#quick-transfer')) { if(state.wallets.filter(w=>!w.archived_at).length<2){closeOverlay('balance-overlay');notice('Add a second active wallet before recording a transfer.',true);goPage('wallets');return;} editingTransactionId=null; $('#transaction-form').reset(); $('#modal-title').textContent='Add transaction'; $('#save-transaction').textContent='Save transaction'; closeOverlay('balance-overlay'); transactionType('transfer'); $('#transaction-date').value=localDate(); fillTransactionSelectors(); showOverlay('overlay'); return; }
    if (event.target.closest('#close-modal')) { closeOverlay('overlay'); return; }
    const closer=event.target.closest('[data-close]'); if (closer) { closeOverlay(closer.dataset.close); return; }
    const type=event.target.closest('#transaction-types button'); if (type) { transactionType(type.dataset.type); return; }
    const choice=event.target.closest('[data-workspace-id]'); if (choice) { try { editingWalletId=null; editingCategoryId=null; state.workspace=state.workspaces.find(w=>w.id===choice.dataset.workspaceId); sessionStorage.setItem(`krst-active-${state.user.id}`,state.workspace.id); await loadWorkspace(); closeOverlay('workspace-overlay'); } catch(error) { notice(`Could not load workspace: ${error.message}`,true,()=>loadWorkspace()); } return; }
    const scope=event.target.closest('.wallet-scope'); if (scope) { document.querySelectorAll('.wallet-scope').forEach(b=>b.classList.toggle('active',b===scope)); $('.wallet-manager').innerHTML=walletRows(scope.dataset.scope); return; }
    const actionTarget=event.target.closest('[data-action]'), action=actionTarget?.dataset.action; if(action==='go-page')return goPage(actionTarget.dataset.page); if(action==='open-transaction')return openAddTransaction(); if(action==='clear-transaction-filters'){['transaction-search','transaction-from','transaction-to'].forEach(id=>{const field=$(`#${id}`);if(field)field.value='';});$('#transaction-filter').value='all';$('#transaction-list').innerHTML=transactionRows(filteredTransactions());$('#transaction-search').focus();return;} if(action==='focus-form'){const form=$(`#${actionTarget.dataset.form}`);if(form){form.scrollIntoView({behavior:'smooth',block:'center'});form.querySelector('input:not([type="hidden"]):not([disabled]),select:not([disabled])')?.focus();}return;} if(action==='sign-out')return signOut(); if(action==='edit-settings') return setSettingsFormEditing(actionTarget.dataset.form,true); if(action==='cancel-settings') return setSettingsFormEditing(actionTarget.dataset.form,false,true); if(action==='edit-limit') return editLimit(actionTarget.dataset.id); if(action==='cancel-category-edit'){editingCategoryId=null;renderPage('budgets');return;} if(action==='edit-wallet') return editWallet(actionTarget.dataset.id); if(action==='archive-wallet') return archiveWallet(actionTarget.dataset.id); if(action==='cancel-wallet-edit'){editingWalletId=null;renderPage('wallets');return;} if(action==='edit-transaction') return editTransaction(actionTarget.dataset.id); if(action==='delete-transaction') return deleteTransaction(actionTarget.dataset.id); if(action==='remove-member') return removeMember(actionTarget.dataset.userId); if(action==='rotate-invite') return rotateInviteCode();
    if(action==='view-transaction') return openTransactionDetails(actionTarget.dataset.id); if(action==='load-more-transactions') return loadMoreTransactions(); if(action==='retry-offline-transaction') return syncOfflineQueue({queueId:actionTarget.dataset.id,retryAttention:true}); if(action==='choose-transaction-import') return $('#transaction-import-file')?.click(); if(action==='clear-transaction-import'){transactionImportPreview=null;transactionImportText='';transactionImportExisting=[];transactionImportFileName='';$('#transaction-import-preview').hidden=true;$('#transaction-import-file').value='';return;} if(action==='commit-transaction-import'){const count=transactionImportPreview?.rows.length||0;requestConfirmation({title:`Import ${count} transactions?`,copy:'This will add the reviewed CSV rows to the current workspace. Transfer pairs will be saved together.',accept:`Import ${count}`,onConfirm:()=>commitTransactionImport(actionTarget)});return;} if(action==='export-transactions') {actionTarget.closest('.export-menu')?.removeAttribute('open');const format=actionTarget.dataset.format||'csv';return exportTransactions(format,format==='pdf'?window.open('','_blank'):null);} if(action==='retry-initialize') return initialize({user:state.user}); if(action==='retry-workspace') return loadWorkspace(); if(action==='delete-goal') return deleteGoal(actionTarget.dataset.id); if(action==='run-recurring') return processRecurring(actionTarget.dataset.id); if(action==='toggle-recurring') return toggleRecurring(actionTarget.dataset.id); if(action==='delete-recurring') return deleteRecurring(actionTarget.dataset.id); if(action==='reload-app') return location.reload();
    if (action==='copy-code' && state.workspace?.invite_code) { try { await navigator.clipboard.writeText(state.workspace.invite_code); notice('Invite code copied.'); } catch { prompt('Copy this invite code',state.workspace.invite_code); } return; }
    if (action==='show-tour') { openTour(); return; }
    if (event.target.closest('#tutorial-close,#tutorial-skip')) { finishTour(); return; }
    if (event.target.closest('#tutorial-next')) { if(tourStep<tourSteps.length-1){tourStep++;renderTour();$('#tutorial-next').focus();}else finishTour(); }
  });
  document.addEventListener('submit', event => { if (event.target.id==='transaction-form') saveTransaction(event); if (event.target.id==='category-form') saveCategory(event); if (event.target.id==='wallet-form') saveWallet(event); if (event.target.id==='profile-form') saveProfile(event); if(event.target.id==='email-form')saveEmail(event); if(event.target.id==='password-form')savePassword(event);if(event.target.id==='delete-account-form')deleteAccount(event);if(event.target.id==='workspace-preferences-form')saveWorkspacePreferences(event);if (event.target.id==='goal-form') saveGoal(event); if(event.target.classList.contains('goal-contribution-form'))contributeToGoal(event); if(event.target.id==='recurring-form')saveRecurring(event); if (event.target.id==='create-workspace-form') createWorkspace(event); if (event.target.id==='join-workspace-form') joinWorkspace(event); });
  $('#budget-helper-open').addEventListener('click',openBudgetHelper);
  $('#budget-helper-close').addEventListener('click',()=>{$('#budget-helper-panel').hidden=true;$('#budget-helper-open').setAttribute('aria-expanded','false');$('#budget-helper-open').focus();});
  $('#budget-helper-form').addEventListener('submit',askBudgetHelper);
  $('#budget-helper-prompts').addEventListener('click',event=>{const prompt=event.target.closest('[data-helper-question]');if(prompt)askBudgetHelperQuestion(prompt.dataset.helperQuestion);});
  $('#due-reminder-view').addEventListener('click',()=>{goPage('transactions');$('#due-reminder-alert').hidden=true;});
  $('#due-reminder-dismiss').addEventListener('click',()=>{if(state.user&&state.workspace)sessionStorage.setItem(`krst-reminders-dismissed:${state.user.id}:${state.workspace.id}:${localDate()}`,'yes');$('#due-reminder-alert').hidden=true;});
  $('#spending-nudge-dismiss').addEventListener('click',()=>{if(state.user&&state.workspace)sessionStorage.setItem(`krst-spending-dismissed:${state.user.id}:${state.workspace.id}:${localDate().slice(0,7)}`,'yes');$('#spending-nudge-alert').hidden=true;});
  document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!$('#budget-helper-panel').hidden){$('#budget-helper-panel').hidden=true;$('#budget-helper-open').setAttribute('aria-expanded','false');$('#budget-helper-open').focus();}});
  window.addEventListener('offline',()=>setConnectionStatus(false));
  window.addEventListener('online',()=>{setConnectionStatus(true);syncOfflineQueue();});
  setConnectionStatus(navigator.onLine!==false,true);
  setInterval(checkRecurringDueAlerts,60*1000);
  document.addEventListener('input', event => { if(event.target.id==='transaction-search') $('#transaction-list').innerHTML=transactionRows(filteredTransactions());if(['amount','wallet','to-wallet','category','income-source','income-source-other','transaction-date'].includes(event.target.id)){event.target.removeAttribute('aria-invalid');const error=$(`#${event.target.id}-error`);if(error)error.textContent='';} });
  document.addEventListener('invalid',event=>{const messages={amount:'Enter an amount greater than zero.',wallet:'Choose a wallet.','to-wallet':'Choose a destination wallet.',category:'Choose a category.','income-source':'Choose an income source.','income-source-other':'Name the income source.','transaction-date':'Choose a transaction date.'};const field=event.target;if(messages[field.id]){const error=$(`#${field.id}-error`);if(error)error.textContent=messages[field.id];field.setAttribute('aria-invalid','true');}},true);
  document.addEventListener('change', event => { if(event.target.id==='transaction-import-file')prepareTransactionImport(event.target.files?.[0]);if(event.target.id==='income-source'){updateIncomeSourceOther();event.target.removeAttribute('aria-invalid');$('#income-source-error').textContent='';}if(event.target.form?.id==='recurring-form'&&['type','income_source'].includes(event.target.name))updateRecurringFields(event.target.form);if(event.target.id==='import-skip-duplicates')reparseTransactionImport(event.target.checked);if(['transaction-filter','transaction-from','transaction-to'].includes(event.target.id)) $('#transaction-list').innerHTML=transactionRows(filteredTransactions()); if(event.target.matches('.member-role-select')) updateMemberRole(event.target.dataset.userId,event.target.value); if(event.target.id==='month-select'&&event.target.value){state.selectedMonth=event.target.value;loadWorkspace().catch(()=>{});} });
  document.addEventListener('keydown', event => { const dialog=!$('#idle-warning').hidden?$('#idle-warning .idle-warning-card'):!$('#confirm-overlay').hidden?$('#confirm-overlay .confirm-card'):document.querySelector('.tutorial-overlay:not([hidden]) .tutorial-card,.overlay:not([hidden]) .modal'); if(event.key==='Escape'){if(!$('#idle-warning').hidden){event.preventDefault();return;}if(!$('#confirm-overlay').hidden){cancelConfirmation();return;}document.querySelectorAll('.overlay:not([hidden])').forEach(el=>closeOverlay(el.id));if(!$('#tutorial').hidden)finishTour();return;} if(event.key==='Tab'&&dialog){const items=[...dialog.querySelectorAll('button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')].filter(el=>!el.hidden&&el.getClientRects().length);if(!items.length){event.preventDefault();dialog.focus();return;}const first=items[0],last=items.at(-1);if(!dialog.contains(document.activeElement)){event.preventDefault();(event.shiftKey?last:first).focus();}else if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}} });
  ['pointerdown','pointermove','keydown','touchstart','wheel','scroll','input','change'].forEach(type=>document.addEventListener(type,recordActivity,{passive:type==='touchstart'||type==='wheel'||type==='scroll'}));
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState!=='visible'||!state.user||!$('#idle-warning').hidden)return;const remaining=IDLE_LIMIT_MS-(Date.now()-idleLastActivity);if(remaining<=0){clearIdleTimers();signOut();}else if(remaining<=IDLE_WARNING_MS)showIdleWarning();else scheduleIdleWarning();});
  window.addEventListener('popstate', syncPageFromLocation);
  window.addEventListener('hashchange', syncPageFromLocation);
  $('#auth-toggle').addEventListener('click', event => window.krstToggleAuth(event));
  $('#auth-form').addEventListener('submit', event => event.preventDefault());
  $('#sign-out')?.addEventListener('click', signOut); $('#sign-out-mobile')?.addEventListener('click', signOut);
  db?.auth.onAuthStateChange((event, session) => { if(event==='PASSWORD_RECOVERY'){window.krstPasswordRecovery=true;setSignedIn(false);return;} if (session?.user) { setTimeout(()=>initialize(session),0); } else { state.user=null; setSignedIn(false); } });
  if (!db) { $('#auth-error').textContent='Supabase did not load. Check your internet connection and reload.'; }
  else db.auth.getSession().then(({data,error}) => { if (error) notice(error.message,true); if (data?.session&&!window.krstPasswordRecovery) initialize(data.session); }).catch(error=>notice(`Supabase session could not load: ${error.message}`,true));
  window.krstApp={state,loadWorkspace,goPage};
  window.krstConfirmAction=requestConfirmation;
})();
