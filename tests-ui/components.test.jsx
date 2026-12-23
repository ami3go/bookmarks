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

if (!dom.window.scrollTo)
    dom.window.scrollTo = () => {};

const { cleanup, fireEvent, render, screen, waitFor, within } = await import('@testing-library/react');
const { DashboardHeader } = await import('../src/dashboard-header.jsx');
const { PageSettingsDialog } = await import('../src/page-settings-dialog.jsx');
const { ApplicationLauncherFields, TerminalLauncherFields } = await import('../src/launcher-form-fields.jsx');
const { UpdateNotification } = await import('../src/update-notification.jsx');

const DEFAULT_HEADER_CONFIG = {
    showHeader: true,
    showTitle: true,
    showSearch: true,
    showEyebrow: true,
    eyebrow: 'Mini PC',
    title: 'Services',
    subtitle: 'Local services',
};

const AUTO_STOP_LABELS = ['∞ — No timeout', '10m', '30m', '1h', '3h', '8h'];

afterEach(() => {
    cleanup();
    delete window.cockpit;
});

test('dashboard header composes search, group filter, add actions, and edit toggle in one action container', () => {
    const calls = [];
    const { container } = render(
        <DashboardHeader
            config={DEFAULT_HEADER_CONFIG}
            editMode={false}
            canEdit
            saving={false}
            query=""
            setQuery={value => calls.push(['query', value])}
            groupFilter="all"
            setGroupFilter={value => calls.push(['group', value])}
            groups={['Applications', 'Monitoring']}
            onAddBookmark={() => calls.push(['add-bookmark'])}
            onAddApp={() => calls.push(['add-app'])}
            onToggleEditMode={() => calls.push(['edit'])}
        />
    );

    const actions = container.querySelector('.bookmarks-header-actions');
    assert.ok(actions);
    assert.equal(screen.getByRole('button', { name: 'Add bookmark' }).disabled, false);
    assert.equal(screen.getByRole('button', { name: 'Add app' }).disabled, false);
    assert.ok(screen.getByRole('button', { name: 'Enable edit mode' }));

    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by group' }), { target: { value: 'Monitoring' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add app' }));
    assert.deepEqual(calls.slice(-2), [['group', 'Monitoring'], ['add-app']]);
});

test('dashboard header keeps management actions available when heading content is hidden', () => {
    render(
        <DashboardHeader
            config={{ ...DEFAULT_HEADER_CONFIG, showHeader: false, showTitle: false, showSearch: false }}
            editMode={false}
            canEdit
            saving={false}
            query=""
            setQuery={() => {}}
            groupFilter="all"
            setGroupFilter={() => {}}
            groups={[]}
            onAddBookmark={() => {}}
            onAddApp={() => {}}
            onToggleEditMode={() => {}}
        />
    );

    assert.equal(screen.queryByRole('heading', { level: 1 }), null);
    assert.ok(screen.getByRole('button', { name: 'Add bookmark' }));
    assert.ok(screen.getByRole('button', { name: 'Add app' }));
    assert.ok(screen.getByRole('button', { name: 'Enable edit mode' }));
});

test('page settings uses PatternFly controls and reports checkbox/select changes', () => {
    const changes = [];
    const draft = {
        title: 'Services',
        subtitle: '',
        eyebrow: 'Mini PC',
        showEyebrow: true,
        showHeader: true,
        showTitle: true,
        showSearch: true,
        displayMode: 'standard',
    };

    render(
        <PageSettingsDialog
            isOpen
            onClose={() => {}}
            error=""
            draft={draft}
            onChange={(field, value) => changes.push([field, value])}
            titleError=""
            setTitleError={() => {}}
            onSubmit={event => event.preventDefault()}
            saving={false}
        />
    );

    fireEvent.click(screen.getByLabelText('Show search bar'));
    fireEvent.change(screen.getByRole('combobox', { name: 'Display density' }), { target: { value: 'compact' } });

    assert.deepEqual(changes, [
        ['showSearch', false],
        ['displayMode', 'compact'],
    ]);
});

