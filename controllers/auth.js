(() => {
  const form = document.getElementById('auth-form');
  const status = document.getElementById('auth-error');
  const button = document.getElementById('auth-submit');
  const emailInput = document.getElementById('auth-email');
  const passwordInput = document.getElementById('auth-password');
  const passwordLabel = document.getElementById('auth-password-label');
  const forgotButton = document.getElementById('forgot-password');
  let mode = 'login';
  let busy = false;
  let authMutationConfirmed = false;
  let client = null;
  window.krstPasswordRecovery = /(?:^|&)type=recovery(?:&|$)/.test(window.location.hash.replace(/^#/,''));
  const setStatus = (message, kind = 'error') => {
    status.textContent = message;
    status.classList.toggle('success-message', kind === 'success');
    status.style.display = message ? 'block' : 'none';
    status.style.minHeight = '24px';
  };
  const setMode = next => {
    mode = next;
    window.krstRegisterMode = next === 'register';
    const recovery = next === 'recover';
    const update = next === 'update';
    document.getElementById('auth-title').textContent = recovery ? 'Reset your password' : update ? 'Choose a new password' : next === 'register' ? 'Create your account' : 'Welcome back';
    document.getElementById('auth-copy').textContent = recovery ? 'We’ll email you a secure link to reset your password.' : update ? 'Choose a new password for your KRST Budget account.' : next === 'register' ? 'Register to start budgeting with KRST.' : 'Sign in to your KRST Budget account.';
    document.querySelector('label[for="auth-email"]').hidden = update;
    emailInput.hidden = update;
    passwordLabel.hidden = recovery;
    passwordInput.hidden = recovery;
    passwordInput.required = !recovery;
    passwordInput.autocomplete = next === 'register' || update ? 'new-password' : 'current-password';
    passwordInput.minLength = 6;
    passwordInput.placeholder = 'At least 6 characters';
    document.querySelectorAll('.register-only').forEach(el => el.hidden = next !== 'register');
    forgotButton.hidden = next !== 'login';
    document.getElementById('auth-toggle').hidden = update;
    document.getElementById('auth-toggle').innerHTML = recovery ? 'Back to sign in' : next === 'register' ? 'Already have an account? <b>Sign in</b>' : 'New to KRST Budget? <b>Create an account</b>';
    button.textContent = recovery ? 'Send reset link' : update ? 'Save new password' : next === 'register' ? 'Create account' : 'Sign in';
    setStatus('');
  };
  const toggle = document.getElementById('auth-toggle');
  toggle.addEventListener('click', event => {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (mode === 'recover') { setMode('login'); emailInput.focus(); return; }
    window.krstToggleAuth(event);
    setMode(window.krstRegisterMode ? 'register' : 'login');
  }, true);
  forgotButton.addEventListener('click', () => {
    setMode('recover');
    emailInput.focus();
  });
  client = window.krstSupabaseClient || (window.supabase?.createClient && window.KRST_SUPABASE_URL && window.KRST_SUPABASE_PUBLISHABLE_KEY
    ? window.supabase.createClient(window.KRST_SUPABASE_URL, window.KRST_SUPABASE_PUBLISHABLE_KEY)
    : null);
  if (client) window.krstSupabaseClient = client;
  client?.auth.onAuthStateChange(event => {
    if (event === 'PASSWORD_RECOVERY') {
      window.krstPasswordRecovery = true;
      setMode('update');
      document.getElementById('auth-screen').hidden = false;
      passwordInput.focus();
    }
  });
  if (window.krstPasswordRecovery) { setMode('update'); passwordInput.focus(); }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    event.stopImmediatePropagation();
    if ((mode === 'register' || mode === 'update') && !authMutationConfirmed) {
      if (!window.krstConfirmAction) { setStatus('Confirmation is not ready yet. Please try again.'); return; }
      const registering = mode === 'register';
      window.krstConfirmAction({
        title: registering ? 'Create your account?' : 'Update your password?',
        copy: registering ? 'Create a KRST Budget account with the name and email you entered?' : 'Save this new password for your KRST Budget account?',
        accept: registering ? 'Create account' : 'Save password',
        onConfirm: () => { authMutationConfirmed = true; form.requestSubmit(); }
      });
      return;
    }
    authMutationConfirmed = false;
    if (busy) return;
    const email = emailInput.value.trim();
    const password = passwordInput.value;
    const name = document.getElementById('auth-name').value.trim();
    if (!client) { setStatus('Could not connect to Supabase. Check your connection and project settings.'); return; }
    if (mode === 'register' && !name) { setStatus('Please enter your name to create an account.'); document.getElementById('auth-name').focus(); return; }
    busy = true;
    button.disabled = true;
    const label = mode === 'recover' ? 'Sending reset link…' : mode === 'update' ? 'Saving password…' : mode === 'register' ? 'Creating account…' : 'Signing in…';
    button.textContent = label;
    setStatus(label, 'success');
    try {
      if (mode === 'recover') {
        const redirectTo = `${window.location.origin}${window.location.pathname}`;
        const result = await client.auth.resetPasswordForEmail(email, { redirectTo });
        if (result.error) throw result.error;
        setStatus('If an account exists for that email, a password reset link is on its way. Check your inbox and spam folder.', 'success');
      } else if (mode === 'update') {
        const result = await client.auth.updateUser({ password });
        if (result.error) throw result.error;
        await client.auth.signOut();
        window.krstPasswordRecovery = false;
        setMode('login');
        passwordInput.value = '';
        setStatus('Password updated. Sign in with your new password.', 'success');
      } else {
        const result = mode === 'register'
          ? await client.auth.signUp({ email, password, options: { data: { full_name: name } } })
          : await client.auth.signInWithPassword({ email, password });
        if (result.error) throw result.error;
        if (mode === 'register' && !result.data.session) {
          if (!result.data.user) throw new Error('Supabase did not return a user. Please try again.');
          setMode('login');
          setStatus('Account created. Check your email for a confirmation link, then sign in.', 'success');
          return;
        }
        if (!result.data.session) throw new Error('Supabase did not create a session. Check email confirmation settings and try again.');
        setStatus(mode === 'register' ? 'Account created and signed in successfully.' : 'Signed in successfully.', 'success');
      }
    } catch (error) {
      setStatus(`${mode === 'register' ? 'Registration' : mode === 'recover' ? 'Password reset' : mode === 'update' ? 'Password update' : 'Login'} failed: ${error.message || 'Unknown error'}`);
    } finally {
      busy = false;
      button.disabled = false;
      button.textContent = mode === 'recover' ? 'Send reset link' : mode === 'update' ? 'Save new password' : mode === 'register' ? 'Create account' : 'Sign in';
    }
  }, true);
  setStatus('');
})();
