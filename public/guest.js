import { date, money, t, week } from './locale.js';
import { action, api, button, empty, escape, failure, field, main, modal, select, submit, theme } from './ui.js';

const newRequest = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');

function dishPrice(dish, currency) {
  return (dish.sale ? '<del>' + escape(money(dish.price, currency)) + '</del> ' : '')
    + '<strong>' + escape(money(dish.sale ?? dish.price, currency)) + '</strong>';
}

function cartView(items, currency, checkout = '') {
  const subtotal = items.reduce((sum, line) => sum + line.price * line.quantity, 0);
  return '<h2>' + t('cart') + '</h2>' + (items.length ? '<ul class="cart-lines">'
    + items.map((line, index) => '<li><div><strong>' + line.quantity + ' × ' + escape(line.dish) + '</strong><small>'
    + escape(line.description) + '</small></div><div class="cart-line-tail"><strong>' + escape(money(line.price * line.quantity, currency))
    + '</strong><button type="button" class="text-btn" data-remove="' + index + '">' + t('remove') + '</button></div></li>').join('')
    + '</ul><div class="total"><span>' + t('subtotal') + '</span><strong>' + escape(money(subtotal, currency)) + '</strong></div>' + checkout : empty('emptyCart'));
}

function chooseDish(dish, currency, onAdd) {
  modal(dish.name, '<form class="form-grid"><p>' + escape(dish.description) + '</p>'
    + (dish.allergens ? '<p class="muted">' + t('allergens') + ' · ' + escape(dish.allergens) + '</p>' : '')
    + dish.options.map((group, index) => select('group' + index, group.name, group.choices.map((choice, choiceIndex) =>
      [choiceIndex, choice.name + (choice.price ? ' (+' + money(choice.price, currency) + ')' : '')]), 0)).join('')
    + field('quantity', t('quantity'), { type: 'number', min: 1, max: 30, value: 1, required: true })
    + button(t('add'), 'primary') + '</form>', dialog => submit(dialog.querySelector('form'), form => {
    const choices = dish.options.map((_, index) => Number(form.get('group' + index)));
    const options = choices.map((value, index) => dish.options[index].choices[value]);
    onAdd({
      dishId: dish.id, version: dish.version, dish: dish.name, choices, quantity: Number(form.get('quantity')),
      description: options.map(option => option.name).join(' · '),
      price: (dish.sale ?? dish.price) + options.reduce((total, option) => total + option.price, 0),
    });
    dialog.close();
  }));
}

function listenCart(root, items, draw, payload) {
  root.querySelectorAll('[data-remove]').forEach(button => {
    button.onclick = () => { items.splice(Number(button.dataset.remove), 1); draw(); };
  });
  const form = root.querySelector('.checkout-form');
  if (form) submit(form, payload);
}

export function staffOrder(table, dishes, currency, onOrder) {
  const items = [];
  const requestId = newRequest();
  modal(t('order') + ' · ' + table.label, '<div class="form-grid"><form class="form-grid dish-picker">'
    + select('dish', t('dish'), dishes.map(dish => [dish.id, dish.name + ' · ' + money(dish.sale ?? dish.price, currency)]), dishes[0]?.id)
    + '<div class="form-grid dish-options"></div>' + field('quantity', t('quantity'), { type: 'number', min: 1, max: 30, value: 1, required: true })
    + button(t('add'), 'quiet') + '</form><div class="staff-cart"></div></div>', dialog => {
    const picker = dialog.querySelector('.dish-picker');
    const root = dialog.querySelector('.staff-cart');
    picker.hidden = !dishes.length;
    const selected = () => dishes.find(dish => dish.id === Number(picker.elements.dish.value));
    function redrawOptions() {
      picker.querySelector('.dish-options').innerHTML = selected().options.map((group, index) =>
        select('group' + index, group.name, group.choices.map((choice, choiceIndex) =>
          [choiceIndex, choice.name + (choice.price ? ' (+' + money(choice.price, currency) + ')' : '')]), 0)).join('');
    }
    function drawCart() {
      root.innerHTML = cartView(items, currency, '<form class="checkout-form">' + button(t('send'), 'primary') + '</form>');
      listenCart(root, items, drawCart, async () => { await onOrder({ requestId, items }); dialog.close(); });
    }
    if (dishes.length) redrawOptions();
    picker.elements.dish.onchange = redrawOptions;
    submit(picker, form => {
      const dish = selected();
      const choices = dish.options.map((_, index) => Number(form.get('group' + index)));
      const options = choices.map((value, index) => dish.options[index].choices[value]);
      items.push({
        dishId: dish.id, version: dish.version, dish: dish.name, choices, quantity: Number(form.get('quantity')),
        description: options.map(option => option.name).join(' · '),
        price: (dish.sale ?? dish.price) + options.reduce((total, option) => total + option.price, 0),
      });
      drawCart();
    });
    drawCart();
  });
}

