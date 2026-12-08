import { test, expect, type Page } from '@playwright/test';

/**
 * Regression: expanding the product photo used to close the product view and
 * leave `body` scroll-locked for good.
 *
 * The lightbox is now a nested base-ui dialog instead of a hand-rolled portaled
 * overlay that flipped the parent dialog to `modal={false}`. That flip released
 * the dialog's own scroll lock while a second, ref-counted lock (ModalShell)
 * kept a stale `overflow: hidden` snapshot: closing the lightbox restored
 * `hidden`, so the storefront stopped scrolling until a full reload.
 *
 * The suite is self-contained: every `/api` call is served from fixtures, so it
 * needs no backend and no seeded database.
 */

const SLUG = 'tienda-pruebas';
const REST_ID = 'rest_e2e_fixture';

const PRODUCT_IMAGE = 'https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=800';

const RESTAURANT = {
  id: REST_ID,
  slug: SLUG,
  name: 'Tienda de Pruebas',
  tagline: 'La mejor comida artesanal',
  whatsappNumber: '573001234567',
  primaryColor: '#FF7A21',
  theme: 'warm-cream',
  config: {
    name: 'Tienda de Pruebas',
    tagline: 'La mejor comida artesanal',
    logoUrl: '',
    bannerUrl: '',
    showBanner: true,
    announcementText: '',
    showAnnouncement: true,
    whatsappNumber: '573001234567',
    currency: 'COP',
    currencySymbol: '$',
    deliveryFee: 5000,
    minOrderAmount: 20000,
    estimatedDeliveryTime: '30 - 45 min',
    address: '',
    primaryColor: '#FF7A21',
    primaryHoverColor: '#F25C69',
    bgTheme: 'warm-cream',
    fontFamily: 'sans',
    cardRadius: 'md',
    cardStyle: 'elevated',
    compactGrid: false,
    showBadges: true,
  },
  schedule: [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({ dayOfWeek, open: '00:00', close: '00:00' })),
  timezone: 'America/Bogota',
  ordersPaused: false,
  openingHours: {},
  isActive: true,
  createdAt: '2025-01-15T10:00:00.000Z',
  categories: ['General', 'Hamburguesas', 'Bebidas'],
};

// Enough products that the storefront is taller than a phone screen: the scroll
// assertions below need something that can actually scroll.
const PRODUCTS = Array.from({ length: 6 }, (_, index) => ({
  id: `prod_test_${index}`,
  name: index === 0 ? 'Hamburguesa Clásica' : `Plato de prueba ${index}`,
  description: 'Carne 100% res, lechuga, tomate, queso y salsa especial',
  price: 12000,
  category: 'Hamburguesas',
  categoryId: 'cat_test_hamburguesas',
  imageUrl: PRODUCT_IMAGE,
  isAvailable: true,
  isPopular: true,
  isNew: false,
  preparationTimeMinutes: 15,
  displayOrder: index,
}));

async function mockStorefront(page: Page) {
  await page.route('**/images.unsplash.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500"><rect width="800" height="500" fill="#d97706"/></svg>',
    }),
  );

  await page.route('http://localhost:5173/api/**', async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const json = (body: unknown) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

    if (request.method() !== 'GET') return json({});
    if (pathname.endsWith('/products')) return json(PRODUCTS);
    if (pathname.endsWith('/additions')) return json([]);
    if (pathname.startsWith('/api/restaurants/')) return json(RESTAURANT);
    if (pathname === '/api/restaurants') return json([RESTAURANT]);
    return json([]);
  });
}

async function openProductView(page: Page) {
  await page.goto(`/${SLUG}`);
  await expect(page.locator('#storefront-catalog')).toBeVisible({ timeout: 20000 });
  await page
    .locator('#storefront-catalog div[role="listitem"]')
    .filter({ hasText: 'Hamburguesa Clásica' })
    .locator('[role="button"]')
    .first()
    .click();

  const productDialog = page.locator('div[role="dialog"]').first();
  await expect(productDialog).toBeVisible();
  return productDialog;
}

const lockState = (page: Page) =>
  page.evaluate(() => ({
    inline: document.body.style.overflow,
    computed: getComputedStyle(document.body).overflow,
  }));

/** Scrolls the document and reports whether it actually moved. */
async function pageScrolls(page: Page) {
  await page.evaluate(() => {
    document.documentElement.style.scrollBehavior = 'auto';
    document.documentElement.scrollTop = 0;
  });
  await page.mouse.move(10, 10);
  await page.mouse.wheel(0, 400);
  await page.waitForTimeout(250);
  return (await page.evaluate(() => document.documentElement.scrollTop)) > 0;
}

const runs = [
  { name: 'desktop', viewport: { width: 1280, height: 800 }, touch: false },
  { name: 'mobile', viewport: { width: 390, height: 664 }, touch: true },
];

for (const run of runs) {
  test.describe(`expanded product photo (${run.name})`, () => {
    test.use({ viewport: run.viewport, hasTouch: run.touch });

    test('keeps the product view open and leaves the page scrollable', async ({ page }) => {
      await mockStorefront(page);
      const productDialog = await openProductView(page);
      const lightbox = page.getByRole('dialog', { name: /Foto ampliada/i });

      expect((await lockState(page)).inline, 'the storefront is locked behind the product view').toBe('hidden');

      await productDialog.getByRole('button', { name: 'Ampliar imagen' }).click();
      await expect(lightbox).toBeVisible();

      // Opening the photo must never dismiss the product view underneath it,
      // and must keep the page locked behind both layers.
      await expect(productDialog).toBeVisible();
      expect((await lockState(page)).inline, 'the photo layer keeps the page locked').toBe('hidden');

      await lightbox.getByRole('button', { name: 'Cerrar vista previa' }).click();
      await expect(lightbox).toBeHidden();
      await expect(productDialog).toBeVisible();
      expect((await lockState(page)).inline, 'the product view is still locked').toBe('hidden');
      // The nested dialog hands focus back to the control that opened it.
      await expect(productDialog.getByRole('button', { name: 'Ampliar imagen' })).toBeFocused();

      await productDialog.getByRole('button', { name: 'Cerrar', exact: true }).click();
      await expect(productDialog).toBeHidden();
      await expect.poll(() => lockState(page).then((state) => state.inline)).not.toBe('hidden');
      await expect.poll(() => pageScrolls(page), { message: 'the storefront scrolls again' }).toBe(true);
    });

    test('leaves the page scrollable when the photo is never expanded', async ({ page }) => {
      await mockStorefront(page);
      const productDialog = await openProductView(page);

      await productDialog.getByRole('button', { name: 'Cerrar', exact: true }).click();
      await expect(productDialog).toBeHidden();
      await expect.poll(() => pageScrolls(page), { message: 'the storefront scrolls again' }).toBe(true);
    });
  });
}
