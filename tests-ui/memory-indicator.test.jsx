import assert from 'node:assert/strict';
import test, { afterEach, mock } from 'node:test';
import React from 'react';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://mini-pc.local/',
    pretendToBeVisual: true,
});

function defineGlobal(name, value) {
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}

defineGlobal('window', dom.window);
defineGlobal('document', dom.window.document);
defineGlobal('navigator', dom.window.navigator);
defineGlobal('HTMLElement', dom.window.HTMLElement);
defineGlobal('Element', dom.window.Element);
defineGlobal('SVGElement', dom.window.SVGElement);
defineGlobal('Node', dom.window.Node);
defineGlobal('Event', dom.window.Event);
defineGlobal('MutationObserver', dom.window.MutationObserver);
defineGlobal('getComputedStyle', dom.window.getComputedStyle.bind(dom.window));
defineGlobal('requestAnimationFrame', callback => setTimeout(() => callback(Date.now()), 0));
defineGlobal('cancelAnimationFrame', handle => clearTimeout(handle));
defineGlobal('ResizeObserver', class ResizeObserver { observe() {} unobserve() {} disconnect() {} });

if (!dom.window.matchMedia) {
    dom.window.matchMedia = query => ({
        matches: false,
        media: query,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() { return false; },
    });
}

const { act, cleanup, fireEvent, render, screen, waitFor } = await import('@testing-library/react');
const { MemoryIndicator } = await import('../src/memory-indicator.jsx');

const MEMINFO = [
    'MemTotal:       62000000 kB',
    'MemFree:        10000000 kB',
    'MemAvailable:   26000000 kB',
    'SwapTotal:     100000000 kB',
    'SwapFree:        64000000 kB',
    '',
].join('\n');

const NO_SWAP_MEMINFO = MEMINFO
    .replace('SwapTotal:     100000000 kB', 'SwapTotal:             0 kB')
    .replace('SwapFree:        64000000 kB', 'SwapFree:              0 kB');

function meminfoWithRamPercent(percent) {
    const available = Math.round(1000000 * (100 - percent) / 100);
    return [
        'MemTotal:        1000000 kB',
        `MemAvailable:     ${available} kB`,
        'SwapTotal:             0 kB',
        'SwapFree:              0 kB',
        '',
    ].join('\n');
}

function mockSpawn(text) {
    const calls = [];
    window.cockpit = {
        spawn: async (args, options) => {
            calls.push({ args, options });
            if (text instanceof Error)
                throw text;
            return text;
        },
    };
    return calls;
}

function setDocumentHidden(hidden) {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
}

async function flush() {
    await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 0));
    });
}

afterEach(() => {
    cleanup();
    delete window.cockpit;
    delete document.hidden;
    mock.timers.reset();
});

test('memory indicator renders RAM and swap values as labelled progress bars', async () => {
    mockSpawn(MEMINFO);
    render(<MemoryIndicator />);

    const ram = await screen.findByRole('progressbar', { name: 'RAM usage' });
    assert.equal(ram.getAttribute('aria-valuenow'), '58');
    assert.equal(ram.getAttribute('aria-valuemin'), '0');
    assert.equal(ram.getAttribute('aria-valuemax'), '100');
    assert.match(ram.getAttribute('aria-valuetext'), /RAM 34\.3 \/ 59\.1 GiB \(58%\)/);

    const swap = screen.getByRole('progressbar', { name: 'Swap usage' });
    assert.equal(swap.getAttribute('aria-valuenow'), '36');
    assert.match(screen.getByText(/RAM 34\.3 \/ 59\.1 GiB \(58%\)/).textContent, /RAM/);
    assert.ok(screen.getByText(/Swap 34\.3 \/ 95\.4 GiB \(36%\)/));
});

test('memory indicator marks RAM warning at 80% and critical at 90%, with text not only colour', async () => {
    mockSpawn(meminfoWithRamPercent(79));
    const { container: normal } = render(<MemoryIndicator />);
    await screen.findByRole('progressbar', { name: 'RAM usage' });
    assert.equal(normal.querySelector('.bookmarks-memory-warning'), null);
    assert.equal(normal.querySelector('.bookmarks-memory-danger'), null);
    assert.doesNotMatch(normal.textContent, /warning|critical/);
    cleanup();

    mockSpawn(meminfoWithRamPercent(80));
    const { container: warning } = render(<MemoryIndicator />);
    await screen.findByRole('progressbar', { name: 'RAM usage' });
    assert.ok(warning.querySelector('.bookmarks-memory-warning'));
    assert.match(warning.textContent, /warning/);
    cleanup();

    mockSpawn(meminfoWithRamPercent(90));
    const { container: danger } = render(<MemoryIndicator />);
    await screen.findByRole('progressbar', { name: 'RAM usage' });
    assert.ok(danger.querySelector('.bookmarks-memory-danger'));
    assert.match(danger.textContent, /critical/);
});

