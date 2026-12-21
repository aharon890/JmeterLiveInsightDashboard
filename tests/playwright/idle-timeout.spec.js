// @ts-check
const { test, expect } = require('./fixtures');
const { dashboardReady, openDashboard, sendToPage } = require('./setup/dashboard');

// These tests use the mock server which doesn't have the real idle timeout.
// They verify the browser-side behavior when server disconnects.
// The real idle timeout is tested in Java unit tests (DashboardServerTest).
// Here we test that the UI handles server shutdown gracefully.

test.describe('Idle Timeout Behavior', () => {
  test.beforeEach(async ({ page }) => {
    await openDashboard(page);
  });

  test('dashboard shows ENDED after test ended event', async ({ page }) => {
    await sendToPage(page, 'event', { type: 'event', event: 'testEnded', data: { endTime: Date.now() } });
    await expect(page.locator('#liveLabel')).toHaveText('ENDED');
  });

  // docs/Tutorial/08-Live-Features.md "DISCONNECTED": a connection lost without serverClosing shows DISCONNECTED
  // (grey), keeps the numbers, waits 3 s, reconnects, and the catch-up brings LIVE back. The mock's
  // /test/end-clients drops the connection as a server that dies does. The test this replaces closed the
  // EventSource from the page, which raises no error, and accepted LIVE (docs/TODO.md, "Playwright checks
  // that pass when the page is broken").
  test('dashboard shows DISCONNECTED when SSE connection drops, and reconnects 3 s later @smoke', async ({ page }) => {
    await page.clock.install(); // the page's 3 s retry timer, run by the test
    const samples = await page.locator('#valSamples').textContent();
    expect(samples).not.toBe('0');
    await page.evaluate(() => fetch('/test/end-clients', { method: 'POST' }));
    await expect(page.locator('#liveLabel')).toHaveText('DISCONNECTED');
    await expect(page.locator('#liveIndicator')).toHaveClass(/disconnected/);
    await expect(page.locator('#valSamples'), 'the numbers kept').toHaveText(samples);
    await page.clock.runFor(2900);
    expect(await page.evaluate(() => eventSource.readyState), 'no new connection before 3 s').toBe(2);
    await expect(page.locator('#liveLabel')).toHaveText('DISCONNECTED');
    await page.clock.runFor(200);
    await expect(page.locator('#liveLabel')).toHaveText('LIVE');
    await expect(page.locator('#liveIndicator')).not.toHaveClass(/disconnected/);
    await expect(page.locator('#valSamples')).toHaveText(samples);
  });

  test('shutdown button present and clickable', async ({ page }) => {
    const btn = page.locator('#btnStopNow');
    await expect(btn).toBeVisible();
    await expect(btn).toContainText('Shutdown');
  });

  test('data survives page refresh during test', async ({ page }) => {
    // Verify data exists
    await expect(page.locator('#valSamples')).not.toHaveText('0');
    // Refresh
    await page.reload();
    await dashboardReady(page);
    // Verify data recovered via catchup
    await expect(page.locator('#valSamples')).not.toHaveText('0');
  });
});
