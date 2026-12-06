import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createApp } from '../server.mjs';
import { openStore, seed } from '../store.mjs';

const password = 'Demo-validation-only';
async function fixture(t) {
  const db = openStore(':memory:');
  seed(db, { adminPassword: password, demo: true });
  const server = createApp(db, { demo: true }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port;

  async function request(path, { body, cookie, origin = base, expected = 200 } = {}) {
    const response = await fetch(base + '/api' + path, { method: body === undefined ? 'GET' : 'POST',
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json', Origin: origin }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    assert.equal(response.status, expected, path + ' ' + await response.clone().text());
    return { response, data: response.headers.get('content-type').startsWith('image/') ? await response.arrayBuffer() : await response.json() };
  }
  const get = (path, cookie, expected) => request(path, { cookie, expected }).then(result => result.data);
  const post = (path, body, cookie, expected) => request(path, { body, cookie, expected }).then(result => result.data);
  const login = async (username, secret = password) => {
    const { response } = await request('/login', { body: { username, password: secret } });
    assert.match(response.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
    return response.headers.get('set-cookie').split(';')[0];
  };
  return { request, get, post, login };
}

test('staff open a QR visit, guests can retry once, and owners close only the current paid total', async t => {
  const { get, post, login } = await fixture(t);
  const staff = await login('juniper.staff');
  const owner = await login('juniper.owner');
  const state = await get('/workspace', staff);
  const table = state.floor[0];
  const dish = state.menu[0];
  const tableApi = '/table/' + table.token;
  assert.equal((await get(tableApi)).active, false);
  await post('/tables/' + table.id + '/open', {}, staff);
  const active = (await get('/workspace', staff)).floor[0];
  const publicMenu = await get(tableApi);
  assert.equal(publicMenu.active, true);
  assert.equal(publicMenu.code, undefined);
  const png = await get('/tables/' + table.id + '/qr', staff);
  assert.equal(Buffer.from(png).subarray(1, 4).toString(), 'PNG');

  const order = { requestId: randomUUID(), code: active.code, items: [{ dishId: dish.id, version: dish.version, quantity: 2, choices: [1] }] };
  assert.equal((await post(tableApi, { ...order, code: 'WRONG' }, undefined, 403)).error, 'badTableCode');
  const changedMenu = { ...order, items: [{ ...order.items[0], version: 'stale' }] };
  assert.equal((await post(tableApi, changedMenu, undefined, 409)).error, 'menuChanged');
  const result = await post(tableApi, order);
  assert.equal(result.total, 2950);
  const retry = await post(tableApi, order);
  assert.equal(result.token, retry.token);
  const stale = { visitId: active.visit_id, version: active.version, total: 0 };
  assert.equal((await post('/tables/' + table.id + '/close', stale, owner, 409)).error, 'billChanged');
  const line = result.lines[0];
  assert.equal((await post('/lines/' + line.id + '/served', {}, staff, 409)).error, 'stateChanged');
  await post('/lines/' + line.id + '/ready', {}, staff);
  await post('/lines/' + line.id + '/served', {}, staff);
  const fresh = (await get('/workspace', staff)).floor[0];
  const payment = { visitId: fresh.visit_id, version: fresh.version, total: fresh.total };
  assert.equal((await post('/tables/' + table.id + '/close', payment, staff, 403)).error, 'forbidden');
  await post('/tables/' + table.id + '/close', payment, owner);
  assert.equal((await get('/status/' + result.token)).status, 'closed');
  assert.equal((await get('/manage', owner)).bills[0].total, 2950);
});

test('delivery coupon and fee are calculated on the server and scheduled pickup waits for release', async t => {
  const { get, post, login } = await fixture(t);
  const owner = await login('juniper.owner');
  const { menu } = await get('/menu/juniper');
  const items = [{ dishId: menu[0].id, version: menu[0].version, quantity: 3, choices: [0] }];
  const base = { requestId: randomUUID(), method: 'delivery', customer: 'Test customer', phone: '555-0100',
    address: '100 Demo Avenue', items, coupon: 'JUNIPER10' };
  const order = await post('/menu/juniper', base);
  assert.equal(order.status, 'pending');
  assert.equal(order.discount, 405);
  assert.equal(order.address, undefined);
  assert.equal((await post('/lines/' + order.lines[0].id + '/ready', {}, owner, 404)).error, 'notFound');
  await post('/orders/' + order.reference + '/accept', { minutes: 25, band: 0 }, owner);
  const accepted = await get('/status/' + order.token);
  assert.equal(accepted.fee, 0);
  assert.equal(accepted.total, 3645);
  await post('/orders/' + order.reference + '/fee', { fee: 200 }, owner);
  assert.equal((await post('/orders/' + order.reference + '/close', { total: 3645 }, owner, 409)).error, 'billChanged');

  const scheduledAt = new Date(Date.now() + 2 * 60 * 60_000).toISOString();
  const pickup = await post('/menu/juniper', { ...base, coupon: '', method: 'pickup', requestId: randomUUID(), scheduledAt });
  await post('/orders/' + pickup.reference + '/accept', { minutes: 20 }, owner);
  assert.equal((await get('/status/' + pickup.token)).releaseAt, Date.parse(scheduledAt) - 20 * 60_000);
  await post('/lines/' + pickup.lines[0].id + '/ready', {}, owner, 404);
});

test('platform creates an isolated restaurant and an owner can manage its menu and notices', async t => {
  const { request, get, post, login } = await fixture(t);
  const platform = await login('admin');
  const other = await login('juniper.owner');
  const created = await post('/platform', { slug: 'harbor', name: 'Harbor Bistro', owner: { username: 'harbor.owner', password } }, platform);
  const owner = await login('harbor.owner');
  await post('/tables', { label: 'Bar' }, owner);
  const dish = { name: 'Fennel salad', category: 'Small plates', description: 'Lemon and herbs',
    allergens: '', price: 900, sale: 800, image: '', options: [], available: true };
  await post('/dishes', dish, owner);
  assert.equal((await get('/menu/harbor')).menu[0].sale, 800);
  const table = (await get('/workspace', owner)).floor[0];
  assert.equal((await get('/tables/' + table.id + '/qr', other, 404)).error, 'notFound');
  await post('/platform/' + created.id + '/subscription', { start: '2026-12', months: 2, monthly: 1400, paid: true }, platform);
  const notice = (await get('/manage', owner)).notices[0];
  assert.equal(notice.months, 2);
  await post('/notices/' + notice.id, {}, owner);
  assert.ok((await get('/manage', owner)).notices[0].seen_at);
  await request('/tables', { body: { label: 'Invalid' }, origin: 'https://unrelated.example', cookie: owner, expected: 403 });
});
