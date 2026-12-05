import { Link, type LinkProps } from "react-router-dom";
import { useAppNavigation } from "./navigation-context";

// Selecting a peer from a nested tab surface replaces the visited tab root.
// A direct entry supplies its own position. Ordinary detail links push a level.
export function RootLink({ parent, to, state, onClick, replace = false, ...props }: Omit<LinkProps, "to"> & { parent?: string; to: string }) {
  const { replaceRoot } = useAppNavigation();
  return <Link {...props} to={to} state={state} onClick={event => {
    onClick?.(event);
    if ((!replace && !parent) || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (props.reloadDocument || (props.target && props.target !== "_self")) return;
    event.preventDefault();
    replaceRoot(to, { parent, state });
  }} />;
}
