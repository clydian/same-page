import { useCallback, useLayoutEffect, useRef, type ComponentProps } from "react";
import { Link, type LinkProps } from "react-router-dom";
import "./file-open-link.css";

type Point = { x: number; y: number };
export type OpenFileMenu = (point?: Point) => void;
type Props = Pick<LinkProps, "children" | "className" | "onClick" | "aria-label" | "aria-description" | "target" | "rel"> &
  ({ to: string; href?: never; unavailable?: string; onLongPress?: OpenFileMenu } | { href: string; to?: never; unavailable?: never; onLongPress?: never });
type TouchPress = { pointerId: number; started: number; x: number; y: number; contacts: Set<number>; blocked: boolean };
const MAX_TAP_MS = 500;
const MAX_TAP_MOVEMENT = 10;

export function FileOpenLink({ className = "", onClick, to, href, unavailable, onLongPress, ...props }: Props) {
  const { events, withdrawClick } = useFilePress<HTMLAnchorElement>(to ?? href, unavailable, onLongPress);
  const shared = { ...props, ...events, className: `file-open-link ${className}` };
  if (unavailable) return <div {...shared} aria-disabled="true" title={unavailable} />;
  const anchor = { ...shared,
    draggable: onLongPress ? false : undefined,
    onDragStart: onLongPress ? (event: React.DragEvent<HTMLAnchorElement>) => event.preventDefault() : undefined,
    onClick: (event: React.MouseEvent<HTMLAnchorElement>) => {
      if (withdrawClick(event)) return;
      onClick?.(event);
    },
  };
  return to !== undefined ? <Link {...anchor} to={to} /> : <a {...anchor} href={href} />;
}

export function FileOpenButton({ className = "", onClick, onLongPress, ...props }: Pick<ComponentProps<"button">, "className" | "onClick" | "children"> & { onLongPress?: OpenFileMenu }) {
  const { events, withdrawClick } = useFilePress<HTMLButtonElement>(undefined, undefined, onLongPress);
  return <button {...props} {...events} type="button" className={`file-open-link ${className}`} onClick={event => {
    if (!withdrawClick(event)) onClick?.(event);
  }} />;
}

function useFilePress<T extends HTMLElement>(destination?: string, unavailable?: string, openMenu?: OpenFileMenu) {
  const target = useRef<HTMLElement>(null);
  const setTarget = useCallback((node: HTMLElement | null) => { target.current = node; }, []);
  const press = useRef<TouchPress | null>(null);
  const cancelHold = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => {
    // A recycled link must not activate a new destination on an old release.
    if (press.current) press.current.blocked = true;
    target.current?.removeAttribute("data-touch-active");
    return () => cancelHold.current?.();
  }, [destination, unavailable, openMenu]);
  const clear = () => {
    cancelHold.current?.();
    press.current = null;
    target.current?.removeAttribute("data-touch-active");
  };
  const finish = (event: React.PointerEvent<HTMLElement>, cancelled: boolean) => {
    if (event.pointerType !== "touch" || !press.current?.contacts.has(event.pointerId)) return;
    cancelHold.current?.();
    const current = press.current;
    current.blocked ||= cancelled || performance.now() - current.started >= MAX_TAP_MS || Math.hypot(event.clientX - current.x, event.clientY - current.y) >= MAX_TAP_MOVEMENT;
    current.contacts.delete(event.pointerId);
    if (!current.contacts.size) event.currentTarget.removeAttribute("data-touch-active");
  };
  const events = { ref: setTarget,
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
      if (event.pointerType !== "touch") { clear(); return; }
      cancelHold.current?.();
      if (!event.isPrimary && press.current?.contacts.size) {
        press.current.contacts.add(event.pointerId);
        press.current.blocked = true;
      } else {
        const current = { pointerId: event.pointerId, started: performance.now(), x: event.clientX, y: event.clientY, contacts: new Set([event.pointerId]), blocked: !event.isPrimary };
        press.current = current;
        if (openMenu && event.isPrimary) {
          const controller = new AbortController();
          const timer = window.setTimeout(() => {
            cancelHold.current?.();
            current.blocked = true;
            // The open menu can receive the release instead of the file link.
            target.current?.removeAttribute("data-touch-active");
            openMenu({ x: current.x, y: current.y });
          }, MAX_TAP_MS);
          cancelHold.current = () => {
            window.clearTimeout(timer);
            controller.abort();
            cancelHold.current = undefined;
          };
          // A second finger can land outside the file row during a pinch.
          event.currentTarget.ownerDocument.addEventListener("pointerdown", other => {
            if (other.pointerType !== "touch" || other.pointerId === current.pointerId) return;
            current.blocked = true;
            cancelHold.current?.();
            target.current?.removeAttribute("data-touch-active");
          }, { capture: true, signal: controller.signal });
        }
      }
      event.currentTarget.toggleAttribute("data-touch-active", event.isPrimary);
    },
    onPointerMove: (event: React.PointerEvent<HTMLElement>) => {
      const current = press.current;
      if (event.pointerType === "touch" && current?.contacts.has(event.pointerId) && Math.hypot(event.clientX - current.x, event.clientY - current.y) >= MAX_TAP_MOVEMENT) {
        current.blocked = true;
        cancelHold.current?.();
        event.currentTarget.removeAttribute("data-touch-active");
      }
    },
    onPointerUp: (event: React.PointerEvent<HTMLElement>) => finish(event, false),
    onPointerCancel: (event: React.PointerEvent<HTMLElement>) => finish(event, true),
    onContextMenu: (event: React.MouseEvent<HTMLElement>) => {
      const source = event.nativeEvent as MouseEvent & Partial<PointerEvent> & { sourceCapabilities?: { firesTouchEvents: boolean } };
      const current = press.current;
      const touch = source.pointerType === "touch" || (!source.pointerType && openMenu &&
        (source.sourceCapabilities?.firesTouchEvents || current?.contacts.size));
      if (!touch) {
        if (openMenu && (source.pointerType === "mouse" || source.button === 2)) {
          event.preventDefault();
          openMenu({ x: event.clientX, y: event.clientY });
        }
        return;
      }
      event.preventDefault();
      // A delayed menu from an older contact cannot withdraw a fresh input.
      // The hold timer may still open the app menu for a stationary touch.
      if (current && (source.pointerId === undefined || source.pointerId === current.pointerId || current.contacts.has(source.pointerId))) current.blocked = true;
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
      clear();
      if (openMenu && (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) {
        event.preventDefault();
        openMenu();
      }
    },
  };
  return { events,
    withdrawClick: (event: React.MouseEvent<T>) => {
      if (event.defaultPrevented) return true;
      const current = press.current;
      // Keyboard/assistive activation and modified clicks keep their semantics.
      // Retain the withdrawal until a fresh down: some UAs emit no trailing click.
      if (event.detail !== 0 && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey &&
        current && (current.blocked || (current.contacts.size > 0 && performance.now() - current.started >= MAX_TAP_MS))) {
        event.preventDefault();
        return true;
      }
      // Run before PreparedScoreLink's callback, which can start preparation.
      return false;
    },
  };
}
