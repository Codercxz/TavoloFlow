import { defaultSettings, passwordHash, token } from './store.mjs';
import { id, integer, list, menu, object, publicRestaurant, requireThat, settingsOf, string } from './ordering.mjs';

export function addAccount(store, body, restaurantId, role) {
  const username = string(body.username, 60, 3).toLowerCase();
  requireThat(/^[a-z0-9][a-z0-9._-]+$/.test(username));
  requireThat(!store.get('SELECT id FROM accounts WHERE username = ?', username), 'usernameTaken', 409);
  const password = string(body.password, 128, 12);
  store.run('INSERT INTO accounts(username, password, role, restaurant_id) VALUES (?, ?, ?, ?)',
    username, passwordHash(password), role, restaurantId);
}

export function createRestaurant(store, body) {
  const slug = string(body.slug, 60, 2).toLowerCase();
  const name = string(body.name, 100, 1);
  requireThat(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug));
  return store.transaction(() => {
    requireThat(!store.get('SELECT id FROM restaurants WHERE slug = ?', slug), 'slugTaken', 409);
    const { lastInsertRowid } = store.run('INSERT INTO restaurants(slug, name, settings) VALUES (?, ?, ?)',
      slug, name, JSON.stringify(defaultSettings));
    addAccount(store, object(body.owner), lastInsertRowid, 'owner');
    return { id: lastInsertRowid, slug };
  });
}

function boolean(value) {
  requireThat(typeof value === 'boolean');
  return value;
}

export function saveSettings(store, restaurant, body) {
  const name = string(body.name, 100, 1);
  const timezone = string(body.timezone, 100, 1);
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone });
  } catch {
    requireThat(false, 'invalidTimezone');
  }
  const currency = string(body.currency, 3, 3);
  const theme = string(body.theme, 16, 1);
  requireThat(['USD', 'EUR', 'CNY', 'GBP', 'CAD', 'AUD', 'CHF'].includes(currency));
  requireThat(['blue', 'green', 'red', 'violet', 'orange'].includes(theme));
  const hours = list(body.hours, 28).map(period => {
    object(period);
    const day = integer(period.day, 0, 6);
    const start = string(period.start, 5, 5);
    const end = string(period.end, 5, 5);
    requireThat(/^([01]\d|2[0-3]):[0-5]\d$/.test(start) && /^(?:([01]\d|2[0-3]):[0-5]\d|24:00)$/.test(end) && start < end, 'invalidHours');
    return { day, start, end };
  });
  const bands = list(body.bands, 12).map(band => {
    object(band);
    return { label: string(band.label, 50, 1), fee: integer(band.fee, 0, 1_000_000), freeAbove: integer(band.freeAbove, 0, 1_000_000) };
  });

  return store.transaction(() => {
    const settings = settingsOf(restaurant);
    if (currency !== settings.currency) {
      requireThat(!store.get('SELECT id FROM orders WHERE restaurant_id = ? LIMIT 1', restaurant.id), 'currencyLocked', 409);
    }
    store.run('UPDATE restaurants SET name = ?, settings = ? WHERE id = ?', name, JSON.stringify({
      timezone, currency, theme, phone: string(body.phone, 40), dineIn: boolean(body.dineIn),
      pickup: boolean(body.pickup), delivery: boolean(body.delivery), scheduled: boolean(body.scheduled),
      leadMinutes: integer(body.leadMinutes, 15, 1440), minDelivery: integer(body.minDelivery, 0, 1_000_000), hours, bands,
    }), restaurant.id);
    return {};
  });
}

