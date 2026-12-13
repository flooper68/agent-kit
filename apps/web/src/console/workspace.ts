/** Keep the server-rendered controls in place, including the original submitter. */
export function bindConfirmation(workspace: HTMLElement) {
  const dialog = workspace.querySelector<HTMLDialogElement>('#confirm-change')!;
  const title = dialog.querySelector('h2')!;
  const cancel = dialog.querySelector<HTMLButtonElement>('[data-cancel]')!;
  let pending: HTMLButtonElement | null = null;
  workspace.addEventListener('click', (event) => {
    const button =
      event.target instanceof Element &&
      event.target.closest<HTMLButtonElement>('button[data-confirm]');
    if (!button) return;
    event.preventDefault();
    pending = button;
    title.textContent = button.dataset.confirm!;
    dialog.showModal();
    cancel.focus();
  });
  cancel.onclick = () => dialog.close();
  dialog.querySelector<HTMLButtonElement>('[data-accept]')!.onclick = () => {
    dialog.close();
    if (pending) pending.form?.requestSubmit(pending);
  };
}
