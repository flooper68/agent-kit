import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // The update runs every test at once on a laptop that also builds, so a
    // wait for the service gets more than the default second.
    expect: { poll: { timeout: 5_000 } },
  },
});
