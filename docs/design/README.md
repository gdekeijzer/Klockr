# KLOCKR design references

This folder contains design-system source material for Claude Code and human contributors.

## Source-of-truth order

1. `../DESIGN_SYSTEM.md`
2. `../UI_COMPONENTS.md`
3. `../UX_PATTERNS.md`
4. `../UI_REQUIREMENTS.md`
5. `tokens.json`
6. visual mockups in `assets/`

The images are references for direction and hierarchy. They are not pixel-perfect requirements and may contain illustrative labels/data that differ from the final product domain.

## Assets

Current V2 direction (GUI/brand pass, 2026-12-09):

- `assets/klockr-styleboard-v2.png` — tokens, type, icons, components
- `assets/klockr-operator-view-v2.png` — Operator hierarchy (Current + Next, one transport row, rundown)
- `assets/klockr-master-view-v2.png` — Master/Event density (rails, lanes, live status)
- `assets/klockr-board-states-v2.png` — Board normal / warning / overtime
- `assets/klockr-landing-product-v2.png` — public landing/product page

Superseded V1 references (history only): `assets/klockr-styleboard.png`, `assets/klockr-operator-view.png`, `assets/klockr-master-view.png`, `assets/klockr-board-mockups.png`.

Implemented screenshots: `screenshots/` (see `../reviews/2026-12-09-gui-brand-pass-v2.md` for the comparison). Brand artwork: `apps/web/components/brand/Logo.tsx`, `apps/web/public/brand/`.

Text, names, dates and times in the V2 images are illustrative (and partly Dutch); the product UI stays English and shows real data.

## Critical implementation note

Do not sample arbitrary colors from the PNG mockups. Use semantic values from `tokens.json` / `DESIGN_SYSTEM.md`.

In particular, the bright-green timer shown in some early mockups is not the normal Speaker Board default. Normal speaker-facing timer text is white/light gray; green remains a status signal unless a Board is explicitly configured otherwise.
