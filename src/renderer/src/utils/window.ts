/** Secondary windows hold panes only; notes and API data stay in the main window. */
export const isMainWindow = (window.api?.windowId ?? 'main') === 'main'