test('terminal auto-stop selector defaults to infinity and exposes fixed timeout choices', () => {
    const changes = [];
    const draft = {
        id: '',
        name: 'GoTTY Terminal',
        provider: 'gotty',
        binary: 'gotty',
        command: 'bash',
        args: '',
        port: '47200',
        address: '{host}',
        autoStopMinutes: '0',
        group: 'Applications',
        icon: '⌨️',
        accent: 'teal',
    };

    render(
        <TerminalLauncherFields
            draft={draft}
            onChange={(field, value) => changes.push([field, value])}
        />
    );

    const selector = screen.getByRole('combobox', { name: 'Auto-stop' });
    assert.equal(selector.value, '0');
    assert.deepEqual(
        within(selector).getAllByRole('option').map(option => option.textContent),
        AUTO_STOP_LABELS
    );

    fireEvent.change(selector, { target: { value: '180' } });
    assert.deepEqual(changes.at(-1), ['autoStopMinutes', '180']);
});

test('application auto-stop selector uses the same infinity default and fixed choices', () => {
    const changes = [];
    const draft = {
        id: '',
        name: 'Agent of Empires',
        command: 'aoe',
        args: 'serve\n--port\n{port}',
        bindHost: '0.0.0.0',
        port: '8080',
        autoStopMinutes: '0',
        startupTimeoutSeconds: '20',
        urlCommand: 'aoe',
        urlArgs: 'url',
        urlPattern: 'https?://[^\\s]+',
        icon: '🏛️',
        accent: 'orange',
    };

    render(
        <ApplicationLauncherFields
            draft={draft}
            onChange={(field, value) => changes.push([field, value])}
        />
    );

    const selector = screen.getByRole('combobox', { name: 'Auto-stop' });
    assert.equal(selector.value, '0');
    assert.deepEqual(
        within(selector).getAllByRole('option').map(option => option.textContent),
        AUTO_STOP_LABELS
    );

    fireEvent.change(selector, { target: { value: '480' } });
    assert.deepEqual(changes.at(-1), ['autoStopMinutes', '480']);
});

test('update notification links to a newer GitHub release when no package candidate exists', async () => {
    window.cockpit = {
        spawn: async () => {
            throw new Error('apt-cache unavailable');
        },
        http: () => ({
            get: async () => JSON.stringify({
                tag_name: 'v99.0.0',
                html_url: 'https://github.com/ami3go/bookmarks/releases/tag/v99.0.0',
                draft: false,
                prerelease: false,
            }),
        }),
    };

    render(<UpdateNotification />);

    const link = await screen.findByRole('link', { name: 'View release' });
    assert.equal(link.getAttribute('href'), 'https://github.com/ami3go/bookmarks/releases/tag/v99.0.0');
    assert.equal(link.getAttribute('target'), '_blank');
    assert.equal(link.getAttribute('rel'), 'noopener noreferrer');
    assert.match(screen.getByRole('status').textContent, /Cockpit Bookmarks\s+99\.0\.0\s+is available/);
});

test('update notification prefers an installable APT candidate over GitHub releases', async () => {
    let githubRequests = 0;
    window.cockpit = {
        spawn: async args => {
            if (args[0] === 'apt-cache') {
                return 'cockpit-bookmarks:\n  Installed: 0.5.0-2\n  Candidate: 0.5.1-1\n  Version table:\n     0.5.1-1 500\n        500 https://packages.example.test stable/main all Packages\n *** 0.5.0-2 100\n        100 /var/lib/dpkg/status\n';
            }
            return '';
        },
        http: () => {
            githubRequests += 1;
            return { get: async () => '{}' };
        },
    };

    render(<UpdateNotification />);

    assert.ok(await screen.findByRole('button', { name: 'Software Updates' }));
    assert.match(screen.getByRole('status').textContent, /0\.5\.1-1/);
    assert.equal(githubRequests, 0);
});

