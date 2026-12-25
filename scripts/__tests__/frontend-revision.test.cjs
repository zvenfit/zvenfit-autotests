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

test('stacked drafts only accept the declared parent PR from the frontend repository', () => {
  const paired = event('Frontend-PR: 164 on 150');
  paired.pull_request.draft = true;
  const parent = { ...frontend, head: { ...frontend.head, ref: 'feature/notice' } };
  const draft = { ...frontend, draft: true, base: { ref: parent.head.ref } };
  const lookup = id => id === '164' ? draft : parent;
  assert.equal(frontendRevision(paired, lookup), draft.merge_commit_sha);
  assert.throws(() => frontendRevision(event('Frontend-PR: 164 on 150'), lookup));
  for (const change of [{ draft: false }, { head: { repo: null } }, { merged: true }]) {
    assert.throws(() => frontendRevision(paired, id => id === '164' ? { ...draft, ...change } : parent));
  }
  for (const change of [
    { state: 'closed' }, { base: { ref: 'elsewhere' } },
    { head: { ...parent.head, ref: 'other' } }, { head: { ...parent.head, repo: null } },
  ]) {
    assert.throws(() => frontendRevision(paired, id => id === '164' ? draft : { ...parent, ...change }));
  }
});
