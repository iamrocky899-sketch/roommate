import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authErrorMessage } from './authMessages.js';

test('auth error messages are clear English', () => {
  assert.match(
    authErrorMessage({ code: 'auth/operation-not-allowed' }),
    /not enabled yet/);
  assert.match(
    authErrorMessage({ code: 'auth/invalid-credential' }),
    /incorrect/);
  assert.match(
    authErrorMessage({ code: 'auth/email-already-in-use' }),
    /already exists/);
  assert.match(authErrorMessage(new Error('boom')), /Sign-in failed/);
  assert.match(authErrorMessage(null), /Sign-in failed/);
});
