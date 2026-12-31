/* =====================================================
   cloud.js — Firebase (Auth + Firestore) sync layer
   Loaded lazily by script.js only when firebase-config.js is filled in.
   Data path:  users/{uid}/tasks/{taskId}
   Friends and groups: profiles, codes, friendships, groups, invites (see the social section at the end)
   ===================================================== */
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect, signOut,
  createUserWithEmailAndPassword, signInWithEmailAndPassword, sendPasswordResetEmail, updateProfile,
  deleteUser, reauthenticateWithCredential, reauthenticateWithPopup, EmailAuthProvider,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  initializeFirestore, getFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, setDoc, getDoc, getDocs, updateDoc, deleteDoc, onSnapshot, writeBatch, arrayUnion, deleteField, query, where, orderBy, limit, runTransaction, terminate, clearIndexedDbPersistence, waitForPendingWrites, getDocsFromServer, getDocFromServer,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';

let app, auth, db;

export function init(config) {
  app = initializeApp(config);
  startAppCheck(); // before Auth and Firestore, so their requests carry the App Check token
  auth = getAuth(app);
  try {
    // Offline-first: data is cached in IndexedDB and synced when back online
    db = initializeFirestore(app, {
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
    });
  } catch (e) {
    console.warn('Persistent cache unavailable, using memory cache', e);
    db = getFirestore(app);
  }
}

/* App Check (optional): proves that requests come from this website. Off while APPCHECK_SITE_KEY is empty (see SETUP.md). */
function startAppCheck() {
  const key = window.APPCHECK_SITE_KEY;
  if (!key) return;
  // On localhost, register the debug token that the browser console prints (never set this on the live site).
  if (['localhost', '127.0.0.1'].includes(location.hostname)) self.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
  appCheckReady = import('https://www.gstatic.com/firebasejs/10.12.2/firebase-app-check.js')
    .then((m) => { m.initializeAppCheck(app, { provider: new m.ReCaptchaEnterpriseProvider(key), isTokenAutoRefreshEnabled: true }); })
    .catch((e) => console.warn('App Check could not start', e?.message || e));
}
let appCheckReady = Promise.resolve();
export const ready = () => appCheckReady;

export function onAuth(cb) {
  return onAuthStateChanged(auth, (u) =>
    cb(u ? { uid: u.uid, name: u.displayName || '', email: u.email || '', photo: u.photoURL || '' } : null)
  );
}

export async function signIn() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    await signInWithPopup(auth, provider);
  } catch (e) {
    const fallback = ['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment', 'auth/web-storage-unsupported'];
    if (fallback.includes(e.code)) return signInWithRedirect(auth, provider);
    if (e.code === 'auth/popup-closed-by-user' || e.code === 'auth/cancelled-popup-request') return;
    throw e;
  }
}

export async function emailSignIn(email, password) {
  await signInWithEmailAndPassword(auth, email, password);
}
export async function emailSignUp(name, email, password) {
  const cred = await createUserWithEmailAndPassword(auth, email, password);
  if (name) { try { await updateProfile(cred.user, { displayName: name }); } catch { /* name is optional */ } }
  return { uid: cred.user.uid };
}
export const resetPassword = (email) => sendPasswordResetEmail(auth, email);

/* Sign out and wipe the offline copy of the account's data from this browser (shared-device privacy). */
export async function logout() {
  try { await Promise.race([waitForPendingWrites(db), new Promise((r) => setTimeout(r, 4000))]); } catch { /* offline: best effort */ }
  await signOut(auth);
  try { await terminate(db); await clearIndexedDbPersistence(db); } catch { /* cache cleared on next start at the latest */ }
}

const tasksCol = (uid) => collection(db, 'users', uid, 'tasks');

export function subscribe(uid, onData, onError) {
  return onSnapshot(
    tasksCol(uid),
    { includeMetadataChanges: true },
    (snap) =>
      onData(
        snap.docs.map((d) => ({ ...d.data(), __pending: d.metadata.hasPendingWrites })), // __pending: saved here, not yet confirmed by the server
        { fromCache: snap.metadata.fromCache, hasPendingWrites: snap.metadata.hasPendingWrites }
      ),
    onError
  );
}

