# Table Relay

Table Relay is a self-hosted ordering and service app for small restaurants. It has a mobile menu, a staff workspace, and a platform console. The interface is available in English, Italian, and Simplified Chinese.

| Area | What you can do |
| --- | --- |
| Dine-in | Open a table, print its permanent QR card, join with the current visit code, and order multiple rounds. Staff can take orders for the table directly. |
| Online | Take pickup or delivery orders, schedule pickup, accept or decline orders, apply coupons, and share a live status page. |
| Kitchen and pass | Filter dishes by category, group by ticket or dish, mark items ready and served, and enable an in-app alert. |
| Owner | Set menu prices, discounts, options, allergens, and image URLs. Manage tables, staff, ordering hours, delivery bands, bill history, and subscription notices. |
| Platform | Create restaurants and owner accounts, set ordering settings and themes, and record subscription periods and payments. |

## Run locally

Requires Node.js 24 or newer. The app uses one Node process and a local SQLite database.

```sh
npm ci
read -r -s ADMIN_PASSWORD
export ADMIN_PASSWORD
npm start
```

When prompted by `read`, enter a password of 12–128 characters. Open <http://127.0.0.1:8080/platform> and sign in as `admin` to create a restaurant and owner account. The owner signs in from `/desk`, adds dishes and tables in **Settings**, and uses **Floor → QR card** to get the first table link.

To start a fresh demo, use a separate database:

```sh
DEMO=1 DATA_FILE=./data/demo.sqlite npm start
```

The demo includes Juniper Canteen, a sample menu, and coupon `JUNIPER10`. Use `juniper.owner` or `juniper.staff`, with the `ADMIN_PASSWORD` entered when creating the demo database. From **Floor**, open table **01**, and use its QR card to open the guest menu on another device or browser tab. Enter the visit code, submit a dish, move it through **Kitchen → Pass**, then close the bill from **Bills** after payment. The public demo menu is at `/menu/juniper`.

## Hosting

| Environment variable | Purpose |
| --- | --- |
| `ADMIN_PASSWORD` | Initial platform password. Required for an empty database and when enabling demo seeding. |
| `HOST`, `PORT` | Bind address and port. Defaults are `127.0.0.1` and `8080`. |
| `DATA_FILE` | SQLite file path. Defaults to `./data/table-relay.sqlite`. |
| `PUBLIC_ORIGIN` | Public URL origin without a trailing slash. Set it to the HTTPS origin served by your reverse proxy so QR cards and session cookies use the right URL. |
| `DEMO` | Set to `1` to seed sample data and accounts into an empty demo restaurant. |

Use one process per database and store the database on a persistent local volume. Back it up with the SQLite backup command, or stop the server before copying the database. For a shared deployment, terminate TLS at your reverse proxy, set `PUBLIC_ORIGIN`, and leave demo mode disabled. Guests pay the restaurant directly. Staff confirm delivery fees using the configured bands. Notifications play in the open app.

## Checks

```sh
npm test
```

The API tests exercise a complete dine-in workflow, request retry and stale bill handling, delivery and scheduled pickup, and restaurant-level permissions.

## License

Copyright © 2026 Codercxz. See [LICENSE](LICENSE).
