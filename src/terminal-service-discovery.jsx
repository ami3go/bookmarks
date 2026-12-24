import React, { useEffect, useMemo, useState } from 'react';
import { Alert } from '@patternfly/react-core/dist/esm/components/Alert/index.js';
import { Button } from '@patternfly/react-core/dist/esm/components/Button/index.js';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '@patternfly/react-core/dist/esm/components/Modal/index.js';

import { storedBookmark } from './bookmarks.js';
import { modifyConfiguration, readConfiguration } from './cockpit-config.js';
import { buildDiscoveryCandidates, existingLocalBookmarkPorts, parseListeningSockets } from './discovery.js';
import { CheckboxControl } from './form-controls.jsx';
import { inspectTerminalListenersSafely } from './terminal-inspect.js';
import { applyTtydDiscoveryCandidates } from './ttyd-discovery.js';

function candidateStatus(candidate) {
    if (candidate.alreadyBookmarked)
        return 'Already bookmarked';
    if (!candidate.supported)
        return candidate.reason || 'Not a web bookmark';
    if (candidate.localOnly)
        return 'Loopback only';
    if (!candidate.likelyWeb)
        return 'Unknown protocol';
    return 'Recommended';
}

function storedDiscoveredBookmark(candidate) {
    const bookmark = storedBookmark(candidate.bookmark);
    if (candidate.bookmark?.integration)
        bookmark.integration = candidate.bookmark.integration;
    return bookmark;
}

function terminalInspectionText(candidate) {
    if (candidate.integration === 'gotty')
        return `GoTTY terminal${candidate.gotty?.inspected ? ' · options inspected on host' : ' · URL inference approximate'}`;
    if (candidate.integration === 'ttyd')
        return `ttyd terminal${candidate.ttyd?.inspected ? ' · options inspected on host' : ' · URL inference approximate'}`;
    return '';
}