// NOTE: these promises only resolve once the server acknowledges the write,
// so callers should not await them for UI updates (offline writes are queued).
export const save = (uid, task) => setDoc(doc(db, 'users', uid, 'tasks', task.id), task);
export const remove = (uid, id) => deleteDoc(doc(db, 'users', uid, 'tasks', id));

export async function saveMany(uid, tasks) {
  for (let i = 0; i < tasks.length; i += 400) {
    const batch = writeBatch(db);
    tasks.slice(i, i + 400).forEach((t) => batch.set(doc(db, 'users', uid, 'tasks', t.id), t));
    await batch.commit();
  }
}

/* =====================================================
   Background push (Firebase Cloud Messaging)
   - reminders/{taskId}  : mirror of upcoming alarms, read by the Cloudflare Worker
   - users/{uid}/devices : FCM tokens of the devices that enabled notifications
   Messaging SDK is imported lazily so a failure here never breaks task sync.
   ===================================================== */
const MSG_URL = 'https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging.js';

export async function pushSupported() {
  try {
    if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) return false;
    const m = await import(MSG_URL);
    return await m.isSupported();
  } catch { return false; }
}

export async function enablePush(uid, vapidKey) {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Notification permission was not granted');
  const m = await import(MSG_URL);
  const reg = await navigator.serviceWorker.ready;
  const token = await m.getToken(m.getMessaging(app), { vapidKey, serviceWorkerRegistration: reg });
  if (!token) throw new Error('Could not get a push token');
  await setDoc(doc(db, 'users', uid, 'devices', token), { token, ua: navigator.userAgent.slice(0, 140), createdAt: Date.now() });
  return token;
}

export async function disablePush(uid, token) {
  try {
    const m = await import(MSG_URL);
    await m.deleteToken(m.getMessaging(app));
  } catch { /* ignore */ }
  if (token) await deleteDoc(doc(db, 'users', uid, 'devices', token));
}

/* Reminder preferences shared by every device of the account: users/{uid}/settings/prefs */
export const savePrefs = (uid, p) => setDoc(doc(db, 'users', uid, 'settings', 'prefs'), p, { merge: true });
export function subscribePrefs(uid, onData) {
  return onSnapshot(
    doc(db, 'users', uid, 'settings', 'prefs'),
    { includeMetadataChanges: true },
    (s) => onData(s.exists() ? s.data() : null, { fromCache: s.metadata.fromCache }),
    () => {}
  );
}

export const dropDevice = (uid, token) => deleteDoc(doc(db, 'users', uid, 'devices', token));
export const saveReminder = (r) => setDoc(doc(db, 'reminders', r.id), r);
export const deleteReminder = (id) => deleteDoc(doc(db, 'reminders', id));

/* Photos attached to tasks and checklist steps: users/{uid}/photos/{id} = { d: dataURL, w, h, t } */
export const savePhoto = (uid, id, rec) => setDoc(doc(db, 'users', uid, 'photos', id), { d: rec.d, w: rec.w || 0, h: rec.h || 0, t: rec.t || Date.now() });
export async function getPhoto(uid, id) { const s = await getDoc(doc(db, 'users', uid, 'photos', id)); return s.exists() ? s.data() : null; }
export const deletePhoto = (uid, id) => deleteDoc(doc(db, 'users', uid, 'photos', id));

/* =====================================================
   Friends and groups (sharing, phase 1)
   profiles/{uid}                  { name, code, createdAt }   public name + friend code, readable one by one, never listed
   codes/{CODE}                    { uid }                      lookup: friend code -> person (create-only, cannot be hijacked)
   friendships/{uidA_uidB}         { members:[a,b], requester, status:'pending'|'accepted', createdAt }
   groups/{gid}                    { name, ownerUid, createdAt }
   groups/{gid}/members/{uid}      { name, role:'owner'|'member', joinedAt, code? }
   invites/{CODE10}                { gid, gname, createdBy, createdAt }   revocable group invite
   users/{uid}/groups/{gid}        { name, role, invite? }      my own index of groups (convenience only)
   ===================================================== */
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 characters: no I, O, 0 or 1
const rnd = (n) => { const b = new Uint8Array(n); crypto.getRandomValues(b); return [...b].map((x) => ALPHA[x & 31]).join(''); };
export const cleanCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const fmtCode = (c) => String(c || '').replace(/^(.{4})(.+)$/, '$1-$2');
const cleanName = (n, fb = 'Friend') => String(n || '').replace(/\s+/g, ' ').trim().slice(0, 60) || fb;
const pairOf = (a, b) => [a, b].sort();

