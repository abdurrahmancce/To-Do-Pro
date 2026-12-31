/* =====================================================
   account.js — leaving an account on this device: sign out and delete account
   ===================================================== */
const $ = (s) => document.querySelector(s);
// Everything this browser keeps that belongs to the signed-in person (display settings stay)
const ACCOUNT_KEYS = ['tp-last-uid', 'tp-shared-lists', 'tasks-pro-uploaded-backup', 'tp-errors', 'tp-push-token', 'tp-push-checked', 'tp-left-shares', 'tp-ph-synced', 'tp-qa-draft', 'tp-rung'];
const within = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(r, ms))]);

/* Stop this device receiving the account's notifications, then forget its data */
async function stopPush(cloud, uid) {
  let token = '';
  try { token = localStorage.getItem('tp-push-token') || ''; } catch { /* storage blocked */ }
  if (token) await within(cloud.disablePush(uid, token), 5000).catch(() => {});
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    (await reg?.getNotifications?.() || []).forEach((n) => n.close());
  } catch { /* no service worker */ }
}
export async function forgetDevice(ph, cachePrefix) {
  await ph.clearLocal();
  try {
    Object.keys(localStorage).filter((k) => k.startsWith(cachePrefix) || ACCOUNT_KEYS.includes(k)).forEach((k) => localStorage.removeItem(k));
    sessionStorage.removeItem('tp-deeplink');
  } catch { /* storage blocked */ }
}
export async function signOutDevice({ cloud, ph, uid, cachePrefix }) {
  await stopPush(cloud, uid);
  await cloud.logout();
  await forgetDevice(ph, cachePrefix);
}

const explain = (e) => {
  const c = e?.code || '';
  if (/wrong-password|invalid-credential|invalid-login/.test(c)) return 'That password is not correct.';
  if (/popup-closed|cancelled-popup|user-cancelled/.test(c)) return 'The Google window was closed. Nothing was deleted.';
  if (/popup-blocked/.test(c)) return 'Allow pop-ups for this site, then try again.';
  if (/user-mismatch/.test(c)) return 'Choose the same Google account that you are signed in with.';
  if (/too-many-requests/.test(c)) return 'Too many attempts. Wait a few minutes, then try again.';
  if (/network|unavailable/.test(c)) return 'No connection. Check your internet and try again.';
  if (c === 'permission-denied') return 'The database refused a step. The latest Firestore rules may not be published yet.';
  return e?.message || 'Something went wrong. Please try again.';
};

/* ctx: { cloud, ph, uid, cachePrefix, stopSync, track } */
export function openDeleteAccount(ctx) {
  const dlg = $('#delete-account'), form = $('#da-form'), word = $('#da-word'), pass = $('#da-pass'), msg = $('#da-msg'), go = $('#da-go'), cancel = $('#da-cancel');
  const password = ctx.cloud.signInProvider() === 'password';
  let busy = false, started = false;
  form.reset();
  $('#da-pass-row').hidden = !password;
  $('#da-google-note').hidden = password;
  msg.textContent = ''; msg.hidden = true;
  go.disabled = true; cancel.disabled = false;
  const say = (t, bad) => { msg.textContent = t; msg.hidden = false; msg.classList.toggle('bad', !!bad); };
  const ready = () => { go.disabled = busy || word.value.trim().toUpperCase() !== 'DELETE' || (password && !pass.value); };
  form.oninput = ready;
  cancel.onclick = () => dlg.close();
  dlg.oncancel = (e) => { if (busy) e.preventDefault(); };
  dlg.onclose = () => { pass.value = ''; if (started) location.reload(); };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (go.disabled) return;
    if (!navigator.onLine) return say('You are offline. Connect to the internet first.', true);
    busy = true; ready(); cancel.disabled = true; say('Checking it is you…');
    try {
      await ctx.cloud.confirmIdentity(pass.value); // must run straight from the click: it may open a Google window
      started = true;
      ctx.stopSync(); // nothing may write back while the data is being removed
      await stopPush(ctx.cloud, ctx.uid);
      await ctx.cloud.deleteAccount((step) => say(step + '…'));
      ctx.track('account-deleted');
      await ctx.cloud.wipeCache();
      await forgetDevice(ctx.ph, ctx.cachePrefix);
      say('Your account and data were deleted.');
      setTimeout(() => location.reload(), 1500);
    } catch (err) {
      console.error(err);
      busy = false; cancel.disabled = false; ready();
      say(explain(err) + (started ? ' Close this window and try again to finish deleting.' : ''), true);
    }
  };
  dlg.showModal();
}