test('memory indicator shows "No swap" when the host has no swap', async () => {
    mockSpawn(NO_SWAP_MEMINFO);
    render(<MemoryIndicator />);

    assert.ok(await screen.findByText('No swap'));
    assert.equal(screen.queryByRole('progressbar', { name: 'Swap usage' }), null);
    assert.ok(screen.getByRole('progressbar', { name: 'RAM usage' }));
});

test('memory indicator renders nothing without an error alert when the read fails', async () => {
    mockSpawn(new Error('cat: command not found'));
    const { container: failed } = render(<MemoryIndicator />);
    await flush();
    assert.equal(failed.innerHTML, '');
    assert.equal(screen.queryByRole('alert'), null);
    cleanup();

    mockSpawn('garbage');
    const { container: garbage } = render(<MemoryIndicator />);
    await flush();
    assert.equal(garbage.innerHTML, '');
});

test('memory indicator polls every 5 s and stops polling on unmount', async () => {
    mock.timers.enable({ apis: ['setInterval'] });
    const calls = mockSpawn(MEMINFO);
    const { unmount } = render(<MemoryIndicator />);
    await screen.findByRole('progressbar', { name: 'RAM usage' });
    assert.equal(calls.length, 1);

    mock.timers.tick(5000);
    await waitFor(() => assert.equal(calls.length, 2));

    mock.timers.tick(4999);
    await flush();
    assert.equal(calls.length, 2, 'no read before the next 5 s tick');

    unmount();
    mock.timers.tick(30000);
    await flush();
    assert.equal(calls.length, 2, 'unmount must clear the refresh timer');
});

test('memory indicator never starts a read while the previous one is pending', async () => {
    mock.timers.enable({ apis: ['setInterval'] });
    const calls = [];
    let resolveRead;
    window.cockpit = {
        spawn: (...args) => {
            calls.push(args);
            return new Promise(resolve => { resolveRead = resolve; });
        },
    };

    render(<MemoryIndicator />);
    assert.equal(calls.length, 1);

    mock.timers.tick(5000);
    assert.equal(calls.length, 1, 'the timer must not overlap a pending read');
    fireEvent(document, new Event('visibilitychange'));
    assert.equal(calls.length, 1, 'becoming visible must not overlap a pending read');

    resolveRead(MEMINFO);
    await screen.findByRole('progressbar', { name: 'RAM usage' });

    mock.timers.tick(5000);
    await waitFor(() => assert.equal(calls.length, 2));
    resolveRead(MEMINFO);
    await flush();
});

test('memory indicator pauses while hidden and refreshes immediately when visible again', async () => {
    mock.timers.enable({ apis: ['setInterval'] });
    const calls = mockSpawn(MEMINFO);
    render(<MemoryIndicator />);
    await screen.findByRole('progressbar', { name: 'RAM usage' });
    assert.equal(calls.length, 1);

    setDocumentHidden(true);
    fireEvent(document, new Event('visibilitychange'));
    mock.timers.tick(20000);
    await flush();
    assert.equal(calls.length, 1, 'a hidden tab must not poll');

    setDocumentHidden(false);
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => assert.equal(calls.length, 2));

    cleanup();

    // Mounting while hidden waits for the tab to become visible.
    setDocumentHidden(true);
    const hiddenCalls = mockSpawn(MEMINFO);
    render(<MemoryIndicator />);
    await flush();
    assert.equal(hiddenCalls.length, 0);
    setDocumentHidden(false);
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => assert.equal(hiddenCalls.length, 1));
});

test('memory indicator hides again when a later refresh fails', async () => {
    mock.timers.enable({ apis: ['setInterval'] });
    let failing = false;
    window.cockpit = {
        spawn: async () => {
            if (failing)
                throw new Error('read failed');
            return MEMINFO;
        },
    };

    const { container } = render(<MemoryIndicator />);
    await screen.findByRole('progressbar', { name: 'RAM usage' });

    failing = true;
    mock.timers.tick(5000);
    await waitFor(() => assert.equal(container.innerHTML, ''));
});