function checkoutMarkup(kind, restaurant, methods, draft) {
  if (kind === 'table') {
    return '<form class="checkout-form form-grid">' + field('code', t('tableCode'), { required: true, value: draft.code }) + button(t('send'), 'primary') + '</form>';
  }
  if (!methods.length) return '';
  const currency = restaurant.currency;
  return '<form class="checkout-form form-grid">'
    + select('method', t('ordering'), methods.map(method => [method, t(method)]), draft.method)
    + '<div class="pickup-time">' + (restaurant.scheduled
      ? select('timing', t('pickup'), [['now', t('now')], ['scheduled', t('scheduled')]], draft.timing)
      + '<div class="scheduled-info">' + field('scheduledAt', t('scheduleTime'), { type: 'datetime-local', value: draft.scheduledAt })
      + '<small>' + t('restaurantTime') + ' · ' + escape(restaurant.timezone) + '</small></div>' : '') + '</div>'
    + field('customer', t('customer'), { required: true, autocomplete: 'name', value: draft.customer })
    + field('phone', t('phone'), { required: true, type: 'tel', autocomplete: 'tel', value: draft.phone })
    + '<div class="delivery-info form-grid">' + field('address', t('address'), { autocomplete: 'street-address', value: draft.address })
    + '<p class="muted">' + t('feePending') + '</p>'
    + (restaurant.minDelivery ? '<small>' + t('minimum') + ' · ' + escape(money(restaurant.minDelivery, currency)) + '</small>' : '')
    + restaurant.bands.map(band => '<small>' + escape(band.label) + ' · ' + escape(money(band.fee, currency))
    + (band.freeAbove ? ' / ' + t('freeAbove') + ' ' + escape(money(band.freeAbove, currency)) : '') + '</small>').join('') + '</div>'
    + field('coupon', t('coupon'), { value: draft.coupon }) + button(t('send'), 'primary') + '</form>';
}

export async function guest(kind, key) {
  const path = '/' + kind + '/' + encodeURIComponent(key);
  const { restaurant, menu, table, active, open } = await api(path);
  theme(restaurant.theme);
  const canOrder = kind === 'table' ? active && restaurant.dineIn : restaurant.pickup || restaurant.delivery;
  const groups = [...new Set(menu.map(dish => dish.category))];
  const items = [];
  const methods = (['pickup', 'delivery']).filter(method => restaurant[method]);
  const codeKey = 'relay-table:' + key;
  let draft = { method: methods[0], timing: 'now', code: sessionStorage.getItem(codeKey) ?? '' };
  const requestId = newRequest();
  let selected = '';
  let cartContainer;

  function drawCart() {
    cartContainer.innerHTML = cartView(items, restaurant.currency, checkoutMarkup(kind, restaurant, methods, draft));
    const form = cartContainer.querySelector('.checkout-form');
    if (kind === 'menu' && form) {
      const update = () => {
        const delivery = form.elements.method.value === 'delivery';
        const schedule = !delivery && form.elements.timing?.value === 'scheduled';
        form.querySelector('.delivery-info').hidden = !delivery;
        form.elements.address.required = delivery;
        form.querySelector('.pickup-time').hidden = delivery;
        const details = form.querySelector('.scheduled-info');
        if (details) {
          details.hidden = !schedule;
          form.elements.scheduledAt.required = schedule;
        }
      };
      form.addEventListener('input', update);
      update();
    }
    if (form) form.addEventListener('input', () => {
      draft = { ...draft, ...Object.fromEntries(new FormData(form)) };
    });
    listenCart(cartContainer, items, drawCart, async form => {
      const body = { requestId, items, ...Object.fromEntries(form) };
      if (body.method === 'pickup' && body.timing === 'scheduled') body.scheduledAt = new Date(body.scheduledAt).toISOString();
      else delete body.scheduledAt;
      const result = await api(path, body);
      if (kind === 'table') sessionStorage.setItem(codeKey, body.code);
      sessionStorage.setItem('relay-return:' + result.token, path);
      location.assign('/track/' + result.token);
    });
    main.querySelector('.cart-jump').textContent = t('cart') + ' (' + items.reduce((total, item) => total + item.quantity, 0) + ')';
  }

  function drawDishes() {
    main.querySelector('.category-filter').innerHTML = [['', t('all')], ...groups.map(group => [group, group])]
      .map(([group, label]) => '<button type="button" class="pill" data-category="' + escape(group) + '" aria-pressed="' + (selected === group) + '">' + escape(label) + '</button>').join('');
    main.querySelectorAll('[data-category]').forEach(button => { button.onclick = () => { selected = button.dataset.category; drawDishes(); }; });
    const sections = (selected ? [selected] : groups).map(group => '<section class="menu-group"><h2>' + escape(group) + '</h2><div class="dish-grid">'
      + menu.filter(dish => dish.category === group).map(dish => '<article class="dish panel">'
      + (dish.image ? '<img src="' + escape(dish.image) + '" alt="" class="dish-image" loading="lazy">' : '')
      + '<div class="dish-inner"><h3>' + escape(dish.name) + '</h3><p>' + escape(dish.description) + '</p>'
      + (dish.allergens ? '<small>' + t('allergens') + ' · ' + escape(dish.allergens) + '</small>' : '')
      + '<div class="dish-bottom"><span>' + dishPrice(dish, restaurant.currency) + '</span>'
      + (canOrder ? action('choose', dish.id, t('add')) : '') + '</div></div></article>').join('') + '</div></section>');
    main.querySelector('#dishes').innerHTML = sections.join('') || empty('noDishes');
    main.querySelectorAll('[data-action=choose]').forEach(button => {
      button.onclick = () => chooseDish(menu.find(dish => dish.id === Number(button.dataset.value)), restaurant.currency, line => {
        items.push(line); drawCart();
      });
    });
  }

  const canOrderMessage = kind === 'table' ? active ? '' : t('tableClosed') : open ? t('openNow') : t('closedNow');
  main.innerHTML = '<div class="guest-banner"><div><p class="overline">' + (kind === 'table' ? t('table') + ' ' + escape(table) : t('menu')) + '</p><h1>'
    + escape(restaurant.name) + '</h1><p>' + (kind === 'table' && !restaurant.dineIn ? t('dineInPaused') : canOrderMessage)
    + (restaurant.phone && kind === 'menu' ? ' <span class="contact">' + escape(restaurant.phone) + '</span>' : '') + '</p>'
    + (kind === 'menu' && restaurant.hours.length ? '<details><summary>' + t('openingHours') + '</summary><ul>'
      + restaurant.hours.map(period => '<li>' + escape(week[period.day]) + ' · ' + escape(period.start) + '–' + escape(period.end) + '</li>').join('') + '</ul></details>' : '')
    + '</div><a href="#cart" class="btn primary cart-jump" ' + (canOrder ? '' : 'hidden') + '>' + t('cart') + '</a></div>'
    + '<div class="guest-layout ' + (canOrder ? '' : 'view-only') + '"><div><div class="category-filter"></div><div id="dishes"></div></div>'
    + '<aside id="cart" class="panel cart-panel" ' + (canOrder ? '' : 'hidden') + '></aside></div>';
  cartContainer = main.querySelector('#cart');
  drawDishes();
  if (canOrder) drawCart();
}