export async function ensureProfile(uid, name) {
  const ref = doc(db, 'profiles', uid), nm = cleanName(name);
  const s = await getDoc(ref);
  if (s.exists()) {
    const d = s.data();
    if (name && d.name !== nm) await setDoc(ref, { name: nm, code: d.code, createdAt: d.createdAt || Date.now() });
    return { name: name ? nm : d.name, code: d.code };
  }
  for (let i = 0; i < 6; i++) {
    const code = rnd(8), b = writeBatch(db);
    b.set(doc(db, 'codes', code), { uid });
    b.set(ref, { name: nm, code, createdAt: Date.now() });
    try { await b.commit(); return { name: nm, code }; } catch (e) { if (e.code !== 'permission-denied') throw e; } // code already taken: try another
  }
  throw new Error('Could not create your friend code. Please try again.');
}
export async function getProfile(uid) { try { const s = await getDoc(doc(db, 'profiles', uid)); return s.exists() ? s.data() : null; } catch { return null; } }
export async function lookupCode(code) {
  const c = await getDoc(doc(db, 'codes', cleanCode(code)));
  if (!c.exists()) return null;
  const uid = c.data().uid, p = await getProfile(uid);
  return { uid, name: p ? p.name : 'Friend' };
}

export function subscribeFriendships(uid, onData, onError) {
  return onSnapshot(query(collection(db, 'friendships'), where('members', 'array-contains', uid)),
    (snap) => onData(snap.docs.map((d) => ({ id: d.id, ...d.data() }))), onError);
}
/* Returns 'sent' | 'accepted' (they had already asked you) | 'friends' | 'waiting' */
export async function sendRequest(me, other) {
  const [a, b] = pairOf(me, other), id = a + '_' + b, ref = doc(db, 'friendships', id);
  const s = await getDoc(ref);
  if (s.exists()) {
    const d = s.data();
    if (d.status === 'accepted') return 'friends';
    if (d.requester === me) return 'waiting';
    await updateDoc(ref, { status: 'accepted' }); return 'accepted';
  }
  await setDoc(ref, { members: [a, b], requester: me, status: 'pending', createdAt: Date.now() });
  return 'sent';
}
export const acceptFriend = (id) => updateDoc(doc(db, 'friendships', id), { status: 'accepted' });
export const removeFriendship = (id) => deleteDoc(doc(db, 'friendships', id));

export function subscribeGroups(uid, onData, onError) {
  return onSnapshot(collection(db, 'users', uid, 'groups'), (snap) => onData(snap.docs.map((d) => ({ id: d.id, ...d.data() })), { pending: snap.metadata.hasPendingWrites }), onError);
}
/* One-time reads for the Share sheet: ask the server, so an empty offline cache never hides my groups or friends */
export async function listGroups(uid) { const s = await getDocs(collection(db, 'users', uid, 'groups')); return s.docs.map((d) => ({ id: d.id, ...d.data() })); }
export async function listFriendships(uid) { const s = await getDocs(query(collection(db, 'friendships'), where('members', 'array-contains', uid))); return s.docs.map((d) => ({ id: d.id, ...d.data() })); }
/* A group I am still allowed to read (false when I was removed or it was deleted) */
/* false only when the group is really gone or I am no longer a member; a network hiccup keeps it */
export async function groupReadable(gid) { try { const s = await getDoc(doc(db, 'groups', gid)); return s.exists(); } catch (e) { return e && e.code === 'permission-denied' ? false : true; } }
export const dropGroupIndex = (uid, gid) => deleteDoc(doc(db, 'users', uid, 'groups', gid));

