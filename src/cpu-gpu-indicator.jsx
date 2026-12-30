import React, { useEffect, useState } from 'react';

import { readCpuStatus } from './cpu-status.js';
import { readGpuStatus } from './gpu-status.js';

const REFRESH_INTERVAL_MS = 5000;

function ResourceBar({ label, percent, detail }) {
    const value = Math.round(percent);
    return (
        <div className="bookmarks-resource-entry">
            <span className="bookmarks-resource-text">{label} {value}%{detail ? ' — ' + detail : ''}</span>
            <div
                className="bookmarks-resource-bar"
                role="progressbar"
                aria-label={label + ' utilization'}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={value}
                aria-valuetext={label + ' utilization ' + value + '%'}
            >
                <div className="bookmarks-resource-bar-fill" style={{ width: value + '%' }} />
            </div>
        </div>
    );
}

function GpuStatus({ gpu }) {
    if (!gpu || gpu.state === 'loading')
        return <span className="bookmarks-resource-state" role="status">GPU telemetry loading…</span>;

    if (gpu.devices?.length) {
        return (
            <>
                {gpu.devices.map(device => device.state === 'ok' && Number.isFinite(device.utilization) ? (
                    <ResourceBar
                        key={device.id}
                        label={gpu.devices.length > 1 ? device.name + ' (' + device.id + ')' : device.name || 'GPU'}
                        percent={device.utilization}
                        detail={[
                            device.provider,
                            device.memory ? device.memory.usedMiB + ' / ' + device.memory.totalMiB + ' MiB memory' : null,
                            gpu.state === 'stale' ? 'stale reading' : null,
                        ].filter(Boolean).join(', ')}
                    />
                ) : (
                    <span className="bookmarks-resource-state" key={device.id} role="status">
                        {device.name} ({device.id}): telemetry error
                    </span>
                ))}
                {gpu.error && <span className="bookmarks-resource-state" role="status">{gpu.error}</span>}
            </>
        );
    }

    const labels = {
        unsupported: 'GPU telemetry unsupported',
        unavailable: 'GPU telemetry unavailable',
        error: 'GPU telemetry error',
        stale: 'GPU telemetry stale',
    };
    return <span className="bookmarks-resource-state" role="status">{labels[gpu.state] || 'GPU telemetry unavailable'}</span>;
}
export function CpuGpuIndicator() {
    const [cpu, setCpu] = useState({ state: 'loading' });
    const [gpu, setGpu] = useState({ state: 'loading', devices: [] });

    useEffect(() => {
        let active = true;
        let cpuPending = false;
        let gpuPending = false;
        let previousCpuSample = null;
        let lastGoodGpu = null;

        const refreshCpu = async () => {
            if (!active || cpuPending || document.hidden)
                return;
            cpuPending = true;
            try {
                const result = await readCpuStatus(window.cockpit, previousCpuSample);
                if (!active)
                    return;
                if (result.sample)
                    previousCpuSample = result.sample;
                setCpu(result);
            } catch (_) {
                if (active)
                    setCpu({ state: 'error', error: 'CPU telemetry failed.' });
            } finally {
                cpuPending = false;
            }
        };

        const refreshGpu = async () => {
            if (!active || gpuPending || document.hidden)
                return;
            gpuPending = true;
            try {
                const result = await readGpuStatus(window.cockpit);
                if (!active)
                    return;
                if (result.state === 'ok') {
                    lastGoodGpu = result;
                    setGpu(result);
                } else if (lastGoodGpu) {
                    setGpu({ ...lastGoodGpu, state: 'stale', error: result.error || 'Latest GPU sample failed.' });
                } else {
                    setGpu(result);
                }
            } catch (_) {
                if (active) {
                    setGpu(lastGoodGpu
                        ? { ...lastGoodGpu, state: 'stale', error: 'Latest GPU sample failed.' }
                        : { state: 'error', devices: [], error: 'GPU telemetry failed.' });
                }
            } finally {
                gpuPending = false;
            }
        };

        const refresh = () => {
            refreshCpu();
            refreshGpu();
        };
        const onVisibilityChange = () => {
            if (!document.hidden)
                refresh();
        };

        refresh();
        const timer = setInterval(refresh, REFRESH_INTERVAL_MS);
        document.addEventListener('visibilitychange', onVisibilityChange);

        return () => {
            active = false;
            clearInterval(timer);
            document.removeEventListener('visibilitychange', onVisibilityChange);
        };
    }, []);

    return (
        <section className="bookmarks-resource" aria-label="CPU and GPU utilization">
            {cpu.state === 'ok' ? (
                <ResourceBar label="CPU" percent={cpu.utilization} />
            ) : (
                <span className="bookmarks-resource-state" role="status">
                    {cpu.state === 'loading' || cpu.state === 'baseline'
                        ? 'CPU sampling…'
                        : cpu.error || 'CPU telemetry unavailable'}
                </span>
            )}
            <GpuStatus gpu={gpu} />
        </section>
    );
}
