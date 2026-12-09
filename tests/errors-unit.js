/* Unit tests for errors.js (plain-words error explanations).  Run:  node tests/errors-unit.js */
import { explainError } from '../errors.js';

let pass = 0, fail = 0;
const eq = (name, got, want) => {
  if (got === want) pass++;
  else { fail++; console.log('FAIL', name, '\n  got :', JSON.stringify(got), '\n  want:', JSON.stringify(want)); }
};
const code = (e, w) => explainError(e, w).code;
const E = (c, m) => Object.assign(new Error(m), { code: c });

eq('permission', code(E('permission-denied', 'Missing or insufficient permissions.')), 'NOT-ALLOWED');
eq('permission by text only', code(new Error('Missing or insufficient permissions.')), 'NOT-ALLOWED');
eq('signed out', code(E('auth/user-token-expired', 'x')), 'SIGNED-OUT');
eq('unauthenticated', code(E('unauthenticated', 'x')), 'SIGNED-OUT');
eq('limit', code(E('resource-exhausted', 'Quota exceeded.')), 'LIMIT-REACHED');
eq('too big', code(E('invalid-argument', 'Document exceeds the maximum allowed size of 1,048,576 bytes')), 'TOO-BIG');
eq('device full', code({ name: 'QuotaExceededError', message: 'localStorage is full' }), 'DEVICE-FULL');
eq('network', code(E('unavailable', 'The service is currently unavailable.')), 'NO-CONNECTION');
eq('fetch', code(new TypeError('Failed to fetch')), 'NO-CONNECTION');
eq('not found', code(E('not-found', 'No document to update')), 'NOT-FOUND');
eq('try again', code(E('aborted', 'Too much contention on these documents.')), 'TRY-AGAIN');
eq('bad data', code(E('invalid-argument', 'Unsupported field value: undefined')), 'BAD-DATA');
eq('photo', code(new Error('The image could not be decoded')), 'PHOTO-FAILED');
eq('unknown', code(new TypeError("Cannot read properties of undefined (reading 'x')")), 'APP-ERROR');
eq('string input', code('something odd'), 'APP-ERROR');
eq('empty input', code(undefined), 'APP-ERROR');
eq('title for unknown', explainError(new Error('boom')).title, 'Something went wrong');
eq('where is kept and trimmed', explainError(new Error('x'), 'sync').where, 'sync');
eq('where is limited', explainError(new Error('x'), 'w'.repeat(100)).where.length, 40);
eq('detail is limited', explainError(new Error('d'.repeat(900))).detail.length, 300);
const x = explainError(E('permission-denied', 'Missing or insufficient permissions.'), 'photos');
eq('has what', typeof x.what === 'string' && x.what.length > 10, true);
eq('has a fix', typeof x.fix === 'string' && x.fix.length > 10, true);
eq('detail has the code', /permission-denied/.test(x.detail), true);

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