export function ServiceDiscovery({ visible = true, onOpenChange, inline = false }) {
    const [open, setOpen] = useState(false);
    const [loading, setLoading] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [candidates, setCandidates] = useState([]);

    const hostname = window.location.hostname;
    const selectedCount = useMemo(
        () => candidates.filter(candidate => candidate.selected && candidate.supported && !candidate.alreadyBookmarked).length,
        [candidates]
    );

    // Also report "closed" on unmount (see TerminalLauncherManager).
    useEffect(() => {
        onOpenChange?.(open);
        return () => onOpenChange?.(false);
    }, [open, onOpenChange]);

    useEffect(() => {
        if (!visible && open && !saving)
            setOpen(false);
    }, [visible, open, saving]);

    const discover = async () => {
        setOpen(true);
        setLoading(true);
        setError('');
        setCandidates([]);

        try {
            const [config, output] = await Promise.all([
                readConfiguration(),
                window.cockpit.spawn(['ss', '-H', '-ltnp'], {
                    superuser: 'try',
                    err: 'message',
                }),
            ]);
            const listeners = parseListeningSockets(output);
            const [gottyInfo, ttydInfo] = await Promise.all([
                inspectTerminalListenersSafely(window.cockpit, 'gotty', listeners, output),
                inspectTerminalListenersSafely(window.cockpit, 'ttyd', listeners, output),
            ]);
            const base = buildDiscoveryCandidates(listeners, config.services, hostname, gottyInfo);
            setCandidates(applyTtydDiscoveryCandidates(base, ttydInfo));
            if (listeners.length === 0)
                setError('No listening TCP services were detected.');
        } catch (discoveryError) {
            const message = window.cockpit.message(discoveryError);
            setError(`Could not inspect listening TCP ports. Service discovery requires the ss command from iproute2. ${message}`);
        } finally {
            setLoading(false);
        }
    };

    const toggleCandidate = port => {
        setCandidates(current => current.map(candidate => {
            if (candidate.port !== port || !candidate.supported || candidate.alreadyBookmarked)
                return candidate;
            return { ...candidate, selected: !candidate.selected };
        }));
    };

    const selectRecommended = () => {
        setCandidates(current => current.map(candidate => ({
            ...candidate,
            selected: candidate.supported && candidate.likelyWeb && !candidate.localOnly &&
                !candidate.alreadyBookmarked && candidate.port !== 9090,
        })));
    };

    const clearSelection = () => {
        setCandidates(current => current.map(candidate => ({ ...candidate, selected: false })));
    };

    const addSelected = async () => {
        const selected = candidates.filter(candidate => candidate.selected && candidate.supported && !candidate.alreadyBookmarked);
        if (selected.length === 0)
            return;

        setSaving(true);
        setError('');
        let addedCount = 0;

        try {
            await modifyConfiguration(current => {
                const existingPorts = existingLocalBookmarkPorts(current.services, hostname);
                const additions = selected
                    .filter(candidate => !existingPorts.has(candidate.port))
                    .map(storedDiscoveredBookmark);
                addedCount = additions.length;
                if (additions.length === 0)
                    return current;
                return { ...current, services: [...current.services, ...additions] };
            }, () => `Discovered ${addedCount} service${addedCount === 1 ? '' : 's'}`);

            if (addedCount === 0) {
                setError('Those ports are already bookmarked. Run discovery again to refresh the list.');
                return;
            }
            setOpen(false);
            setCandidates([]);
        } catch (writeError) {
            setError(`Could not add discovered services: ${window.cockpit.message(writeError)}`);
        } finally {
            setSaving(false);
        }
    };

    if (!visible)
        return null;

    return (
        <div className={inline ? 'bookmarks-discovery-inline' : 'bookmarks-discovery-floating'}>
            <Button className="bookmarks-discovery-launcher" variant="secondary" onClick={discover} isDisabled={loading || saving}>
                {loading ? 'Scanning ports…' : 'Discover services'}
            </Button>

            <Modal isOpen={open} onClose={() => !saving && setOpen(false)} variant="medium">
                <ModalHeader title="Discover services on this host" />
                <ModalBody>
                    <p className="bookmarks-discovery-intro">
                        This checks listening TCP sockets on the Cockpit host. It does not scan your LAN. HTTP/HTTPS is inferred,
                        so review generated URLs before adding unfamiliar services. GoTTY and ttyd terminals are reduced to security facts on the host; credential values and arbitrary process arguments are never sent to the browser.
                    </p>

                    {error && <Alert isInline variant="warning" title={error} />}

                    {loading ? (
                        <div className="bookmarks-discovery-empty">Inspecting listening ports…</div>
                    ) : candidates.length === 0 && !error ? (
                        <div className="bookmarks-discovery-empty">No service candidates found.</div>
                    ) : candidates.length > 0 && (
                        <>
                            <div className="bookmarks-discovery-toolbar">
                                <span>{candidates.length} listening port{candidates.length === 1 ? '' : 's'} detected</span>
                                <div>
                                    <Button variant="link" onClick={selectRecommended} isDisabled={saving}>Select recommended</Button>
                                    <Button variant="link" onClick={clearSelection} isDisabled={saving}>Clear</Button>
                                </div>
                            </div>
                            <div className="bookmarks-discovery-list">
                                {candidates.map(candidate => {
                                    const disabled = !candidate.supported || candidate.alreadyBookmarked;
                                    const terminalText = terminalInspectionText(candidate);
                                    return (
                                        <div className={`bookmarks-discovery-item${disabled ? ' is-disabled' : ''}`} key={candidate.port}>
                                            <CheckboxControl
                                                id={`discovery-port-${candidate.port}`}
                                                label={`Select ${candidate.name}`}
                                                isChecked={candidate.selected}
                                                isDisabled={disabled || saving}
                                                onChange={() => toggleCandidate(candidate.port)}
                                            />
                                            <div className="bookmarks-discovery-details">
                                                <strong>{candidate.name}</strong>
                                                <code>{candidate.url}</code>
                                                <span>
                                                    TCP {candidate.port}
                                                    {candidate.process ? ` · ${candidate.process}` : ''}
                                                    {candidate.addresses.length ? ` · ${candidate.addresses.join(', ')}` : ''}
                                                </span>
                                                {terminalText && <span className="bookmarks-discovery-integration">{terminalText}</span>}
                                                {candidate.securityNotes?.map((note, index) => (
                                                    <span className="bookmarks-discovery-security-note" key={`${candidate.port}-${index}`}>{note}</span>
                                                ))}
                                            </div>
                                            <span className="bookmarks-discovery-status">{candidateStatus(candidate)}</span>
                                        </div>
                                    );
                                })}
                            </div>
                            <Alert isInline variant="info" title="Discovery limitations">
                                Loopback-only listeners may not be reachable from a remote browser. Unknown protocols are not selected automatically,
                                and UDP-only services are not detected. GoTTY random-URL mode is never auto-added because its generated secret path is not reconstructed.
                            </Alert>
                        </>
                    )}
                </ModalBody>
                <ModalFooter>
                    <Button variant="primary" onClick={addSelected} isDisabled={saving || loading || selectedCount === 0}>
                        {saving ? 'Adding…' : `Add selected (${selectedCount})`}
                    </Button>
                    <Button variant="link" onClick={() => setOpen(false)} isDisabled={saving}>Cancel</Button>
                </ModalFooter>
            </Modal>
        </div>
    );
}
