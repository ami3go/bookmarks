import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import React from 'react';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://mini-pc.local/',
    pretendToBeVisual: true,
});

function defineGlobal(name, value) {
    Object.defineProperty(globalThis, name, {
        configurable: true,
        writable: true,
        value,
    });
}

defineGlobal('window', dom.window);
defineGlobal('document', dom.window.document);
defineGlobal('navigator', dom.window.navigator);
defineGlobal('HTMLElement', dom.window.HTMLElement);
defineGlobal('Element', dom.window.Element);
defineGlobal('SVGElement', dom.window.SVGElement);
defineGlobal('HTMLInputElement', dom.window.HTMLInputElement);
defineGlobal('HTMLSelectElement', dom.window.HTMLSelectElement);
defineGlobal('Node', dom.window.Node);
defineGlobal('Event', dom.window.Event);
defineGlobal('CustomEvent', dom.window.CustomEvent);
defineGlobal('MouseEvent', dom.window.MouseEvent);
defineGlobal('KeyboardEvent', dom.window.KeyboardEvent);
defineGlobal('MutationObserver', dom.window.MutationObserver);
defineGlobal('getComputedStyle', dom.window.getComputedStyle.bind(dom.window));
defineGlobal('requestAnimationFrame', callback => setTimeout(() => callback(Date.now()), 0));
defineGlobal('cancelAnimationFrame', handle => clearTimeout(handle));
defineGlobal('ResizeObserver', class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
});

if (!dom.window.matchMedia) {
    dom.window.matchMedia = query => ({
        matches: false,
        media: query,
        onchange: null,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() { return false; },
    });
}

// React logs each missing-key warning only once per component, so record them
// for the whole file; the last test asserts that none were logged.
const reactKeyWarnings = [];
const originalConsoleError = console.error;
console.error = (...args) => {
    if (typeof args[0] === 'string' && args[0].includes('unique "key" prop'))
        reactKeyWarnings.push(args.map(String).join(' '));
    originalConsoleError(...args);
};

const { act, cleanup, fireEvent, render, screen, waitFor } = await import('@testing-library/react');
const { DashboardHeader } = await import('../src/dashboard-header.jsx');
const { ServiceCard } = await import('../src/service-card.jsx');
const { useBookmarkManagement } = await import('../src/use-bookmark-management.js');
const { useDashboardView } = await import('../src/use-dashboard-view.js');
const { usePageSettings } = await import('../src/use-page-settings.js');

const BASE_CONFIG = {
    schemaVersion: 1,
    title: 'Services',
    subtitle: 'Local services',
    eyebrow: 'Mini PC',
    showEyebrow: true,
    showHeader: true,
    showTitle: true,
    showSearch: true,
    displayMode: 'cards',
    groupOrder: [],
    services: [],
    history: [],
};

afterEach(() => {
    cleanup();
    window.localStorage.clear();
    delete window.cockpit;
});

function CollapsedHarness({ config, loaded }) {
    const view = useDashboardView(config, loaded);
    return <output data-testid="collapsed">{JSON.stringify([...view.collapsedGroups])}</output>;
}

test('collapsed groups survive the placeholder configuration before the real file loads', async () => {
    window.localStorage.setItem('cockpit-bookmarks:collapsed-groups', JSON.stringify(['group:Applications']));
    const { rerender } = render(<CollapsedHarness config={BASE_CONFIG} loaded={false} />);
    assert.match(screen.getByTestId('collapsed').textContent, /group:Applications/);
    assert.equal(window.localStorage.getItem('cockpit-bookmarks:collapsed-groups'), '["group:Applications"]');

    const loadedConfig = {
        ...BASE_CONFIG,
        services: [{ id: 'one', name: 'One', url: 'http://one.test', group: 'Applications' }],
    };
    rerender(<CollapsedHarness config={loadedConfig} loaded />);
    await waitFor(() => assert.match(screen.getByTestId('collapsed').textContent, /group:Applications/));
});

function SettingsPreviewHarness() {
    const saved = {
        ...BASE_CONFIG,
        title: 'Saved hidden title',
        eyebrow: 'Saved eyebrow',
        showHeader: false,
        showTitle: false,
        showEyebrow: false,
        services: [{ id: 'one', name: 'Alpha', url: 'http://alpha.test', group: 'Applications' }],
    };
    const settings = usePageSettings(saved);
    const view = useDashboardView(settings.previewConfig, true, settings.open);
    return (
        <>
            <DashboardHeader
                config={settings.previewConfig}
                editMode
                previewSettings={settings.open}
                canEdit
                saving={false}
                query={view.query}
                setQuery={view.setQuery}
                groupFilter={view.groupFilter}
                setGroupFilter={view.setGroupFilter}
                groups={view.groups}
                onAddBookmark={() => {}}
                onAddApp={() => {}}
                onToggleEditMode={() => {}}
            />
            <button type="button" onClick={() => view.setQuery('does-not-match')}>Set hidden query</button>
            <button type="button" onClick={() => settings.openFor(saved)}>Open preview</button>
            <button type="button" onClick={() => settings.setDraft(current => ({
                ...current,
                title: 'Preview title',
                eyebrow: 'Preview eyebrow',
                showHeader: true,
                showTitle: true,
                showEyebrow: true,
                showSearch: false,
                displayMode: 'compact',
            }))}>Apply preview draft</button>
            <button type="button" onClick={settings.close}>Cancel preview</button>
            <output data-testid="compact">{String(view.compactMode)}</output>
            <output data-testid="visible-count">{String(view.services.length)}</output>
        </>
    );
}

