'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');

const repository = 'zvenfit/zvenfit-frontend';

function frontendRevision(event, getPullRequest) {
  const pr = event.pull_request;
  if (!pr || pr.head.repo?.full_name !== event.repository.full_name) return 'main';

  const links = (pr.body || '').split(/\r?\n/).filter(line => line.startsWith('Frontend-PR:'));
  if (!links.length) return 'main';
  const [, number, parentNumber] = /^Frontend-PR:\s*([1-9]\d*)(?: on ([1-9]\d*))?\s*$/.exec(links[0]) || [];
  if (links.length !== 1 || !number) throw new Error('Expected one Frontend-PR field with a positive PR number');

  const frontend = getPullRequest(number);
  if (parentNumber) {
    if (!pr.draft || !frontend.draft || frontend.merged) throw new Error('Only paired drafts may use a parent PR');
    const parent = getPullRequest(parentNumber);
    if (parent.state !== 'open' || parent.base.ref !== 'main' ||
        parent.head.repo?.full_name !== repository || parent.head.ref !== frontend.base.ref) {
      throw new Error('The frontend draft must target the declared open parent PR');
    }
  } else {
    if (frontend.base.ref !== 'main') throw new Error('The frontend PR must target main');
    if (frontend.merged) return 'main';
  }
  if (frontend.state !== 'open' || frontend.head.repo?.full_name !== repository) {
    throw new Error('Expected an open frontend PR from the same repository');
  }
  // GitHub prepares this commit from the branch and its current base.
  if (!frontend.mergeable || !/^[0-9a-f]{40}$/.test(frontend.merge_commit_sha)) {
    throw new Error('No test merge available for the frontend PR. Check conflicts and retry.');
  }
  return frontend.merge_commit_sha;
}

if (require.main === module) {
  const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const ref = frontendRevision(event, number => JSON.parse(
    execFileSync('gh', ['api', `repos/${repository}/pulls/${number}`], { encoding: 'utf8' }),
  ));
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `ref=${ref}\n`);
  console.log('Frontend revision', ref);
}

module.exports = { frontendRevision };
