(() => {
  const form = document.getElementById('auth-form');
  const status = document.getElementById('auth-error');
  const button = document.getElementById('auth-submit');
  let mode = 'login';
  let busy = false;
  const setStatus = (message, kind = 'error') => {
    status.textContent = message;
    status.classList.toggle('success-message', kind === 'success');
    status.style.display = 'block';
    status.style.minHeight = '24px';
  };
  const syncMode = () => {
    mode = window.krstRegisterMode ? 'register' : 'login';
    if (window.krstRegisterMode) setStatus('Enter your name, email, and a password with at least 6 characters.');
  };
  document.getElementById('auth-toggle').addEventListener('click', syncMode, true);
  window.addEventListener('load', () => { mode = window.krstRegisterMode ? 'register' : 'login'; });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (busy) return;
    mode = window.krstRegisterMode ? 'register' : 'login';
    const clientFactory = window.supabase?.createClient;
    if (!clientFactory) { setStatus('Could not load Supabase. Check your internet connection and reload.'); return; }
    const url = window.KRST_SUPABASE_URL;
    const key = window.KRST_SUPABASE_PUBLISHABLE_KEY;
    if (!url || !key) { setStatus('Supabase project URL or publishable key is missing.'); return; }
    const email = document.getElementById('auth-email').value.trim();
    const password = document.getElementById('auth-password').value;
    const name = document.getElementById('auth-name').value.trim();
    if (mode === 'register' && !name) { setStatus('Please enter your name to create an account.'); document.getElementById('auth-name').focus(); return; }
    let client;
    try { client = clientFactory(url, key); }
    catch (error) { setStatus(`Supabase setup failed: ${error.message}`); return; }
    busy = true; button.disabled = true; button.textContent = mode === 'register' ? 'Creating account…' : 'Signing in…';
    setStatus(mode === 'register' ? 'Creating your account…' : 'Signing in…', 'success');
    try {
      const result = mode === 'register'
        ? await client.auth.signUp({ email, password, options: { data: { full_name: name } } })
        : await client.auth.signInWithPassword({ email, password });
      if (result.error) throw result.error;
      if (mode === 'register' && !result.data.session) {
        if (!result.data.user) throw new Error('Supabase did not return a user. Please try again.');
        window.krstRegisterMode = true;
        window.krstToggleAuth();
        setStatus('Account created. Check your email for a confirmation link, then sign in.', 'success');
        return;
      }
      if (!result.data.session) throw new Error('Supabase did not create a session. Check email confirmation settings and try again.');
      setStatus(mode === 'register' ? 'Account created and signed in successfully.' : 'Signed in successfully.', 'success');
      document.getElementById('auth-screen').hidden = true;
      document.querySelectorAll('body > main, body > .sidebar, body > .mobile-nav, body > .add-button').forEach(el => el.hidden = false);
      document.querySelectorAll('.account strong').forEach(el => el.textContent = result.data.user.user_metadata?.full_name || email.split('@')[0]);
      document.querySelectorAll('.account small').forEach(el => el.textContent = email);
      const displayName = result.data.user.user_metadata?.full_name || email.split('@')[0];
      const greeting = document.querySelector('header h1');
      if (greeting) greeting.textContent = `Good morning, ${displayName} ☀️`;
    } catch (error) {
      setStatus(`${mode === 'register' ? 'Registration' : 'Login'} failed: ${error.message || 'Unknown error'}`);
    } finally {
      busy = false; button.disabled = false;
      button.textContent = window.krstRegisterMode ? 'Create account' : 'Sign in';
    }
  }, true);
  setStatus('');
})();
