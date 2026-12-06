import { t } from './locale.js';
import { api, bar, empty, login, main } from './ui.js';
import { guest, track } from './guest.js';
import { desk } from './desk.js';
import { platform } from './admin.js';

async function boot() {
  main.innerHTML = empty('loading');
  const { user, demo } = await api('/session');
  bar(user);
  const [page, segment] = location.pathname.split('/').slice(1);
  if (page === 'menu' || page === 'table') return guest(page, segment);
  if (page === 'track') return track(segment);
  if (page === 'platform') {
    if (!user) return login();
    if (user.role === 'platform') return platform();
    return location.replace('/desk');
  }
  if (page === 'desk') {
    if (!user) return login();
    if (user.role === 'platform') return location.replace('/platform');
    return desk(user, segment);
  }
  const home = user?.role === 'platform' ? '/platform' : '/desk';
  const demoDetails = demo ? await api('/demo').catch(() => null) : null;
  main.innerHTML = '<section class="hero"><div><h1>' + t('hero') + '</h1><p>' + t('intro') + '</p>'
    + '<div class="row-actions"><a href="' + home + '" class="btn primary">' + t(user?.role === 'platform' ? 'platform' : 'workspace') + '</a>'
    + (demoDetails ? '<a href="/menu/' + demoDetails.slug + '" class="btn hero-link">' + t('browse') + '</a>' : '')
    + '</div></div><div class="hero-art" aria-hidden="true"><div class="tray"><div class="plate"><span></span><span></span><span></span></div>'
    + '<i class="fork"></i><i class="knife"></i></div></div></section>';
}

boot().catch(error => { main.innerHTML = empty(error.message); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
