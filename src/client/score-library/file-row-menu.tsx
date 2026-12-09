import { MoreHorizontal } from 'lucide-react';
import { useCallback, useLayoutEffect, useState, type ReactNode } from 'react';
import { Button, MenuTrigger, Popover, type Key } from 'react-aria-components';
import { Menu } from '../navigation/overlays';
import type { OpenFileMenu } from './file-open-link';
import './file-row-menu.css';

type Point = NonNullable<Parameters<OpenFileMenu>[0]>;
export function FileRowMenu({ label, menuLabel = label, children, items, disabled, disabledKeys, onAction }: {
  label: string;
  menuLabel?: string;
  children: (openMenu?: OpenFileMenu) => ReactNode;
  items: ReactNode;
  disabled?: boolean;
  disabledKeys?: Key[];
  onAction: (key: Key, trigger: HTMLButtonElement | null) => void;
}) {
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const [point, setPoint] = useState<Point>();
  const [open, setOpen] = useState(false);
  const [pointerPressed, setPointerPressed] = useState(false);
  const [containerPadding, setContainerPadding] = useState(12);
  useLayoutEffect(() => {
    if (!open) return;
    // Use the visual viewport positioning in React Aria, including on a
    // scrolled page, and keep the menu clear of the largest device inset.
    const measure = () => {
      const style = getComputedStyle(document.documentElement);
      const insets = ['top', 'right', 'bottom', 'left'].map(edge => parseFloat(style.getPropertyValue(`--safe-${edge}`)) || 0);
      setContainerPadding(12 + Math.max(...insets));
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open]);
  const openMenu = useCallback<OpenFileMenu>(at => {
    // Keep React Aria's focus return attached to the visible button even when
    // positioning uses the touch or mouse coordinates.
    trigger?.focus({ preventScroll: true });
    setPoint(at);
    setOpen(true);
  }, [trigger]);
  return <>{children(items && !disabled ? openMenu : undefined)}
    {items && <MenuTrigger isOpen={open} onOpenChange={next => {
      setPoint(undefined);
      setOpen(next);
      if (!next) setPointerPressed(false);
    }}>
      <Button ref={setTrigger} className="file-menu-button" aria-label={label} isDisabled={disabled}
        data-pointer-pressed={pointerPressed && !disabled ? '' : undefined}
        onPressStart={event => {
          setPointerPressed(event.pointerType === 'touch' || event.pointerType === 'mouse' || event.pointerType === 'pen');
        }}
        onPressEnd={() => setPointerPressed(false)}>
        <MoreHorizontal size={20} aria-hidden="true" />
      </Button>
      <Popover className="file-menu-popover file-row-menu-popover" getTargetRect={point ? () => new DOMRect(point.x, point.y, 0, 0) : undefined}
        placement={point ? 'bottom start' : 'bottom end'} containerPadding={containerPadding}>
        <Menu aria-label={menuLabel} onAction={key => onAction(key, trigger)} disabledKeys={disabledKeys}>{items}</Menu>
      </Popover>
    </MenuTrigger>}
  </>;
}