export async function createGroup(uid, myName, name) {
  const gref = doc(collection(db, 'groups')), nm = cleanName(name, 'My group'), now = Date.now(), b = writeBatch(db);
  b.set(gref, { name: nm, ownerUid: uid, createdAt: now });
  b.set(doc(gref, 'members', uid), { name: cleanName(myName), role: 'owner', joinedAt: now });
  b.set(doc(db, 'users', uid, 'groups', gref.id), { name: nm, role: 'owner' });
  await b.commit(); return gref.id;
}
export async function groupMembers(gid) {
  const s = await getDocs(collection(db, 'groups', gid, 'members'));
  return s.docs.map((d) => ({ uid: d.id, ...d.data() })).sort((x, y) => (x.role === 'owner' ? -1 : y.role === 'owner' ? 1 : (x.joinedAt || 0) - (y.joinedAt || 0)));
}
export async function createInvite(uid, gid, gname, oldCode) {
  const code = rnd(10), b = writeBatch(db);
  if (oldCode) b.delete(doc(db, 'invites', oldCode));
  b.set(doc(db, 'invites', code), { gid, gname, createdBy: uid, createdAt: Date.now() });
  b.set(doc(db, 'users', uid, 'groups', gid), { name: gname, role: 'owner', invite: code });
  await b.commit(); return code;
}
export async function revokeInvite(uid, gid, gname, code) {
  const b = writeBatch(db);
  b.delete(doc(db, 'invites', code));
  b.set(doc(db, 'users', uid, 'groups', gid), { name: gname, role: 'owner' });
  await b.commit();
}
export async function previewInvite(code) {
  const s = await getDoc(doc(db, 'invites', cleanCode(code)));
  return s.exists() ? { code: cleanCode(code), ...s.data() } : null;
}
export async function joinGroup(uid, myName, code) {
  const inv = await previewInvite(code);
  if (!inv) throw new Error('This invite is not valid or was turned off.');
  const mine = await getDoc(doc(db, 'users', uid, 'groups', inv.gid));
  if (mine.exists()) return { gid: inv.gid, already: true, name: inv.gname };
  const b = writeBatch(db);
  b.set(doc(db, 'groups', inv.gid, 'members', uid), { name: cleanName(myName), role: 'member', joinedAt: Date.now(), code: inv.code });
  b.set(doc(db, 'users', uid, 'groups', inv.gid), { name: inv.gname, role: 'member' });
  await b.commit(); return { gid: inv.gid, already: false, name: inv.gname };
}
export const removeMember = (gid, uid) => deleteDoc(doc(db, 'groups', gid, 'members', uid));
export async function leaveGroup(uid, gid) {
  const b = writeBatch(db);
  b.delete(doc(db, 'groups', gid, 'members', uid));
  b.delete(doc(db, 'users', uid, 'groups', gid));
  await b.commit();
}
export async function deleteGroup(uid, gid, inviteCode) {
  for (const sub of ['announcements', 'tasks']) { // notices and the board index go first (best effort), while I am still the owner
    try { const a = await getDocs(collection(db, 'groups', gid, sub)); const bb = writeBatch(db); a.docs.slice(0, 450).forEach((x) => bb.delete(x.ref)); await bb.commit(); } catch { /* ignore */ }
  }
  const members = await groupMembers(gid), b = writeBatch(db);
  members.forEach((m) => b.delete(doc(db, 'groups', gid, 'members', m.uid)));
  if (inviteCode) b.delete(doc(db, 'invites', inviteCode));
  b.delete(doc(db, 'groups', gid));
  b.delete(doc(db, 'users', uid, 'groups', gid));
  await b.commit();
}

/* =====================================================
   Shared tasks (sharing, phase 2)
   shares/{id}   { ownerUid, ownerName, sourceId, members:[uid], viewers:[uid], names:{uid:name},
                   task:{title,notes,date,priority,completed,completedAt,subtasks,alarm,alarmRepeat,tags},
                   rev, updatedAt, updatedBy, createdAt }
   shares/{id}/activity/{auto}   { uid, name, text, at }
   members = everyone who can open it (owner included); viewers = the members who can only look.
   ===================================================== */
