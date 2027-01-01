import React, { useEffect, useState } from 'react';
import { Alert } from '@patternfly/react-core/dist/esm/components/Alert/index.js';
import { Button } from '@patternfly/react-core/dist/esm/components/Button/index.js';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '@patternfly/react-core/dist/esm/components/Modal/index.js';

import { CheckboxControl } from './form-controls.jsx';

function listenAddress(exposure) {
    const address = exposure.address.includes(':') ? `[${exposure.address}]` : exposure.address;
    return `${address}:${exposure.port}`;
}

export function TerminalExposureDialog({ request, onClose, onConfirm }) {
    const [understood, setUnderstood] = useState(false);
    const exposure = request?.exposure;

    useEffect(() => {
        setUnderstood(false);
    }, [request]);

    return (
        <Modal isOpen={request !== null} onClose={onClose} variant="medium">
            <ModalHeader title="Start a writable terminal on the network?" titleIconVariant="warning" />
            <ModalBody>
                {exposure && (
                    <>
                        <Alert isInline variant="warning" title={`${exposure.providerLabel} will listen on ${listenAddress(exposure)}`}>
                            It starts with interactive input enabled. Anyone who can reach this address and open the launcher URL can type commands on this host as your Cockpit user.
                        </Alert>
                        <ul className="bookmarks-exposure-facts">
                            <li><strong>Authentication:</strong> none is added by Cockpit Bookmarks, and your Cockpit login does not protect this endpoint.</li>
                            <li><strong>Encryption:</strong> none. The page and everything typed travel as plain HTTP.</li>
                            <li>
                                <strong>Auto-stop:</strong>{' '}
                                {exposure.autoStopMinutes > 0
                                    ? `after ${exposure.autoStopMinutes} minutes.`
                                    : 'none. It stays reachable until you stop it.'}
                            </li>
                        </ul>
                        <p>
                            Use it only on a trusted LAN/VPN, or add authentication and TLS through your terminal server's own configuration or a reverse proxy. Cockpit Bookmarks cannot verify either.
                        </p>
                        <CheckboxControl
                            id="terminal-exposure-understood"
                            label="I understand this exposes a writable shell to the network"
                            isChecked={understood}
                            onChange={setUnderstood}
                        />
                    </>
                )}
            </ModalBody>
            <ModalFooter>
                <Button variant="primary" onClick={onConfirm} isDisabled={!understood}>
                    {request?.label || 'Start terminal'}
                </Button>
                <Button variant="link" onClick={onClose}>Cancel</Button>
            </ModalFooter>
        </Modal>
    );
}
