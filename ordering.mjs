import { createHash } from 'node:crypto';
import { token } from './store.mjs';

export class RequestError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

export function requireThat(condition, code = 'invalidInput', status = 400) {
  if (!condition) throw new RequestError(status, code);
}

export function string(value, max, min = 0) {
  requireThat(typeof value === 'string');
  const result = value.trim();
  requireThat(result.length >= min && result.length <= max);
  return result;
}

export function integer(value, min, max) {
  requireThat(Number.isSafeInteger(value) && value >= min && value <= max);
  return value;
}

export function id(value) {
  return integer(Number(value), 1, Number.MAX_SAFE_INTEGER);
}

export function list(value, max, min = 0) {
  requireThat(Array.isArray(value) && value.length >= min && value.length <= max);
  return value;
}

export function object(value) {
  requireThat(value && typeof value === 'object' && !Array.isArray(value));
  return value;
}

export const settingsOf = restaurant => JSON.parse(restaurant.settings);

export function orderHoursOpen(hours, timezone, timestamp) {
  if (!hours.length) return true;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(timestamp);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const day = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(values.weekday);
  const time = values.hour + ':' + values.minute;
  return hours.some(period => period.day === day && period.start <= time && time < period.end);
}

function menuVersion(dish) {
  return createHash('sha256').update(JSON.stringify([
    dish.name, dish.category, dish.allergens, dish.price, dish.sale, dish.options,
  ])).digest('base64url');
}

export function menu(store, restaurantId, full = false) {
  const rows = store.all(`SELECT id, name, category, description, allergens, image, price, sale, options, available
    FROM dishes WHERE restaurant_id = ? AND (available = 1 OR ? = 1) ORDER BY id`, restaurantId, Number(full));
  return rows.map(dish => ({
    ...dish, version: menuVersion(dish), options: JSON.parse(dish.options), available: Boolean(dish.available),
  }));
}

export function publicRestaurant(restaurant) {
  const { currency, timezone, phone, theme, dineIn, pickup, delivery, scheduled, leadMinutes, minDelivery, hours, bands } = settingsOf(restaurant);
  return { name: restaurant.name, slug: restaurant.slug, currency, timezone, phone, theme, dineIn, pickup, delivery, scheduled, leadMinutes, minDelivery, hours, bands };
}

function orderLines(store, orderId) {
  return store.all('SELECT id, dish, category, options, quantity, price, state FROM order_lines WHERE order_id = ? ORDER BY id', orderId)
    .map(line => ({ ...line, options: JSON.parse(line.options) }));
}

export function publicReceipt(store, order, restaurant) {
  return {
    token: order.token, reference: order.id, method: order.method, status: order.status,
    scheduledAt: order.scheduled_at, etaAt: order.eta_at, releaseAt: order.release_at, subtotal: order.subtotal,
    discount: order.discount, fee: order.fee, total: order.subtotal - order.discount + order.fee,
    currency: settingsOf(restaurant).currency, lines: orderLines(store, order.id),
  };
}

function priceCart(store, restaurantId, items) {
  return list(items, 60, 1).map(item => {
    object(item);
    const dish = store.get('SELECT * FROM dishes WHERE id = ? AND restaurant_id = ? AND available = 1', id(item.dishId), restaurantId);
    requireThat(dish, 'dishUnavailable', 409);
    requireThat(item.version === menuVersion(dish), 'menuChanged', 409);
    const quantity = integer(item.quantity, 1, 30);
    const groups = JSON.parse(dish.options);
    const selection = list(item.choices, groups.length, groups.length);
    const choices = groups.map((group, index) => {
      const choice = group.choices[integer(selection[index], 0, group.choices.length - 1)];
      return { group: group.name, name: choice.name, price: choice.price };
    });
    const price = (dish.sale ?? dish.price) + choices.reduce((total, choice) => total + choice.price, 0);
    return { dish: dish.name, category: dish.category, quantity, choices, price };
  });
}

