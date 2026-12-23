import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Button } from '@patternfly/react-core/dist/esm/components/Button/index.js';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '@patternfly/react-core/dist/esm/components/Modal/index.js';

export function ServiceQrDialog({ target, onClose, onOpenService }) {
    const [dataUrl, setDataUrl] = useState('');
    const [error, setError] = useState('');

    useEffect(() => {
        if (!target) {
            setDataUrl('');
            setError('');
            return;
        }

        let active = true;
        setDataUrl('');
        setError('');
        QRCode.toDataURL(target.url, {
            errorCorrectionLevel: 'M',
            margin: 2,
            width: 280,
        }).then(value => {
            if (active)
                setDataUrl(value);
        }).catch(qrError => {
            if (active)
                setError(qrError.message || 'Could not generate QR code.');
        });

        return () => { active = false; };
    }, [target]);

    return (
        <Modal isOpen={target !== null} onClose={onClose} variant="small">
            <ModalHeader title={target ? `${target.name} QR code` : 'QR code'} />
            <ModalBody>
                {target && (
                    <div className="bookmark-qr-dialog">
                        <div className="bookmark-qr-label">{target.label}</div>
                        {dataUrl && <img className="bookmark-qr-image" src={dataUrl} alt={`QR code for ${target.name}`} />}
                        {error && <p>{error}</p>}
                        <code>{target.url}</code>
                    </div>
                )}
            </ModalBody>
            <ModalFooter>
                {target && (
                    <Button
                        variant="primary"
                        onClick={() => onOpenService({ ...target.service, openMode: 'new-tab' })}
                    >
                        Open in new tab
                    </Button>
                )}
                <Button variant="secondary" onClick={onClose}>Close</Button>
            </ModalFooter>
        </Modal>
    );
}
