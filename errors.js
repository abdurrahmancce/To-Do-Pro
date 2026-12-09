/* errors.js: turns a technical error into a plain explanation.
   explainError(err, where) -> { code, title, what, fix, detail, where }
   code is a short word people can quote when they ask for help. It never contains task content. */
const RULES = [
  { re: /permission-denied|missing or insufficient permissions/i, code: 'NOT-ALLOWED', title: 'Not allowed', what: 'The server refused this change.', fix: 'Sign out and sign in again. If it keeps happening, the app owner needs to publish the latest Firestore rules.' },
  { re: /unauthenticated|requires-recent-login|user-token-expired|id-token-expired|user-disabled/i, code: 'SIGNED-OUT', title: 'You were signed out', what: 'Your sign-in is no longer valid.', fix: 'Sign in again. Your tasks on this device are safe.' },
  { re: /resource-exhausted|quota exceeded|too-many-requests/i, code: 'LIMIT-REACHED', title: 'Limit reached', what: 'The cloud service says there were too many requests or the free daily limit is used up.', fix: 'Wait a while and try again. Your changes are saved on this device.' },
  { re: /maximum allowed size|exceeds the maximum|request entity too large|payload too large/i, code: 'TOO-BIG', title: 'Too big to save', what: 'This task is larger than the database allows (about 1 MB).', fix: 'Remove a few photos or shorten very long notes, then try again.' },
  { re: /QuotaExceededError|NS_ERROR_DOM_QUOTA|storage is full|localStorage is full/i, code: 'DEVICE-FULL', title: 'This device is full', what: 'There is no room left to store your latest changes on this device.', fix: 'Shorten big notes, remove photos, or sign in to keep everything in the cloud.' },
  { re: /unavailable|network|offline|failed to fetch|load failed|err_internet|timed out|timeout|deadline-exceeded/i, code: 'NO-CONNECTION', title: 'No connection', what: 'The app could not reach the server.', fix: 'Your changes are saved on this device and will upload when you are back online.' },
  { re: /not-found|no such document/i, code: 'NOT-FOUND', title: 'Item not found', what: 'What you tried to open or change no longer exists. Someone may have removed it.', fix: 'Reload the page. If it keeps happening, press Report.' },
  { re: /aborted|failed-precondition|already-exists|cancelled/i, code: 'TRY-AGAIN', title: 'Please try again', what: 'Two changes happened at the same moment and the server could not apply this one.', fix: 'Try the same action once more.' },
  { re: /invalid-argument|unsupported field value|invalid data/i, code: 'BAD-DATA', title: 'Could not save this data', what: 'Some of the information was not in a form the database accepts.', fix: 'Press Report and include the details so it can be fixed.' },
  { re: /decode|bitmap|unsupported image|image could not|could not read image/i, code: 'PHOTO-FAILED', title: 'Photo could not be added', what: 'The picture could not be read or shrunk on this device.', fix: 'Try another picture, or take a new photo.' },
];
export function explainError(err, where = '') {
  const parts = [];
  if (err && typeof err === 'object') { if (err.code) parts.push(String(err.code)); if (err.name && err.name !== 'Error') parts.push(String(err.name)); if (err.message) parts.push(String(err.message)); }
  else if (err != null) parts.push(String(err));
  const raw = parts.join(' ').replace(/\s+/g, ' ').trim() || 'unknown error';
  const hit = RULES.find((r) => r.re.test(raw));
  return {
    code: hit ? hit.code : 'APP-ERROR',
    title: hit ? hit.title : 'Something went wrong',
    what: hit ? hit.what : 'The app ran into an unexpected problem.',
    fix: hit ? hit.fix : 'Reload the page. If it happens again, press Report so it can be fixed.',
    detail: raw.slice(0, 300),
    where: String(where || '').slice(0, 40),
  };
}