// Manager-authored test (hybrid workflow): launcher runtime actions follow the Applications manager and
// are only offered to administrators.
test('launcher Stop/Restart/View output actions are only offered to administrators', async () => {
    const { ServiceActionMenu } = await import('../src/service-action-menu.jsx');
    const noop = () => {};
    const service = { id: 't1', type: 'gotty-launcher', name: 'Terminal', url: 'http://mini-pc.local:47200/cb-gotty-t/' };
    const props = {
        service,
        selectedEndpoint: { label: 'Primary', url: service.url },
        launcherState: 'running',
        editMode: false,
        saving: false,
        canMoveUp: false,
        canMoveDown: false,
        onOpenService: noop,
        onStopLauncher: noop,
        onRestartLauncher: noop,
        onViewOutput: noop,
        onShowQr: noop,
        onEdit: noop,
        onToggleFavorite: noop,
        onDuplicate: noop,
        onMoveToGroup: noop,
        onMoveWithinGroup: noop,
        onDelete: noop,
    };
    const renderMenu = canEdit => render(<ServiceActionMenu {...props} canEdit={canEdit} />);
    try {
        renderMenu(false);
        fireEvent.click(screen.getByRole('button', { name: 'Actions for Terminal' }));
        await waitFor(() => assert.ok(screen.queryByText('Open in new tab')));
        assert.equal(screen.queryByText('Stop'), null, 'non-admins must not see launcher runtime actions');
        assert.equal(screen.queryByText('View output'), null);
        cleanup();

        renderMenu(true);
        fireEvent.click(screen.getByRole('button', { name: 'Actions for Terminal' }));
        await waitFor(() => assert.ok(screen.queryByText('Stop')));
        assert.ok(screen.queryByText('View output'));
    } finally {
        cleanup();
    }
});

// Manager-authored test (hybrid workflow): invalid-URL bookmarks are hidden from viewers but remain
// visible and fixable for administrators in edit mode (#83).
test('invalid-URL bookmarks are hidden from viewers and shown with a badge in edit mode', async () => {
    const { ServiceGroup } = await import('../src/service-group.jsx');
    const noop = () => {};
    const services = [
        { id: 'ok', sourceIndex: 0, name: 'Valid', url: 'http://{host}:3000', resolvedUrl: 'http://mini-pc.local:3000', invalidUrl: false },
        { id: 'bad', sourceIndex: 1, name: 'Broken', url: 'http:/typo', resolvedUrl: 'http:/typo', invalidUrl: true },
    ];
    const props = {
        sectionIndex: 0,
        collapseKey: 'group:Ungrouped',
        group: 'Ungrouped',
        services,
        isFavorites: false,
        isCollapsed: false,
        groups: ['Ungrouped'],
        configServices: services,
        statuses: {},
        launcherStates: new Map(),
        hostname: 'mini-pc.local',
        saving: false,
        selectedBookmark: null,
        dragSource: null,
        compactMode: false,
        onToggleGroupCollapsed: noop,
        onMoveGroupWithinOrder: noop,
        onSelectService: noop,
        onOpenService: noop,
        onStopLauncher: noop,
        onRestartLauncher: noop,
        onViewOutput: noop,
        onSetSelectedBookmark: noop,
        onSetDragSource: noop,
        onReorderBetween: noop,
        onOpenEdit: noop,
        onToggleFavorite: noop,
        onDuplicateService: noop,
        onOpenMoveToGroup: noop,
        onMoveWithinGroup: noop,
        onRequestDelete: noop,
        onShowQr: noop,
    };
    try {
        const { container: viewer } = render(<ServiceGroup {...props} editMode={false} canEdit={false} />);
        assert.equal(viewer.querySelectorAll('.bookmark-card').length, 1);
        assert.equal(viewer.textContent.includes('Invalid URL'), false);
        assert.equal(viewer.textContent.includes('Broken'), false);
        cleanup();

        const { container: editor } = render(<ServiceGroup {...props} editMode canEdit />);
        const cards = editor.querySelectorAll('.bookmark-card');
        assert.equal(cards.length, 2);
        assert.match(editor.textContent, /Invalid URL/);
        // In edit mode every title is a non-link by design; the invalid entry must never become a link.
        assert.equal(editor.querySelectorAll('a.bookmark-card-primary-link').length, 0);
    } finally {
        cleanup();
    }
});
