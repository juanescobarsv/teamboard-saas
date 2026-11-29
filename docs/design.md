# Precision Console: factory default design system

Chosen 2026-11-29 (direction A from the design gallery, plus two ideas from direction C). Reference renders: `design/reference/directions.html`
and `shot-*.png`. LOCAL and PRIVATE: never publish. Tokens live in `design/tokens.css`; copy it into each project's `apps/web/src/app/` and import it.

## Thesis
An instrument engineers operate all day: restraint, density and precise numerals read as competence. Quiet hairline panels, one accent,
no decoration. Dark-first with a full light theme.

## Tokens (see tokens.css)
- Fonts: Geist (UI), Geist Mono (ALL numerals, ids, code, file:line). Load with next/font (self-hosted), never a runtime CDN.
- Type scale: 11 / 12 / 13 base / 15 h2 / 20 stat / 28 budget / 40 score. Line-height 1.45, tracking -0.003em.
- Color: dark bg #0B0B0C, surface #111113, raised #18181B, border #232327, text #EDEDEF, accent #8C96FF. Light counterparts in tokens.css.
- Status (always icon + label, never color alone): good #0AAC23, warning #FBB315, serious #F18A59, critical #DC3C3D.
- Radius: 3 code, 4 tag/kbd, 6 control, 8 panel. Spacing: 4-pt grid (2 4 6 8 12 16 20 24); row 34; control 26-34; panel header 36; sidebar 208.
- Depth: none. 1px hairlines only; selection = raised fill + 2px accent inset bar. Motion: 120ms linear color/background only; press = 1px translate.
- Accessibility: WCAG AA contrast, visible focus ring, keyboard hints, 44px touch targets on mobile, reduced-motion respected.

## Layout and components
- Sidebar nav (208px, collapses to top bar on mobile), dense tables (34px rows), panels with 36px headers, inline risk meters,
  tool-call waterfall for agent traces, score-vs-target bullet bars for metrics tables, keyboard shortcut hints (kbd).
- Borrowed from direction C, restyled in this system (NO gradients, glass or blur): a per-case pass/fail heatmap grouped by category
  (cells use the status colors, with icon + label for accessibility) and a risk dial (arc in status colors, big Geist Mono numeral).
- Data-viz follows the `dataviz` skill: categorical series colors Haiku/input #338CED, Sonnet/output #E76624, cache read #00A888 (CVD-safe order).
- Empty, loading (skeleton matching the final layout), and error states are designed, never raw text.

## Rules for implementers
1. Use the CSS variables/tokens, never hard-coded hex values in components. 2. Numerals, ids and code are always Geist Mono.
3. No decorative gradients, shadows, blur or glass. 4. Every screen gets light + dark verified in the cmux browser with the pane visible
(screenshots in docs/screenshots). 5. Sample/seed data is labelled as such in the UI.
