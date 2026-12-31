(() => {
  const version = window.KRST_APP_VERSION || '1.0.0';
  document.querySelectorAll('[data-app-version]').forEach(element => {
    element.textContent = `Version ${version}`;
  });
})();
