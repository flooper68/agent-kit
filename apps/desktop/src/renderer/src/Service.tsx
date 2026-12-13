import { useState } from 'react';
import { useToast } from '@agent-kit/ui';
import { Download, Unplug, WifiOff } from 'lucide-react';
import type { Client } from './client.ts';
import { Banner, Button, Spin } from './ui.tsx';

/** Installs the service again, which also starts and updates it. */
export function useInstall(onDone: () => void) {
  const { addToast } = useToast();
  const [busy, setBusy] = useState(false);
  const install = async () => {
    setBusy(true);
    const { ok, output } = await window.desktop.installService();
    setBusy(false);
    if (ok) onDone();
    else addToast({ message: output, variant: 'error', duration: 15_000 });
  };
  return { busy, install };
}

/** Says why a machine cannot be used now. Nothing while it can. */
export function ConnectionBanner({ client }: { client: Client }) {
  const { busy, install } = useInstall(() => client.reconnect());
  const fix = (label: string) => (
    <Button small disabled={busy} onClick={() => void install()}>
      {busy && <Spin />}
      {label}
    </Button>
  );
  const { state, local, name, older } = client;
  if (state === 'online') return null;
  if (state === 'connecting')
    return (
      <Banner icon={Unplug} tone="quiet">
        Connecting to {local ? 'the service' : name}…
      </Banner>
    );
  if (state === 'mismatch' && older === 'app')
    return (
      <Banner icon={Download} tone="warning">
        This app is older than the service on {local ? 'this Mac' : name}.
        Install the new version of the app to continue.
      </Banner>
    );
  if (state === 'mismatch')
    return (
      <Banner
        icon={Download}
        tone="warning"
        action={local && fix('Update the service')}
      >
        {local ? (
          <>
            The service on this Mac is older than the app. Update it to
            continue. Threads that are working will be marked as failed and can
            be continued.
          </>
        ) : (
          <>
            The service on {name} is older than the app. Run{' '}
            <code>agent-kit update --all</code> in a terminal on this Mac.
          </>
        )}
      </Banner>
    );
  if (local)
    return (
      <Banner icon={Unplug} tone="warning" action={fix('Start the service')}>
        {state === 'refused'
          ? 'The service on this Mac does not accept this app. Starting it again repairs this.'
          : 'The service on this Mac is not running. Agents cannot work until it starts.'}
      </Banner>
    );
  return (
    <Banner icon={WifiOff} tone="quiet">
      {state === 'refused'
        ? `${name} does not accept this app any more. Remove it in Settings and add it again.`
        : `${name} is offline. Trying again by itself. You can write now and send later.`}
    </Banner>
  );
}
