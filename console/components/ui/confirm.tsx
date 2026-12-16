'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Modal, ModalBody, ModalFooter } from '@/components/ui/modal';

/** A confirm dialog for anything that deletes or changes many things. The message must name what will happen and how many. */
export function ConfirmDialog({ open, title, message, confirmLabel, danger = true, onConfirm, onClose }: {
  open: boolean; title: string; message: string; confirmLabel: string; danger?: boolean;
  onConfirm: () => Promise<void>; onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal open={open} onClose={busy ? () => {} : onClose} title={title} size="sm">
      <ModalBody><p className="text-sm text-gray-700">{message}</p></ModalBody>
      <ModalFooter>
        <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant={danger ? 'danger' : 'primary'} loading={busy}
          onClick={async () => { setBusy(true); try { await onConfirm(); } finally { setBusy(false); } }}>
          {confirmLabel}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