export function saveDish(store, restaurantId, body, dishId) {
  const name = string(body.name, 100, 1);
  const category = string(body.category, 60, 1);
  const description = string(body.description, 600);
  const allergens = string(body.allergens, 300);
  const price = integer(body.price, 1, 1_000_000);
  const sale = body.sale === null ? null : integer(body.sale, 1, price - 1);
  const image = string(body.image, 800);
  if (image) {
    const address = URL.parse(image);
    requireThat(address?.protocol === 'https:' && !address.username && !address.password, 'invalidImage');
  }
  const options = list(body.options, 8).map(group => {
    object(group);
    return { name: string(group.name, 60, 1), choices: list(group.choices, 20, 1).map(choice => {
      object(choice);
      return { name: string(choice.name, 60, 1), price: integer(choice.price, 0, 1_000_000) };
    }) };
  });
  const values = [name, category, description, allergens, image, price, sale, JSON.stringify(options), Number(boolean(body.available))];
  if (dishId) {
    const { changes } = store.run(`UPDATE dishes SET name = ?, category = ?, description = ?, allergens = ?, image = ?,
      price = ?, sale = ?, options = ?, available = ? WHERE id = ? AND restaurant_id = ?`, ...values, dishId, restaurantId);
    requireThat(changes, 'notFound', 404);
  } else {
    store.run(`INSERT INTO dishes(name, category, description, allergens, image, price, sale, options, available, restaurant_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, ...values, restaurantId);
  }
  return {};
}

export function activeTable(store, restaurantId, tableId) {
  const table = store.get('SELECT * FROM restaurant_tables WHERE id = ? AND restaurant_id = ? AND archived = 0', tableId, restaurantId);
  requireThat(table, 'notFound', 404);
  return table;
}

export function addTable(store, restaurantId, body) {
  const label = string(body.label, 35, 1);
  const existing = store.get('SELECT id, archived FROM restaurant_tables WHERE restaurant_id = ? AND label = ?', restaurantId, label);
  if (existing) {
    requireThat(existing.archived, 'tableExists', 409);
    store.run('UPDATE restaurant_tables SET archived = 0 WHERE id = ?', existing.id);
  } else {
    store.run('INSERT INTO restaurant_tables(restaurant_id, label, token) VALUES (?, ?, ?)', restaurantId, label, token(15));
  }
  return {};
}

export function archiveTable(store, table) {
  return store.transaction(() => {
    requireThat(!store.get('SELECT id FROM visits WHERE table_id = ? AND closed_at IS NULL', table.id), 'tableOccupied', 409);
    store.run('UPDATE restaurant_tables SET archived = 1 WHERE id = ?', table.id);
    return {};
  });
}

export function saveCoupon(store, restaurantId, body) {
  const code = string(body.code, 30, 2).toUpperCase();
  requireThat(/^[A-Z0-9_-]+$/.test(code));
  const percent = integer(body.percent, 0, 100);
  if (percent === 0) {
    store.run('DELETE FROM coupons WHERE restaurant_id = ? AND code = ?', restaurantId, code);
  } else {
    store.run(`INSERT INTO coupons(restaurant_id, code, percent) VALUES (?, ?, ?)
      ON CONFLICT (restaurant_id, code) DO UPDATE SET percent = excluded.percent`, restaurantId, code, percent);
  }
  return {};
}

export function closedBills(store, restaurantId) {
  return store.all(`SELECT 'table' AS method, v.id, t.label, v.total, v.closed_at AS closedAt
    FROM visits v JOIN restaurant_tables t ON t.id = v.table_id WHERE t.restaurant_id = ? AND v.closed_at IS NOT NULL
    UNION ALL
    SELECT method, id, customer AS label, subtotal - discount + fee AS total, closed_at AS closedAt
    FROM orders WHERE restaurant_id = ? AND status = 'closed' AND method <> 'table'
    ORDER BY closedAt DESC LIMIT 100`, restaurantId, restaurantId);
}

export function restaurantAdminData(store, restaurant) {
  return {
    restaurant: publicRestaurant(restaurant),
    dishes: menu(store, restaurant.id, true),
    coupons: store.all('SELECT code, percent FROM coupons WHERE restaurant_id = ? ORDER BY code', restaurant.id),
    staff: store.all("SELECT id, username FROM accounts WHERE restaurant_id = ? AND role = 'staff' ORDER BY username", restaurant.id),
    bills: closedBills(store, restaurant.id),
    notices: store.all('SELECT * FROM subscription_payments WHERE restaurant_id = ? ORDER BY start_month DESC LIMIT 36', restaurant.id),
  };
}

export function saveSubscription(store, restaurant, body) {
  const start = string(body.start, 7, 7);
  requireThat(/^20\d\d-(0[1-9]|1[0-2])$/.test(start));
  const months = integer(body.months, 1, 36);
  const monthly = integer(body.monthly, 0, 1_000_000);
  const paid = boolean(body.paid);
  store.run(`INSERT INTO subscription_payments(restaurant_id, start_month, months, monthly_fee, paid_at)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT (restaurant_id, start_month) DO UPDATE SET
    months = excluded.months, monthly_fee = excluded.monthly_fee, paid_at = excluded.paid_at, seen_at = NULL`,
  restaurant.id, start, months, monthly, paid ? Date.now() : null);
  return {};
}

export function acknowledgeSubscription(store, restaurant, value) {
  const { changes } = store.run('UPDATE subscription_payments SET seen_at = ? WHERE id = ? AND restaurant_id = ?',
    Date.now(), id(value), restaurant.id);
  requireThat(changes, 'notFound', 404);
  return {};
}
