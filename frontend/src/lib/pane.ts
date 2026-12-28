import { createContext } from 'react';

/** The list, or Reorder in its place, and an app's page. On a wide screen both show, so an app's controls can be there twice. */
export type PaneName = 'list' | 'page';

/** The pane that a component is in; null on a direct link's page. */
export const PaneContext = createContext<PaneName | null>(null);

export const paneSelector = (name: PaneName) => `[data-pane="${name}"]`;
