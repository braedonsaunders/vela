import { createContext } from 'react';
import type { RNode } from './resolve';

/** The original nodes on the way to the page. Keep their keys and renderer types as chrome comes and goes. */
export function shellPagePath(shell: RNode): ReadonlySet<RNode> {
  const path = new Set<RNode>();
  function visit(node: RNode): boolean {
    let containsPage = node.kind === 'slot' && node.slot === 'children';
    if (node.kind === 'box') {
      for (const child of node.children) if (visit(child)) containsPage = true;
    }
    if (containsPage) path.add(node);
    return containsPage;
  }
  visit(shell);
  return path;
}

export function shellPageShows(path: ReadonlySet<RNode> | null, node: RNode): boolean {
  return !path || path.has(node);
}

/** Scoped to the shell document. The children slot terminates this context. */
export const ShellPageOnly = createContext<ReadonlySet<RNode> | null>(null);

export const shellPageFill = { flex: 1, minWidth: 0, minHeight: 0 } as const;
