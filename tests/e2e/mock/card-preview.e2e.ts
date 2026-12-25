import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import type { Locator } from 'playwright-core';
import { runningBrowserPage } from '../muted-browser';
import { expectSeatedInRow, restingGap } from './expanded-card';
import { signInMockViewer } from './sign-in';

test('Home previews can be turned off, dwell, fade inside the poster, expand the shelf, and collapse', async ({ app, browser, screen }) => {
  await app.open('/vela/?skin=cinematic-doc');
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  // Windows WebView2 can report no hover even as it delivers real mouse events.
  await page.addInitScript(() => {
    const match = window.matchMedia.bind(window);
    window.matchMedia = query => match(query === '(any-hover: hover)' ? '(min-width: 100000px)' : query);
    const requestFrame = HTMLVideoElement.prototype.requestVideoFrameCallback;
    if (requestFrame) {
      HTMLVideoElement.prototype.requestVideoFrameCallback = function (callback) {
        const deliver: VideoFrameRequestCallback = (time, metadata) => {
          if (document.documentElement.dataset.holdPreviewFrames === 'true') requestFrame.call(this, deliver);
          else callback(time, metadata);
        };
        return requestFrame.call(this, deliver);
      };
    }
  });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.reload();
  await expect(screen.getByTestId('profile-menu')).toBeVisible();

  const row = page.locator('[data-vela-row^="row-1~"]').filter({ has: page.getByTestId('title-title-1-2') });
  const target = row.getByTestId('title-title-1-2');
  const requests: number[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.endsWith('/title-1-2/trailer-preview')) requests.push(Date.now());
  });
  const setting = screen.getByTestId('trailer-previews-setting');
  const hover = async () => {
    await browser.mouse.move(720, 650);
    await expect.poll(async () => {
      if (await target.count() === 1) return true;
      await browser.mouse.wheel(0, 420);
      return false;
    }).toBe(true);
    await target.scrollIntoViewIfNeeded();
    const bounds = (await target.boundingBox())!;
    const start = Date.now();
    await browser.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    return start;
  };

  await screen.getByTestId('profile-menu').tap();
  await expect(setting).toBeVisible();
  expect(await page.getByTestId('trailer-previews-setting').locator('..').innerText()).toContain('On');
  await setting.tap();
  await browser.keyboard.press('Escape');
  // Off is a choice: it holds through a reload.
  await page.reload();
  await expect(screen.getByTestId('profile-menu')).toBeVisible();
  await hover();
  await page.waitForTimeout(2_000);
  expect(requests).toEqual([]);

  await screen.getByTestId('profile-menu').tap();
  await setting.tap();
  await browser.keyboard.press('Escape');
  await hover();
  await page.waitForTimeout(400);
  await browser.mouse.move(5, 5);
  await page.waitForTimeout(1_500);
  expect(requests).toEqual([]);

  const geometry = () => target.evaluate(button => {
    const card = button.parentElement!;
    const next = card.closest('[data-vela-row]')?.querySelector('[data-testid="title-title-1-3"]') as HTMLElement;
    const video = card.querySelector('video');
    const viewport = card.closest('[data-vela-row]')!.getBoundingClientRect();
    let opacity = video ? 1 : 0;
    for (let element = video?.parentElement; element && element !== card; element = element.parentElement) {
      opacity *= Number(getComputedStyle(element).opacity);
    }
    return {
      width: card.offsetWidth, height: card.offsetHeight, next: next.getBoundingClientRect().left,
      muted: video?.muted ?? false, opacity, visible: card.getBoundingClientRect().right <= viewport.right + 1,
    };
  });

  const baseline = await geometry();
  await page.evaluate(() => { document.documentElement.dataset.holdPreviewFrames = 'true'; });
  const start = await hover();
  await expect.poll(() => target.evaluate(button => (button.parentElement!.querySelector('video')?.readyState ?? 0) >= 2),
    { timeout: 45_000 }).toBe(true);
  const beforeFrame = await geometry();
  expect(beforeFrame.width).toBe(baseline.width);
  expect(beforeFrame.opacity).toBe(0);
  await page.evaluate(() => { delete document.documentElement.dataset.holdPreviewFrames; });
  await expect.poll(async () => {
    const { width, opacity, muted } = await geometry();
    return width === baseline.width && opacity > 0.02 && opacity < 0.98 && muted;
  }, { timeout: 45_000, interval: 40 }).toBe(true);
  expect(requests[0]! - start >= 790).toBe(true);

  await expect.poll(async () => {
    const card = await geometry();
    return card.width > baseline.width * 2 && card.next > baseline.next + baseline.width
      && card.visible && card.opacity === 1;
  }).toBe(true);
  expect((await geometry()).height).toBe(baseline.height);

  const picture = (button: Locator) => button.evaluate(element => {
    const video = element.parentElement!.querySelector('video')!;
    const clip = video.parentElement!.parentElement!.getBoundingClientRect();
    const frame = video.getBoundingClientRect();
    return {
      aspect: clip.width / clip.height,
      x: (clip.left - frame.left) / frame.width,
      y: (clip.top - frame.top) / frame.height,
      width: clip.width / frame.width,
      height: clip.height / frame.height,
    };
  });
  const full = await picture(target);
  expect(full.aspect).toBeCloseTo(16 / 9);
  expect(full.x).toBeCloseTo(0);
  expect(full.y).toBeCloseTo(0);
  expect(full.width).toBeCloseTo(1);
  expect(full.height).toBeCloseTo(1);
  await browser.mouse.move(5, 5);
  await expect.poll(async () => {
    const card = await geometry();
    return { width: card.width, height: card.height, opacity: card.opacity };
  }).toEqual({ width: baseline.width, height: baseline.height, opacity: 0 });

  const edgeCard = row.getByTestId('title-title-1-8');
  const edge = () => edgeCard.evaluate(button => {
    const card = button.parentElement!;
    const shelf = card.closest<HTMLElement>('[data-vela-row]')!;
    const bounds = card.getBoundingClientRect();
    const viewport = shelf.getBoundingClientRect();
    return { scroll: shelf.scrollLeft, width: card.offsetWidth, right: bounds.right, edge: viewport.right };
  });
  const beforeEdge = await edge();
  const gap = await restingGap(row.getByTestId('title-title-1-7'), edgeCard);
  const edgeBounds = (await edgeCard.boundingBox())!;
  await browser.mouse.move(edgeBounds.x + edgeBounds.width / 2, edgeBounds.y + edgeBounds.height / 2);
  await expect.poll(async () => {
    const current = await edge();
    return current.width > beforeEdge.width * 2 && current.scroll > beforeEdge.scroll && current.right <= current.edge + 1;
  }, { timeout: 45_000 }).toBe(true);
  await expectSeatedInRow(edgeCard, row.getByTestId('title-title-1-7'), row.getByTestId('title-title-1-9'), gap);
  const cropped = await picture(edgeCard);
  expect(cropped.aspect).toBeCloseTo((16 / 9) * (0.9 / 0.75));
  expect(cropped.x).toBeCloseTo(0.025);
  expect(cropped.y).toBeCloseTo(0.125);
  expect(cropped.width).toBeCloseTo(0.9);
  expect(cropped.height).toBeCloseTo(0.75);
  await browser.mouse.move(5, 5);
});
