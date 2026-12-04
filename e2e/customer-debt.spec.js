import { test, expect } from '@playwright/test';
import { api, shot } from './helpers.js';

/**
 * DOES THIS CUSTOMER OWE US ANYTHING?
 *
 * The data to answer that has always existed — a sale's total, and the payments taken
 * against it — and the POS has shown it since credit sales were added. But the POS only
 * shows it once you have picked the customer on the till screen, which is no use to
 * someone looking a person up in the customer book.
 *
 * The profile listed sale TOTALS, so a sale taken entirely on account looked exactly
 * like one paid in cash. This asserts the profile now answers the question, names the
 * sale that is short, and agrees with the POS to the piastre.
 */

const MARK = 'E2E-DEBT';

/*
 * A NAME ONLY THIS RUN HAS.
 *
 * The profile is opened by searching the customer book for the name, and a fixed name
 * finds the customer THIS run made plus every one left behind by earlier runs. The
 * first match then wins — an old customer whose sales were voided on the way out, so
 * the page truthfully reported no debt and the test failed against a working screen.
 */
const RUN = `${MARK} ${Date.now()}`;

let ctx = { storeId: null, customerId: null, productId: null, saleIds: [] };

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage({ storageState: 'e2e/.auth/admin.json' });
  await page.goto('http://localhost:5173/');

  const stores = await api(page, 'GET', '/stores');
  ctx.storeId = stores.body.data[0].id;

  const cats = await api(page, 'GET', '/product-categories');
  const shoes = cats.body.data.find((c) => c.code === 'shoes');

  // Its own product, stock and customer, so the figures asserted here are only ever
  // this test's doing and never whatever the shop happens to have sold today.
  const product = await api(page, 'POST', '/products', {
    body: {
      product_code: `${MARK}-${Date.now()}`, model_name: 'debt flow',
      category_id: shoes.id, default_selling_price: 300, net_price: 100,
    },
  });
  expect(product.status, JSON.stringify(product.body)).toBe(201);
  ctx.productId = product.body.data.id;

  const color = await api(page, 'POST', `/products/${ctx.productId}/colors`, {
    body: { color_name: 'Debt Flow' },
  });

  // Three sizes for three sales: paid in full (D1), part-paid (D2), and voided (D5).
  // Two left D5 with nothing to ring and skipping itself every run, which reads as a
  // pass and proves nothing.
  for (const size of ['40', '41', '42']) {
    const v = await api(page, 'POST', `/products/${ctx.productId}/variants`, {
      body: { product_color_id: color.body.data.id, size_eu: size },
    });
    const stock = await api(page, 'POST', '/inventory/manual', {
      body: { variant_id: v.body.data.id, store_id: ctx.storeId, cost: 100, quantity: 1 },
    });
    expect(stock.status, JSON.stringify(stock.body)).toBe(201);
  }

  const customer = await api(page, 'POST', '/customers', {
    body: { name: RUN, phone: `0101${Date.now()}`.slice(0, 15) },
  });
  ctx.customerId = customer.body.data?.id;

  await page.close();
});

test.afterAll(async ({ browser }) => {
  const page = await browser.newPage({ storageState: 'e2e/.auth/admin.json' });
  await page.goto('http://localhost:5173/');
  for (const id of ctx.saleIds) {
    await api(page, 'POST', `/sales/${id}/void`, { body: { reason: 'test cleanup' } }).catch(() => {});
  }
  // Take the customer with us. Voided sales do not block the delete, and leaving a
  // trail of debtors behind is how the next run ends up searching an ambiguous book.
  if (ctx.customerId) await api(page, 'DELETE', `/customers/${ctx.customerId}`).catch(() => {});
  await page.close();
});

/** Open this customer's profile from the customers page. */
async function openProfile(page) {
  await page.goto('/customers');
  await page.getByTestId('customer-search').fill(RUN);
  // The row carries the name; clicking it opens the detail modal.
  await page.getByText(RUN).first().click({ timeout: 20_000 });
}

