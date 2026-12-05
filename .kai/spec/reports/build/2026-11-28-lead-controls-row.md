# Compact Lead controls

2026-11-28

Done: Builder handoff and Lead access share one compact row. Explanatory paragraphs moved to existing title/TooltipLayer tooltips; the dropdown option descriptions remain. Accessible control names and visible save errors remain. At narrow widths labels shorten without overlapping; full meaning is available in the tooltips and menus.

Evidence: rendered interaction checks exercise Auto handoff + Plan edits allowed at 300px and 760px, light/dark. Assertions cover aligned button tops, no overlap, window-contained menus and keyboard-focus tooltips, and no persistent help paragraphs in the row. The access tooltip was shortened to fit the existing tooltip length budget so its approval conditions remain visible.

Checks: four targeted suites passed (36 tests); desktop typecheck passed; git diff --check passed with line-ending notices only.

Screenshots (rendered fixture, relative to this directory):
- lead-handoff-screens/controls-dark-300.png
- lead-handoff-screens/controls-light-760.png
- lead-handoff-screens/tooltip-dark-300.png
- lead-handoff-screens/tooltip-light-760.png

Changed product files: RightPane.tsx, LeadHandoffControl.tsx, LeadEditControls.tsx, styles.css. Tests reuse the existing TooltipLayer in the fixture; no new tooltip system, dependencies or behavior permissions were added.

Not verified in the installed app. No rebuild/install, commit or push for this layout change. The running app and saved data were left alone.