export function createOrder(store, restaurant, body, { table, staff = false } = {}) {
  const requestId = string(body.requestId, 64, 16);
  requireThat(/^[a-zA-Z0-9_-]+$/.test(requestId));
  const method = table ? 'table' : body.method;
  const now = Date.now();
  return store.transaction(() => {
    const settings = settingsOf(restaurant);
    const visit = table ? store.get('SELECT * FROM visits WHERE table_id = ? AND closed_at IS NULL', table.id) : null;
    if (table) {
      requireThat(visit, 'tableClosed', 409);
      requireThat(staff || string(body.code, 16).toUpperCase() === visit.code, 'badTableCode', 403);
    }
    const existing = store.get('SELECT * FROM orders WHERE restaurant_id = ? AND request_id = ?', restaurant.id, requestId);
    if (existing) {
      requireThat(existing.method === method && existing.visit_id === (visit?.id ?? null), 'requestConflict', 409);
      return publicReceipt(store, existing, restaurant);
    }

    let scheduled = null;
    let customer = '';
    let phone = '';
    let address = '';
    if (table) {
      requireThat(staff || settings.dineIn, 'dineInPaused', 409);
    } else {
      requireThat(method === 'pickup' || method === 'delivery');
      requireThat(settings[method], 'orderingPaused', 409);
      customer = string(body.customer, 100, 1);
      phone = string(body.phone, 40, 5);
      if (method === 'delivery') address = string(body.address, 300, 5);
      if (body.scheduledAt) {
        requireThat(method === 'pickup' && settings.scheduled, 'scheduleUnavailable', 409);
        scheduled = Date.parse(string(body.scheduledAt, 40, 1));
        requireThat(Number.isFinite(scheduled) && scheduled >= now + settings.leadMinutes * 60_000
          && scheduled <= now + 14 * 86_400_000, 'scheduleRange', 409);
      }
      requireThat(orderHoursOpen(settings.hours, settings.timezone, scheduled ?? now), 'outsideHours', 409);
    }

    const lines = priceCart(store, restaurant.id, body.items);
    const subtotal = lines.reduce((total, line) => total + line.price * line.quantity, 0);
    let discount = 0;
    if (!table && body.coupon) {
      const coupon = store.get('SELECT percent FROM coupons WHERE restaurant_id = ? AND code = ?', restaurant.id, string(body.coupon, 30).toUpperCase());
      requireThat(coupon, 'invalidCoupon', 409);
      discount = Math.floor(subtotal * coupon.percent / 100);
    }
    if (method === 'delivery') requireThat(subtotal - discount >= settings.minDelivery, 'deliveryMinimum', 409);

    const inserted = store.run(`INSERT INTO orders
      (restaurant_id, visit_id, method, status, token, request_id, created_at, scheduled_at, release_at, customer, phone, address, subtotal, discount)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    restaurant.id, visit?.id ?? null, method, table ? 'accepted' : 'pending', token(), requestId, now, scheduled, table ? now : null,
    customer, phone, address, subtotal, discount);
    const orderId = inserted.lastInsertRowid;
    for (const line of lines) {
      store.run('INSERT INTO order_lines(order_id, dish, category, options, quantity, price) VALUES (?, ?, ?, ?, ?, ?)',
        orderId, line.dish, line.category, JSON.stringify(line.choices), line.quantity, line.price);
    }
    if (visit) store.run('UPDATE visits SET version = version + 1 WHERE id = ?', visit.id);
    return publicReceipt(store, store.get('SELECT * FROM orders WHERE id = ?', orderId), restaurant);
  });
}

export function ordersForStaff(store, restaurantId) {
  const rows = store.all(`SELECT o.*, t.label AS table_label FROM orders o
    LEFT JOIN visits v ON v.id = o.visit_id LEFT JOIN restaurant_tables t ON t.id = v.table_id
    WHERE o.restaurant_id = ? AND o.status IN ('pending', 'accepted') ORDER BY o.id`, restaurantId);
  return rows.map(({ request_id, restaurant_id, token, ...row }) => ({
    ...row, total: row.subtotal - row.discount + row.fee, lines: orderLines(store, row.id),
  }));
}

export function changeLine(store, restaurantId, lineId, state) {
  requireThat(state === 'ready' || state === 'served');
  return store.transaction(() => {
    const line = store.get(`SELECT l.state FROM order_lines l JOIN orders o ON o.id = l.order_id
      WHERE l.id = ? AND o.restaurant_id = ? AND o.status = 'accepted' AND o.release_at <= ?`, lineId, restaurantId, Date.now());
    requireThat(line, 'notFound', 404);
    if (line.state === state) return {};
    requireThat(line.state === (state === 'ready' ? 'queued' : 'ready'), 'stateChanged', 409);
    store.run('UPDATE order_lines SET state = ? WHERE id = ?', state, lineId);
    return {};
  });
}

export function changeOnlineOrder(store, restaurant, orderId, action, body) {
  return store.transaction(() => {
    const order = store.get("SELECT * FROM orders WHERE id = ? AND restaurant_id = ? AND method <> 'table'", orderId, restaurant.id);
    requireThat(order, 'notFound', 404);
    if (action === 'reject') {
      requireThat(order.status === 'pending', 'stateChanged', 409);
      store.run("UPDATE orders SET status = 'rejected' WHERE id = ?", order.id);
      return {};
    }
    const settings = settingsOf(restaurant);
    const now = Date.now();
    if (action === 'accept') {
      requireThat(order.status === 'pending', 'stateChanged', 409);
      const minutes = integer(body.minutes, 1, 240);
      const eta = order.scheduled_at ? Math.max(order.scheduled_at, now + minutes * 60_000) : now + minutes * 60_000;
      const release = order.scheduled_at ? Math.max(now, order.scheduled_at - minutes * 60_000) : now;
      let fee = 0;
      if (order.method === 'delivery' && settings.bands.length) {
        const band = settings.bands[integer(body.band, 0, settings.bands.length - 1)];
        fee = band.freeAbove && order.subtotal - order.discount >= band.freeAbove ? 0 : band.fee;
      }
      store.run("UPDATE orders SET status = 'accepted', release_at = ?, eta_at = ?, fee = ? WHERE id = ?", release, eta, fee, order.id);
      return {};
    }

    requireThat(order.status === 'accepted', 'stateChanged', 409);
    if (action === 'fee') {
      requireThat(order.method === 'delivery');
      store.run('UPDATE orders SET fee = ? WHERE id = ?', integer(body.fee, 0, 1_000_000), order.id);
      return {};
    }

    requireThat(action === 'close');
    requireThat(order.subtotal - order.discount + order.fee === integer(body.total, 0, Number.MAX_SAFE_INTEGER), 'billChanged', 409);
    requireThat(!store.get("SELECT id FROM order_lines WHERE order_id = ? AND state <> 'served' LIMIT 1", order.id), 'unservedItems', 409);
    store.run("UPDATE orders SET status = 'closed', closed_at = ? WHERE id = ?", now, order.id);
    return {};
  });
}

export function floor(store, restaurantId) {
  return store.all(`SELECT t.id, t.label, t.token, t.archived, v.id AS visit_id, v.code, v.version,
    v.opened_at, COALESCE((SELECT SUM(o.subtotal) FROM orders o WHERE o.visit_id = v.id), 0) AS total
    FROM restaurant_tables t LEFT JOIN visits v ON v.table_id = t.id AND v.closed_at IS NULL
    WHERE t.restaurant_id = ? ORDER BY t.id`, restaurantId);
}

export function closeVisit(store, table, body) {
  return store.transaction(() => {
    const visit = store.get('SELECT id, version FROM visits WHERE table_id = ? AND closed_at IS NULL', table.id);
    requireThat(visit && visit.id === id(body.visitId) && visit.version === integer(body.version, 0, Number.MAX_SAFE_INTEGER), 'billChanged', 409);
    const total = store.get('SELECT COALESCE(SUM(subtotal), 0) AS total FROM orders WHERE visit_id = ?', visit.id).total;
    requireThat(total === integer(body.total, 0, Number.MAX_SAFE_INTEGER), 'billChanged', 409);
    requireThat(!store.get(`SELECT l.id FROM order_lines l JOIN orders o ON o.id = l.order_id
      WHERE o.visit_id = ? AND l.state <> 'served' LIMIT 1`, visit.id), 'unservedItems', 409);
    const now = Date.now();
    store.run('UPDATE visits SET closed_at = ?, total = ? WHERE id = ?', now, total, visit.id);
    store.run("UPDATE orders SET status = 'closed', closed_at = ? WHERE visit_id = ?", now, visit.id);
    return {};
  });
}
