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
    if (gpu.state !== 'ok' && gpu.state !== 'stale') {
        const labels = {
            unsupported: 'GPU telemetry unsupported',
            unavailable: 'GPU telemetry unavailable',
            error: 'GPU telemetry error',
        };
        return <span className="bookmarks-resource-state" role="status">{labels[gpu.state] || 'GPU telemetry unavailable'}</span>;
    }

    return (
        <>
            {gpu.devices.map(device => device.state === 'ok' && Number.isFinite(device.utilization) ? (
                <ResourceBar
                    key={device.id}
                    label={gpu.devices.length > 1 ? device.name : 'GPU'}
                    percent={device.utilization}
                    detail={gpu.state === 'stale' ? 'stale reading' : device.provider}
                />
            ) : (
                <span className="bookmarks-resource-state" key={device.id} role="status">
                    {device.name}: telemetry error
                </span>
            ))}
            {gpu.error && <span className="bookmarks-resource-state" role="status">{gpu.error}</span>}
        </>
    );
}

export function CpuGpuIndicator() {
    const [cpu, setCpu] = useState({ state: 'loading' });
    const [gpu, setGpu] = useState({ state: 'loading', devices: [] });

    useEffect(() => {
        let active = true;
        let pending = false;
        let previousCpuSample = null;
        let lastGoodGpu = null;

        const refresh = async () => {
            if (!active || pending || document.hidden)
                return;
            pending = true;
            try {
                const [cpuResult, gpuResult] = await Promise.all([
                    readCpuStatus(window.cockpit, previousCpuSample),
                    readGpuStatus(window.cockpit),
                ]);
                if (!active)
                    return;
                if (cpuResult.sample)
                    previousCpuSample = cpuResult.sample;
                setCpu(cpuResult);
                if (gpuResult.state === 'ok') {
                    lastGoodGpu = gpuResult;
                    setGpu(gpuResult);
                } else if (lastGoodGpu) {
                    setGpu({ ...lastGoodGpu, state: 'stale', error: gpuResult.error || 'Latest GPU sample failed.' });
                } else {
                    setGpu(gpuResult);
                }
            } catch (_) {
                if (active) {
                    setCpu({ state: 'error', error: 'CPU telemetry failed.' });
                    setGpu(previous => previous.state === 'ok'
                        ? { ...previous, state: 'stale', error: 'Latest GPU sample failed.' }
                        : { state: 'error', devices: [], error: 'GPU telemetry failed.' });
                }
            } finally {
                pending = false;
            }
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
