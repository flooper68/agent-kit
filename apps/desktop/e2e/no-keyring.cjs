// Loaded by the tests on Linux before the app, with Electron's `--require`, which
// a packaged app does not have. Without a keyring the app refuses to store the
// token of a machine. Here it may, in a folder that is deleted after the test.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- it takes nothing else
const { app, safeStorage } = require('electron');

app.whenReady().then(() => safeStorage.setUsePlainTextEncryption(true));