const SHARE_KEYS = ['title', 'notes', 'date', 'priority', 'completed', 'completedAt', 'subtasks', 'alarm', 'alarmRepeat', 'tags', 'photos'];
const picRefs = (l) => (Array.isArray(l) ? l : []).map((p) => ({ id: p.id, cap: String(p.cap || '') }));
export const shareFields = (t) => {
  const o = {};
  for (const k of SHARE_KEYS) o[k] = t[k] === undefined ? null : t[k];
  o.subtasks = (t.subtasks || []).map((x) => ({ id: x.id, text: x.text, done: !!x.done, photos: picRefs(x.photos) }));
  o.photos = picRefs(t.photos);
  o.tags = t.tags || [];
  return JSON.parse(JSON.stringify(o));
};
export function subscribeShares(uid, onData, onError) {
  return onSnapshot(query(collection(db, 'shares'), where('members', 'array-contains', uid)),
    (snap) => onData(snap.docs.map((d) => ({ id: d.id, ...d.data() })), { fromCache: snap.metadata.fromCache, hasPendingWrites: snap.metadata.hasPendingWrites }), onError);
}
const allView = (members, viewers) => members.length > 1 && members.slice(1).every((m) => viewers.includes(m));
/* The group board's index of shared tasks: people who join the group later find the old tasks here */
export const indexGroupTask = (gid, shareId, uid, view) => setDoc(doc(db, 'groups', gid, 'tasks', shareId), { ownerUid: uid, view: !!view, at: Date.now() });
export async function listGroupTasks(gid) { const s = await getDocs(collection(db, 'groups', gid, 'tasks')); return s.docs.map((d) => ({ id: d.id, ...d.data() })); }
export const joinShare = (shareId, uid, name, view) => updateDoc(doc(db, 'shares', shareId), { members: arrayUnion(uid), ['names.' + uid]: cleanName(name), ...(view ? { viewers: arrayUnion(uid) } : {}) });
/* The database rules accept one new person per write (each must be your friend or a member of the task's group),
   so people are added one by one. Returns the people who could not be added. */
