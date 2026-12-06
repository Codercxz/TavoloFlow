import { money, t, week } from './locale.js';
import { action, api, button, cents, check, empty, escape, failure, field, heading, main, modal, select, submit, toast } from './ui.js';

const blankRow = name => '<p class="muted">' + t(name) + '</p>';
const rate = (name, label, value = '', required = true) => field(name, label, { type: 'number', min: 0, max: 10000, step: '.01', value, required });
const input = (name, label, value = '', required = true) => field(name, label, { value, required });
const remove = () => action('remove-field', '', t('remove'));

function formDialog(title, contents, submitData, save) {
  return modal(title, '<form class="form-grid">' + contents + button(t('save'), 'primary') + '</form>', dialog => {
    const form = dialog.querySelector('form');
    submit(form, async values => {
      await save(submitData(form, values));
      dialog.close();
    });
  });
}

function bindRemove(row) {
  row.querySelector(':scope > [data-action=remove-field]').onclick = () => row.remove();
}

function appendRow(container, tag, className, markup) {
  const row = document.createElement(tag);
  row.className = className;
  row.innerHTML = markup;
  container.append(row);
  bindRemove(row);
  return row;
}

function openSettings(restaurant, save) {
  const currencies = ['USD', 'EUR', 'CNY', 'GBP', 'CAD', 'AUD', 'CHF'].map(code => [code, code]);
  const themes = [['blue', 'Ocean / Blu / 蓝'], ['green', 'Sage / Salvia / 绿'], ['red', 'Brick / Mattone / 红'],
    ['violet', 'Plum / Prugna / 紫'], ['orange', 'Ochre / Ocra / 橙']];
  const dialog = formDialog(t('ordering'), '<div class="fields two">'
    + input('name', t('restaurant'), restaurant.name) + input('phone', t('phone'), restaurant.phone, false)
    + select('currency', t('currency'), currencies, restaurant.currency)
    + input('timezone', t('timezone'), restaurant.timezone)
    + select('theme', t('theme'), themes, restaurant.theme)
    + field('leadMinutes', t('leadMinutes'), { type: 'number', value: restaurant.leadMinutes, min: 15, max: 1440, required: true })
    + rate('minDelivery', t('minimum'), restaurant.minDelivery / 100) + '</div><div class="row-actions">'
    + ['dineIn', 'pickup', 'delivery', 'scheduled'].map(name => check(name, t(name), restaurant[name])).join('') + '</div>'
    + '<fieldset><legend>' + t('openingHours') + '</legend>' + blankRow('alwaysOpen') + '<div class="hour-rows form-grid"></div>'
    + action('add-hours', '', t('addHours')) + '</fieldset><fieldset><legend>' + t('distanceBand')
    + '</legend><div class="band-rows form-grid"></div>' + action('add-band', '', t('addBand')) + '</fieldset>',
  (form, values) => ({
    name: values.get('name'), currency: values.get('currency'), timezone: values.get('timezone'),
    phone: values.get('phone'), theme: values.get('theme'), leadMinutes: Number(values.get('leadMinutes')),
    minDelivery: cents(values.get('minDelivery')),
    ...Object.fromEntries(['dineIn', 'pickup', 'delivery', 'scheduled'].map(name => [name, values.has(name)])),
    hours: [...form.querySelectorAll('.hours-row')].map(row => ({
      day: Number(row.querySelector('[name=day]').value), start: row.querySelector('[name=start]').value, end: row.querySelector('[name=end]').value,
    })),
    bands: [...form.querySelectorAll('.band-row')].map(row => ({
      label: row.querySelector('[name=bandLabel]').value, fee: cents(row.querySelector('[name=bandFee]').value),
      freeAbove: cents(row.querySelector('[name=bandFree]').value),
    })),
  }), save);
  const hours = dialog.querySelector('.hour-rows');
  const bands = dialog.querySelector('.band-rows');
  function addHours(period = { day: 0, start: '11:00', end: '21:00' }) {
    appendRow(hours, 'div', 'hours-row fields', select('day', t('day'), week.map((day, index) => [index, day]), period.day)
      + input('start', t('opens'), period.start) + input('end', t('closes'), period.end) + remove());
  }
  function addBand(band = { label: '', fee: 0, freeAbove: 0 }) {
    appendRow(bands, 'div', 'band-row fields', input('bandLabel', t('distanceBand'), band.label) + rate('bandFee', t('fee'), band.fee / 100)
      + rate('bandFree', t('freeAbove'), band.freeAbove / 100) + remove());
  }
  restaurant.hours.forEach(addHours);
  restaurant.bands.forEach(addBand);
  dialog.querySelector('[data-action=add-hours]').onclick = () => addHours();
  dialog.querySelector('[data-action=add-band]').onclick = () => addBand();
}

