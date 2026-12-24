// @ts-check
const { defineConfig } = require('@playwright/test');

// For the mock server's silence only. Firefox ends a connection on which nothing comes for 5 seconds after a change of
// the network (network.http.network-changed.timeout), and one is announced within the first second of its start. The mock
// server sends nothing until a test asks, so a page opened at once lost its event stream after about 5 s, wrote an error
// and reconnected 3 s later in the middle of the test (2026-12-24: 2 here gives 2.5 s, 60 none).
// This hides a real fault from these tests: LID's own server is silent too, before a run's first sample, with an update
// interval of 10 s and after the end without an idle timeout, and Firefox as shipped then shows DISCONNECTED for 3 s
// (C-9026, measured on 1.7.0). During a run it sends every 2 s, and Firefox keeps the stream. Drop this line when the
// mock server sends what the real one does.
const FIREFOX = { 'network.http.network-changed.timeout': 3600 };

module.exports = defineConfig({
  testDir: '.',
  testMatch: '*.spec.js',
  timeout: 30000,
  retries: process.env.CI ? 1 : 0,

  // Parallel is safe here. Each worker starts its own mock server on its own
  // OS-assigned port (see fixtures.js) and baseURL points at it, so the
  // /test/send-* fan-out can no longer leak between specs. Before that
  // isolation existed this had to run at workers:1 (~2.9m); it now runs in
  // roughly 40s. If specs ever interfere again, suspect something reaching a
  // server other than its own worker's — not the worker count.
  fullyParallel: true,

  reporter: [
    // open:'always' launches a browser when the run finishes, which blocks
    // scripted and CI runs. Generate the report; let the caller open it.
    ['html', { open: 'never', outputFolder: 'playwright-report' }],
    ['list'],
  ],
  use: {
    // baseURL is supplied per-worker by fixtures.js.

    // Recording all ~125 passing tests costs real time and disk for artifacts
    // nobody reads. Keep evidence only where it helps: failures and retries.
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    trace: 'on-first-retry',
  },
  // Chromium only by default. PW_BROWSERS=firefox,webkit runs those instead; the
  // release check (scripts/test-release.sh) does it once with the @smoke subset.
  projects: (process.env.PW_BROWSERS || 'chromium').split(',')
    .map((b) => ({ name: b.trim(), use: { browserName: b.trim(), ...(b.trim() === 'firefox' ? { launchOptions: { firefoxUserPrefs: FIREFOX } } : {}) } })),

  // No `webServer`: the server is a per-worker fixture, not a shared singleton.
});