async function addMembers(ref, people, viewers) {
  const skipped = [];
  for (const p of people) {
    try {
      await updateDoc(ref, { members: arrayUnion(p.uid), ['names.' + p.uid]: cleanName(p.name), ...(viewers.includes(p.uid) ? { viewers: arrayUnion(p.uid) } : {}) });
    } catch (e) { if (e.code !== 'permission-denied') throw e; skipped.push({ uid: p.uid, name: cleanName(p.name) }); }
  }
  return skipped;
}
const skipMessage = (skipped) => `${skipped.map((p) => p.name).join(', ')} could not be added: only friends and members of the group can be added.`;
const uniquePeople = (people, uid) => [...new Map(people.filter((p) => p.uid && p.uid !== uid).map((p) => [p.uid, p])).values()].slice(0, 29);
export async function createShare(uid, ownerName, task, people, viewers, extra = {}) {
  const ref = doc(collection(db, 'shares')), now = Date.now(), name = cleanName(ownerName, 'Owner');
  const list = uniquePeople(people, uid), view = viewers.filter((v) => v !== uid);
  const groupView = allView([uid, ...list.map((p) => p.uid)], view);
  await setDoc(ref, {
    ownerUid: uid, ownerName: name, sourceId: task.id, members: [uid], viewers: [], names: { [uid]: name },
    task: shareFields(task), rev: 1, updatedAt: now, updatedBy: uid, createdAt: now,
    ...(extra.groupId ? { groupId: String(extra.groupId), groupName: cleanName(extra.groupName, 'Group'), assignee: String(extra.assignee || ''), ring: extra.ring !== false, groupView } : {}),
  });
  const skipped = await addMembers(ref, list, view);
  if (list.length && skipped.length === list.length) { await deleteDoc(ref); throw new Error(skipMessage(skipped)); }
  if (skipped.length) extra.onSkip?.(skipMessage(skipped));
  if (extra.groupId) indexGroupTask(String(extra.groupId), ref.id, uid, groupView).catch(() => {});
  return ref.id;
}
export async function updateShareMembers(id, uid, people, viewers, group, onSkip) {
  const ref = doc(db, 'shares', id), s = await getDoc(ref);
  if (!s.exists()) throw new Error('This shared task no longer exists.');
  const d = s.data(), names = { [uid]: d.names?.[uid] || d.ownerName }, members = [uid];
  for (const p of people) if (p.uid && !members.includes(p.uid)) { members.push(p.uid); names[p.uid] = cleanName(p.name || d.names?.[p.uid]); }
  const gf = group === undefined ? {} : group ? (d.groupId === group.id ? {} : { groupId: String(group.id), groupName: cleanName(group.name, 'Group'), assignee: '', ring: true }) : { groupId: deleteField(), groupName: deleteField(), assignee: deleteField(), ring: deleteField() };
  const gid = group === undefined ? d.groupId : group ? String(group.id) : '';
  const removed = (d.members || []).filter((m) => !members.includes(m)), blocked = [...new Set([...(d.blocked || []), ...removed])].filter((m) => !members.includes(m)).slice(-30);
  const vw = viewers.filter((v) => members.includes(v) && v !== uid);
  // first: removals and settings; then new people, one per write
  const kept = members.filter((m) => (d.members || []).includes(m));
  const keptNames = Object.fromEntries(kept.map((m) => [m, names[m]]));
  await updateDoc(ref, { members: kept, viewers: vw.filter((v) => kept.includes(v)), names: keptNames, ...gf, ...(gid ? { groupView: allView(members, vw), blocked } : {}) });
  const skipped = await addMembers(ref, members.filter((m) => !kept.includes(m)).map((m) => ({ uid: m, name: names[m] })), vw);
  if (skipped.length) onSkip?.(skipMessage(skipped));
  if (gid) indexGroupTask(gid, id, uid, allView(members, vw)).catch(() => {});
  else if (d.groupId) deleteDoc(doc(db, 'groups', d.groupId, 'tasks', id)).catch(() => {});
  return { members, names };
}
const logRef = (id) => collection(db, 'shares', id, 'activity');
export const addActivity = (id, uid, name, text) => addDoc_(logRef(id), { uid, name: cleanName(name), text: String(text).slice(0, 200), at: Date.now() });
const addDoc_ = (col, data) => setDoc(doc(col), data);
/* Comments on a shared task: shares/{id}/comments/{auto} = { uid, name, text, at } */
const comRef = (id) => collection(db, 'shares', id, 'comments');
export const addComment = (id, uid, name, text) => addDoc_(comRef(id), { uid, name: cleanName(name), text: String(text).trim().slice(0, 1000), at: Date.now() });
export const deleteComment = (id, cid) => deleteDoc(doc(db, 'shares', id, 'comments', cid));
export function subscribeComments(id, onData, onError) {
  return onSnapshot(query(comRef(id), orderBy('at', 'desc'), limit(100)), (snap) => onData(snap.docs.map((d) => ({ id: d.id, ...d.data() })).reverse()), onError);
}
/* "Something changed" message for the push worker. A change notice has a fixed id, so a burst of edits becomes one push (the last one wins). */
export const sendNotice = (shareId, fromUid, fromName, toUid, kind, title, body, delayMs = 0) =>
  setDoc(doc(db, 'notices', kind === 'comment' ? `${toUid}_${shareId}_c${Date.now().toString(36)}` : `${toUid}_${shareId}_${fromUid}_change`), {
    toUid, fromUid, fromName: cleanName(fromName), shareId, kind, title: String(title || 'Shared task').slice(0, 120), body: String(body || '').slice(0, 200), fireAt: new Date(Date.now() + delayMs).toISOString(),
  });
