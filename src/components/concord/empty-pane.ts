/** Whether the empty conversation pane must carry the sidebar toggle itself. */
export function emptyPaneShowsToggle(
  isMobile: boolean,
  desktopSidebarOpen: boolean,
): boolean {
  return isMobile || !desktopSidebarOpen;
}
