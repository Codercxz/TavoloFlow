import { randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const token = (bytes = 24) => randomBytes(bytes).toString('base64url');
export const newCode = () => Array.from({ length: 4 }, () => '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'[randomInt(32)]).join('');

export function passwordHash(password, salt = token(16)) {
  return salt + ':' + scryptSync(password, salt, 64).toString('hex');
}

export function validPassword(password, hash) {
  return timingSafeEqual(Buffer.from(passwordHash(password, hash.split(':')[0])), Buffer.from(hash));
}

export const defaultSettings = {
  currency: 'USD',
  timezone: 'America/New_York',
  phone: '',
  theme: 'blue',
  dineIn: true,
  pickup: true,
  delivery: false,
  scheduled: true,
  leadMinutes: 45,
  minDelivery: 0,
  hours: [],
  bands: [],
};

export function openStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS restaurants (
      id INTEGER PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      settings TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL COLLATE NOCASE UNIQUE,
      password TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('platform', 'owner', 'staff')),
      restaurant_id INTEGER REFERENCES restaurants(id),
      CHECK ((role = 'platform' AND restaurant_id IS NULL) OR (role <> 'platform' AND restaurant_id IS NOT NULL))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sessions (
      digest TEXT PRIMARY KEY,
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS restaurant_tables (
      id INTEGER PRIMARY KEY,
      restaurant_id INTEGER NOT NULL REFERENCES restaurants(id),
      label TEXT NOT NULL,
      token TEXT NOT NULL UNIQUE,
      archived INTEGER NOT NULL DEFAULT 0,
      UNIQUE (restaurant_id, label)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS visits (
      id INTEGER PRIMARY KEY,
      table_id INTEGER NOT NULL REFERENCES restaurant_tables(id),
      code TEXT NOT NULL,
      opened_at INTEGER NOT NULL,
      closed_at INTEGER,
      total INTEGER,
      version INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS open_table_visit ON visits(table_id) WHERE closed_at IS NULL;
    CREATE TABLE IF NOT EXISTS dishes (
      id INTEGER PRIMARY KEY,
      restaurant_id INTEGER NOT NULL REFERENCES restaurants(id),
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      allergens TEXT NOT NULL,
      image TEXT NOT NULL,
      price INTEGER NOT NULL CHECK (price > 0),
      sale INTEGER CHECK (sale > 0 AND sale < price),
      options TEXT NOT NULL,
      available INTEGER NOT NULL CHECK (available IN (0, 1))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS coupons (
      restaurant_id INTEGER NOT NULL REFERENCES restaurants(id),
      code TEXT NOT NULL,
      percent INTEGER NOT NULL CHECK (percent BETWEEN 1 AND 100),
      PRIMARY KEY (restaurant_id, code)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS subscription_payments (
      id INTEGER PRIMARY KEY,
      restaurant_id INTEGER NOT NULL REFERENCES restaurants(id),
      start_month TEXT NOT NULL,
      months INTEGER NOT NULL CHECK (months BETWEEN 1 AND 36),
      monthly_fee INTEGER NOT NULL CHECK (monthly_fee >= 0),
      paid_at INTEGER,
      seen_at INTEGER,
      UNIQUE (restaurant_id, start_month)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY,
      restaurant_id INTEGER NOT NULL REFERENCES restaurants(id),
      visit_id INTEGER REFERENCES visits(id),
      method TEXT NOT NULL CHECK (method IN ('table', 'pickup', 'delivery')),
      status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'rejected', 'closed')),
      token TEXT NOT NULL UNIQUE,
      request_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      scheduled_at INTEGER,
      release_at INTEGER,
      eta_at INTEGER,
      closed_at INTEGER,
      customer TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      subtotal INTEGER NOT NULL,
      discount INTEGER NOT NULL DEFAULT 0,
      fee INTEGER NOT NULL DEFAULT 0,
      UNIQUE (restaurant_id, request_id),
      CHECK ((method = 'table') = (visit_id IS NOT NULL))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS restaurant_order_queue ON orders(restaurant_id, status, release_at);
    CREATE INDEX IF NOT EXISTS visit_orders ON orders(visit_id);
    CREATE TABLE IF NOT EXISTS order_lines (
      id INTEGER PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES orders(id),
      dish TEXT NOT NULL,
      category TEXT NOT NULL,
      options TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      price INTEGER NOT NULL CHECK (price > 0),
      state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'ready', 'served'))
    ) STRICT;
  `);

  return {
    get: (sql, ...params) => db.prepare(sql).get(...params),
    all: (sql, ...params) => db.prepare(sql).all(...params),
    run: (sql, ...params) => db.prepare(sql).run(...params),
    close: () => db.close(),
    transaction(action) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = action();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

export function seed(store, { adminPassword, demo = false }) {
  const { get, run } = store;
  store.transaction(() => {
    if (!get('SELECT id FROM accounts WHERE role = ?', 'platform')) {
      if (!adminPassword || adminPassword.length < 12 || adminPassword.length > 128) {
        throw new Error('Set ADMIN_PASSWORD to 12–128 characters when initializing an empty database.');
      }
      run('INSERT INTO accounts(username, password, role) VALUES (?, ?, ?)', 'admin', passwordHash(adminPassword), 'platform');
    }
    if (!demo || get('SELECT id FROM restaurants WHERE slug = ?', 'juniper')) return;

    const settings = { ...defaultSettings, phone: '+1 202 555 0114', delivery: true, minDelivery: 1500, bands: [
      { label: '0–3 km', fee: 300, freeAbove: 3500 },
      { label: '3–6 km', fee: 650, freeAbove: 6000 },
    ] };
    const { lastInsertRowid: restaurant } = run(
      'INSERT INTO restaurants(slug, name, settings) VALUES (?, ?, ?)', 'juniper', 'Juniper Canteen', JSON.stringify(settings),
    );

    for (const [username, role] of [['juniper.owner', 'owner'], ['juniper.staff', 'staff']]) {
      run('INSERT INTO accounts(username, password, role, restaurant_id) VALUES (?, ?, ?, ?)', username, passwordHash(adminPassword), role, restaurant);
    }
    for (const label of ['01', '02', '03', '04', 'Terrace']) {
      run('INSERT INTO restaurant_tables(restaurant_id, label, token) VALUES (?, ?, ?)', restaurant, label, token(12));
    }
    const spice = JSON.stringify([{ name: 'Heat', choices: [{ name: 'Mild', price: 0 }, { name: 'Chili crisp', price: 125 }] }]);
    const dishes = [
      ['Ginger rice bowl', 'Bowls', 'Roasted greens, pickled cucumber and sesame rice.', 'Sesame, soy', 1350, null, spice],
      ['Miso mushroom bowl', 'Bowls', 'King oyster mushrooms, miso glaze and brown rice.', 'Soy', 1550, 1400, spice],
      ['Crisp tofu bites', 'Small plates', 'Golden tofu with a tangy scallion dipping sauce.', 'Soy, wheat', 750, null, '[]'],
      ['Citrus slaw', 'Small plates', 'Cabbage, orange, mint and rice vinegar.', '', 650, null, '[]'],
      ['Yuzu soda', 'Drinks', 'Sparkling water with fragrant yuzu.', '', 450, null, '[]'],
      ['Cold barley tea', 'Drinks', 'Roasted barley, brewed and served over ice.', 'Barley', 350, null, '[]'],
    ];
    for (const dish of dishes) {
      run(`INSERT INTO dishes(restaurant_id, name, category, description, allergens, price, sale, options, image, available)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', 1)`, restaurant, ...dish);
    }
    run('INSERT INTO coupons VALUES (?, ?, ?)', restaurant, 'JUNIPER10', 10);
  });
}