/* Change a shared task on top of its newest version (so two people ticking different steps do not erase each other). */
export async function editShare(id, uid, name, mutate, describe, picIds = []) {
  const ref = doc(db, 'shares', id);
  const res = await runTransaction(db, async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists()) throw new Error('This shared task no longer exists.');
    const d = s.data(), before = d.task, after = mutate(JSON.parse(JSON.stringify(before)));
    const rev = (d.rev || 0) + 1;
    tx.update(ref, { task: after, rev, updatedAt: Date.now(), updatedBy: uid, ...(picIds.length ? { pics: arrayUnion(...picIds) } : {}) });
    return { before, after, rev };
  });
  const lines = describe ? describe(res.before, res.after) : [];
  for (const l of lines.slice(0, 5)) await addActivity(id, uid, name, l).catch(() => {});
  return res;
}
/* The owner's own edits (made in the normal task editor) flow into the share the same way. */
export const pushShareTask = (id, uid, name, task, describe, picIds = []) => editShare(id, uid, name, () => shareFields(task), describe, picIds);
/* Pictures of a shared task: shares/{id}/photos/{pid} = { d: dataURL, w, h, t, by } */
export const saveSharePhoto = (id, uid, pid, rec) => setDoc(doc(db, 'shares', id, 'photos', pid), { d: rec.d, w: rec.w || 0, h: rec.h || 0, t: rec.t || Date.now(), by: uid });
export const addSharePics = (id, pids) => updateDoc(doc(db, 'shares', id), { pics: arrayUnion(...pids) });
export async function getSharePhoto(id, pid) { const s = await getDoc(doc(db, 'shares', id, 'photos', pid)); return s.exists() ? s.data() : null; }
export function subscribeActivity(id, onData, onError) {
  return onSnapshot(query(logRef(id), orderBy('at', 'desc'), limit(30)), (snap) => onData(snap.docs.map((d) => ({ id: d.id, ...d.data() }))), onError);
}
export async function leaveShare(id, uid) {
  const ref = doc(db, 'shares', id), s = await getDoc(ref);
  if (!s.exists()) return;
  const d = s.data(), names = { ...(d.names || {}) }; delete names[uid];
  await updateDoc(ref, { members: d.members.filter((m) => m !== uid), viewers: (d.viewers || []).filter((m) => m !== uid), names });
}
export async function stopShare(id) {
  try { const s = await getDoc(doc(db, 'shares', id)); if (s.exists() && s.data().groupId) await deleteDoc(doc(db, 'groups', s.data().groupId, 'tasks', id)); } catch { /* best effort */ }
  for (const sub of ['activity', 'photos', 'comments']) { // clean up the log and the pictures, best effort
    try { const a = await getDocs(collection(db, 'shares', id, sub)); const b = writeBatch(db); a.docs.slice(0, 450).forEach((x) => b.delete(x.ref)); await b.commit(); } catch { /* ignore */ }
  }
  await deleteDoc(doc(db, 'shares', id));
}
export async function listReminderIds(uid) {
  const s = await getDocs(query(collection(db, 'reminders'), where('uid', '==', uid)));
  return s.docs.map((d) => d.id);
}

/* =====================================================
   Group notices (announcements): groups/{gid}/announcements/{auto} = { by, byName, text, pinned, at }
   Only the owner of the group posts, pins and deletes. Every member reads. A push goes through the same notices queue
   as shared-task messages: notices/{id} with kind "announcement" and the group id in shareId.
   ===================================================== */
const annCol = (gid) => collection(db, 'groups', gid, 'announcements');
export const postAnnouncement = (gid, uid, name, text, pinned) =>
  setDoc(doc(annCol(gid)), { by: uid, byName: cleanName(name, 'Admin'), text: String(text).trim().slice(0, 600), pinned: !!pinned, at: Date.now() });
