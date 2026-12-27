import React, { useEffect, useState } from 'react';

import { readMemoryStatus } from './memory-status.js';

const REFRESH_INTERVAL_MS = 5000;
const WARNING_PERCENT = 80;
const DANGER_PERCENT = 90;

function gibibytes(bytes) {
    return (bytes / (1024 ** 3)).toFixed(1);
}

function usagePercent(used, total) {
    return total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0;
}

function ramLevel(percent) {
    if (percent >= DANGER_PERCENT)
        return 'danger';
    if (percent >= WARNING_PERCENT)
        return 'warning';
    return 'ok';
}

function UsageEntry({ label, used, total, level = 'ok' }) {
    const percent = usagePercent(used, total);
    const valueText = `${label} ${gibibytes(used)} / ${gibibytes(total)} GiB (${percent}%)`;
    // The level is also spelled out so it is not conveyed by colour alone.
    const levelText = level === 'danger' ? 'critical' : level === 'warning' ? 'warning' : '';

    return (
        <div className={`bookmarks-memory-entry bookmarks-memory-${level}`}>
            <span className="bookmarks-memory-text">
                {valueText}
                {levelText && <span className="bookmarks-memory-level"> — {levelText}</span>}
            </span>
            <div
                className="bookmarks-memory-bar"
                role="progressbar"
                aria-label={`${label} usage`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                aria-valuetext={valueText}
            >
                <div className="bookmarks-memory-bar-fill" style={{ width: `${percent}%` }} />
            </div>
        </div>
    );
}

export function MemoryIndicator() {
    const [memory, setMemory] = useState(null);

    useEffect(() => {
        let active = true;
        let pending = false;

        const refresh = async () => {
            // Skip while hidden, and never overlap reads: a slow host must not
            // queue up spawns behind the 5 s timer.
            if (!active || pending || document.hidden)
                return;
            pending = true;
            try {
                const status = await readMemoryStatus(window.cockpit);
                if (active)
                    setMemory(status);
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

    // Unreadable memory data hides the indicator silently; no error alert.
    if (!memory)
        return null;

    return (
        <div className="bookmarks-memory">
            <UsageEntry
                label="RAM"
                used={memory.ramUsed}
                total={memory.ramTotal}
                level={ramLevel(usagePercent(memory.ramUsed, memory.ramTotal))}
            />
            {memory.swapTotal > 0 ? (
                <UsageEntry label="Swap" used={memory.swapUsed} total={memory.swapTotal} />
            ) : (
                <div className="bookmarks-memory-entry">
                    <span className="bookmarks-memory-text">No swap</span>
                </div>
            )}
        </div>
    );
}