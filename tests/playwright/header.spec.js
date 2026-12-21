// @ts-check
const { test, expect } = require('./fixtures');
const { openDashboard } = require('./setup/dashboard');
const { runCatchup } = require('./setup/run-data');

test.describe('Header & Global UI', () => {
  test.beforeEach(async ({ page }) => {
    await openDashboard(page);
  });

  test('test name displays from catchup', async ({ page }) => {
    await expect(page.locator('#testName')).toHaveText('Smoke Test');
  });

  test('status badge shows LIVE when connected @smoke', async ({ page }) => {
    const label = page.locator('#liveLabel');
    await expect(label).toHaveText(/LIVE|CONNECTED/);
  });

  test('dark mode toggle works', async ({ page }) => {
    const body = page.locator('body');
    await expect(body).not.toHaveClass(/dark-mode/);
    await page.click('#darkModeIcon');
    await expect(body).toHaveClass(/dark-mode/);
    await page.click('#darkModeIcon');
    await expect(body).not.toHaveClass(/dark-mode/);
  });

  test('colorblind mode toggle works', async ({ page }) => {
    const body = page.locator('body');
    await expect(body).not.toHaveClass(/cb-mode/);
    await page.click('#cbModeIcon');
    await expect(body).toHaveClass(/cb-mode/);
    await page.click('#cbModeIcon');
    await expect(body).not.toHaveClass(/cb-mode/);
  });

  test('dark + colorblind combined mode', async ({ page }) => {
    await page.click('#darkModeIcon');
    await page.click('#cbModeIcon');
    const body = page.locator('body');
    await expect(body).toHaveClass(/dark-mode/);
    await expect(body).toHaveClass(/cb-mode/);
  });

  test('thread info displays', async ({ page }) => {
    await expect(page.locator('#threadInfo')).toContainText('/');
  });

  test('SLA badge visible when config present', async ({ page }) => {
    await expect(page.locator('#slaBadge')).toBeVisible();
  });

  test('Apdex badge visible', async ({ page }) => {
    await expect(page.locator('#apdexBadge')).toBeVisible();
    await expect(page.locator('#apdexBadge')).toContainText('Apdex');
  });

  test('tab navigation switches panels @smoke', async ({ page }) => {
    await page.click('.tab-btn[data-tab="timeline"]');
    await expect(page.locator('#tab-timeline')).toHaveClass(/active/);
    await expect(page.locator('#tab-summary')).not.toHaveClass(/active/);

    await page.click('.tab-btn[data-tab="samplers"]');
    await expect(page.locator('#tab-samplers')).toHaveClass(/active/);

    await page.click('.tab-btn[data-tab="errors"]');
    await expect(page.locator('#tab-errors')).toHaveClass(/active/);
  });

  test('elapsed timer is running', async ({ page }) => {
    const elapsed = page.locator('#elapsed');
    await expect(elapsed).not.toHaveText('--:--:--');
  });

  const send = (page, path, body) =>
    page.evaluate(async ([p, b]) => {
      await fetch(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    }, [path, body]);

  // The elapsed timer only ticks while the test runs. A tab opened or reloaded
  // after testEnded gets a catch-up with testRunning:false and no live update
  // follows, so the header stayed "--:--:--" for the whole post-test review.
  test('elapsed shows the run length when the page is opened after the test ended', async ({ page }) => {
    const start = Date.now() - 300000;
    await send(page, '/test/send-catchup',
      { type: 'catchup', testName: 'Smoke Test', testRunning: false, testStartTime: start, testEndTime: start + 295000 });
    await expect(page.locator('#elapsed')).toHaveText('00:04:55');
  });

  test('elapsed stops at the run end time when the test ends with the tab open', async ({ page }) => {
    const start = Date.now() - 120000;
    await send(page, '/test/send-catchup', { type: 'catchup', testName: 'Smoke Test', testRunning: true, testStartTime: start });
    await expect(page.locator('#elapsed')).toHaveText(/^00:02:0\d$/);
    await send(page, '/test/send-event', { type: 'event', event: 'testEnded', data: { endTime: start + 100000 } });
    await expect(page.locator('#elapsed')).toHaveText('00:01:40');
  });

  test('elapsed counts from the new start when a run follows an ended one', async ({ page }) => {
    const start = Date.now() - 300000;
    await send(page, '/test/send-catchup',
      { type: 'catchup', testName: 'Smoke Test', testRunning: false, testStartTime: start, testEndTime: start + 295000 });
    await send(page, '/test/send-event', { type: 'event', event: 'testStarted', data: { startTime: Date.now() - 10000 } });
    await expect(page.locator('#elapsed')).toHaveText(/^00:00:1\d$/);
  });
});

// docs/Tutorial/08-Live-Features.md "Connection States": the badge reads CONNECTING (grey) and the status
// "Connecting..." until the stream answers, CONNECTED when it opens, then LIVE and "Running" (green, Stop
// enabled) once the catch-up of a running test is in. The stream is held back until the first reading, and
// every change of the badge and the status is recorded from the page's first parse. Two data sets: the
// fixture, and a running run of setup/run-data.js served as the first catch-up.
test.describe('Connection states', () => {
  for (const [data, catchup, samples] of [['the fixture', null, '500'], ['run-data.js, running', runCatchup({ running: true, endedAgoMs: 0 }), '3,276']]) {
  test(`CONNECTING, then CONNECTED, then LIVE with the status Running (${data})`, async ({ page }) => {
    if (catchup) await page.request.post('/test/next-connect-catchup', { data: catchup });
    let release;
    const held = new Promise((r) => { release = r; });
    await page.route('**/api/events', async (route) => { await held; await route.continue(); });
    await page.addInitScript(() => {
      window.__states = [];
      document.addEventListener('DOMContentLoaded', () => {
        const read = () => {
          const now = [document.getElementById('liveLabel').textContent, document.getElementById('testStatus').textContent];
          const last = window.__states[window.__states.length - 1];
          if (!last || last[0] !== now[0] || last[1] !== now[1]) window.__states.push(now);
        };
        read();
        new MutationObserver(read).observe(document.querySelector('header') || document.body, { subtree: true, childList: true, characterData: true });
      });
    });
    await page.goto('/');
    await expect(page.locator('#liveLabel')).toHaveText('CONNECTING');
    await expect(page.locator('#liveIndicator')).toHaveClass(/disconnected/);
    await expect(page.locator('#testStatus')).toHaveText('Connecting...');

    release();
    await expect(page.locator('#liveLabel')).toHaveText('LIVE');
    await expect(page.locator('#liveIndicator')).not.toHaveClass(/disconnected|ended|exploring/);
    await expect(page.locator('#testStatus')).toHaveText('Running');
    const green = await page.evaluate(() => {
      const probe = document.createElement('span'); probe.style.color = 'var(--color-success)'; document.body.appendChild(probe);
      const want = getComputedStyle(probe).color; probe.remove();
      return [getComputedStyle(document.getElementById('testStatus')).color, want];
    });
    expect(green[0], 'Running in the success colour').toBe(green[1]);
    await expect(page.locator('#btnStop')).toBeEnabled();
    expect(await page.evaluate(() => window.__states)).toEqual([['CONNECTING', 'Connecting...'], ['CONNECTED', 'Connecting...'], ['LIVE', 'Running']]);
    await expect(page.locator('#valSamples'), 'the run of this data set').toHaveText(samples);
  });
  }
});