export const pinAnnouncement = (gid, aid, pinned) => updateDoc(doc(db, 'groups', gid, 'announcements', aid), { pinned: !!pinned });
export const deleteAnnouncement = (gid, aid) => deleteDoc(doc(db, 'groups', gid, 'announcements', aid));
export function subscribeAnnouncements(gid, onData, onError) {
  return onSnapshot(query(annCol(gid), orderBy('at', 'desc'), limit(40)), (snap) => onData(snap.docs.map((d) => ({ id: d.id, ...d.data() }))), onError);
}
export const sendAnnouncementNotice = (gid, fromUid, fromName, toUid, groupName, body) =>
  setDoc(doc(db, 'notices', `${toUid}_${gid}_a${Date.now().toString(36)}`), {
    toUid, fromUid, fromName: cleanName(fromName), shareId: gid, kind: 'announcement', title: String(groupName || 'Group notice').slice(0, 120),
    body: String(body || '').slice(0, 200), fireAt: new Date().toISOString(),
  });

/* =====================================================
   Delete my account: every document that belongs to me, then the sign-in itself.
   Safe to run again if it stops half way.
   ===================================================== */
export const signInProvider = () => (auth.currentUser?.providerData || []).some((p) => p.providerId === 'password') ? 'password' : 'google';
/* Firebase asks for a fresh sign-in before an account can be deleted. */
export async function confirmIdentity(password) {
  const u = auth.currentUser;
  if (!u) throw new Error('You are not signed in.');
  if (signInProvider() === 'password') return reauthenticateWithCredential(u, EmailAuthProvider.credential(u.email, password));
  return reauthenticateWithPopup(u, new GoogleAuthProvider());
}
async function removeDocs(refs) {
  for (let i = 0; i < refs.length; i += 400) { const b = writeBatch(db); refs.slice(i, i + 400).forEach((r) => b.delete(r)); await b.commit(); }
}
const refsOf = async (q) => (await getDocsFromServer(q)).docs.map((d) => d.ref);
export async function deleteAccount(progress = () => {}) {
  const u = auth.currentUser;
  if (!u) throw new Error('You are not signed in.');
  const uid = u.uid;

  progress('Removing your friend code');
  const prof = await getDocFromServer(doc(db, 'profiles', uid));
  if (prof.exists()) await removeDocs([doc(db, 'codes', prof.data().code), doc(db, 'profiles', uid)]);

  progress('Removing shared tasks');
  const shares = (await getDocsFromServer(query(collection(db, 'shares'), where('members', 'array-contains', uid)))).docs;
  for (const s of shares) {
    const d = s.data();
    if (d.ownerUid === uid) {
      if (d.groupId) await deleteDoc(doc(db, 'groups', d.groupId, 'tasks', s.id)).catch(() => {});
      for (const sub of ['activity', 'photos', 'comments']) await removeDocs(await refsOf(collection(s.ref, sub)));
      await deleteDoc(s.ref);
    } else {
      for (const sub of ['activity', 'comments']) await removeDocs(await refsOf(query(collection(s.ref, sub), where('uid', '==', uid))));
      await leaveShare(s.id, uid);
    }
  }

  progress('Leaving groups');
  const mine = (await getDocsFromServer(collection(db, 'users', uid, 'groups'))).docs;
  for (const g of mine) {
    let info = null;
    try { const s = await getDocFromServer(doc(db, 'groups', g.id)); info = s.exists() ? s.data() : null; } catch (e) { if (e.code !== 'permission-denied') throw e; } // not a member any more
    if (info && info.ownerUid === uid) await deleteGroup(uid, g.id, g.data().invite);
    else if (info) await leaveGroup(uid, g.id);
    else await deleteDoc(g.ref);
  }

  progress('Removing friends and reminders');
  await removeDocs(await refsOf(query(collection(db, 'friendships'), where('members', 'array-contains', uid))));
  await removeDocs(await refsOf(query(collection(db, 'reminders'), where('uid', '==', uid))));

  progress('Removing your tasks and photos');
  for (const sub of ['photos', 'tasks', 'devices', 'settings', 'groups']) await removeDocs(await refsOf(collection(db, 'users', uid, sub)));
  await deleteDoc(doc(db, 'users', uid));

  progress('Deleting your sign-in');
  await deleteUser(u);
}
/* After deleting: drop the offline copy kept in this browser. */
export async function wipeCache() {
  try { await terminate(db); await clearIndexedDbPersistence(db); } catch { /* cleared on next start at the latest */ }
}
