import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { parseAmdGpuBusyPercent, parseNvidiaSmi, readGpuStatus } from '../src/gpu-status.js';

test('parses one NVIDIA GPU with utilization and memory readings', () => {
    const devices = parseNvidiaSmi('0, NVIDIA GeForce RTX, 42, 1024, 8192\n');
    assert.equal(devices.length, 1);
    assert.deepEqual(devices[0], {
        id: 'nvidia-0',
        name: 'NVIDIA GeForce RTX',
        provider: 'NVIDIA',
        utilization: 42,
        memory: { usedMiB: 1024, totalMiB: 8192 },
        state: 'ok',
    });
});

test('parses multiple NVIDIA devices independently without averaging', () => {
    const devices = parseNvidiaSmi('0, GPU A, 10, 100, 1000\n1, GPU B, 90, 900, 1000\n');
    assert.equal(devices.length, 2);
    assert.deepEqual(devices.map(device => device.utilization), [10, 90]);
});

test('supports quoted CSV device names containing commas', () => {
    const devices = parseNvidiaSmi('0, "NVIDIA, Special Edition", 55, 10, 100\n');
    assert.equal(devices[0].name, 'NVIDIA, Special Edition');
});

test('does not fabricate NVIDIA memory readings when driver reports N/A', () => {
    const devices = parseNvidiaSmi('0, NVIDIA GPU, 0, [N/A], [N/A]\n');
    assert.equal(devices[0].utilization, 0);
    assert.equal(devices[0].memory, null);
});

test('rejects malformed and excessive NVIDIA telemetry', () => {
    for (const text of [
        '',
        'garbage',
        '0, GPU, 10',
        Array.from({ length: 9 }, (_, i) => i + ', GPU, 10, 1, 10').join('\n'),
    ])
        assert.equal(parseNvidiaSmi(text), null);
});

test('isolates invalid NVIDIA utilization and memory readings per device', () => {
    const devices = parseNvidiaSmi([
        '0, GPU A, 101, 10, 100',
        '1, GPU B, 55, 101, 100',
    ].join('\n'));
    assert.equal(devices[0].state, 'error');
    assert.equal(devices[0].utilization, null);
    assert.equal(devices[1].state, 'ok');
    assert.equal(devices[1].utilization, 55);
    assert.equal(devices[1].memory, null);
});

test('parses AMDGPU sysfs busy percentage only within 0–100', () => {
    assert.equal(parseAmdGpuBusyPercent('37\n', 'card0').utilization, 37);
    assert.equal(parseAmdGpuBusyPercent('0', 'card1').utilization, 0);
    for (const text of ['101', '-1', 'NaN', '12 percent', ''])
        assert.equal(parseAmdGpuBusyPercent(text), null);
});

test('reports unsupported telemetry when no provider interface is detected', async () => {
    const status = await readGpuStatus({
        spawn: async args => {
            if (args[1] === '/sys/class')
                return '/sys/class/drm/card0\n';
            if (args[0] === 'find')
                return '';
            throw new Error('nvidia-smi: command not found');
        },
    });
    assert.equal(status.state, 'unsupported');
    assert.deepEqual(status.devices, []);
});


test('reports malformed NVIDIA provider output as an error rather than unsupported', async () => {
    const status = await readGpuStatus({
        spawn: async args => {
            if (args[1] === '/sys/class')
                return '/sys/class/drm/card0\n';
            if (args[0] === 'find')
                return '';
            return 'malformed nvidia-smi output';
        },
    });
    assert.equal(status.state, 'error');
    assert.match(status.error, /invalid or unsupported telemetry/);
});

test('reports unavailable when provider discovery itself fails', async () => {
    const status = await readGpuStatus({
        spawn: async () => { throw new Error('permission denied'); },
    });
    assert.equal(status.state, 'unavailable');
});

test('detects AMD device using vendor ID and reads its sysfs utilization', async () => {
    const status = await readGpuStatus({
        spawn: async args => {
            if (args[1] === '/sys/class')
                return '/sys/class/drm/card0\n';
            if (args[0] === 'find')
                return '/sys/class/drm/card0/device/gpu_busy_percent\n';
            if (args[1]?.endsWith('/vendor') && args[2]?.endsWith('/gpu_busy_percent'))
                return '0x1002\n63\n';
            throw new Error('nvidia-smi: command not found');
        },
    });
    assert.equal(status.state, 'ok');
    assert.equal(status.devices.length, 1);
    assert.equal(status.devices[0].provider, 'AMDGPU');
    assert.equal(status.devices[0].utilization, 63);
    assert.equal(status.devices[0].name, 'card0');
    assert.ok(Number.isFinite(status.sampledAt));
});

