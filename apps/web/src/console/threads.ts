export function enhanceThreads() {
  const search = document.querySelector<HTMLInputElement>('#thread-search');
  const filter = document.querySelector<HTMLSelectElement>('#thread-filter');
  const updateRows = () => {
    const rows = document.querySelectorAll<HTMLElement>('[data-find]');
    let matches = 0;
    rows.forEach((row) => {
      row.hidden = !(
        row.dataset.find
          ?.toLowerCase()
          .includes(search?.value.trim().toLowerCase() || '') &&
        (!filter?.value || filter.value === row.dataset.state)
      );
      if (!row.hidden) matches++;
    });
    const empty = document.getElementById('no-matches');
    if (empty) empty.hidden = matches > 0 || rows.length === 0;
  };
  search?.addEventListener('input', updateRows);
  filter?.addEventListener('change', updateRows);
}
