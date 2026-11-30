# Family UI design QA

## Comparison target

- Source visual truth: `C:\Users\14491\.codex\generated_images\01a1a592-8dbf-7b91-bbbc-80ab429701c7\exec-1b0682f3-11da-4edc-953b-c76ee8f57212.png`
- Rendered implementation: `D:\Documents\New project 2-微信小程序-今天吃食\output\ui-review-20261104-family\family-overview-390-fold.png`
- Combined comparison: `D:\Documents\New project 2-微信小程序-今天吃食\output\ui-review-20261104-family\family-comparison-final.png`
- State: logged-in household, overview tab, today's planned dinner, three reminders, seven-day meal progress.
- Viewport: implementation `390 × 844` CSS px at device scale factor 1.
- Density normalization: source `852 × 1846` px was downsampled to `390 × 844` px; implementation is `390 × 844` px. The source's WeChat menu chrome is platform-owned and excluded from fidelity findings.
- Runtime boundary: the screenshot is Chrome-rendered from the real WXML/WXSS through the repository's read-only static preview. It is not a native WeChat rendering.

## Full-view comparison evidence

The final combined image shows the normalized source on the left and implementation on the right. The household header, date and display title, forest-green meal hero, terracotta CTA, reminder strip, five-way switcher, three action rows, and weekly progress occupy matching regions and retain the same visual hierarchy. The implementation uses live-data labels, so reminder copy may differ without changing layout.

No separate focused crop was needed: at `800 × 844` the hero typography, reminder strip, action tags, row metadata, and progress cells are all legible in the combined comparison. Responsive captures at 320 px and 430 px were also inspected; the 320 px hero intentionally stacks its CTA and neither width overflows.

## Required fidelity surfaces

- Fonts and typography: passed. Platform Chinese system fonts, optical weights, line heights, wrapping, and hierarchy match the source closely. Long meal names truncate rather than breaking the hero.
- Spacing and layout rhythm: passed. Hero, alert, tab, action-row, and weekly-progress proportions align after the second iteration. Rounded radii and flat elevation match the reference.
- Colors and visual tokens: passed. Warm cream, deep forest green, terracotta, pale peach, and soft sage semantic colors are consistent and maintain readable contrast.
- Image quality and asset fidelity: passed. The hand-painted heading underline is a transparent optimized raster asset at `assets/family/title-underline.png`; no placeholder imagery or emoji substitutes remain. The screen otherwise contains standard app UI rather than illustrative assets.
- Copy and content: passed. Labels are concise and app-specific. Dynamic household, meal, reminder, and inventory content is allowed to differ from the ideation fixture.

## Comparison history

### Iteration 1 — blocked

- P2: action rows were too dense, so the weekly section appeared too early.
- P2: date, meal name, CTA, alert title, and tab labels were visibly smaller than the source.
- P2: the heading underline was a CSS border rather than the source's organic painted mark.
- Fixes: increased action row height and tag size, enlarged the key typography and CTA, adjusted top spacing, and replaced the CSS line with an optimized transparent raster underline.
- Evidence: `D:\Documents\New project 2-微信小程序-今天吃食\output\ui-review-20261104-family\family-comparison.png`.

### Iteration 2 — passed

- Post-fix evidence: `D:\Documents\New project 2-微信小程序-今天吃食\output\ui-review-20261104-family\family-comparison-final.png`.
- No actionable P0, P1, or P2 visual differences remain.

## Findings

- No blocking findings.
- P3: the implementation uses the explicit word “处理” where the concept uses an unlabeled chevron. This is an intentional accessibility and platform-library choice and does not change the flow.
- P3: the app-owned “邀请码” control occupies the header location where the concept shows WeChat menu chrome. Native WeChat chrome remains platform-owned and is not recreated in page content.

## Interaction and responsive checks

- Entry navigation fix (2026-11-04): family is now the first of five bottom tabs and the default destination after login. The recommendation page remains available as its own tab and as the explicit no-login browsing destination. New-household and logged-out states were checked alongside the existing five states, at 320/390/430 px (21 checks). Current captures include the five-tab navigation.
- All 338 client tests and 250 server tests passed. The installed WeChat WXML compiler compiled all 11 page templates; its WXSS compiler compiled the family styles. This does not substitute for native device rendering.
- Initial entry-fix verification only checked anonymous endpoints. Subsequent production deployment completed on 2026-11-04 at 23:04 Asia/Shanghai: authenticated family and recipe GETs passed over loopback and public HTTPS, schema v7 and original data/configuration were preserved, and 19 business checks passed on a private database copy. Evidence and server backup location: `docs/family-release-20261104.md`.
- Five tabs, panel toggles, meal completion, family membership, pantry, plan, shopping, and recommendation handlers are covered by the mini-program integration tests.
- Static visual states for overview, pantry, plans, shopping, and stats passed at 320, 390, and 430 px with no horizontal overflow.
- Browser runtime exceptions and console error entries: none.

## Implementation checklist

- [x] Match selected visual direction and above-the-fold hierarchy.
- [x] Preserve existing family lifecycle functionality.
- [x] Keep data-entry forms available but collapsed by default.
- [x] Verify responsive widths and browser console.
- [x] Run mini-program and server regression suites.

final result: passed
