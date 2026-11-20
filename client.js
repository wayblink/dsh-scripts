/**
 * Browser half of dsh-scripts (placeholder).
 *
 * The right-Sidebar tab is implemented by the client-side work on branch
 * card/3175-client; this file only keeps the module shape loadable until the
 * real panel lands.
 */
window.__ModuleLoader__.load({
  id: "dsh-scripts",
  factory(require) {
    const React = require("react");
    return {
      inject: ["slots", "sidebarRight", "sidebarRightTabs", "locale"],
      apply() {},
    };
  },
});