function openDish(dish, save) {
  const dialog = formDialog(dish.id ? t('edit') + ' · ' + dish.name : t('newDish'),
    '<div class="fields two">' + input('name', t('name'), dish.name) + input('category', t('category'), dish.category)
    + input('allergens', t('allergens'), dish.allergens, false) + field('image', t('image'), { type: 'url', value: dish.image })
    + rate('price', t('regular'), dish.price ? dish.price / 100 : '') + rate('sale', t('sale'), dish.sale ? dish.sale / 100 : '', false)
    + '</div><label><span>' + t('description') + '</span><textarea name="description" rows="3">' + escape(dish.description) + '</textarea></label>'
    + check('available', t('available'), dish.available) + '<div class="groups form-grid"></div>' + action('add-group', '', t('addOption')),
  (form, values) => ({
    ...Object.fromEntries(values), price: cents(values.get('price')), sale: values.get('sale') ? cents(values.get('sale')) : null,
    available: values.has('available'), options: [...form.querySelectorAll('.group-row')].map(row => ({
      name: row.querySelector('[name=groupName]').value,
      choices: [...row.querySelectorAll('.choice-row')].map(choice => ({
        name: choice.querySelector('[name=choiceName]').value, price: cents(choice.querySelector('[name=extra]').value),
      })),
    })),
  }), save);
  function addGroup(group = { name: '', choices: [{ name: '', price: 0 }] }) {
    const row = appendRow(dialog.querySelector('.groups'), 'fieldset', 'group-row form-grid', '<legend>' + t('group') + '</legend>'
      + input('groupName', t('group'), group.name) + '<div class="choice-rows form-grid"></div>' + action('add-choice', '', t('addChoice')) + remove());
    function addChoice(choice = { name: '', price: 0 }) {
      appendRow(row.querySelector('.choice-rows'), 'div', 'choice-row fields', input('choiceName', t('choice'), choice.name)
        + rate('extra', t('surcharge'), choice.price / 100) + remove());
    }
    group.choices.forEach(addChoice);
    row.querySelector('[data-action=add-choice]').onclick = () => addChoice();
  }
  dish.options.forEach(addGroup);
  dialog.querySelector('[data-action=add-group]').onclick = () => addGroup();
}

function block(title, contents, button = '') {
  return '<section class="panel config"><div class="queue-head"><h2>' + escape(title) + '</h2>' + button + '</div>' + contents + '</section>';
}

function noticeRows(notices, currency, showRead = false) {
  if (!notices.length) return empty('noNotices');
  return '<div class="history">' + notices.map(notice => '<div><span>' + escape(notice.start_month) + ' · '
    + notice.months + ' ' + t('months') + '</span><strong>' + escape(money(notice.monthly_fee * notice.months, currency)) + '</strong><span class="status '
    + (notice.paid_at ? 'live' : '') + '">' + t(notice.paid_at ? 'paid' : 'unpaid') + '</span>'
    + (showRead ? notice.seen_at ? '<small>' + t('read') + '</small>' : action('seen', notice.id, t('acknowledge')) : '') + '</div>').join('') + '</div>';
}

