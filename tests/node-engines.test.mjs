import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const readJson = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));

// jsdom (UI tests) has the strictest Node.js requirement of the toolchain. When
// a dependency update changes it, update engines.node and the README with it.
test('engines.node matches the lockfile and the test toolchain requirement', () => {
    const packageJson = readJson('../package.json');
    const lock = readJson('../package-lock.json');
    assert.equal(lock.packages[''].engines.node, packageJson.engines.node);
    assert.equal(lock.packages['node_modules/jsdom'].engines.node, packageJson.engines.node);
});
