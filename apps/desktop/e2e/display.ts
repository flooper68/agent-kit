import { spawn } from 'node:child_process';

/**
 * On Linux the windows open on a display of their own that nobody sees, also in
 * WSL, where they would come up on the Windows desktop. It gives the tests a
 * keyboard of their own too. Every other system shows the windows.
 */
export default async function display() {
  if (process.platform !== 'linux') return;
  // Xvfb cannot look for a free number itself: WSL keeps the folder of the
  // displays for Windows, and it would search for ever.
  const free = `:${100 + (process.pid % 10_000)}`;
  const server = spawn(
    'Xvfb',
    [
      free,
      '-displayfd',
      '1',
      '-screen',
      '0',
      '1600x1200x24',
      '-nolisten',
      'tcp',
    ],
    { stdio: ['ignore', 'pipe', 'ignore'] }
  );
  await new Promise((resolve, reject) => {
    server.stdout.once('data', resolve);
    server.once('error', () =>
      reject(new Error('Xvfb is missing: sudo apt install xvfb'))
    );
    server.once('exit', () => reject(new Error('Xvfb did not start.')));
  });
  process.env.DISPLAY = free;
  delete process.env.WAYLAND_DISPLAY;
  return () => void server.kill();
}
