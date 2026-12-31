/* Tests for firestore.rules. Run with the Firestore emulator:  npm run test:rules  (needs Java 25) */
import fs from 'fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection, query, where, writeBatch, arrayUnion } from 'firebase/firestore';

const env = await initializeTestEnvironment({
  projectId: 'demo-todopro',
  firestore: { rules: fs.readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') },
});
const as = (uid) => env.authenticatedContext(uid).firestore();
const amy = as('amy'), bob = as('bob'), eve = as('eve');
const seed = (path, data) => env.withSecurityRulesDisabled((c) => setDoc(doc(c.firestore(), path), data));

let pass = 0, fail = 0;
async function T(name, fn) {
  try { await fn(); pass++; console.log('PASS -', name); }
  catch (e) { fail++; console.log('FAIL -', name, '->', String(e.message).split('\n')[0]); }
}
const task = { title: 'Plan', notes: '', subtasks: [], tags: [], photos: [] };
const newShare = (owner, extra = {}) => ({ ownerUid: owner, ownerName: owner, sourceId: 't1', members: [owner], viewers: [], names: { [owner]: owner }, task, rev: 1, updatedAt: 1, updatedBy: owner, createdAt: 1, ...extra });
const add = (db, sid, uid, view) => updateDoc(doc(db, 'shares', sid), { members: arrayUnion(uid), ['names.' + uid]: uid, ...(view ? { viewers: arrayUnion(uid) } : {}) });

await env.clearFirestore();
await seed('friendships/amy_bob', { members: ['amy', 'bob'], requester: 'amy', status: 'accepted', createdAt: 1 });
await seed('friendships/amy_eve', { members: ['amy', 'eve'], requester: 'eve', status: 'pending', createdAt: 1 });

/* ---- private data ---- */
await T('own task: allowed; somebody else: refused', async () => {
  await assertSucceeds(setDoc(doc(amy, 'users/amy/tasks/t1'), { title: 'Mine' }));
  await assertFails(getDoc(doc(eve, 'users/amy/tasks/t1')));
});

/* ---- friend code ---- */
await T('friend code: created with the profile, one per person', async () => {
  const b = writeBatch(amy);
  b.set(doc(amy, 'codes/AAAA2222'), { uid: 'amy' });
  b.set(doc(amy, 'profiles/amy'), { name: 'Amy', code: 'AAAA2222', createdAt: 1 });
  await assertSucceeds(b.commit());
  await assertFails(setDoc(doc(amy, 'codes/BBBB3333'), { uid: 'amy' }));
  await assertFails(deleteDoc(doc(eve, 'codes/AAAA2222')));
  await assertFails(deleteDoc(doc(eve, 'profiles/amy')));
});

/* ---- shared tasks ---- */
await T('share: cannot be created with other people already in it', async () => {
  await assertFails(setDoc(doc(eve, 'shares/x1'), newShare('eve', { members: ['eve', 'bob'] })));
});
await T('share: a friend can be added', async () => {
  await assertSucceeds(setDoc(doc(amy, 'shares/s1'), newShare('amy')));
  await assertSucceeds(add(amy, 's1', 'bob'));
});
await T('share: a pending request or a stranger cannot be added', async () => {
  await assertFails(add(amy, 's1', 'eve'));
  await assertSucceeds(setDoc(doc(eve, 'shares/s2'), newShare('eve')));
  await assertFails(add(eve, 's2', 'bob'));
});
await T('share: group members can be added, a group I am not in cannot be used', async () => {
  await seed('groups/g1', { name: 'G', ownerUid: 'amy', createdAt: 1 });
  await seed('groups/g1/members/amy', { name: 'Amy', role: 'owner', joinedAt: 1 });
  await seed('groups/g1/members/cat', { name: 'Cat', role: 'member', joinedAt: 2 });
  await assertSucceeds(setDoc(doc(amy, 'shares/s3'), newShare('amy', { groupId: 'g1', groupName: 'G' })));
  await assertSucceeds(add(amy, 's3', 'cat'));
  await assertFails(setDoc(doc(eve, 'shares/x2'), newShare('eve', { groupId: 'g1', groupName: 'G' })));
});
await T('share: a member who leaves cannot touch other people', async () => {
  await seed('shares/s4', newShare('amy', { members: ['amy', 'bob', 'cat'], viewers: ['cat'], names: { amy: 'a', bob: 'b', cat: 'c' } }));
  await assertFails(updateDoc(doc(bob, 'shares/s4'), { members: ['amy', 'cat'], viewers: [], names: { amy: 'a', cat: 'c' } }));
  await assertFails(updateDoc(doc(bob, 'shares/s4'), { members: ['amy', 'cat'], viewers: ['cat'], names: { amy: 'changed', cat: 'c' } }));
  await assertSucceeds(updateDoc(doc(bob, 'shares/s4'), { members: ['amy', 'cat'], viewers: ['cat'], names: { amy: 'a', cat: 'c' } }));
});

/* ---- reminders and notices ---- */
const reminder = (uid, extra = {}) => ({ uid, title: 'R', fireAt: '2030-01-01T00:00:00.000Z', ...extra });
await T('reminder: own id only, no extra fields, no pointing at another task', async () => {
  await assertSucceeds(setDoc(doc(amy, 'reminders/t1'), reminder('amy', { id: 't1' })));
  await assertSucceeds(setDoc(doc(amy, 'reminders/sh_s1_amy'), reminder('amy', { shareId: 's1' })));
  await assertFails(setDoc(doc(eve, 'reminders/sh_s1_bob'), reminder('eve')));
  await assertFails(setDoc(doc(eve, 'reminders/abc'), reminder('eve', { taskId: 't1' })));
  await assertFails(setDoc(doc(eve, 'reminders/abc'), reminder('eve', { extra: 1 })));
  await assertSucceeds(getDocs(query(collection(amy, 'reminders'), where('uid', '==', 'amy'))));
});
const notice = (from, to) => ({ toUid: to, fromUid: from, fromName: from, shareId: 's1', kind: 'change', title: 'T', body: 'B', fireAt: '2030-01-01T00:00:00.000Z' });
await T('notice: members only, and nobody can overwrite another sender', async () => {
  await assertSucceeds(setDoc(doc(amy, 'notices/bob_s1_amy_change'), notice('amy', 'bob')));
  await assertFails(setDoc(doc(bob, 'notices/bob_s1_amy_change'), notice('bob', 'amy')));
  await assertFails(setDoc(doc(eve, 'notices/bob_s1_eve_change'), notice('eve', 'bob')));
});

/* ---- account deletion ---- */
await T('delete account: each step is allowed', async () => {
  await seed('shares/s5', newShare('bob', { members: ['bob', 'amy'], names: { bob: 'b', amy: 'a' } }));
  await seed('shares/s5/activity/a1', { uid: 'amy', name: 'Amy', text: 'x', at: 1 });
  await seed('shares/s5/comments/c1', { uid: 'amy', name: 'Amy', text: 'x', at: 1 });
  await assertSucceeds((async () => { const b = writeBatch(amy); b.delete(doc(amy, 'codes/AAAA2222')); b.delete(doc(amy, 'profiles/amy')); await b.commit(); })());
  await assertSucceeds(getDocs(query(collection(amy, 'shares'), where('members', 'array-contains', 'amy'))));
  for (const sub of ['activity', 'comments']) {
    const mine = await getDocs(query(collection(amy, 'shares/s5/' + sub), where('uid', '==', 'amy')));
    for (const d of mine.docs) await assertSucceeds(deleteDoc(d.ref));
  }
  await assertSucceeds(updateDoc(doc(amy, 'shares/s5'), { members: ['bob'], viewers: [], names: { bob: 'b' } }));
  await assertSucceeds(deleteDoc(doc(amy, 'friendships/amy_bob')));
  const g = writeBatch(amy);
  g.delete(doc(amy, 'groups/g1/members/amy')); g.delete(doc(amy, 'groups/g1/members/cat')); g.delete(doc(amy, 'groups/g1'));
  await assertSucceeds(g.commit());
  await assertSucceeds(deleteDoc(doc(amy, 'users/amy/tasks/t1')));
  await assertSucceeds(deleteDoc(doc(amy, 'users/amy')));
});

await env.cleanup();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