export function settings(root, admin, data, save) {
  const currency = data.restaurant.currency;
  root.innerHTML = '<div class="settings-grid">'
    + block(t('ordering'), '<p><a href="/menu/' + escape(data.restaurant.slug) + '" target="_blank" rel="noopener">' + t('menu')
      + ' ↗</a></p>', action('settings', '', t('edit')))
    + block(t('dishes'), '<div class="history">' + admin.dishes.map(dish => '<div><span>' + escape(dish.name) + '</span><small>'
      + escape(dish.category) + '</small><strong>' + escape(money(dish.sale ?? dish.price, currency)) + '</strong>'
      + action('edit-dish', dish.id, t('edit')) + '</div>').join('') + '</div>', action('new-dish', '', t('newDish')))
    + block(t('tables'), '<div class="history">' + data.floor.map(row => '<div><span>' + escape(row.label) + '</span><small>'
      + t(row.visit_id ? 'occupied' : 'free') + '</small>' + (row.visit_id ? '' : action('archive', row.id, t('archive'))) + '</div>').join('') + '</div>',
      action('table', '', t('addTable')))
    + block(t('coupons'), '<div class="history">' + admin.coupons.map(coupon => '<div><span>' + escape(coupon.code) + '</span><strong>'
      + coupon.percent + '%</strong>' + action('coupon', coupon.code, t('edit')) + '</div>').join('') + '</div>', action('coupon', '', t('add')))
    + block(t('staffAccounts'), '<div class="history">' + admin.staff.map(staff => '<div><span>'
      + escape(staff.username) + '</span></div>').join('') + '</div>', action('account', '', t('addStaff')))
    + block(t('notices'), noticeRows(admin.notices, currency, true)) + '</div>';

  function handle(name, value) {
    if (name === 'settings') return openSettings(data.restaurant, payload => save('/settings', payload));
    if (name === 'edit-dish' || name === 'new-dish') {
      const dish = admin.dishes.find(row => row.id === Number(value)) ?? { available: true, options: [] };
      return openDish(dish, payload => save('/dishes' + (dish.id ? '/' + dish.id : ''), payload));
    }
    if (name === 'table') return formDialog(t('addTable'), input('label', t('table')), (_, values) => Object.fromEntries(values), payload => save('/tables', payload));
    if (name === 'archive') return formDialog(t('archive'), '<p>' + escape(data.floor.find(row => row.id === Number(value)).label) + '</p>', () => ({}),
      payload => save('/tables/' + value + '/archive', payload));
    if (name === 'account') return formDialog(t('addStaff'), input('username', t('username'))
      + field('password', t('password') + ' (12+)', { required: true, type: 'password', autocomplete: 'new-password' }),
    (_, values) => Object.fromEntries(values), payload => save('/accounts', payload));
    if (name === 'coupon') {
      const current = admin.coupons.find(coupon => coupon.code === value);
      return formDialog(t('coupon'), input('code', t('coupon'), value)
        + field('percent', t('percent'), { type: 'number', min: 0, max: 100, required: true, value: current?.percent ?? 10 }),
      (_, values) => ({ code: values.get('code'), percent: Number(values.get('percent')) }), payload => save('/coupons', payload));
    }
    if (name === 'seen') return save('/notices/' + value, {}).catch(failure);
  }

  root.querySelectorAll('[data-action]').forEach(button => {
    button.onclick = () => handle(button.dataset.action, button.dataset.value);
  });
}

export async function platform() {
  async function save(path, payload) {
    await api(path, payload);
    toast(t('updated'));
    await show();
  }

  async function show() {
    const { restaurants } = await api('/platform');
    main.innerHTML = '<div class="workspace">' + heading(t('platform'), '', action('new', '', t('createRestaurant'), 'primary'))
      + (restaurants.length ? '<div class="settings-grid">' + restaurants.map(restaurant => block(restaurant.name,
        '<p><a href="/menu/' + escape(restaurant.slug) + '" target="_blank" rel="noopener">' + t('menu') + ' ↗</a></p>'
        + '<h3>' + t('notices') + '</h3>' + noticeRows(restaurant.notices, restaurant.currency)
        + '<div class="row-actions">' + action('settings', restaurant.id, t('ordering')) + action('subscription', restaurant.id, t('newPeriod')) + '</div>')).join('')
        + '</div>' : empty('noRestaurants')) + '</div>';

    main.querySelector('[data-action=new]').onclick = () => formDialog(t('createRestaurant'),
      input('name', t('restaurant')) + input('slug', t('slug')) + input('username', t('owner'))
      + field('password', t('password') + ' (12+)', { required: true, type: 'password', autocomplete: 'new-password' }),
    (form, values) => ({ name: values.get('name'), slug: values.get('slug'), owner: { username: values.get('username'), password: values.get('password') } }),
    payload => save('/platform', payload));
    main.querySelectorAll('[data-action=settings]').forEach(button => {
      const restaurant = restaurants.find(row => row.id === Number(button.dataset.value));
      button.onclick = () => openSettings(restaurant, payload => save('/platform/' + restaurant.id + '/settings', payload));
    });
    main.querySelectorAll('[data-action=subscription]').forEach(button => {
      const restaurant = restaurants.find(row => row.id === Number(button.dataset.value));
      button.onclick = () => formDialog(t('newPeriod'), field('start', t('month'), { type: 'month', required: true })
        + field('months', t('months'), { type: 'number', value: 1, min: 1, max: 36, required: true })
        + rate('monthly', t('monthly'), 0) + check('paid', t('paid'), false),
      (form, values) => ({ start: values.get('start'), months: Number(values.get('months')), monthly: cents(values.get('monthly')), paid: values.has('paid') }),
      payload => save('/platform/' + restaurant.id + '/subscription', payload));
    });
  }

  await show();
}
