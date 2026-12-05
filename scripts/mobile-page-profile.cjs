// Match the original CI fingerprint: sha256sum probe lockfile | sha256sum.
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

function currentProfileDigest() {
  const sources = ['scripts/measure-mobile-pages.cjs', 'package-lock.json'];
  const manifest = sources.map(name => {
    const bytes = readFileSync(path.resolve(__dirname, '..', name));
    return sha256(bytes) + '  ' + name + '\n';
  }).join('');
  return sha256(manifest);
}

// Only reviewed versions with the same browser settings, resource selection
// and metric calculations can share the original production baseline.
const directLoadProfiles = new Set([
  '46a5cd7d7700bd320bdc6fc48b5c32b562b9083fd01dd18f8bdc617b95b2e840', // Historical v3.4.1 probe.
  '404f716d0f761014d8c1f9680c4012f3acc5d3e927d72b82e11ee247667bd46e', // Coverage and SHA checks.
  '8de206692ba3b6608aa365798b5fdd330f0be98c4e95821c9ee7e19980d43ceb', // Also rejects redirects.
]);

function compatibleProfiles(before, after) {
  if (!before || !after) return false;
  return before === after || (directLoadProfiles.has(before) && directLoadProfiles.has(after));
}

module.exports = { currentProfileDigest, compatibleProfiles };