test('ignores non-AMD DRM devices and does not report them as AMD telemetry', async () => {
    const status = await readGpuStatus({
        spawn: async args => {
            if (args[1] === '/sys/class')
                return '/sys/class/drm/card0\n';
            if (args[0] === 'find')
                return '/sys/class/drm/card0/device/gpu_busy_percent\n';
            if (args[1]?.endsWith('/vendor') && args[2]?.endsWith('/gpu_busy_percent'))
                return '0x8086\n0\n';
            throw new Error('nvidia-smi: command not found');
        },
    });
    assert.equal(status.state, 'unsupported');
    assert.deepEqual(status.devices, []);
});

test('rejects AMD sysfs readings outside valid range and reports device error', async () => {
    const status = await readGpuStatus({
        spawn: async args => {
            if (args[1] === '/sys/class')
                return '/sys/class/drm/card0\n';
            if (args[0] === 'find')
                return '/sys/class/drm/card0/device/gpu_busy_percent\n';
            if (args[1]?.endsWith('/vendor') && args[2]?.endsWith('/gpu_busy_percent'))
                return '0x1002\n150\n';
            throw new Error('nvidia-smi: command not found');
        },
    });
    assert.equal(status.state, 'error');
    assert.equal(status.devices[0].state, 'error');
    assert.equal(status.devices[0].utilization, null);
});


test('terminates GPU discovery when streamed command output exceeds the bound', async () => {
    let closedWith = null;
    const noisyProcess = {
        stream(handler) {
            handler('x'.repeat(4097));
        },
        close(problem) {
            closedWith = problem;
        },
        then(resolve, reject) {
            return Promise.reject(new Error('process terminated')).then(resolve, reject);
        },
    };
    const status = await readGpuStatus({
        spawn: args => args[0] === 'find'
            ? noisyProcess
            : Promise.reject(new Error('nvidia-smi: command not found')),
    });
    assert.equal(closedWith, 'terminated');
    assert.equal(status.state, 'unavailable');
});

// Runs the real commands against a fake sysfs tree, including the symlink loops
// that real DRM devices have.
test('discovers AMD GPUs through sysfs symlink loops without a missing nvidia-smi error', async t => {
    const root = mkdtempSync(path.join(tmpdir(), 'sysfs-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const drm = path.join(root, 'class/drm');
    const gpu = path.join(root, 'devices/gpu');
    const card = path.join(gpu, 'drm/card0');
    mkdirSync(drm, { recursive: true });
    mkdirSync(card, { recursive: true });
    writeFileSync(path.join(gpu, 'vendor'), '0x1002\n');
    writeFileSync(path.join(gpu, 'gpu_busy_percent'), '17\n');
    symlinkSync(card, path.join(drm, 'card0'));
    symlinkSync(gpu, path.join(card, 'device'));
    symlinkSync(drm, path.join(card, 'subsystem'));

    const spawn = ([command, ...args]) => new Promise((resolve, reject) => {
        if (command === 'nvidia-smi') {
            reject(Object.assign(new Error('not-found'), { problem: 'not-found' }));
            return;
        }
        const real = args.map(arg => arg.replace(/^\/sys\//, root + '/'));
        execFile(command, real, (error, stdout) =>
            error ? reject(error) : resolve(stdout.replaceAll(root + '/', '/sys/')));
    });
    const status = await readGpuStatus({ spawn });
    assert.equal(status.state, 'ok');
    assert.equal(status.error, null);
    assert.deepEqual(status.devices.map(device => [device.id, device.utilization]), [['card0', 17]]);
});

test('reports unsupported on a host without any DRM card', async () => {
    const calls = [];
    const status = await readGpuStatus({
        spawn: async args => {
            calls.push(args[0]);
            if (args[0] === 'find')
                return '';
            throw Object.assign(new Error('not-found'), { problem: 'not-found' });
        },
    });
    assert.equal(status.state, 'unsupported');
    assert.deepEqual(calls.sort(), ['find', 'nvidia-smi']);
});

test('keeps reporting an nvidia-smi failure alongside working AMD telemetry', async () => {
    const status = await readGpuStatus({
        spawn: async args => {
            if (args[1] === '/sys/class')
                return '/sys/class/drm/card0\n';
            if (args[0] === 'find')
                return '/sys/class/drm/card0/device/gpu_busy_percent\n';
            if (args[0] === 'cat')
                return '0x1002\n63\n';
            throw new Error('driver not loaded');
        },
    });
    assert.equal(status.state, 'ok');
    assert.match(status.error, /NVIDIA telemetry could not be read/);
});
