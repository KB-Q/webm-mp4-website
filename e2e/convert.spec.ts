import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'screen-capture.webm');

test('converts a webm to a valid mp4 entirely in the browser', async ({ page }) => {
  await page.goto('/');

  // The app defaults to the single-threaded core and no longer *requires*
  // cross-origin isolation, but the headers should still be applied (so the
  // gated mt path can be re-enabled later). This is a non-fatal sanity check.
  const isolated = await page.evaluate(() => self.crossOriginIsolated);
  expect(isolated).toBe(true);

  // Generate a ~1s WebM in-browser and attach it to the file input.
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 240;
    const ctx = canvas.getContext('2d')!;
    const stream = canvas.captureStream(25);
    const rec = new MediaRecorder(stream, { mimeType: 'video/webm' });
    const chunks: BlobPart[] = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    const stopped = new Promise<void>((r) => (rec.onstop = () => r()));
    rec.start();
    let i = 0;
    const timer = setInterval(() => {
      ctx.fillStyle = i++ % 2 ? '#ff0044' : '#0044ff';
      ctx.fillRect(0, 0, 320, 240);
    }, 40);
    await new Promise((r) => setTimeout(r, 1000));
    clearInterval(timer);
    rec.stop();
    await stopped;

    const file = new File(chunks, 'sample.webm', { type: 'video/webm' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const input = document.querySelector('#file-input') as HTMLInputElement;
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });

  await expect(page.locator('#convert-btn')).toBeEnabled();
  await page.locator('#convert-btn').click();

  // Wait for the download link to appear (conversion finished).
  const download = page.locator('[data-testid="download"]');
  await expect(download).toBeVisible({ timeout: 90_000 });
  await expect(download).toHaveAttribute('download', /\.mp4$/);

  // Verify the produced blob really is an MP4 (ISO-BMFF 'ftyp' box at offset 4).
  const href = await download.getAttribute('href');
  const sig = await page.evaluate(async (url) => {
    const buf = new Uint8Array(await (await fetch(url!)).arrayBuffer());
    return {
      length: buf.length,
      ftyp: String.fromCharCode(buf[4], buf[5], buf[6], buf[7]),
    };
  }, href);

  expect(sig.length).toBeGreaterThan(0);
  expect(sig.ftyp).toBe('ftyp');
});

test('converts a real screen-capture webm and shows a preview', async ({ page }) => {
  await page.goto('/');

  // Upload the real fixture file through the actual file input.
  await page.locator('#file-input').setInputFiles(FIXTURE);

  // The file info and a pre-estimate should appear.
  await expect(page.locator('#file-info')).toContainText('screen-capture.webm');
  await expect(page.locator('#estimate')).toContainText('Estimated');

  await expect(page.locator('#convert-btn')).toBeEnabled();
  await page.locator('#convert-btn').click();

  // A real ~0.6 MB capture; single-threaded converts it in a few seconds.
  const download = page.locator('[data-testid="download"]');
  await expect(download).toBeVisible({ timeout: 90_000 });
  await expect(download).toHaveAttribute('download', /screen-capture\.mp4$/);

  // The inline preview player should be present and pointed at a blob URL.
  const preview = page.locator('[data-testid="preview"]');
  await expect(preview).toBeVisible();
  await expect(preview).toHaveAttribute('src', /^blob:/);

  // The output must be a real MP4 (ISO-BMFF 'ftyp' box at offset 4).
  const href = await download.getAttribute('href');
  const sig = await page.evaluate(async (url) => {
    const buf = new Uint8Array(await (await fetch(url!)).arrayBuffer());
    return {
      length: buf.length,
      ftyp: String.fromCharCode(buf[4], buf[5], buf[6], buf[7]),
    };
  }, href);

  expect(sig.length).toBeGreaterThan(1000);
  expect(sig.ftyp).toBe('ftyp');

  // Usage counter should have decremented from the initial 5.
  await expect(page.locator('#usage')).toContainText('4 of 5 free conversions left');
});
