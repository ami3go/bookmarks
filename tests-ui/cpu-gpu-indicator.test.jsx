import assert from 'node:assert/strict';
import test, { afterEach, mock } from 'node:test';
import React from 'react';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://mini-pc.local/',
    pretendToBeVisual: true,
});

for (const [name, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    SVGElement: dom.window.SVGElement,
    Node: dom.window.Node,
    Event: dom.window.Event,
    MutationObserver: dom.window.MutationObserver,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    requestAnimationFrame: callback => setTimeout(() => callback(Date.now()), 0),
    cancelAnimationFrame: handle => clearTimeout(handle),
    ResizeObserver: class ResizeObserver { observe() {} unobserve() {} disconnect() {} },
})) {
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}

if (!dom.window.matchMedia) {
    dom.window.matchMedia = () => ({
        matches: false, addListener() {}, removeListener() {}, addEventListener() {},
        removeEventListener() {}, dispatchEvent() { return false; },
    });
}

const { act, cleanup, fireEvent, render, screen, waitFor } = await import('@testing-library/react');
const { CpuGpuIndicator } = await import('../src/cpu-gpu-indicator.jsx');

function installHost({ amd = true, failGpuAfter = false } = {}) {
    let cpuReads = 0;
    let gpuFinds = 0;
    const calls = [];
    window.cockpit = {
        spawn: async args => {
            calls.push(args);
            if (args[0] === 'head' && args[3] === '/proc/stat') {
                cpuReads++;
                return cpuReads === 1
                    ? 'cpu 100 0 50 800 50 0 0 0\n'
                    : 'cpu 120 0 70 830 60 0 0 0\n';
            }
            if (args[1] === '/sys/class')
                return amd ? '/sys/class/drm/card0\n' : '';
            if (args[0] === 'find') {
                gpuFinds++;
                if (failGpuAfter && gpuFinds > 1)
                    throw new Error('DRM sysfs read failed');
                return amd ? '/sys/class/drm/card0/device/gpu_busy_percent\n' : '';
            }
            if (args[1]?.endsWith('/vendor') && args[2]?.endsWith('/gpu_busy_percent'))
                return '0x1002\n63\n';
            if (args[0] === 'nvidia-smi')
                throw new Error('nvidia-smi: command not found');
            throw new Error('unexpected command');
        },
    };
    return calls;
}

async function flush() {
    await act(async () => new Promise(resolve => setTimeout(resolve, 0)));
}

afterEach(() => {
    cleanup();
    delete window.cockpit;
    delete document.hidden;
    mock.timers.reset();
});

test('renders GPU provider utilization and CPU after the baseline sample', async () => {
    mock.timers.enable({ apis: ['setInterval'] });
    const calls = installHost();
    render(<CpuGpuIndicator />);

    assert.ok(await screen.findByText(/card0 63%/));
    assert.ok(screen.getByText(/CPU sampling/));
    mock.timers.tick(5000);
    await waitFor(() => assert.ok(screen.getByRole('progressbar', { name: 'CPU utilization' })));
    assert.equal(screen.getByRole('progressbar', { name: 'CPU utilization' }).getAttribute('aria-valuenow'), '50');
    assert.ok(screen.getByRole('progressbar', { name: 'card0 utilization' }));
    assert.equal(screen.queryByText(/NVIDIA telemetry/), null);
    assert.ok(calls.some(args => args[0] === 'find'));
});

test('GPU unsupported state does not prevent CPU polling or display', async () => {
    mock.timers.enable({ apis: ['setInterval'] });
    installHost({ amd: false });
    render(<CpuGpuIndicator />);

    assert.ok(await screen.findByText('GPU telemetry unsupported'));
    mock.timers.tick(5000);
    await waitFor(() => assert.ok(screen.getByRole('progressbar', { name: 'CPU utilization' })));
    assert.equal(screen.getByRole('progressbar', { name: 'CPU utilization' }).getAttribute('aria-valuenow'), '50');
});

test('polling pauses while hidden and resumes on visibility change', async () => {
    mock.timers.enable({ apis: ['setInterval'] });
    const calls = installHost();
    render(<CpuGpuIndicator />);
    await screen.findByText(/card0 63%/);
    const before = calls.length;

    let hidden = true;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    fireEvent(document, new Event('visibilitychange'));
    mock.timers.tick(15000);
    await flush();
    assert.equal(calls.length, before);

    hidden = false;
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => assert.ok(calls.length > before));
});

test('component cleanup stops future polling', async () => {
    mock.timers.enable({ apis: ['setInterval'] });
    const calls = installHost();
    const { unmount } = render(<CpuGpuIndicator />);
    await screen.findByText(/card0 63%/);
    const before = calls.length;
    unmount();
    mock.timers.tick(15000);
    await flush();
    assert.equal(calls.length, before);
});


test('retains last good GPU value as stale after provider failure while CPU keeps polling', async () => {
    mock.timers.enable({ apis: ['setInterval'] });
    installHost({ failGpuAfter: true });
    render(<CpuGpuIndicator />);
    assert.ok(await screen.findByText(/card0 63%/));
    mock.timers.tick(5000);
    await waitFor(() => assert.ok(screen.getByText(/stale reading/)));
    assert.ok(screen.getByRole('progressbar', { name: 'CPU utilization' }));
});
