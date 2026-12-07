import { test, expect } from '@playwright/test';

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'mobile', width: 375, height: 812 },
];

for (const vp of VIEWPORTS) {
  test(`renders workstation entry cleanly with zero horizontal overflow (${vp.name} ${vp.width}x${vp.height})`, async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.goto('/', { waitUntil: 'networkidle' });

    // Workstation entry / login view must render clearly with branding & accessible controls
    await expect(page).toHaveTitle(/ffstock/i);
    await expect(page.locator('body')).toContainText(/Fragrance & Fashion ERP/i);
    const emailInput = page.locator('#login-email');
    await expect(emailInput).toBeVisible();
    await expect(page.getByRole('button', { name: /Sign In to Workstation/i })).toBeVisible();

    // Check favicon / logo asset loads if rendered in the DOM
    const imgCount = await page.locator('img').count();
    for (let i = 0; i < imgCount; i++) {
      const naturalWidth = await page
        .locator('img')
        .nth(i)
        .evaluate((img: HTMLImageElement) => img.naturalWidth);
      expect(naturalWidth).toBeGreaterThan(0);
    }

    // Responsive check: no horizontal scrollbar overflow
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(overflow).toBe(false);

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
}
