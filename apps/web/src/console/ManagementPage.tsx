import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Choice } from './Choice';
import { bindConfirmation } from './workspace';
import { enhanceThreads } from './threads';
import { go } from './navigation';

// Astro still owns authorization, validation and form markup. Only the authenticated
// workspace is mounted. Never evaluate scripts or cache responses with one-time keys.
let initial = document.querySelector<HTMLElement>(
  '#console-shell ~ #workspace'
);
const initialHref = location.pathname + location.search;
initial?.remove();
function mountControls(page: HTMLElement) {
  bindConfirmation(page);
  const fields = Array.from(page.querySelectorAll('select'));
  enhanceThreads(fields.find((field) => field.id === 'thread-filter'));
  const target = fields.find((field) => field.name === 'target');
  const source = fields.find((field) => field.name === 'source');
  function display() {
    const cadence = page.querySelector<HTMLElement>('.cadence');
    if (cadence) cadence.hidden = source?.value !== 'schedule';
    const webhook = page.querySelector<HTMLElement>('#webhook-help');
    if (webhook) webhook.hidden = source?.value !== 'webhook';
    if (!target) return;
    const cloud = target.value === 'Cloud sandbox';
    for (const id of ['cloud-settings', 'host-settings']) {
      const section = page.querySelector<HTMLFieldSetElement>('#' + id);
      if (section)
        section.hidden = section.disabled = (id === 'cloud-settings') !== cloud;
    }
    const help = page.querySelector<HTMLElement>('#cloud-help');
    if (help) help.hidden = !cloud;
    const profile = page.querySelector<HTMLInputElement>('input[name=profile]');
    if (profile) profile.pattern = cloud ? '[a-z][a-z0-9_]{0,30}' : '.+';
    for (const name of ['isolation', 'ingress', 'egress']) {
      const el = page.querySelector('#' + name);
      if (el) el.textContent = target.selectedOptions[0]?.dataset[name] || '';
    }
  }
  display();
  return fields.map((field) => {
    const mount = document.createElement('span');
    const label =
      field.getAttribute('aria-label') ||
      field.labels?.[0]?.firstChild?.textContent?.trim() ||
      field.name;
    mount.className = 'choice-field';
    field.replaceWith(mount);
    return createPortal(
      <Choice
        aria-label={label}
        name={field.name}
        defaultValue={field.value}
        disabled={field.disabled}
        options={Array.from(field.options, (o) => ({
          label: o.label,
          value: o.value,
          disabled: o.disabled || (field.required && !o.value),
        }))}
        onChange={({ target }) => {
          field.value = target.value;
          field.dispatchEvent(new Event('change'));
          display();
        }}
      />,
      mount
    );
  });
}

export function ManagementPage({ href }: { href: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<HTMLElement | null>(null);
  const [controls, setControls] = useState<React.ReactPortal[]>([]);
  const [error, setError] = useState('');
  const [rev, reload] = useState(0);
  useLayoutEffect(() => {
    const abort = new AbortController();
    const container = host.current!;
    let submitting = false;
    async function load(url: string, body?: URLSearchParams) {
      setError('');
      try {
        const response = await fetch(url, {
          method: body ? 'POST' : 'GET',
          body,
          signal: abort.signal,
          cache: 'no-store',
          mode: 'same-origin',
        });
        const dest = new URL(response.url);
        if (dest.pathname === '/sign-in' || response.status === 403) {
          location.assign('/sign-in');
          return;
        }
        if (!response.ok && response.status !== 400) throw Error();
        const doc = new DOMParser().parseFromString(
          await response.text(),
          'text/html'
        );
        const next = doc.querySelector<HTMLElement>(
          '#console-shell ~ #workspace'
        );
        if (!next || abort.signal.aborted) throw Error();
        if (dest.pathname + dest.search !== href.split('#')[0]) {
          go(dest.pathname + dest.search + dest.hash);
          return;
        }
        document.title = doc.title;
        setPage(next);
      } catch {
        if (!abort.signal.aborted)
          setError(
            body
              ? 'Unable to confirm this change. Refresh to check the result.'
              : 'Unable to load this page.'
          );
      } finally {
        submitting = false;
        container.removeAttribute('inert');
        container.removeAttribute('aria-busy');
      }
    }
    function submit(event: SubmitEvent) {
      const form = event.target;
      if (
        !(form instanceof HTMLFormElement) ||
        form.method !== 'post' ||
        event.defaultPrevented
      )
        return;
      event.preventDefault();
      if (submitting) return;
      submitting = true;
      const data = new URLSearchParams();
      new FormData(form, event.submitter).forEach((value, name) =>
        data.append(name, String(value))
      );
      container.setAttribute('inert', '');
      container.setAttribute('aria-busy', 'true');
      void load(form.getAttribute('action') || location.href, data);
    }
    container.addEventListener('submit', submit);
    if (!rev && initial && initialHref === href.split('#')[0]) setPage(initial);
    else void load(href);
    initial = null;
    return () => {
      abort.abort();
      container.removeEventListener('submit', submit);
    };
  }, [href, rev]);
  useLayoutEffect(() => {
    if (!page) return;
    const container = host.current!;
    container.replaceChildren(page);
    container.closest('.ak-pages')?.scrollTo(0, 0);
    setControls(mountControls(page));
    const key = page.querySelector<HTMLInputElement>('#issued-key');
    const clear = () => key?.remove();
    key?.addEventListener('focus', () => key.select());
    window.addEventListener('pagehide', clear);
    document.getElementById(location.hash.slice(1))?.scrollIntoView();
    return () => {
      window.removeEventListener('pagehide', clear);
      clear();
      page.remove();
    };
  }, [page]);
  return (
    <>
      {error ? (
        <div role="alert" className="p-5">
          {error} <button onClick={() => reload((v) => v + 1)}>Refresh</button>
        </div>
      ) : (
        !page && (
          <div role="status" className="p-5">
            Loading…
          </div>
        )
      )}
      <div ref={host} />
      {controls}
    </>
  );
}
