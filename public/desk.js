import { date, money, t } from './locale.js';
import { staffOrder } from './guest.js';
import { settings } from './admin.js';
import { action, api, button, cents, empty, escape, failure, field, heading, main, modal, select, submit, theme, toast } from './ui.js';

const labels = order => order.table_label ? t('table') + ' ' + order.table_label : t(order.method) + ' #' + order.id;
const description = line => line.options.map(option => option.name).join(' · ');

export async function desk(user, page) {
  const owner = user.role === 'owner';
  const pages = owner ? ['floor', 'kitchen', 'pass', 'inbox', 'billing', 'manage'] : ['floor', 'kitchen', 'pass', 'inbox'];
  const section = pages.includes(page) ? page : 'floor';
  const categories = new Set();
  let category = '';
  let grouping = 'order';
  let workspace;
  let admin;
  let sound;
  let previous = new Set();
  let busy = 0;
  let revision = 0;
  let board;

  async function refresh(draw = true) {
    const current = ++revision;
    const next = await api('/workspace');
    if (current !== revision) return;
    workspace = next;
    theme(workspace.restaurant.theme);
    const incoming = new Set(workspace.orders.filter(order => order.status === 'pending'
      || (order.status === 'accepted' && order.release_at <= workspace.now
        && order.lines.some(line => line.state === (section === 'pass' ? 'ready' : 'queued')))).map(order => order.id));
    if (sound && [...incoming].some(value => !previous.has(value))) tone();
    previous = incoming;
    const count = workspace.orders.filter(order => order.status === 'pending').length;
    const banner = main.querySelector('.pending-banner');
    if (banner) {
      banner.hidden = !count;
      banner.textContent = count + ' · ' + t('newOnline');
    }
    if (draw && !busy && !document.querySelector('#dialog').open
      && !board.querySelector('form:focus-within, form[data-dirty]')) renderBoard();
  }

  function tone() {
    const oscillator = sound.createOscillator();
    const gain = sound.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.value = 660;
    oscillator.connect(gain);
    gain.connect(sound.destination);
    const now = sound.currentTime;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.16, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.38);
    oscillator.start(now);
    oscillator.stop(now + 0.4);
  }

  async function mutate(path, payload = {}) {
    busy++;
    try {
      await api(path, payload);
      toast(t('updated'));
    } finally {
      busy--;
      try {
        if (section === 'manage' || section === 'billing') admin = await api('/manage');
        await refresh(false);
      } finally {
        if (section !== 'manage') renderBoard();
      }
    }
  }

  const moneyOf = amount => escape(money(amount, workspace.restaurant.currency));
  const orderBase = order => '/orders/' + order.id + '/';

  function tableButtons(row) {
    return row.visit_id ? action('order', row.id, t('order'), 'primary') + action('qr', row.id, t('qr'))
      : action('open', row.id, t('openTable'), 'primary') + action('qr', row.id, t('qr'));
  }

  function floorPage() {
    if (!workspace.floor.length) return empty('noTables');
    return '<div class="table-grid">' + workspace.floor.map(row => '<article class="panel table-card">'
      + '<div class="table-card-head"><span class="status ' + (row.visit_id ? 'live' : '') + '">' + t(row.visit_id ? 'occupied' : 'free')
      + '</span><h2>' + escape(row.label) + '</h2></div>'
      + (row.visit_id ? '<div class="table-meta"><div><small>' + t('tableCode') + '</small><strong class="table-code">' + escape(row.code)
        + '</strong></div><div><small>' + t('total') + '</small><strong>' + moneyOf(row.total) + '</strong></div></div>' : '')
      + '<div class="row-actions">' + tableButtons(row) + '</div></article>').join('') + '</div>';
  }

  function queuePage() {
    const target = section === 'kitchen' ? 'queued' : 'ready';
    const advance = section === 'kitchen' ? 'ready' : 'served';
    const input = workspace.orders.filter(order => order.status === 'accepted' && order.release_at <= workspace.now)
      .flatMap(order => order.lines.filter(line => line.state === target).map(line => ({ order, line })));
    input.forEach(({ line }) => categories.add(line.category));
    const grouped = Map.groupBy(input.filter(({ line }) => !category || line.category === category),
      ({ order, line }) => grouping === 'dish' ? line.dish : labels(order) + (order.table_label ? ' · #' + order.id : ''));
    const toolbar = '<div class="toolbar"><div class="category-filter">'
      + [['', t('all')], ...[...categories].map(value => [value, value])].map(([value, name]) => '<button class="pill" type="button" data-action="category" data-value="'
        + escape(value) + '" aria-pressed="' + (value === category) + '">' + escape(name) + '</button>').join('') + '</div>'
      + select('grouping', '', [['order', t('byOrder')], ['dish', t('byDish')]], grouping) + '</div>';
    const cards = [...grouped.entries()].map(([key, entries]) => '<article class="panel queue-card"><div class="queue-head"><h2>' + escape(key)
      + '</h2><span>' + entries.reduce((count, { line }) => count + line.quantity, 0) + '</span></div>'
      + entries.map(({ order, line }) => '<div class="queue-line"><span class="qty">' + line.quantity + '</span><div><strong>'
        + escape(grouping === 'dish' ? labels(order) : line.dish) + '</strong><small>' + escape(description(line)) + '</small></div>'
        + action(advance, line.id, t(advance), 'primary') + '</div>').join('') + '</article>').join('');
    return toolbar + (cards ? '<div class="queue-grid">' + cards + '</div>' : empty('emptyQueue'));
  }

  function linesList(order, prices = false) {
    return '<ul class="cart-lines">' + order.lines.map(line => '<li><div><strong>' + line.quantity + ' × ' + escape(line.dish)
      + '</strong><small>' + escape(description(line)) + '</small></div><span>' + (prices ? moneyOf(line.price * line.quantity) : t(line.state))
      + '</span></li>').join('') + '</ul>';
  }

  function inboxPage() {
    const pending = workspace.orders.filter(order => order.status === 'pending');
    const orders = workspace.orders.filter(order => order.method !== 'table' && order.status === 'accepted');
    if (!pending.length && !orders.length) return empty('emptyInbox');
    return '<div class="queue-grid">' + [...pending, ...orders].map(order => '<article class="panel online-card">'
      + '<div class="queue-head"><h2>' + escape(labels(order)) + '</h2><span class="status live">' + t(order.status) + '</span></div>'
      + '<p>' + escape(order.customer) + ' · ' + escape(order.phone) + (order.address ? '<br>' + escape(order.address) : '') + '</p>'
      + (order.scheduled_at || order.eta_at ? '<small>' + t(order.scheduled_at ? 'scheduled' : 'estimate') + ' · ' + escape(date(order.eta_at ?? order.scheduled_at)) + '</small>' : '')
      + linesList(order, true) + '<div class="summary-row"><span>' + t('subtotal') + '</span><strong>' + moneyOf(order.subtotal) + '</strong></div>'
      + (order.discount ? '<div class="summary-row"><span>' + t('discount') + '</span><strong>−' + moneyOf(order.discount) + '</strong></div>' : '')
      + (order.status === 'accepted' && order.method === 'delivery' ? '<div class="summary-row"><span>' + t('fee') + '</span><strong>' + moneyOf(order.fee) + '</strong></div>' : '')
      + (order.status === 'accepted' ? '<div class="total"><span>' + t('total') + '</span><strong>' + moneyOf(order.total) + '</strong></div>' : '')
      + (order.status === 'pending' ? '<form data-accept="' + order.id + '" class="form-grid">'
        + field('minutes', t(order.scheduled_at ? 'prepMinutes' : 'minutes'), { type: 'number', min: 1, max: 240, value: 20, required: true })
        + (order.method === 'delivery' && workspace.restaurant.bands.length ? select('band', t('distanceBand'), workspace.restaurant.bands.map((band, index) =>
          [index, band.label + ' · ' + money(band.fee, workspace.restaurant.currency)]), 0) : '')
        + '<div class="row-actions">' + button(t('accept'), 'primary') + action('reject', order.id, t('reject')) + '</div></form>'
        : owner && order.method === 'delivery' ? action('fee', order.id, t('editFee')) : '') + '</article>').join('') + '</div>';
  }

  function billingPage() {
    const openBills = workspace.floor.filter(row => row.visit_id);
    const online = workspace.orders.filter(order => order.method !== 'table' && order.status === 'accepted');
    const cards = openBills.map(row => {
      const orders = workspace.orders.filter(order => order.visit_id === row.visit_id);
      return '<article class="panel online-card"><h2>' + t('table') + ' ' + escape(row.label) + '</h2>'
        + orders.map(order => linesList(order, true)).join('') + '<div class="total"><span>' + t('total') + '</span><strong>' + moneyOf(row.total)
        + '</strong></div>' + action('close-table', row.id, t('closeBill'), 'primary') + '</article>';
    }).concat(online.map(order => '<article class="panel online-card"><h2>' + escape(labels(order)) + '</h2><p>' + escape(order.customer)
      + '</p>' + linesList(order, true) + '<div class="total"><span>' + t('total') + '</span><strong>' + moneyOf(order.total) + '</strong></div>'
      + action('close-online', order.id, t('closeBill'), 'primary') + '</article>'));
    return '<h2 class="section-title">' + t('activeBills') + '</h2>'
      + (cards.length ? '<div class="queue-grid">' + cards.join('') + '</div>' : empty('noBills'))
      + '<h2 class="section-title">' + t('history') + '</h2>' + (admin.bills.length ? '<div class="panel history">'
        + admin.bills.map(bill => '<div><span>' + t(bill.method) + ' ' + escape(bill.label) + '</span><time>' + escape(date(bill.closedAt))
          + '</time><strong>' + moneyOf(bill.total) + '</strong></div>').join('') + '</div>' : empty('noBills'));
  }

  function confirmAction(title, message, handler) {
    modal(title, '<p>' + escape(message) + '</p><form class="row-actions">' + button(title, 'primary') + '</form>',
      dialog => submit(dialog.querySelector('form'), async () => { await handler(); dialog.close(); }));
  }

  function showQr(row) {
    const uri = '/table/' + row.token;
    const qr = '/api/tables/' + row.id + '/qr';
    modal(t('qr'), '<div class="print-card"><h3>' + escape(workspace.restaurant.name) + '</h3><img src="' + qr
      + '" alt="' + escape(t('qr')) + '"><strong>' + t('table') + ' ' + escape(row.label) + '</strong></div>'
      + '<div class="row-actions print-controls"><a class="btn quiet" href="' + qr + '" download="table-' + row.id + '.png">' + t('download')
      + '</a><a class="btn quiet" target="_blank" rel="noopener" href="' + uri + '">' + t('menu') + '</a>'
      + action('copy', '', t('copyLink')) + action('print', '', t('print'), 'primary') + '</div>', dialog => {
      dialog.querySelector('[data-action=print]').onclick = () => window.print();
      dialog.querySelector('[data-action=copy]').onclick = async () => {
        try {
          await navigator.clipboard.writeText(new URL(uri, location.origin).href);
          toast(t('copied'));
        } catch {
          modal(t('copyLink'), field('link', t('copyLink'), { value: new URL(uri, location.origin).href }),
            root => root.querySelector('input').select());
        }
      };
    });
  }

  async function handle(name, value) {
    const row = workspace.floor.find(table => table.id === Number(value));
    const order = workspace.orders.find(item => item.id === Number(value));
    if (name === 'category') { category = value; return renderBoard(); }
    if (name === 'qr') return showQr(row);
    if (name === 'open') return mutate('/tables/' + row.id + '/open');
    if (name === 'order') return staffOrder(row, workspace.menu, workspace.restaurant.currency, body => mutate('/tables/' + row.id + '/order', body));
    if (name === 'ready' || name === 'served') return mutate('/lines/' + value + '/' + name);
    if (name === 'reject') return confirmAction(t('reject'), labels(order), () => mutate(orderBase(order) + 'reject'));
    if (name === 'close-table') return confirmAction(t('closeBill'), t('billConfirm') + ' ' + money(row.total, workspace.restaurant.currency),
      () => mutate('/tables/' + row.id + '/close', { visitId: row.visit_id, version: row.version, total: row.total }));
    if (name === 'close-online') return confirmAction(t('closeBill'), t('billConfirm') + ' ' + money(order.total, workspace.restaurant.currency),
      () => mutate(orderBase(order) + 'close', { total: order.total }));
    if (name === 'fee') {
      return modal(t('editFee'), '<form class="form-grid">'
        + field('fee', t('fee'), { type: 'number', min: 0, step: '.01', value: order.fee / 100, required: true }) + button(t('save'), 'primary')
        + '</form>', dialog => submit(dialog.querySelector('form'), async form => {
        await mutate(orderBase(order) + 'fee', { fee: cents(form.get('fee')) });
        dialog.close();
      }));
    }
  }

  function renderBoard() {
    if (section === 'manage') return settings(board, admin, workspace, async (path, payload) => {
      await mutate(path, payload);
      renderBoard();
    });
    const page = { floor: floorPage, kitchen: queuePage, pass: queuePage, inbox: inboxPage, billing: billingPage }[section];
    board.innerHTML = page();
    board.querySelectorAll('[data-action]').forEach(button => {
      button.onclick = () => handle(button.dataset.action, button.dataset.value).catch(failure);
    });
    const group = board.querySelector('[name=grouping]');
    if (group) group.onchange = () => { grouping = group.value; renderBoard(); };
    board.querySelectorAll('form[data-accept]').forEach(form => {
      form.addEventListener('input', () => { form.dataset.dirty = '1'; });
      submit(form, values => mutate('/orders/' + form.dataset.accept + '/accept', {
        minutes: Number(values.get('minutes')), band: Number(values.get('band')),
      }));
    });
  }

  await refresh(false);
  if (section === 'manage' || section === 'billing') admin = await api('/manage');
  main.innerHTML = '<div class="workspace"><div class="desk-head"><span class="restaurant-label">' + escape(workspace.restaurant.name)
    + '</span><nav class="desk-nav" aria-label="' + t('workspace') + '">'
    + pages.map(page => '<a href="/desk/' + page + '" ' + (page === section ? 'aria-current="page"' : '') + '>' + t(page) + '</a>').join('')
    + '</nav></div><a class="pending-banner" href="/desk/inbox" hidden></a>'
    + heading(t(section), '', '<button type="button" class="btn quiet" id="sound">' + t('enableSound') + '</button>')
    + '<div id="board"></div></div>';
  board = main.querySelector('#board');
  const soundButton = main.querySelector('#sound');
  soundButton.onclick = async () => {
    if (sound) {
      await sound.close();
      sound = null;
      soundButton.textContent = t('enableSound');
    } else {
      sound = new AudioContext();
      await sound.resume();
      tone();
      soundButton.textContent = t('muteSound');
    }
  };
  await refresh();
  setInterval(() => {
    if (document.visibilityState === 'visible' || sound) refresh(section !== 'manage').catch(error => {
      if (error.message === 'signInRequired') location.assign('/desk');
    });
  }, 6_000);
}
