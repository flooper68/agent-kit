(() => {
  const root = document.documentElement;
  const system = matchMedia('(prefers-color-scheme: dark)');
  let mode;
  try {
    mode = localStorage.getItem('agent-kit-theme');
  } catch {
    /* Storage is optional. */
  }
  const apply = () => {
    root.dataset.theme = mode || (system.matches ? 'dark' : 'light');
  };
  apply();
  system.addEventListener('change', apply);
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.theme')) return;
    mode = root.dataset.theme === 'dark' ? 'light' : 'dark';
    apply();
    try {
      localStorage.setItem('agent-kit-theme', mode);
    } catch {
      /* Storage is optional. */
    }
  });
})();
