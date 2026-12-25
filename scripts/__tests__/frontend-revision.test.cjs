'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { frontendRevision } = require('../frontend-revision.cjs');

const repo = { full_name: 'zvenfit/zvenfit-autotests' };
const event = (body, source = repo) => ({
  repository: repo,
  pull_request: { body, head: { repo: source } },
});
const frontend = {
  base: { ref: 'main' },
  head: { repo: { full_name: 'zvenfit/zvenfit-frontend' } },
  state: 'open',
  mergeable: true,
  merge_commit_sha: 'a'.repeat(40),
};

test('pushes, unpaired tests and forks use main without a lookup', () => {
  for (const payload of [{}, event(null), event('Ordinary PR'), event('Frontend-PR: 9', { full_name: 'fork/tests' })]) {
    assert.equal(frontendRevision(payload, assert.fail), 'main');
  }
});

test('paired tests use the prepared merge commit until the frontend lands', () => {
  const paired = event('Test the UI\r\nFrontend-PR: 9\r\n');
  assert.equal(frontendRevision(paired, id => {
    assert.equal(id, '9');
    return frontend;
  }), frontend.merge_commit_sha);
  assert.equal(frontendRevision(paired, () => ({ ...frontend, merged: true, state: 'closed' })), 'main');
});

test('a malformed or unavailable pairing fails instead of testing the wrong commit', () => {
  for (const body of ['Frontend-PR: other', 'Frontend-PR: 9\nFrontend-PR: 10']) {
    assert.throws(() => frontendRevision(event(body), assert.fail), /Frontend-PR/);
  }
  for (const override of [
    { state: 'closed' }, { base: { ref: 'release' } }, { head: { repo: null } },
    { mergeable: false }, { merge_commit_sha: null },
  ]) {
    assert.throws(() => frontendRevision(event('Frontend-PR: 9'), () => ({ ...frontend, ...override })));
  }
});