export async function track(token) {
  const back = sessionStorage.getItem('relay-return:' + token);
  async function update() {
    const order = await api('/status/' + encodeURIComponent(token));
    const { lines, status, currency, method, subtotal, discount, fee, total } = order;
    const awaitingFee = method === 'delivery' && status === 'pending';
    main.innerHTML = '<section class="panel receipt"><p class="overline">' + t('receipt') + ' · #' + order.reference + '</p>'
      + '<h1>' + t(status) + '</h1>'
      + (order.etaAt || order.scheduledAt ? '<p>' + t('estimate') + ' · ' + escape(date(order.etaAt ?? order.scheduledAt)) + '</p>' : '')
      + '<ul class="cart-lines">' + lines.map(line => '<li><div><strong>' + line.quantity + ' × ' + escape(line.dish) + '</strong><small>'
      + escape(line.options.map(option => option.name).join(' · ')) + '</small></div><span>' + t(status === 'pending' || status === 'rejected' ? status
        : order.releaseAt > Date.now() ? 'scheduled' : line.state) + '</span></li>').join('') + '</ul>'
      + '<div class="summary-row"><span>' + t('subtotal') + '</span><strong>' + escape(money(subtotal, currency)) + '</strong></div>'
      + (discount ? '<div class="summary-row"><span>' + t('discount') + '</span><strong>−' + escape(money(discount, currency)) + '</strong></div>' : '')
      + (method === 'delivery' && !awaitingFee ? '<div class="summary-row"><span>' + t('fee') + '</span><strong>' + escape(money(fee, currency)) + '</strong></div>' : '')
      + (awaitingFee ? '<p class="muted">' + t('feePending') + '</p>' : '<div class="total"><span>' + t('total') + '</span><strong>' + escape(money(total, currency)) + '</strong></div>')
      + (status === 'closed' || status === 'rejected' ? '' : '<p class="muted">' + t('paymentNote') + '</p>')
      + (back && /^\/(menu|table)\/[a-zA-Z0-9_-]+$/.test(back) ? '<a class="btn primary" href="' + escape(back) + '">' + t('keepOrdering') + '</a>' : '') + '</section>';
    return status === 'pending' || status === 'accepted';
  }
  async function poll() {
    try {
      if (await update()) setTimeout(poll, 10_000);
    } catch (error) {
      failure(error);
      setTimeout(poll, 10_000);
    }
  }
  if (await update()) setTimeout(poll, 10_000);
}
