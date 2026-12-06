import { language, t } from './locale.js';

export const main = document.querySelector('#main');
const notice = document.querySelector('#notice');
const dialog = document.querySelector('#dialog');
let noticeTimer;

export const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);
export const button = (label, style = '', type = 'submit') => '<button type="' + type + '" class="btn ' + style + '">' + escape(label) + '</button>';
export const field = (key, label, { value = '', type = 'text', placeholder = '', min, max, step, required = false, autocomplete } = {}) =>
  '<label><span>' + escape(label) + '</span><input name="' + key + '" type="' + type + '" value="' + escape(value)
  + '" placeholder="' + escape(placeholder) + '"' + (required ? ' required' : '') + (min === undefined ? '' : ' min="' + min + '"')
  + (max === undefined ? '' : ' max="' + max + '"') + (step === undefined ? '' : ' step="' + step + '"')
  + (autocomplete ? ' autocomplete="' + autocomplete + '"' : '') + '></label>';
export const check = (key, label, checked) => '<label class="switch"><input type="checkbox" name="' + key + '"' + (checked ? ' checked' : '') + '> ' + escape(label) + '</label>';
export const select = (key, label, options, selected) => '<label><span>' + escape(label) + '</span><select name="' + key + '">'
  + options.map(([value, text]) => '<option value="' + escape(value) + '"' + (String(selected) === String(value) ? ' selected' : '') + '>' + escape(text) + '</option>').join('')
  + '</select></label>';
export const heading = (title, subtitle = '', aside = '') => '<div class="heading"><div><h1>' + escape(title) + '</h1>'
  + (subtitle ? '<p>' + escape(subtitle) + '</p>' : '') + '</div>' + aside + '</div>';
export const empty = key => '<div class="empty">' + escape(t(key)) + '</div>';
export const cents = value => Math.round(Number(value) * 100);
export const action = (name, value, title, style = 'quiet') => '<button type="button" class="btn ' + style + '" data-action="' + name + '" data-value="' + escape(value) + '">' + escape(title) + '</button>';

export async function api(path, payload) {
  let response;
  try {
    response = await fetch('/api' + path, payload === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
  } catch {
    throw new Error('connectionLost');
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

export function toast(message, error = false) {
  clearTimeout(noticeTimer);
  notice.textContent = message;
  notice.hidden = false;
  notice.className = 'notice' + (error ? ' error' : '');
  noticeTimer = setTimeout(() => { notice.hidden = true; }, 4700);
}

export function failure(error) {
  toast(t(error.message), true);
}

export function submit(form, handler) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (form.dataset.busy) return;
    form.dataset.busy = '1';
    const feedback = form.querySelector('.local-error');
    feedback?.remove();
    try {
      await handler(new FormData(form));
    } catch (error) {
      if (form.closest('dialog')) {
        const message = document.createElement('p');
        message.className = 'local-error';
        message.setAttribute('role', 'alert');
        message.textContent = t(error.message);
        form.append(message);
      } else {
        failure(error);
      }
    } finally {
      delete form.dataset.busy;
    }
  });
}

export function modal(title, content, launch) {
  dialog.innerHTML = '<div class="dialog-head"><h2>' + escape(title) + '</h2><button type="button" class="icon-button" data-close aria-label="' + escape(t('close')) + '">×</button></div>' + content;
  dialog.querySelector('[data-close]').onclick = () => dialog.close();
  if (!dialog.open) dialog.showModal();
  launch?.(dialog);
  return dialog;
}

export function theme(name) {
  document.documentElement.dataset.theme = name;
}

export function bar(user) {
  const link = user?.role === 'platform' ? '/platform' : '/desk';
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : language;
  document.querySelector('#skip').textContent = t('skip');
  document.querySelector('#top').innerHTML = '<a class="brand" href="/"><span class="logo" aria-hidden="true"><i></i><i></i><i></i></span>Table Relay</a>'
    + '<div class="top-actions"><label class="language"><span class="sr-only">Language</span><select aria-label="Language"><option value="en">English</option><option value="it">Italiano</option><option value="zh">简体中文</option></select></label>'
    + (user ? '<a class="top-link" href="' + link + '">' + t(user.role === 'platform' ? 'platform' : 'workspace') + '</a>'
    + '<button class="top-link" type="button" id="signout">' + t('signout') + '</button>' : '<a class="top-link" href="/desk">' + t('signin') + '</a>') + '</div>';
  const languages = document.querySelector('.language select');
  languages.value = language;
  languages.onchange = () => { localStorage.setItem('language', languages.value); location.reload(); };
  const logout = document.querySelector('#signout');
  if (logout) logout.onclick = () => api('/logout', {}).then(() => location.assign('/')).catch(failure);
}

export function login() {
  main.innerHTML = '<div class="login panel"><h1>' + t('signin') + '</h1><form class="form-grid">'
    + field('username', t('username'), { required: true, autocomplete: 'username' })
    + field('password', t('password'), { required: true, type: 'password', autocomplete: 'current-password' })
    + button(t('signin'), 'primary') + '</form></div>';
  submit(main.querySelector('form'), async form => {
    const result = await api('/login', Object.fromEntries(form));
    location.assign(result.role === 'platform' ? '/platform' : '/desk');
  });
}
