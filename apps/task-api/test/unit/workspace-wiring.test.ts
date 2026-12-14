import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isAbortError } from '@blueprint/node-kit';

// Node refuses to strip types from files under node_modules/, so workspace packages must be
// consumed through their compiled output. This guards the `exports` map against regressions.
test('@blueprint/node-kit resolves to compiled JavaScript, not TypeScript sources', () => {
  const entry = fileURLToPath(import.meta.resolve('@blueprint/node-kit'));
  assert.match(entry, /[\\/]packages[\\/]node-kit[\\/]dist[\\/]index\.js$/);
});

test('@blueprint/node-kit exports are usable at runtime', () => {
  assert.equal(isAbortError(AbortSignal.abort().reason), true);
});