test('D1 · a customer who owes nothing says so, rather than saying nothing', async ({ page }) => {
  await page.goto('/');
  const inv = await api(page, 'GET', '/inventory', {
    params: { store_id: ctx.storeId, product_id: ctx.productId, status: 'in_stock' },
  });

  // Paid in full at the till.
  const sale = await api(page, 'POST', '/sales', {
    body: {
      store_id: ctx.storeId,
      customer_id: ctx.customerId,
      items: [{ id: inv.body.data[0].id, sale_price: 300 }],
      payments: [{ amount: 300, payment_method: 'cash' }],
    },
  });
  expect(sale.status, JSON.stringify(sale.body)).toBe(201);
  ctx.saleIds.push(sale.body.data.id);

  await openProfile(page);

  // "Nothing owed" is stated, not implied by an absent warning. A blank space cannot
  // be told apart from a screen that failed to load the figure.
  await expect(page.getByTestId('customer-settled')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('customer-owes')).toHaveCount(0);
  await expect(page.getByTestId('sale-due')).toHaveCount(0);
});

test('D2 · a part-paid sale shows the debt on the profile, and which sale is short', async ({ page }) => {
  await page.goto('/');
  const inv = await api(page, 'GET', '/inventory', {
    params: { store_id: ctx.storeId, product_id: ctx.productId, status: 'in_stock' },
  });

  // 300 of goods, 100 handed over.
  const sale = await api(page, 'POST', '/sales', {
    body: {
      store_id: ctx.storeId,
      customer_id: ctx.customerId,
      items: [{ id: inv.body.data[0].id, sale_price: 300 }],
      payments: [{ amount: 100, payment_method: 'cash' }],
    },
  });
  expect(sale.status, JSON.stringify(sale.body)).toBe(201);
  ctx.saleIds.push(sale.body.data.id);

  await openProfile(page);

  const owes = page.getByTestId('customer-owes');
  await expect(owes).toBeVisible({ timeout: 20_000 });
  await expect(owes).toContainText('200');

  // Exactly one of the two sales is short, and it is the one that is short.
  const due = page.getByTestId('sale-due');
  await expect(due).toHaveCount(1);
  await expect(due).toContainText('200');
  // A part-payment reads as a part-payment. 100 paid of 300 is not "unpaid".
  await expect(due).toContainText('100');

  await shot(page, 'customer-owes');
});

test('D3 · the profile and the POS never quote different debt', async ({ page }) => {
  // The failure this guards against is the one the supplier side already had: two
  // screens each doing their own arithmetic and disagreeing about the same person.
  // They share a util now, and this is what says so.
  await page.goto('/');

  const pos = await api(page, 'GET', `/sales/customer-balance/${ctx.customerId}`);
  const profile = await api(page, 'GET', `/customers/${ctx.customerId}`);

  expect(pos.body.data.outstanding).toBe(200);
  expect(profile.body.data.balance.outstanding).toBe(pos.body.data.outstanding);
  expect(profile.body.data.balance.unpaid_count).toBe(pos.body.data.unpaid_count);
});

test('D4 · settling the balance clears it from the profile', async ({ page }) => {
  await page.goto('/');
  const owing = ctx.saleIds[ctx.saleIds.length - 1];

  await api(page, 'POST', `/sales/${owing}/payments`, {
    body: { amount: 200, payment_method: 'cash' },
  });

  const profile = await api(page, 'GET', `/customers/${ctx.customerId}`);
  expect(profile.body.data.balance.outstanding).toBe(0);
  expect(profile.body.data.balance.unpaid_count).toBe(0);

  await openProfile(page);
  await expect(page.getByTestId('customer-settled')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('customer-owes')).toHaveCount(0);
});