test('page-settings preview reveals hidden header fields, previews density, and restores search filtering on cancel', async () => {
    render(<SettingsPreviewHarness />);
    assert.equal(screen.queryByRole('heading', { level: 1 }), null);
    fireEvent.click(screen.getByRole('button', { name: 'Set hidden query' }));
    await waitFor(() => assert.equal(screen.getByTestId('visible-count').textContent, '0'));

    fireEvent.click(screen.getByRole('button', { name: 'Open preview' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply preview draft' }));
    await waitFor(() => assert.equal(screen.getByRole('heading', { level: 1 }).textContent, 'Preview title'));
    assert.ok(screen.getByText('Preview eyebrow'));
    assert.equal(screen.queryByRole('textbox', { name: 'Search bookmarks' }), null);
    assert.equal(screen.getByTestId('compact').textContent, 'true');
    assert.equal(screen.getByTestId('visible-count').textContent, '1');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel preview' }));
    await waitFor(() => assert.equal(screen.queryByRole('heading', { level: 1 }) === null, true));
    assert.equal(screen.getByRole('textbox', { name: 'Search bookmarks' }).value, 'does-not-match');
    assert.equal(screen.getByTestId('visible-count').textContent, '0');
});

test('ordinary service cards use a real link without nesting the actions control', () => {
    const service = {
        id: 'bookmark-one',
        sourceIndex: 0,
        name: 'Dashboard',
        url: 'http://dashboard.test',
        resolvedUrl: 'http://dashboard.test',
    };
    const { container } = render(
        <ServiceCard
            service={service}
            hostname="mini-pc.local"
            editMode={false}
            canEdit
            saving={false}
            isFavorites={false}
            canMoveUp={false}
            canMoveDown={false}
            selectedBookmark={null}
            dragSource={null}
            compactMode={false}
            onSelectService={() => {}}
            onOpenService={() => {}}
            onStopLauncher={() => {}}
            onRestartLauncher={() => {}}
            onViewOutput={() => {}}
            onSetSelectedBookmark={() => {}}
            onSetDragSource={() => {}}
            onReorderBetween={() => {}}
            onOpenEdit={() => {}}
            onToggleFavorite={() => {}}
            onDuplicateService={() => {}}
            onOpenMoveToGroup={() => {}}
            onMoveWithinGroup={() => {}}
            onRequestDelete={() => {}}
            onShowQr={() => {}}
        />
    );

    const link = screen.getByRole('link', { name: /Dashboard/ });
    assert.equal(link.getAttribute('href'), 'http://dashboard.test');
    assert.equal(link.getAttribute('target'), '_blank');
    assert.match(link.getAttribute('rel'), /noopener/);
    const actions = screen.getByRole('button', { name: 'Actions for Dashboard' });
    assert.equal(link.contains(actions), false);
    assert.equal(container.querySelector('.bookmark-card').getAttribute('role'), null);
});

function ManagementHarness() {
    const [query, setQuery] = React.useState('');
    const pageSettings = {
        open: false,
        draft: {
            title: BASE_CONFIG.title,
            subtitle: BASE_CONFIG.subtitle,
            eyebrow: BASE_CONFIG.eyebrow,
            showEyebrow: true,
            showHeader: true,
            showTitle: true,
            showSearch: true,
            displayMode: 'cards',
        },
        error: '',
        close() {},
        openFor() {},
        setOpen() {},
        setDraft() {},
        setError() {},
    };
    const view = {
        hostname: 'mini-pc.local',
        query,
        setQuery,
        groupFilter: 'all',
        setGroupFilter() {},
        groups: [],
        setDragSource() {},
    };
    const management = useBookmarkManagement({
        config: BASE_CONFIG,
        configError: null,
        configMissing: false,
        canEdit: true,
        view,
        pageSettings,
    });
    return (
        <>
            <button type="button" onClick={management.openAdd}>Open add</button>
            <button type="button" onClick={() => {
                management.updateDraft('name', 'Created through hook');
                management.updateDraft('url', 'http://created.test');
            }}>Fill draft</button>
            <button type="button" onClick={() => management.submitEditor({ preventDefault() {} })} disabled={!management.editor}>Save draft</button>
            <output data-testid="saving">{String(management.saving)}</output>
        </>
    );
}

test('useBookmarkManagement writes an added bookmark through a fake cockpit.file', async () => {
    let stored = { ...BASE_CONFIG };
    let replacedTag = null;
    window.cockpit = {
        message: error => error?.message || String(error),
        file: () => ({
            read: async () => [stored, 'tag-1'],
            replace: async (value, tag) => {
                stored = value;
                replacedTag = tag;
            },
            close() {},
        }),
    };

    render(<ManagementHarness />);
    fireEvent.click(screen.getByRole('button', { name: 'Open add' }));
    fireEvent.click(screen.getByRole('button', { name: 'Fill draft' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));

    await waitFor(() => assert.equal(stored.services.length, 1));
    assert.equal(replacedTag, 'tag-1');
    assert.equal(stored.services[0].name, 'Created through hook');
    assert.equal(stored.services[0].url, 'http://created.test');
});

// Manager-authored tests (hybrid workflow): the worker implemented the behaviour; these tests were
// written and verified by the manager because the worker's attempts were placeholders.

function OpenServiceHarness({ service }) {
    const management = useBookmarkManagement({
        config: { ...BASE_CONFIG, services: [service] },
        configError: null,
        configMissing: false,
        canEdit: true,
        view: { hostname: 'mini-pc.local', query: '', setQuery() {}, groupFilter: 'all', setGroupFilter() {}, groups: [], setDragSource() {} },
        pageSettings: { open: false, draft: {}, error: '', close() {}, openFor() {}, setOpen() {}, setDraft() {}, setError() {} },
    });
    return (
        <>
            <button type="button" onClick={() => management.openService(service)}>Open service</button>
            <output data-testid="open-service-notice">{management.notice?.text || ''}</output>
        </>
    );
}

const idLessLauncher = {
    type: 'gotty-launcher',
    name: 'Terminal',
    url: 'http://mini-pc.local:47200/cb-gotty-t/',
    gottyLauncher: { provider: 'gotty', binary: 'gotty', command: 'bash', port: 47200, address: '{host}', autoStopMinutes: 0 },
};

test('openService refuses to start a launcher without an id and explains why', async () => {
    const originalOpen = window.open;
    let opened = 0;
    window.open = () => { opened += 1; return null; };
    window.cockpit = { message: error => error?.message || String(error) };
    try {
        render(<OpenServiceHarness service={idLessLauncher} />);
        fireEvent.click(screen.getByRole('button', { name: 'Open service' }));
        assert.equal(opened, 0, 'a launcher without an id must not be started');
        await waitFor(() => assert.match(screen.getByTestId('open-service-notice').textContent, /no stable ID/));
    } finally {
        window.open = originalOpen;
        cleanup();
    }
});

test('openService still opens a launcher that has an id', () => {
    const originalOpen = window.open;
    let opened = 0;
    window.open = () => { opened += 1; return null; };
    window.cockpit = { message: error => error?.message || String(error) };
    try {
        // Loopback-only, so the network-exposure confirmation (#123) does not apply here.
        const loopback = { ...idLessLauncher, id: 'terminal-1', gottyLauncher: { ...idLessLauncher.gottyLauncher, address: '127.0.0.1' } };
        render(<OpenServiceHarness service={loopback} />);
        fireEvent.click(screen.getByRole('button', { name: 'Open service' }));
        assert.equal(opened, 1);
        assert.equal(screen.getByTestId('open-service-notice').textContent, '');
    } finally {
        window.open = originalOpen;
        cleanup();
    }
});

test('a configuration read failure shows an explicit error state instead of the first-run prompt', async () => {
    const { AppProviders } = await import('../src/app-providers.jsx');
    const { Application } = await import('../src/app.jsx');
    window.cockpit = {
        message: error => error?.message || String(error),
        permission: () => ({ allowed: true, addEventListener() {}, removeEventListener() {}, close() {} }),
        file: () => ({
            watch: callback => {
                callback(null, null, new Error('permission denied'));
                return { remove() {} };
            },
            close() {},
        }),
    };
    try {
        render(<AppProviders><Application /></AppProviders>);
        await waitFor(() => assert.match(document.body.textContent, /Could not load \/etc\/cockpit\/cockpit-bookmarks\.json/));
        assert.match(document.body.textContent, /permission denied/);
        assert.doesNotMatch(document.body.textContent, /Add your first bookmark/);
        assert.equal(screen.getByRole('button', { name: 'Add bookmark' }).disabled, true);
        assert.equal(screen.getByRole('button', { name: 'Add app' }).disabled, true);
    } finally {
        cleanup();
    }
});

// Regressions from the 2026-12-24 code review (#98–#120).

const reviewView = { hostname: 'mini-pc.local', query: '', setQuery() {}, groupFilter: 'all', setGroupFilter() {}, groups: [], setDragSource() {} };
const reviewPageSettings = { open: false, draft: {}, error: '', close() {}, commit() {}, openFor() {}, setOpen() {}, setDraft() {}, setError() {} };

// Behaves like cockpit.file(): read() is both a Deferred (content, tag) and a promise of the content.
function fakeConfigFile(initial) {
    const file = { stored: initial, writes: 0 };
    window.cockpit = {
        message: error => error?.message || String(error),
        permission: () => ({ allowed: true, addEventListener() {}, removeEventListener() {}, close() {} }),
        file: () => ({
            read: () => {
                const content = file.stored;
                const tag = `tag-${file.writes}`;
                return {
                    done(callback) { callback(content, tag); return this; },
                    fail() { return this; },
                    then: (resolve, reject) => Promise.resolve(content).then(resolve, reject),
                };
            },
            replace: async value => {
                file.stored = value;
                file.writes += 1;
            },
            watch: () => ({ remove() {} }),
            close() {},
        }),
    };
    return file;
}

function ManagementProbe({ config, pageSettings = reviewPageSettings, view = reviewView, onRender }) {
    const management = useBookmarkManagement({
        config,
        configError: null,
        configMissing: false,
        canEdit: true,
        view,
        pageSettings,
    });
    onRender(management);
    return <output data-testid="review-notice">{management.notice?.text || ''}</output>;
}

function renderManagement(config, props = {}) {
    const probe = { current: null };
    render(<ManagementProbe config={config} {...props} onRender={management => { probe.current = management; }} />);
    return probe;
}

function importFile(value) {
    const text = JSON.stringify(value);
    return { target: { files: [{ size: text.length, text: async () => text }], value: '' } };
}

test('importing a configuration replaces the services and keeps the previous state in history (#98)', async () => {
    const file = fakeConfigFile({ ...BASE_CONFIG, services: [{ id: 'old', name: 'Old', url: 'http://old.test' }] });
    const probe = renderManagement(file.stored);

    act(() => probe.current.setEditMode(true));
    await act(() => probe.current.handleImportFile(importFile({
        ...BASE_CONFIG,
        title: 'Imported',
        services: [{ id: 'new', name: 'New', url: 'http://new.test' }],
    })));
    assert.deepEqual(probe.current.importCandidate.services.map(service => service.name), ['New']);

    await act(() => probe.current.confirmImport());
    await waitFor(() => assert.equal(file.writes, 1));
    assert.equal(file.stored.title, 'Imported');
    assert.deepEqual(file.stored.services.map(service => service.name), ['New']);
    assert.deepEqual(file.stored.history.map(entry => entry.config.services[0].name), ['Old']);
    await waitFor(() => assert.equal(screen.getByTestId('review-notice').textContent, 'Imported 1 bookmarks.'));
});

const { DeleteBookmarkDialog } = await import('../src/delete-bookmark-dialog.jsx');

function DeleteProbe({ config, onRender }) {
    const management = useBookmarkManagement({
        config,
        configError: null,
        configMissing: false,
        canEdit: true,
        view: reviewView,
        pageSettings: reviewPageSettings,
    });
    onRender(management);
    return (
        <DeleteBookmarkDialog
            target={management.deleteTarget}
            onClose={() => {}}
            error={management.writeErrors.delete}
            stopFailed={management.deleteStopFailed}
            onDelete={management.deleteBookmark}
            saving={management.saving}
        />
    );
}

test('"Delete anyway" deletes a launcher whose stop failed without retrying the stop (#99)', async () => {
    const launcher = { ...idLessLauncher, id: 'terminal-1' };
    const file = fakeConfigFile({ ...BASE_CONFIG, services: [launcher, { id: 'other', name: 'Other', url: 'http://other.test' }] });
    let stopAttempts = 0;
    window.cockpit.spawn = async args => {
        if (args.includes('stop'))
            stopAttempts += 1;
        throw new Error('Failed to connect to bus: No medium found');
    };
    const probe = { current: null };
    render(<DeleteProbe config={file.stored} onRender={management => { probe.current = management; }} />);

    act(() => probe.current.setEditMode(true));
    act(() => probe.current.requestDelete({ ...launcher, sourceIndex: 0 }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => assert.ok(screen.getByRole('button', { name: 'Delete anyway' })));
    assert.equal(stopAttempts, 1);
    assert.equal(file.writes, 0);

    fireEvent.click(screen.getByRole('button', { name: 'Delete anyway' }));
    await waitFor(() => assert.equal(file.writes, 1));
    assert.equal(stopAttempts, 1, 'Delete anyway must not retry the stop');
    assert.deepEqual(file.stored.services.map(service => service.id), ['other']);
});

const { AppProviders } = await import('../src/app-providers.jsx');
const { TerminalLauncherManager } = await import('../src/terminal-launcher-manager.jsx');

async function withConfirm(answer, callback) {
    const originalConfirm = window.confirm;
    window.confirm = () => answer;
    try {
        return await callback();
    } finally {
        window.confirm = originalConfirm;
    }
}

test('the Applications manager deletes only the chosen launcher, even without an id (#101)', async () => {
    const file = fakeConfigFile({
        ...BASE_CONFIG,
        services: [
            idLessLauncher,
            { name: 'Legacy bookmark', url: 'http://legacy.test' },
            { id: 'kept', name: 'Kept', url: 'http://kept.test' },
        ],
    });
    window.cockpit.spawn = async () => '';

    await withConfirm(true, async () => {
        render(<AppProviders><TerminalLauncherManager /></AppProviders>);
        await waitFor(() => assert.equal(screen.getByRole('button', { name: 'Applications' }).disabled, false));
        fireEvent.click(screen.getByRole('button', { name: 'Applications' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
        await waitFor(() => assert.equal(file.writes, 1));
    });
    assert.deepEqual(file.stored.services.map(service => service.name), ['Legacy bookmark', 'Kept']);
});

test('same-tab bookmark links replace the whole Cockpit tab, not the plugin iframe (#105)', () => {
    const service = {
        id: 'same-tab',
        sourceIndex: 0,
        name: 'Router',
        url: 'http://router.test',
        resolvedUrl: 'http://router.test',
        openMode: 'same-tab',
    };
    render(
        <ServiceCard
            service={service}
            hostname="mini-pc.local"
            editMode={false}
            canEdit
            saving={false}
            isFavorites={false}
            canMoveUp={false}
            canMoveDown={false}
            selectedBookmark={null}
            dragSource={null}
            compactMode={false}
            onSelectService={() => {}}
            onOpenService={() => {}}
            onStopLauncher={() => {}}
            onRestartLauncher={() => {}}
            onViewOutput={() => {}}
            onSetSelectedBookmark={() => {}}
            onSetDragSource={() => {}}
            onReorderBetween={() => {}}
            onOpenEdit={() => {}}
            onToggleFavorite={() => {}}
            onDuplicateService={() => {}}
            onOpenMoveToGroup={() => {}}
            onMoveWithinGroup={() => {}}
            onRequestDelete={() => {}}
            onShowQr={() => {}}
        />
    );

    const link = screen.getByRole('link', { name: /Router/ });
    assert.equal(link.getAttribute('target'), '_top');
    assert.equal(link.getAttribute('rel'), null);
});

const { LauncherEditorDialog } = await import('../src/launcher-editor-dialog.jsx');
const { agentOfEmpiresDraft, buildApplicationService } = await import('../src/application-launcher.js');
const { isAgentOfEmpiresService } = await import('../src/agent-of-empires.js');

test('saving an Agent of Empires launcher stops the running aoe daemon (#106)', async () => {
    const service = buildApplicationService(agentOfEmpiresDraft(8080));
    assert.equal(isAgentOfEmpiresService(service), true);
    const file = fakeConfigFile({ ...BASE_CONFIG, services: [service] });
    const commands = [];
    window.cockpit.spawn = async args => {
        commands.push(args.join(' '));
        if (args[0] === 'bash' && args.at(-1) === 'aoe')
            return '/usr/bin/aoe\n';
        return '';
    };
    let saved = null;

    render(<LauncherEditorDialog service={service} onClose={() => {}} onSaved={value => { saved = value; }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Save launcher' }));
    await waitFor(() => assert.ok(saved));

    assert.equal(file.writes, 1);
    assert.ok(commands.some(command => /(^|\/)aoe serve --stop$/.test(command)), commands.join('\n'));
    assert.equal(commands.some(command => command.startsWith('systemctl --user stop')), false);
});

const { launcherUnitName } = await import('../src/terminal-launcher.js');

test('restoring a snapshot stops launchers it removes or redefines, but not cosmetic changes (#107)', async () => {
    const terminal = port => ({ ...idLessLauncher.gottyLauncher, port });
    const removed = { ...idLessLauncher, id: 'removed', name: 'Removed terminal', gottyLauncher: terminal(47200) };
    const redefined = { ...idLessLauncher, id: 'redefined', name: 'Redefined terminal', gottyLauncher: terminal(47201) };
    const renamed = { ...idLessLauncher, id: 'renamed', name: 'Renamed terminal', gottyLauncher: terminal(47202) };
    const config = { ...BASE_CONFIG, services: [removed, redefined, renamed] };
    const file = fakeConfigFile(config);
    const stopped = [];
    window.cockpit.spawn = async args => {
        if (args[0] === 'systemctl' && args.includes('stop'))
            stopped.push(args.at(-1));
        return '';
    };
    const entry = {
        id: 'snapshot',
        config: {
            ...config,
            services: [{ ...redefined, gottyLauncher: terminal(47203) }, { ...renamed, name: 'Old name' }],
        },
    };
    const probe = renderManagement(config);

    act(() => probe.current.setEditMode(true));
    await act(() => probe.current.restoreHistory(entry));
    await waitFor(() => assert.equal(file.writes, 1));
    assert.deepEqual(stopped, [launcherUnitName('removed'), launcherUnitName('redefined')]);
    assert.deepEqual(file.stored.services.map(service => service.name), ['Redefined terminal', 'Old name']);
    await waitFor(() => assert.equal(screen.getByTestId('review-notice').textContent, 'Configuration restored.'));
});

test('an import reports a removed launcher that could not be stopped (#107)', async () => {
    const file = fakeConfigFile({ ...BASE_CONFIG, services: [{ ...idLessLauncher, id: 'term', name: 'Writable shell' }] });
    window.cockpit.spawn = async () => { throw new Error('Failed to connect to bus'); };
    const probe = renderManagement(file.stored);

    act(() => probe.current.setEditMode(true));
    await act(() => probe.current.handleImportFile(importFile({
        ...BASE_CONFIG,
        services: [{ id: 'new', name: 'New', url: 'http://new.test' }],
    })));
    await act(() => probe.current.confirmImport());
    await waitFor(() => assert.equal(file.writes, 1));
    await waitFor(() => assert.equal(
        screen.getByTestId('review-notice').textContent,
        'Imported 1 bookmarks. Could not stop Writable shell (Failed to connect to bus). It may still be running.'
    ));
});

function SettingsProbe({ config, onRender }) {
    const pageSettings = usePageSettings(config);
    const management = useBookmarkManagement({
        config,
        configError: null,
        configMissing: false,
        canEdit: true,
        view: reviewView,
        pageSettings,
    });
    onRender({ management, pageSettings });
    return (
        <>
            <h1>{pageSettings.previewConfig.title}</h1>
            <output data-testid="settings-error">{pageSettings.error}</output>
        </>
    );
}

function renderSettings(config) {
    const probe = { current: null };
    render(<SettingsProbe config={config} onRender={value => { probe.current = value; }} />);
    act(() => probe.current.management.setEditMode(true));
    act(() => probe.current.management.openSettings());
    return probe;
}

test('an empty page title is rejected instead of being reset to the default (#110)', async () => {
    const file = fakeConfigFile({ ...BASE_CONFIG });
    const probe = renderSettings(file.stored);

    act(() => probe.current.pageSettings.setDraft(draft => ({ ...draft, title: '' })));
    act(() => probe.current.management.submitSettings({ preventDefault() {} }));

    assert.equal(screen.getByTestId('settings-error').textContent, 'Title is required.');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(file.writes, 0);
    assert.equal(probe.current.pageSettings.open, true);
});

test('saved page settings stay on screen until the file watch catches up (#111)', async () => {
    const file = fakeConfigFile({ ...BASE_CONFIG });
    const probe = renderSettings(file.stored);

    act(() => probe.current.pageSettings.setDraft(draft => ({ ...draft, title: 'Renamed dashboard' })));
    assert.equal(screen.getByRole('heading', { level: 1 }).textContent, 'Renamed dashboard');
    act(() => probe.current.management.submitSettings({ preventDefault() {} }));

    await waitFor(() => assert.equal(file.writes, 1));
    await waitFor(() => assert.equal(probe.current.pageSettings.open, false));
    // The config prop still holds the old file contents: the watch has not fired.
    assert.equal(screen.getByRole('heading', { level: 1 }).textContent, 'Renamed dashboard');
    assert.equal(file.stored.title, 'Renamed dashboard');
});

const { EditToolbar } = await import('../src/edit-toolbar.jsx');

test('leaving edit mode with Applications or Discovery open reports them closed (#112)', async () => {
    fakeConfigFile({ ...BASE_CONFIG });
    window.cockpit.spawn = async () => '';
    const reported = { applications: [], discovery: [] };
    const toolbar = visible => (
        <AppProviders>
            <EditToolbar
                visible={visible}
                historyCount={0}
                fileInputRef={{ current: null }}
                onOpenSettings={() => {}}
                onExport={() => {}}
                onOpenHistory={() => {}}
                onTerminalManagerOpenChange={open => reported.applications.push(open)}
                onDiscoveryOpenChange={open => reported.discovery.push(open)}
            />
        </AppProviders>
    );

    const { rerender } = render(toolbar(true));
    await waitFor(() => assert.equal(screen.getByRole('button', { name: 'Applications' }).disabled, false));
    fireEvent.click(screen.getByRole('button', { name: 'Applications' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discover services' }));
    await waitFor(() => assert.equal(reported.applications.at(-1), true));
    await waitFor(() => assert.equal(reported.discovery.at(-1), true));

    rerender(toolbar(false));
    assert.equal(reported.applications.at(-1), false);
    assert.equal(reported.discovery.at(-1), false);
});

const dockerLauncher = {
    id: 'web',
    type: 'docker-launcher',
    name: 'Web container',
    url: 'http://{host}:47300/',
    dockerLauncher: { containerName: 'web-1', image: 'nginx:latest', ports: [{ host: 47300, container: 80, protocol: 'tcp' }] },
};

function recordDockerCommands() {
    const commands = [];
    window.cockpit.spawn = async args => {
        commands.push(args.join(' '));
        if (args[0] === 'docker' && args[1] === 'inspect')
            return 'running\n';
        return '';
    };
    return commands;
}

test('deleting a Docker launcher from its card removes the container (#113)', async () => {
    const file = fakeConfigFile({ ...BASE_CONFIG, services: [dockerLauncher] });
    const commands = recordDockerCommands();
    const probe = { current: null };
    render(<DeleteProbe config={file.stored} onRender={management => { probe.current = management; }} />);

    act(() => probe.current.setEditMode(true));
    act(() => probe.current.requestDelete({ ...dockerLauncher, sourceIndex: 0 }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => assert.equal(file.writes, 1));
    assert.ok(commands.includes('docker stop web-1'), commands.join('\n'));
    assert.ok(commands.includes('docker rm -f web-1'), commands.join('\n'));
    assert.deepEqual(file.stored.services, []);
});

test('deleting a Docker launcher in the Applications manager removes the container (#113)', async () => {
    const file = fakeConfigFile({ ...BASE_CONFIG, services: [dockerLauncher] });
    const commands = recordDockerCommands();

    await withConfirm(true, async () => {
        render(<AppProviders><TerminalLauncherManager /></AppProviders>);
        await waitFor(() => assert.equal(screen.getByRole('button', { name: 'Applications' }).disabled, false));
        fireEvent.click(screen.getByRole('button', { name: 'Applications' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
        await waitFor(() => assert.equal(file.writes, 1));
    });
    assert.ok(commands.includes('docker rm -f web-1'), commands.join('\n'));
    assert.deepEqual(file.stored.services, []);
});

test('a failed first configuration read keeps the saved collapsed groups (#116)', async () => {
    const { Application } = await import('../src/app.jsx');
    window.localStorage.setItem('cockpit-bookmarks:collapsed-groups', JSON.stringify(['group:Media', 'group:Network']));
    window.cockpit = {
        message: error => error?.message || String(error),
        permission: () => ({ allowed: true, addEventListener() {}, removeEventListener() {}, close() {} }),
        file: () => ({
            watch: callback => {
                callback(null, null, new Error('permission denied'));
                return { remove() {} };
            },
            close() {},
        }),
    };

    render(<AppProviders><Application /></AppProviders>);
    await waitFor(() => assert.match(document.body.textContent, /permission denied/));
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(window.localStorage.getItem('cockpit-bookmarks:collapsed-groups'), '["group:Media","group:Network"]');
});

const { useServiceStatuses } = await import('../src/use-service-statuses.js');

function StatusProbe({ services }) {
    const { summary } = useServiceStatuses(services, 'mini-pc.local');
    return <output data-testid="status-summary">{JSON.stringify(summary)}</output>;
}

test('availability is probed again only when probed endpoints change (#120)', async () => {
    const probed = [];
    window.cockpit = {
        message: error => error?.message || String(error),
        spawn: async args => {
            probed.push(args.at(-2));
            return '';
        },
    };
    const one = { id: 'one', name: 'One', url: 'http://one.test' };
    const two = { id: 'two', name: 'Two', url: 'http://two.test' };

    const { rerender } = render(<StatusProbe services={[one, two]} />);
    await waitFor(() => assert.match(screen.getByTestId('status-summary').textContent, /"online":2/));
    assert.deepEqual([...probed].sort(), ['one.test', 'two.test']);

    // A favorite toggle, a rename and a reorder produce a new array with the same probe inputs.
    rerender(<StatusProbe services={[{ ...two, favorite: true, name: 'Second' }, one]} />);
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(probed.length, 2);

    rerender(<StatusProbe services={[one, { ...two, url: 'http://two-new.test' }]} />);
    await waitFor(() => assert.equal(probed.length, 4));
    assert.deepEqual(probed.slice(2).sort(), ['one.test', 'two-new.test']);
});

test('restoring a snapshot removes the containers of Docker launchers it deletes (#127)', async () => {
    const redefinedDocker = { ...dockerLauncher, id: 'kept', name: 'Kept container', dockerLauncher: { ...dockerLauncher.dockerLauncher, containerName: 'kept-1' } };
    const config = { ...BASE_CONFIG, services: [dockerLauncher, redefinedDocker] };
    const file = fakeConfigFile(config);
    const commands = recordDockerCommands();
    const entry = {
        id: 'snapshot',
        config: {
            ...config,
            services: [{ ...redefinedDocker, dockerLauncher: { ...redefinedDocker.dockerLauncher, image: 'nginx:1.27' } }],
        },
    };
    const probe = renderManagement(config);

    act(() => probe.current.setEditMode(true));
    await act(() => probe.current.restoreHistory(entry));
    await waitFor(() => assert.equal(file.writes, 1));
    assert.ok(commands.includes('docker stop web-1'), commands.join('\n'));
    assert.ok(commands.includes('docker rm -f web-1'), commands.join('\n'));
    assert.ok(commands.includes('docker stop kept-1'), commands.join('\n'));
    assert.equal(commands.includes('docker rm -f kept-1'), false, 'a redefined launcher is only stopped');
    assert.deepEqual(file.stored.services.map(service => service.id), ['kept']);
});

test('the Applications manager refuses to edit launchers without an id (#128)', async () => {
    const first = { ...idLessLauncher, name: 'First terminal', gottyLauncher: { ...idLessLauncher.gottyLauncher, port: 47200 } };
    const second = { ...idLessLauncher, name: 'Second terminal', gottyLauncher: { ...idLessLauncher.gottyLauncher, port: 47201 } };
    const file = fakeConfigFile({ ...BASE_CONFIG, services: [first, second] });
    window.cockpit.spawn = async () => '';

    render(<AppProviders><TerminalLauncherManager /></AppProviders>);
    await waitFor(() => assert.equal(screen.getByRole('button', { name: 'Applications' }).disabled, false));
    fireEvent.click(screen.getByRole('button', { name: 'Applications' }));
    const editButtons = await screen.findAllByRole('button', { name: 'Edit' });
    assert.equal(editButtons.length, 2);

    fireEvent.click(editButtons[1]);
    await waitFor(() => assert.match(document.body.textContent, /Could not edit Second terminal: it has no stable ID/));
    assert.equal(screen.queryByRole('button', { name: 'Save launcher' }), null);
    assert.equal(file.writes, 0);
});

test('the launcher editor refuses to save a launcher without an id (#128)', async () => {
    const file = fakeConfigFile({ ...BASE_CONFIG, services: [idLessLauncher] });
    window.cockpit.spawn = async () => '';
    render(<LauncherEditorDialog service={idLessLauncher} onClose={() => {}} onSaved={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Save launcher' }));
    await waitFor(() => assert.match(document.body.textContent, /Could not save launcher: it has no stable ID/));
    assert.equal(file.writes, 0);
});

function RefreshProbe({ services }) {
    const { summary, refresh, refreshing } = useServiceStatuses(services, 'mini-pc.local');
    return (
        <>
            <button type="button" onClick={refresh}>Refresh availability</button>
            <output data-testid="refresh-summary">{JSON.stringify(summary)}</output>
            <output data-testid="refreshing">{String(refreshing)}</output>
        </>
    );
}

// Each probe stays pending until the test settles it.
function controlledProbes() {
    const pending = [];
    window.cockpit = {
        message: error => error?.message || String(error),
        spawn: args => new Promise((resolve, reject) => pending.push({ host: args.at(-2), resolve, reject })),
    };
    return pending;
}

async function startManualRefreshThenChangeUrl(pending) {
    const service = { id: 'svc', name: 'Service', url: 'http://old.test' };
    const { rerender } = render(<RefreshProbe services={[service]} />);
    await waitFor(() => assert.equal(pending.length, 1));
    pending[0].resolve('');
    await waitFor(() => assert.match(screen.getByTestId('refresh-summary').textContent, /"online":1/));

    fireEvent.click(screen.getByRole('button', { name: 'Refresh availability' }));
    await waitFor(() => assert.equal(pending.length, 2));
    rerender(<RefreshProbe services={[{ ...service, url: 'http://new.test' }]} />);
    await waitFor(() => assert.equal(pending.length, 3));
    assert.deepEqual(pending.map(probe => probe.host), ['old.test', 'old.test', 'new.test']);
    return { manual: pending[1], automatic: pending[2] };
}

test('a slow manual refresh cannot overwrite newer availability results (#129)', async () => {
    const pending = controlledProbes();
    const { manual, automatic } = await startManualRefreshThenChangeUrl(pending);

    automatic.reject(new Error('connection refused'));
    await waitFor(() => assert.match(screen.getByTestId('refresh-summary').textContent, /"offline":1/));
    manual.resolve('');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.match(screen.getByTestId('refresh-summary').textContent, /"offline":1/);
    assert.equal(screen.getByTestId('refreshing').textContent, 'false');
});

test('"Checking…" stays on until the latest availability check finishes (#129)', async () => {
    const pending = controlledProbes();
    const { manual, automatic } = await startManualRefreshThenChangeUrl(pending);

    manual.resolve('');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(screen.getByTestId('refreshing').textContent, 'true');
    automatic.reject(new Error('connection refused'));
    await waitFor(() => assert.equal(screen.getByTestId('refreshing').textContent, 'false'));
    assert.match(screen.getByTestId('refresh-summary').textContent, /"offline":1/);
});

// Terminal exposure gate (#123).

const { Application } = await import('../src/app.jsx');
const { TerminalLauncherFields } = await import('../src/launcher-form-fields.jsx');
const { launcherDraft } = await import('../src/terminal-launcher.js');
const EXPOSURE_TITLE = 'Start a writable terminal on the network?';

function networkTerminal(overrides = {}, launcherOverrides = {}) {
    return {
        ...idLessLauncher,
        id: 'net-term',
        name: 'Network terminal',
        gottyLauncher: { ...idLessLauncher.gottyLauncher, address: '{host}', autoStopMinutes: 0, ...launcherOverrides },
        ...overrides,
    };
}

// The whole application on a fake Cockpit that serves `config`; returns the commands spawned on the host.
function fakeAppCockpit(config) {
    const spawned = [];
    window.cockpit = {
        message: error => error?.message || String(error),
        permission: () => ({ allowed: true, addEventListener() {}, removeEventListener() {}, close() {} }),
        spawn: async args => {
            spawned.push(args.join(' '));
            return '';
        },
        file: () => ({
            watch: callback => {
                callback(config, 'tag-1');
                return { remove() {} };
            },
            close() {},
        }),
    };
    return spawned;
}

function recordWindowOpen() {
    const original = window.open;
    const opened = [];
    window.open = (...args) => {
        opened.push(args);
        return null;
    };
    return { opened, restore: () => { window.open = original; } };
}

// Compare queryBy* results with `=== null`: a failing assert.equal(element, null)
// tries to print the whole jsdom/React graph and never finishes.
async function tickUnderstood() {
    fireEvent.click(await screen.findByRole('checkbox', { name: /I understand this exposes a writable shell/ }));
}

test('a network-facing terminal asks for acknowledgement before it starts, including launchers saved by earlier versions (#123)', async () => {
    fakeAppCockpit({ ...BASE_CONFIG, services: [networkTerminal()] });
    const windows = recordWindowOpen();
    try {
        render(<AppProviders><Application /></AppProviders>);
        fireEvent.click(await screen.findByRole('button', { name: 'Network terminal' }));

        await screen.findByText(EXPOSURE_TITLE);
        assert.equal(windows.opened.length, 0, 'nothing may start before the confirmation');
        assert.match(document.body.textContent, /GoTTY will listen on mini-pc\.local:47200/);
        assert.match(document.body.textContent, /Authentication: none is added by Cockpit Bookmarks, and your Cockpit login does not protect this endpoint/);
        assert.match(document.body.textContent, /Encryption: none\. The page and everything typed travel as plain HTTP/);
        assert.match(document.body.textContent, /Auto-stop: none\. It stays reachable until you stop it/);
        assert.equal(screen.getByRole('button', { name: 'Start terminal' }).disabled, true, 'the checkbox gates the button');

        await tickUnderstood();
        assert.equal(screen.getByRole('button', { name: 'Start terminal' }).disabled, false);
        fireEvent.click(screen.getByRole('button', { name: 'Start terminal' }));
        assert.deepEqual(windows.opened.map(call => call[0]), ['about:blank']);
        await waitFor(() => assert.equal(screen.queryByText(EXPOSURE_TITLE) === null, true));

        // Acknowledged once for this exposure: the next start goes straight through.
        fireEvent.click(screen.getByRole('button', { name: 'Network terminal' }));
        assert.equal(windows.opened.length, 2);
        assert.equal(screen.queryByText(EXPOSURE_TITLE) === null, true);
    } finally {
        windows.restore();
    }
});

test('cancelling the exposure confirmation starts nothing and asks again next time (#123)', async () => {
    fakeAppCockpit({ ...BASE_CONFIG, services: [networkTerminal({}, { autoStopMinutes: 60 })] });
    const windows = recordWindowOpen();
    try {
        render(<AppProviders><Application /></AppProviders>);
        fireEvent.click(await screen.findByRole('button', { name: 'Network terminal' }));
        await screen.findByText(EXPOSURE_TITLE);
        assert.match(document.body.textContent, /Auto-stop: after 60 minutes/);

        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        await waitFor(() => assert.equal(screen.queryByText(EXPOSURE_TITLE) === null, true));
        assert.equal(windows.opened.length, 0);

        fireEvent.click(screen.getByRole('button', { name: 'Network terminal' }));
        await screen.findByText(EXPOSURE_TITLE);
        assert.equal(windows.opened.length, 0);
    } finally {
        windows.restore();
    }
});

test('a loopback-only terminal starts without a confirmation (#123)', async () => {
    fakeAppCockpit({ ...BASE_CONFIG, services: [networkTerminal({}, { address: '127.0.0.1' })] });
    const windows = recordWindowOpen();
    try {
        render(<AppProviders><Application /></AppProviders>);
        fireEvent.click(await screen.findByRole('button', { name: 'Network terminal' }));
        assert.equal(windows.opened.length, 1);
        assert.equal(screen.queryByText(EXPOSURE_TITLE) === null, true);
    } finally {
        windows.restore();
    }
});

test('Restart also asks before it starts a network-facing terminal (#123)', async () => {
    const spawned = fakeAppCockpit({ ...BASE_CONFIG, services: [networkTerminal()] });
    render(<AppProviders><Application /></AppProviders>);
    await screen.findByRole('button', { name: 'Network terminal' });
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Network terminal' }));
    fireEvent.click(await screen.findByText('Restart'));

    await screen.findByText(EXPOSURE_TITLE);
    const stopCommand = `systemctl --user stop ${launcherUnitName('net-term')}`;
    assert.equal(spawned.includes(stopCommand), false, 'the running terminal must not be touched before the confirmation');

    await tickUnderstood();
    fireEvent.click(screen.getByRole('button', { name: 'Restart terminal' }));
    await waitFor(() => assert.ok(spawned.includes(stopCommand), spawned.join('\n')));
});

test('{host} on a page opened through localhost is not treated as network-facing (#123)', () => {
    const launcher = networkTerminal();
    const windows = recordWindowOpen();
    const requests = {};
    try {
        for (const hostname of ['localhost', 'mini-pc.local']) {
            const probe = renderManagement({ ...BASE_CONFIG, services: [launcher] }, { view: { ...reviewView, hostname } });
            act(() => { probe.current.openService(launcher); });
            requests[hostname] = probe.current.exposureRequest;
            cleanup();
        }
    } finally {
        windows.restore();
    }
    assert.equal(requests.localhost, null);
    assert.equal(requests['mini-pc.local'].exposure.address, 'mini-pc.local');
    assert.equal(requests['mini-pc.local'].exposure.exposed, true);
    assert.deepEqual(windows.opened.map(call => call[0]), ['about:blank'], 'only the localhost page starts it directly');
});

test('the launcher editor says what a network-facing terminal exposes, judged by the resolved address (#123)', () => {
    const noop = () => {};
    const renderFields = draft => render(<TerminalLauncherFields draft={draft} errors={{}} onChange={noop} onProviderChange={noop} />);
    const base = { ...launcherDraft(null, 47200), name: 'Terminal', command: 'bash' };

    renderFields(base);
    assert.ok(screen.getByText('Writable terminal will be network-facing'));
    assert.match(document.body.textContent, /listens on mini-pc\.local\./);
    assert.match(document.body.textContent, /adds no authentication or TLS, and your Cockpit login does not protect this endpoint/);
    assert.match(document.body.textContent, /asked to confirm before it starts/);
    assert.doesNotMatch(document.body.textContent, /With no auto-stop/);
    cleanup();

    renderFields({ ...base, autoStopMinutes: '0' });
    assert.match(document.body.textContent, /With no auto-stop it stays reachable until you stop it/);
    cleanup();

    renderFields({ ...base, address: '127.0.0.1', autoStopMinutes: '0' });
    assert.equal(screen.queryByText('Writable terminal will be network-facing'), null);
});

// Keep this test last: it covers every component rendered above, including the
// Applications manager's rows for launchers without an id (#128).
test('no component logged a React missing-key warning', () => {
    assert.deepEqual(reactKeyWarnings, []);
});
