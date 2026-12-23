import React, { useEffect, useState } from 'react';

import { version as APP_VERSION } from '../package.json';
import { checkForPackageUpdate, checkForReleaseUpdate } from './update-check.js';

function PackageUpdateNotice({ update }) {
    const openUpdates = () => window.cockpit.jump('/updates');

    return (
        <>
            <span>Cockpit Bookmarks update available: <strong>{update.version}</strong></span>
            <span className="bookmarks-update-status-separator" aria-hidden="true">·</span>
            <button
                type="button"
                className="bookmarks-update-status-link"
                onClick={openUpdates}
            >
                Software Updates
            </button>
        </>
    );
}

function ReleaseUpdateNotice({ update }) {
    return (
        <>
            <span>Cockpit Bookmarks <strong>{update.version}</strong> is available</span>
            <span className="bookmarks-update-status-separator" aria-hidden="true">·</span>
            <a
                className="bookmarks-update-status-link"
                href={update.url}
                target="_blank"
                rel="noopener noreferrer"
            >
                View release
            </a>
        </>
    );
}

export function UpdateNotification() {
    const [availableUpdate, setAvailableUpdate] = useState(null);

    useEffect(() => {
        let active = true;

        const check = async () => {
            const packageUpdate = await checkForPackageUpdate(window.cockpit);
            if (!active)
                return;

            if (packageUpdate) {
                setAvailableUpdate({
                    kind: 'package',
                    installed: packageUpdate.installed,
                    version: packageUpdate.candidate,
                });
                return;
            }

            // Standalone .debs and prebuilt tarballs have no APT candidate.
            // Fall back to the published GitHub release for those installs.
            const releaseUpdate = await checkForReleaseUpdate(window.cockpit, APP_VERSION);
            if (active && releaseUpdate)
                setAvailableUpdate({ kind: 'release', ...releaseUpdate });
        };

        check();

        return () => {
            active = false;
        };
    }, []);

    if (!availableUpdate)
        return null;

    const title = availableUpdate.kind === 'package'
        ? `Installed ${availableUpdate.installed}; update candidate ${availableUpdate.version}`
        : `Installed ${availableUpdate.installed}; latest release ${availableUpdate.version}`;

    return (
        <div
            className="bookmarks-update-status"
            role="status"
            aria-live="polite"
            title={title}
        >
            {availableUpdate.kind === 'package'
                ? <PackageUpdateNotice update={availableUpdate} />
                : <ReleaseUpdateNotice update={availableUpdate} />}
        </div>
    );
}
