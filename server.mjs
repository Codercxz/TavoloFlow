import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { newCode, openStore, passwordHash, seed, token, validPassword } from './store.mjs';
import {
  RequestError, changeLine, changeOnlineOrder, closeVisit, createOrder, floor, id, menu,
  object, orderHoursOpen, ordersForStaff, publicReceipt, publicRestaurant, requireThat, settingsOf, string,
} from './ordering.mjs';
import {
  acknowledgeSubscription, activeTable, addAccount, addTable, archiveTable, createRestaurant, restaurantAdminData,
  saveCoupon, saveDish, saveSettings, saveSubscription,
} from './management.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const sessionDuration = 12 * 60 * 60 * 1000;
const securityHeaders = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' https: data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};
const publicFiles = new Map([
  ['/app.js', 'text/javascript; charset=utf-8'],
  ['/guest.js', 'text/javascript; charset=utf-8'],
  ['/desk.js', 'text/javascript; charset=utf-8'],
  ['/admin.js', 'text/javascript; charset=utf-8'],
  ['/ui.js', 'text/javascript; charset=utf-8'],
  ['/locale.js', 'text/javascript; charset=utf-8'],
  ['/styles.css', 'text/css; charset=utf-8'],
  ['/manifest.webmanifest', 'application/manifest+json'],
  ['/app-icon.png', 'image/png'],
  ['/sw.js', 'text/javascript; charset=utf-8'],
]);

function respond(response, status, type, data, extra = {}) {
  response.writeHead(status, { ...securityHeaders, 'Content-Type': type, 'Cache-Control': 'no-store', ...extra });
  response.end(data);
}

function json(response, status, data, extra) {
  respond(response, status, 'application/json; charset=utf-8', JSON.stringify(data), extra);
}

async function readBody(request) {
  requireThat(request.headers['content-type']?.split(';')[0] === 'application/json', 'jsonRequired', 415);
  const parts = [];
  let size = 0;
  for await (const part of request.iterator({ destroyOnReturn: false })) {
    size += part.length;
    if (size > 65_536) {
      request.resume();
      throw new RequestError(413, 'bodyTooLarge');
    }
    parts.push(part);
  }
  try {
    return object(JSON.parse(Buffer.concat(parts).toString('utf8')));
  } catch {
    throw new RequestError(400, 'invalidInput');
  }
}

function limitAttempts() {
  const attempts = new Map();
  return (key, limit) => {
    const now = Date.now();
    const entry = attempts.get(key);
    if (!entry || entry.until <= now) {
      if (attempts.size >= 10_000) {
        for (const [otherKey, value] of attempts) {
          if (value.until <= now) attempts.delete(otherKey);
        }
        requireThat(attempts.size < 10_000, 'tooManyRequests', 429);
      }
      attempts.set(key, { count: 1, until: now + 60_000 });
      return;
    }
    requireThat(++entry.count <= limit, 'tooManyRequests', 429);
  };
}

function sessionCookie(value, maxAge, secure) {
  return 'relay_session=' + value + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + maxAge + (secure ? '; Secure' : '');
}

