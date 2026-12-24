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

test('normalizeImportedConfiguration rejects duplicate ids', () => {
    assert.throws(() => normalizeImportedConfiguration({
        services: [
            { id: 'a1', name: 'One', url: 'http://one.test' },
            { id: 'b2', name: 'Two', url: 'http://two.test' },
            { id: 'a1', name: 'Three', url: 'http://three.test' },
        ],
    }, 'mini-pc.local'), /Bookmarks 1 and 3 have the same id "a1"/);
});

test('normalizeImportedConfiguration rejects launcher ids that collide after cleaning', () => {
    const launcher = (id, port) => ({
        id,
        type: 'gotty-launcher',
        name: `Terminal ${id}`,
        gottyLauncher: { provider: 'gotty', binary: 'gotty', command: 'bash', port, address: '{host}', autoStopMinutes: 0 },
    });
    assert.throws(
        () => normalizeImportedConfiguration({ services: [launcher('web.ui', 47200), launcher('web_ui', 47201)] }, 'mini-pc.local'),
        /Bookmarks 1 and 2 have the same id "web-ui"/
    );
});

test('normalizeImportedConfiguration keeps unique ids and assigns missing ones', () => {
    const result = normalizeImportedConfiguration({
        services: [
            { id: 'a1', name: 'One', url: 'http://one.test' },
            { name: 'Two', url: 'http://two.test' },
        ],
    }, 'mini-pc.local');
    assert.equal(result.services[0].id, 'a1');
    assert.ok(result.services[1].id);
    assert.notEqual(result.services[1].id, 'a1');
});

test('normalizes imported bookmarks and preserves visibility, group order and service metadata', () => {
    const imported = normalizeImportedConfiguration({
        title: 'Imported',
        showHeader: false,
        showTitle: true,
        showSearch: false,
        displayMode: 'compact',
        groupOrder: ['Apps', 'Monitoring'],
        services: [
            { name: 'Grafana', url: 'http://{host}:3000', group: 'Monitoring', favorite: true, openMode: 'same-tab' },
            { name: 'App', url: 'http://{host}:8080', group: 'Apps', tags: ['one', 'two'] },
        ],
    }, 'mini-pc');

    assert.equal(imported.title, 'Imported');
    assert.equal(imported.showHeader, false);
    assert.equal(imported.showTitle, true);
    assert.equal(imported.showSearch, false);
    assert.equal(imported.displayMode, 'compact');
    assert.deepEqual(imported.groupOrder, ['Apps', 'Monitoring']);
    assert.ok(imported.services[1].id);
    assert.equal(imported.services[0].favorite, true);
    assert.equal(imported.services[0].openMode, 'same-tab');
    assert.deepEqual(imported.services[1].tags, ['one', 'two']);
});
