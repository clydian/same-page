import { X } from 'lucide-react';
import type { ReactNode, Ref } from 'react';
import { Button, DialogTrigger, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { useMessages } from '../../i18n';
import { Dialog } from '../navigation/overlays';

export function PracticePanel({ title, icon, compact, children, disabled, isOpen, onOpenChange, triggerRef }: {
  title: string; icon: ReactNode; compact?: boolean; children: ReactNode;
  disabled?: boolean; isOpen: boolean; onOpenChange: (open: boolean) => void;
  triggerRef?: Ref<HTMLButtonElement>;
}) {
  const t = useMessages('practice');
  return <DialogTrigger isOpen={isOpen} onOpenChange={onOpenChange}>
    <Button ref={triggerRef} className="icon-button" aria-label={title} isDisabled={disabled}>
      {icon}
    </Button>
    <ModalOverlay className="modal-overlay" isDismissable>
      <Modal className={`app-modal${compact ? ' app-modal--compact' : ''}`}>
        <Dialog className="app-dialog challenge-panel">{({ close }) => <>
          <div className="dialog-heading">
            <Heading slot="title">{title}</Heading>
            <Button className="icon-button" aria-label={t('close')} onPress={close}><X size={20} aria-hidden="true" /></Button>
          </div>
          {children}
        </>}</Dialog>
      </Modal>
    </ModalOverlay>
  </DialogTrigger>;
}
