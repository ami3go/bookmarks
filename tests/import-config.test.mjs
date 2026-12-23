import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeImportedConfiguration } from '../src/import-config.js';

test('normalizeImportedConfiguration ignores imported history', () => {
    const input = {
        schemaVersion: 2,
        title: 'Imported',
        services: [],
        history: [{ id: 'x', config: {} }]
    };
    const result = normalizeImportedConfiguration(input);
    
    assert.deepEqual(result.history, []);
    assert.equal(result.title, 'Imported');
});