export function createApp(store, { publicOrigin = '', demo = false } = {}) {
  const rate = limitAttempts();
  const dummyHash = passwordHash(token());

  function getUser(request) {
    const session = request.headers.cookie?.match(/(?:^|;\s*)relay_session=([a-zA-Z0-9_-]{43})(?:;|$)/)?.[1];
    if (!session) return {};
    const digest = hash(session);
    const user = store.get(`SELECT a.id, a.username, a.role, a.restaurant_id
      FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.digest = ? AND s.expires_at > ?`, digest, Date.now());
    return { digest, user };
  }

  const restaurantBy = (column, value) => {
    const restaurant = store.get('SELECT * FROM restaurants WHERE ' + column + ' = ?', value);
    requireThat(restaurant, 'notFound', 404);
    return restaurant;
  };
  const publicTable = value => {
    const table = store.get('SELECT * FROM restaurant_tables WHERE token = ? AND archived = 0', value);
    requireThat(table, 'notFound', 404);
    return table;
  };

  return createServer(async (request, response) => {
    try {
      const origin = publicOrigin || 'http://' + request.headers.host;
      const secure = origin.startsWith('https://');
      const path = new URL(request.url, 'http://localhost').pathname;
      const { method } = request;
      if (!path.startsWith('/api/')) {
        requireThat(method === 'GET', 'notFound', 404);
        if (publicFiles.has(path)) return respond(response, 200, publicFiles.get(path), readFileSync(new URL('./public' + path, import.meta.url)));
        requireThat(/^\/(?:$|(?:menu|table|track)\/[a-zA-Z0-9_-]+$|desk(?:\/[a-z-]+)?$|platform$)/.test(path), 'notFound', 404);
        return respond(response, 200, 'text/html; charset=utf-8', readFileSync(new URL('./public/index.html', import.meta.url)));
      }

      const segments = path.split('/').slice(2);
      const match = (...pattern) => pattern.length === segments.length && pattern.every((part, index) => part === '*' || part === segments[index]);
      const ip = request.socket.remoteAddress ?? 'local';
      if (method !== 'GET') requireThat(!request.headers.origin || request.headers.origin === origin, 'crossOrigin', 403);
      const { user, digest } = getUser(request);
      const get = method === 'GET';
      const post = method === 'POST';
      const send = data => json(response, 200, data);
      const body = () => readBody(request);

      if (get && match('session')) return send({ user: user ?? null, demo });
      if (post && match('login')) {
        rate('login:' + ip, 40);
        const input = await body();
        const username = string(input.username, 60, 1).toLowerCase();
        rate('account:' + username, 8);
        const password = string(input.password, 128, 1);
        const account = store.get('SELECT * FROM accounts WHERE username = ?', username);
        requireThat(validPassword(password, account?.password ?? dummyHash) && account, 'loginFailed', 401);
        const value = token(32);
        store.transaction(() => {
          store.run('DELETE FROM sessions WHERE expires_at <= ? OR digest = ?', Date.now(), digest ?? '');
          store.run('INSERT INTO sessions VALUES (?, ?, ?)', hash(value), account.id, Date.now() + sessionDuration);
        });
        return json(response, 200, { role: account.role }, { 'Set-Cookie': sessionCookie(value, sessionDuration / 1000, secure) });
      }
      if (post && match('logout')) {
        if (digest) store.run('DELETE FROM sessions WHERE digest = ?', digest);
        return json(response, 200, {}, { 'Set-Cookie': sessionCookie('', 0, secure) });
      }
      if (get && match('demo')) {
        requireThat(demo, 'notFound', 404);
        const restaurant = restaurantBy('slug', 'juniper');
        return send({ slug: restaurant.slug, table: store.get('SELECT token FROM restaurant_tables WHERE restaurant_id = ? AND archived = 0 ORDER BY id', restaurant.id)?.token ?? null });
      }

      if (match('menu', '*')) {
        const restaurant = restaurantBy('slug', segments[1]);
        if (get) {
          const settings = settingsOf(restaurant);
          return send({ restaurant: publicRestaurant(restaurant), menu: menu(store, restaurant.id), open: orderHoursOpen(settings.hours, settings.timezone, Date.now()) });
        }
        if (post) {
          rate('online:' + ip + ':' + restaurant.id, 40);
          const input = await body();
          return send(createOrder(store, restaurantBy('id', restaurant.id), input));
        }
      }
      if (match('table', '*')) {
        const table = publicTable(segments[1]);
        const restaurant = restaurantBy('id', table.restaurant_id);
        if (get) {
          const active = Boolean(store.get('SELECT id FROM visits WHERE table_id = ? AND closed_at IS NULL', table.id));
          return send({ restaurant: publicRestaurant(restaurant), menu: menu(store, restaurant.id), table: table.label, active });
        }
        if (post) {
          rate('table:' + ip + ':' + table.id, 12);
          const input = await body();
          return send(createOrder(store, restaurantBy('id', restaurant.id), input, { table: publicTable(segments[1]) }));
        }
      }
      if (get && match('status', '*')) {
        const order = store.get('SELECT * FROM orders WHERE token = ?', segments[1]);
        requireThat(order, 'notFound', 404);
        return send(publicReceipt(store, order, restaurantBy('id', order.restaurant_id)));
      }

      requireThat(user, 'signInRequired', 401);
      if (segments[0] === 'platform') {
        requireThat(user.role === 'platform', 'forbidden', 403);
        if (get && match('platform')) {
          return send({ restaurants: store.all('SELECT * FROM restaurants ORDER BY id').map(restaurant => ({
            id: restaurant.id, ...publicRestaurant(restaurant),
            notices: store.all('SELECT * FROM subscription_payments WHERE restaurant_id = ? ORDER BY start_month DESC LIMIT 36', restaurant.id),
          })) });
        }
        if (post && match('platform')) return send(createRestaurant(store, await body()));
        if (post && match('platform', '*', 'settings')) {
          const input = await body();
          return send(saveSettings(store, restaurantBy('id', id(segments[1])), input));
        }
        if (post && match('platform', '*', 'subscription')) {
          const input = await body();
          return send(saveSubscription(store, restaurantBy('id', id(segments[1])), input));
        }
        throw new RequestError(404, 'notFound');
      }

      requireThat(user.restaurant_id, 'forbidden', 403);
      const restaurantId = user.restaurant_id;
      const restaurant = () => restaurantBy('id', restaurantId);
      const table = () => activeTable(store, restaurantId, id(segments[1]));
      const owner = () => requireThat(user.role === 'owner', 'forbidden', 403);
      if (get && match('workspace')) {
        return send({ restaurant: publicRestaurant(restaurant()), floor: floor(store, restaurantId).filter(row => !row.archived),
          orders: ordersForStaff(store, restaurantId), menu: menu(store, restaurantId), now: Date.now(), role: user.role });
      }
      if (get && match('tables', '*', 'qr')) {
        const link = new URL('/table/' + table().token, origin).href;
        const png = await QRCode.toBuffer(link, { width: 480, margin: 3, errorCorrectionLevel: 'M' });
        return respond(response, 200, 'image/png', png);
      }
      if (post && match('tables', '*', 'open')) {
        store.transaction(() => {
          const target = table();
          if (!store.get('SELECT id FROM visits WHERE table_id = ? AND closed_at IS NULL', target.id)) {
            store.run('INSERT INTO visits(table_id, code, opened_at) VALUES (?, ?, ?)', target.id, newCode(), Date.now());
          }
        });
        return send({});
      }
      if (post && match('tables', '*', 'order')) {
        const input = await body();
        return send(createOrder(store, restaurant(), input, { table: table(), staff: true }));
      }
      if (post && match('lines', '*', '*')) return send(changeLine(store, restaurantId, id(segments[1]), segments[2]));
      if (post && match('orders', '*', '*')) {
        if (['fee', 'close'].includes(segments[2])) owner();
        const input = await body();
        return send(changeOnlineOrder(store, restaurant(), id(segments[1]), segments[2], input));
      }
      owner();
      if (get && match('manage')) return send(restaurantAdminData(store, restaurant()));
      if (post && match('settings')) {
        const input = await body();
        return send(saveSettings(store, restaurant(), input));
      }
      if (post && match('dishes')) return send(saveDish(store, restaurantId, await body()));
      if (post && match('dishes', '*')) return send(saveDish(store, restaurantId, await body(), id(segments[1])));
      if (post && match('coupons')) return send(saveCoupon(store, restaurantId, await body()));
      if (post && match('accounts')) {
        const input = await body();
        return send(store.transaction(() => {
          addAccount(store, input, restaurantId, 'staff');
          return {};
        }));
      }
      if (post && match('tables')) {
        const input = await body();
        return send(store.transaction(() => addTable(store, restaurantId, input)));
      }
      if (post && match('tables', '*', 'archive')) return send(archiveTable(store, table()));
      if (post && match('tables', '*', 'close')) {
        const input = await body();
        return send(closeVisit(store, table(), input));
      }
      if (post && match('notices', '*')) return send(acknowledgeSubscription(store, restaurant(), segments[1]));
      throw new RequestError(404, 'notFound');
    } catch (error) {
      if (error instanceof RequestError) {
        if (!response.destroyed) json(response, error.status, { error: error.message });
        return;
      }
      console.error(error);
      if (!response.destroyed) json(response, 500, { error: 'serverError' });
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { ADMIN_PASSWORD, DATA_FILE, DEMO, HOST, PORT, PUBLIC_ORIGIN } = process.env;
  if (PUBLIC_ORIGIN && (!/^https?:\/\//.test(PUBLIC_ORIGIN) || new URL(PUBLIC_ORIGIN).origin !== PUBLIC_ORIGIN)) {
    throw new Error('PUBLIC_ORIGIN must be an HTTP(S) origin without a trailing slash.');
  }
  if (DEMO === '1' && (!ADMIN_PASSWORD || ADMIN_PASSWORD.trim().length < 12 || ADMIN_PASSWORD.length > 128)) {
    throw new Error('Set ADMIN_PASSWORD to 12–128 characters to start the demo.');
  }
  const store = openStore(DATA_FILE || './data/table-relay.sqlite');
  seed(store, { adminPassword: ADMIN_PASSWORD?.trim(), demo: DEMO === '1' });
  createApp(store, { publicOrigin: PUBLIC_ORIGIN, demo: DEMO === '1' })
    .listen(Number(PORT ?? 8080), HOST ?? '127.0.0.1', function () {
      const address = this.address();
      console.log('Table Relay is listening on http://' + address.address + ':' + address.port);
    });
}
