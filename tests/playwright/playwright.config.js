// @ts-check
const { defineConfig } = require('@playwright/test');

// For a container without a default route, where L91 runs Firefox on a Mac (--network none). Firefox finds no route there
// just after its start, takes that for a change of the network, and ends every connection on which nothing comes for 5
// seconds (network.http.network-changed.timeout). The mock server sends nothing until a test asks, so every page lost its
// event stream, wrote an error and reconnected in the middle of the test: 6 of 6 Firefoxes without a route, 0 of 6 with
// one (2026-12-24). It is the container, not the dashboard and not every start of Firefox.
// Since then LID's server gives a sign of life every 2 s, and the mock server with it, so a real change of the network
// no longer ends the stream of a run that has nothing to report. The setting stays for connection-lost.spec.js, which
// holds the mock silent.
const FIREFOX = { 'network.http.network-changed.timeout': 3600 };

// Google Chrome and Microsoft Edge as installed, by Playwright's names for them.
const INSTALLED = ['chrome', 'msedge'];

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
  // Playwright takes half the processor's cores, whatever else the computer is doing. PW_WORKERS=4 starts fewer browsers
  // at once, for a computer that is busy: with 12 on a loaded one a new page can take longer than a test's 30 seconds.
  workers: process.env.PW_WORKERS === undefined ? undefined : Number(process.env.PW_WORKERS) || 0,  // 0: Playwright refuses it, and so a value that is no number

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
  // PW_BROWSERS=chrome or msedge runs the browser installed on this computer (a new, empty profile, no window).
  projects: (process.env.PW_BROWSERS || 'chromium').split(',').map((b) => b.trim())
    .map((b) => ({ name: b, use: { ...(INSTALLED.includes(b) ? { browserName: 'chromium', channel: b } : { browserName: b }), ...(b === 'firefox' ? { launchOptions: { firefoxUserPrefs: FIREFOX } } : {}) } })),

  // No `webServer`: the server is a per-worker fixture, not a shared singleton.
});