test('D5 · a voided sale is not a debt', async ({ page }) => {
  await page.goto('/');
  const inv = await api(page, 'GET', '/inventory', {
    params: { store_id: ctx.storeId, product_id: ctx.productId, status: 'in_stock' },
  });
  expect(inv.body.data.length, 'the fixture must leave stock for this sale').toBeGreaterThan(0);

  const sale = await api(page, 'POST', '/sales', {
    body: {
      store_id: ctx.storeId,
      customer_id: ctx.customerId,
      items: [{ id: inv.body.data[0].id, sale_price: 300 }],
      payments: [],
    },
  });
  expect(sale.status, JSON.stringify(sale.body)).toBe(201);
  const saleId = sale.body.data.id;

  let profile = await api(page, 'GET', `/customers/${ctx.customerId}`);
  expect(profile.body.data.balance.outstanding).toBe(300);

  // Voiding is not payment, but it does mean the sale never happened — so the debt
  // goes with it rather than hanging over someone for goods they never took.
  await api(page, 'POST', `/sales/${saleId}/void`, { body: { reason: 'e2e void' } });

  profile = await api(page, 'GET', `/customers/${ctx.customerId}`);
  expect(profile.body.data.balance.outstanding).toBe(0);
});

/** Put one more pair on the shelf, so a test that needs to sell has something to sell. */
async function restock(page) {
  const variants = await api(page, 'GET', `/products/${ctx.productId}/variants`);
  const v = variants.body.data[0];
  const stock = await api(page, 'POST', '/inventory/manual', {
    body: { variant_id: v.id, store_id: ctx.storeId, cost: 100, quantity: 1 },
  });
  expect(stock.status, JSON.stringify(stock.body)).toBe(201);
  const inv = await api(page, 'GET', '/inventory', {
    params: { store_id: ctx.storeId, product_id: ctx.productId, status: 'in_stock' },
  });
  return inv.body.data[0];
}

test('D6 \u00b7 the customer book says who owes, without opening anyone', async ({ page }) => {
  await page.goto('/');
  const item = await restock(page);

  // Straight onto the account: nothing handed over.
  const sale = await api(page, 'POST', '/sales', {
    body: {
      store_id: ctx.storeId,
      customer_id: ctx.customerId,
      items: [{ id: item.id, sale_price: 300 }],
      payments: [],
    },
  });
  expect(sale.status, JSON.stringify(sale.body)).toBe(201);
  ctx.saleIds.push(sale.body.data.id);

  // THE LIST ITSELF CARRIES THE FIGURE. Asking the list endpoint rather than the
  // profile is the point: finding the debtors must not mean opening every profile.
  const list = await api(page, 'GET', '/customers', { params: { search: RUN, page: '1' } });
  const row = (list.body.data || []).find((c) => c.id === ctx.customerId);
  expect(row, 'the customer should be in the book').toBeTruthy();
  expect(Number(row.outstanding)).toBe(300);

  // And it agrees with the profile, which is the whole reason both read one util.
  const profile = await api(page, 'GET', `/customers/${ctx.customerId}`);
  expect(Number(row.outstanding)).toBe(profile.body.data.balance.outstanding);

  // On screen, in the row, without opening anything.
  await page.goto('/customers');
  await page.getByTestId('customer-search').fill(RUN);
  const owed = page.getByTestId('customer-row-owes').first();
  await expect(owed).toBeVisible({ timeout: 20_000 });
  await expect(owed).toContainText('300');

  await shot(page, 'customer-book-owes');
});

test('D7 \u00b7 the dashboard reports what customers owe, instead of never mentioning it', async ({ page }) => {
  // This insight existed but had never once appeared: it read the figure one level
  // above where metrics live, and nothing computed the figure in the first place, so
  // the test was `undefined > 0`. Both halves are asserted here.
  await page.goto('/');

  // /reports/dashboard, not /reports/dashboard-admin: the two are different service
  // methods and only this one returns the metrics block the insight reads.
  const stats = await api(page, 'GET', '/reports/dashboard');
  expect(stats.status, JSON.stringify(stats.body)).toBe(200);

  const owed = stats.body.data?.metrics?.customer_credit_outstanding;
  expect(owed, 'the metric must exist, not be undefined').toBeDefined();
  expect(Number(owed)).toBeGreaterThanOrEqual(300);

  const insights = await api(page, 'GET', '/reports/insights');
  expect(insights.status).toBe(200);
  // The endpoint answers { range, insights: [...] }, not a bare array.
  const credit = (insights.body.data?.insights || []).find((i) => i.key === 'customer_credit');
  expect(credit, 'the customers-owe insight should now actually fire').toBeTruthy();
  expect(credit.title).toMatch(/owed by customers/i);
});
