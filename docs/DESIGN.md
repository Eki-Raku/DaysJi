---
name: "大世记 · Archival Ink & Paper"
description: "A calm, trustworthy Material Design 3 system for 《大世记》, balancing archival warmth with high-clarity productivity and strict privacy boundaries."
---

## Overview

v1.2 · 2026-12-24 · [Interaction specification](./大世记产品信息架构与核心交互设计规范.md) · [Business requirements](./大世记应用业务需求大纲.md)

This file defines visual roles, dimensions, components and motion. The interaction specification defines navigation, state changes and acceptance scenarios. The Chinese labels below are shared across Android, iOS and the WeChat Mini Program.

《大世记》 is a personal life-chronicle and cycle-management application designed as an intelligent, self-organizing notebook. Its visual personality is **calm, sincere, and dependable**—evoking the quiet permanence of archival ink on fine paper while delivering crisp Material Design 3 utility for daily capture, multi-dimensional filtering, and deadline tracking.

The design system defaults to a **light paper-like theme** for comfortable long-form reading and rapid scanning, paired with a deliberately tuned **dark ink theme** for nighttime journaling and private vault viewing. Tonal layers separate content. Keep original text, AI summaries and privacy status recognizable in both themes. Unlocking 「私密区」 applies a dusk palette across all screens while preserving the current light or dark preference.

The offline mobile build packages a single React DOM and TypeScript interface in Android WebView and iOS WKWebView. Native Kotlin and Swift handle device services. The browser demo retains fixtures. See the [mobile architecture decision](./大世记应用技术可行性设计方案.md).

## Brand identity

![大世记 and DaysJi lockups on paper and dark surfaces](./品牌标识.svg)

The `logo.html` prototype pairs a sage pencil with a single round dot in the lettering. Use the [light master](../mobile/icon.svg) or [dark master](../mobile/icon-dark.svg). The app name is 大世记 in Chinese and DaysJi in English. 大事记 names a feature.

| Element | Specification |
|---|---|
| Pencil | The 512 × 512 viewBox uses a +24° rotation about (256, 270) and a 12-unit downward translation. The point faces up and right. Extend the shaft beyond the lower edge to accommodate different launcher masks. |
| Color | Sage `#5A7D63` with lit and shaded faces `#72967A` and `#45634D`. Warm paper `#FAF7F2`, wood `#EAD0AD`, graphite `#2E2A27`. On dark surfaces use a lighter graphite tip `#B8B2A8`. |
| [大世记](../mobile/wordmark-zh.svg) | Fixed Noto Serif SC 700 outlines. The sage circle replaces the top stroke of the speech radical in 记. Keep its 7.5% em radius and 0.12 em spacing between characters in the lockup. |
| [DaysJi](../mobile/wordmark-en.svg) | Fixed Inter 700 outlines. Keep the capital D and J, and place one sage dot over the lowercase i. Use each language independently. |
| Appearance | Light lettering uses `#2A2521` with a `#5A7D63` dot. Dark lettering uses `#FAF7F2` with a `#72967A` dot and an icon tile of `#322E2A`. Monochrome lettering uses the same ink for the text and dot. |
| In the app | Use the shared [Brand component](../prototype/src/Brand.tsx). Today uses a 40 px icon, 11 px gap and 21 px lettering. Settings opens directly on its controls without a brand header. About stacks 72 / 10 / 25 px above the version. Announce the name once. The pencil and lettering form a single button in the heading. Tap or press Enter or Space to bounce the green dot on 记. The pencil follows with a small nod. Keep the text and navigation still. |
| Distribution | Supply opaque square 1024 px PNGs to iOS, including the dark `#262320` tile. Android uses the center 72 dp of a 108 dp adaptive layer. The OS owns the launcher mask. Use the original 114 / 512 corner radius inside the app, a circle for avatars and the symbol alone at favicon size. |

The wordmarks are offline artwork. Use system fonts for other text. Keep functional icons, illustrations, record stickers and notification symbols independent of the brand. Check the silhouette at 120, 80, 60, 40, 29 and 16 px. Verify both appearances and the header at 320 px width.

## Colors

The shipped mobile theme uses [the stationery palette](../prototype/src/extras.css) over the base roles below. Use `#123A2E` for primary actions on light surfaces and `#C7E9A6` on dark surfaces. The brand palette applies to identity artwork only.

### Base Material roles

The palette is anchored in **Archival Ink Blue** (`#13345B` in light mode, `#ABC8F7` in dark mode) to convey trust, memory, and clarity, paired with a muted **Slate Secondary** for metadata/filters and a warm **Amber Ochre Tertiary** (`#442F00` / `#E8C178`) reserved strictly for milestone highlights and "On This Day" memory anchors.

- **Primary:** Core actions (quick capture FAB, save, confirm completion), active navigation indicators, and primary date anchors.
- **Secondary:** Filter chips, object/person tags, and timeline connectors.
- **Tertiary:** "On This Day" (往年今日) memory accents and user-starred milestones.
- **Error:** Overdue deadlines, OCR items requiring review and destructive actions. Pair color with a label such as 「已逾期 1 天」 or 「年份待核对」.
- **Privacy.** Use the [dusk palette](../prototype/src/private-theme.css) across the unlocked session. The open lock in the top bar identifies the active mode. Mark private items with one inline closed lock named 「私密」. Preserve the same surface, padding and timeline geometry as ordinary items. Do not add a stripe, outline, inset panel or separate fill to a private row or its links.
- **Tonal Surfaces:** Five-step neutral surface hierarchy (`lowest` to `highest`) separates the canvas, entry cards, AI-organized drawers, and modal sheets without relying on heavy borders.

```yaml
colors:
  light:
    primary: "#13345B"
    on-primary: "#FFFFFF"
    primary-container: "#2D4B73"
    on-primary-container: "#9EBBEA"
    secondary: "#545F71"
    on-secondary: "#FFFFFF"
    secondary-container: "#D5E0F5"
    on-secondary-container: "#596375"
    tertiary: "#442F00"
    on-tertiary: "#FFFFFF"
    tertiary-container: "#604505"
    on-tertiary-container: "#DAB46C"
    error: "#BA1A1A"
    on-error: "#FFFFFF"
    error-container: "#FFDAD6"
    on-error-container: "#93000A"
    background: "#FAF9FD"
    on-background: "#1A1C1E"
    surface: "#FAF9FD"
    surface-dim: "#DAD9DD"
    surface-bright: "#FAF9FD"
    surface-container-lowest: "#FFFFFF"
    surface-container-low: "#F4F3F7"
    surface-container: "#EEEDF1"
    surface-container-high: "#E9E8EB"
    surface-container-highest: "#E3E2E6"
    on-surface: "#1A1C1E"
    surface-variant: "#E0E2EC"
    on-surface-variant: "#43474E"
    outline: "#74777F"
    outline-variant: "#C3C6CF"
    inverse-surface: "#2F3033"
    inverse-on-surface: "#F1F0F4"
    inverse-primary: "#ABC8F7"
    shadow: "#000000"
    scrim: "#000000"
  dark:
    primary: "#ABC8F7"
    on-primary: "#0E3158"
    primary-container: "#2D4B73"
    on-primary-container: "#9EBBEA"
    secondary: "#BCC7DC"
    on-secondary: "#273141"
    secondary-container: "#3F4A5B"
    on-secondary-container: "#AEB9CD"
    tertiary: "#E8C178"
    on-tertiary: "#412D00"
    tertiary-container: "#604505"
    on-tertiary-container: "#DAB46C"
    error: "#FFB4AB"
    on-error: "#690005"
    error-container: "#93000A"
    on-error-container: "#FFDAD6"
    background: "#121316"
    on-background: "#E3E2E6"
    surface: "#121316"
    surface-dim: "#121316"
    surface-bright: "#38393C"
    surface-container-lowest: "#0D0E11"
    surface-container-low: "#1A1C1E"
    surface-container: "#1E2022"
    surface-container-high: "#292A2D"
    surface-container-highest: "#343538"
    on-surface: "#E3E2E6"
    surface-variant: "#43474E"
    on-surface-variant: "#C3C6CF"
    outline: "#8D9199"
    outline-variant: "#43474E"
    inverse-surface: "#E3E2E6"
    inverse-on-surface: "#2F3033"
    inverse-primary: "#426089"
    shadow: "#000000"
    scrim: "#000000"
```

### Contrast

Use the matching `on-*` foreground at full opacity on each filled surface. The six primary, secondary and tertiary container text pairs measure approximately **4.54–4.56∶1** across the two themes. Avoid dimming enabled labels or applying overlays to only one half of a pair. For necessary control outlines use `outline` and check the actual adjacent color. Reserve `outline-variant` for decoration (1.63∶1 light and 1.99∶1 dark against `surface`).

Target [WCAG AA text contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) of 4.5∶1 for normal text and 3∶1 for qualifying large text. Essential icons, control identification and state indicators need [3∶1 non-text contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast). Check the final composited colors, including selection and focus states.

## Typography

**Use the device’s current system fonts.** The first release ships no font files and makes no font downloads. All three clients share text roles, hierarchy and meaning. The typeface and line breaks may vary by device, locale, system theme and user settings.

| Client | Resolve `system-ui` | Sizing and fallback |
|---|---|---|
| iOS | Use `-apple-system` or `system-ui` in WKWebView and system text styles for native prompts. [PingFang SC（苹方）](https://developer.apple.com/fonts/system-fonts/) is a Simplified Chinese example. | Respect [Dynamic Type](https://developer.apple.com/documentation/uikit/scaling-fonts-automatically). For shared UI, verify that the system setting reaches the rendered text exactly once. |
| Android | Use CSS `system-ui` in Android WebView. [Xiaomi HyperOS lists MiSans](https://hyperos.mi.com/font/zh/) as its default. | Honor the current OEM or user font and system glyph fallback. Avoid manufacturer checks, font file paths and assumptions that Source Han Serif（思源宋体）is installed. |
| WeChat Mini Program | Inherit the host default for page text, buttons and inputs. | Retain host fallback for Chinese, Latin, punctuation and emoji. Verify actual font scaling in WeChat on both OS families. |

- `system-editorial` is reserved for 「往年今日」, milestone titles and digest headings. Use a local Chinese serif such as Source Han Serif only when the renderer can supply the needed Chinese glyphs at the requested weight without a download. Otherwise use `system-ui` with the same heading size, stronger weight and generous spacing. A Latin serif alone does not establish Chinese coverage.
- `system-ui` covers entry text, form fields, navigation, tags and controls. Resolve unavailable weights to the nearest supported system weight. Keep Chinese tracking neutral.
- `system-numeric` uses system tabular digits where available. Fall back to local monospaced digits or align values in a column. Use a local monospace for recovery codes when available. Render Chinese units with `system-ui`. Keep codes fully readable and group them visually without changing the underlying value.

The numeric tokens below are baseline design values. Apply the platform mapping in Layout & Spacing. Line heights are minimum targets, with room for actual glyph metrics and accessibility scaling. Use `display-lg-mobile` in compact layouts. Keep body text at `body-lg` for writing and reading, and reserve 12-unit labels for secondary metadata.

```yaml
typography:
  display-lg:
    fontFamily: "system-editorial"
    fontSize: 40
    fontWeight: 700
    lineHeight: 48
    letterSpacing: 0
  display-lg-mobile:
    fontFamily: "system-editorial"
    fontSize: 28
    fontWeight: 700
    lineHeight: 36
    letterSpacing: 0
  headline-lg:
    fontFamily: "system-editorial"
    fontSize: 32
    fontWeight: 700
    lineHeight: 40
    letterSpacing: 0
  headline-md:
    fontFamily: "system-editorial"
    fontSize: 24
    fontWeight: 700
    lineHeight: 32
    letterSpacing: 0
  title-lg:
    fontFamily: "system-ui"
    fontSize: 20
    fontWeight: 700
    lineHeight: 28
    letterSpacing: 0
  title-md:
    fontFamily: "system-ui"
    fontSize: 16
    fontWeight: 700
    lineHeight: 24
    letterSpacing: 0
  body-lg:
    fontFamily: "system-ui"
    fontSize: 16
    fontWeight: 400
    lineHeight: 24
    letterSpacing: 0
  body-md:
    fontFamily: "system-ui"
    fontSize: 14
    fontWeight: 400
    lineHeight: 21
    letterSpacing: 0
  label-md:
    fontFamily: "system-ui"
    fontSize: 12
    fontWeight: 700
    lineHeight: 16
    letterSpacing: 0
  label-sm:
    fontFamily: "system-ui"
    fontSize: 12
    fontWeight: 400
    lineHeight: 16
    letterSpacing: 0
  mono-md:
    fontFamily: "system-numeric"
    fontSize: 13
    fontWeight: 500
    lineHeight: 18
    letterSpacing: 0
```

## Layout & Spacing

The grid uses a 4 / 8 rhythm. All spacing, radii, type sizes and line heights below are unitless design values. Resolve once at the platform boundary.

| Platform | Layout | Text size and line height | Minimum touch target for this product |
|---|---|---|---|
| Android | dp | sp, with system scaling | [48 × 48 dp](https://developer.android.com/develop/ui/compose/accessibility/api-defaults) |
| iOS | pt | pt, scaled with the appropriate text style | 48 × 48 pt |
| WeChat Mini Program | logical px, with rpx for fluid proportions | logical px with host text scaling where supported | 48 × 48 logical px after conversion |

Use the available window width after safe insets. At widths below 600, use four fluid columns, 16-unit margins and 12–16-unit gutters. At 600 and above, use 8–12 columns and cap the reading column at 720. Never size text or hit areas directly from raw display pixels.

- Compact navigation reads **今天 · 时间线 · ＋ · 大事记 · 提醒**. The central action announces 「记一条」. In the ordinary area on phones it opens 「手动录入」 and 「照片识别」 above the bar. In the private area it opens the editor directly. Preserve the selected destination. Place the gear 「设置」 in the top bar. When unlocked, replace it in place with an open lock and 「私密态」. Tap to lock. Keep the header height unchanged. Today, Timeline, Search, Reviews and Reminders show both kinds of content in their usual order. Keep private associations scoped to private records. A wide navigation rail keeps the same four destinations and a separate capture action.
- Reserve safe space for the bottom bar, keyboard and WeChat capsule. Keep capture within thumb reach. Let text wrap and controls stack at larger sizes. Expand the hit box of small icons without overlap. A removable filter chip has a separately labeled remove action. A seven-day strip needs 336 units. In smaller spaces, scroll only the dates and keep the selected day in view.
- Show the paper above the record list. Use the Today row for every candidate. Expand the current text fully and keep its decision next to the content. Open form controls only on edit.

```yaml
spacing:
  gutter-xs: 4
  gutter-sm: 8
  gutter-md: 12
  gutter-lg: 16
  gutter-xl: 24
  section: 32
  page-margin: 16
```

## Elevation & Depth

Use **Material Design 3 tonal surface layers** to distinguish four levels.

- **Level 0 (Canvas):** `surface` (`#FAF9FD` / `#121316`) forms the quiet reading ground.
- **Level 1 (Standard Entry Cards):** `surface-container-lowest` (`#FFFFFF` in light) or `surface-container-low` with a subtle one-unit `outline-variant` hairline when needed for dense lists.
- **Level 2 (Pinned Memories & AI Summaries):** `surface-container` / `surface-container-high` visually groups "On This Day" cards and AI-organized event chains without harsh borders.
- **Level 3 (Floating Capture FAB & Bottom Sheets):** Use `primary` for the FAB and `surface-container-high` for sheets. Set shadow offsets to (0, 4), blur radius to 16 and color to `rgba(19, 52, 91, 0.12)`.

## Shapes

Corner radii follow Material Design 3's balanced geometric scale—soft enough to feel personal and approachable, structured enough for dense filtering and lists.

```yaml
rounded:
  sm: 6
  DEFAULT: 12
  md: 16
  lg: 20
  xl: 28
  full: 9999
```

- **Small (`6`):** Date badges, inline OCR confidence highlights, and compact status tags.
- **Default (`12`):** Standard event cards, filter chips, and input fields.
- **Large (`20`) / Extra-Large (`28`):** "On This Day" hero cards, Private Vault unlock panels, and modal bottom sheets.
- **Full (`9999`):** Primary pill buttons, quick-filter capsules, and avatar/person chips.

## Product Components

Keep one title per task. Put the available actions first. Show help when a choice has consequences or an error requires a next step. Keep consent, privacy boundaries and data-loss warnings next to the relevant action. Hide empty groups, repeated instructions and implementation terminology.

| Component | Visual hierarchy | States and actions |
|---|---|---|
| `EntryCard` | Date, original words, then objects and tags. Place generated text in a separate region labeled 「AI 整理」. | Open the original. Show 「待同步」 separately from 「整理中」. Offer 「续记」 without changing the original. |
| `MemoryCard` | Year and original excerpt, with an ochre time marker. | Open the source or 「续记今天的变化」. Offer 「不再回顾这条」. Omit the section when empty. |
| `TimelineNode` | Aligned date column and a quiet connector. Preserve date precision. | Show 「日期未定」 or 「年份待定」 when applicable. At large sizes move the date above the text. |
| `EventChainCard` | Chain title, editable cover, visible node count and known date range. | Open the chain, edit or reset the cover to auto (without changing source records), 「为什么在一起」 or 「管理事件链」. Exclude hidden or inaccessible sources from previews. |
| `DigestItem` | Editable period cover. In yearly reviews, show one month link per group. Use 16-unit insets and 8 units between date, selection reason and body. Distinguish AI text from the source. | Tap the excerpt to open the original. Keep related chains independently tappable. Edit or reset the cover to auto (without changing source records), add a milestone or 「从本期移除」. Collapse repeated entries with a visible expansion action. |
| `DeadlineCard` | Object and action, target date and status, then configured and actual intervals. | Lead with 「确认完成」 and 「稍后提醒」. Stack actions if needed. Completion requires a date and a successful save. Time inputs use system time pickers and align at equal height centered with adjacent fields. |
| `Login` | One 「登录」 title and equal buttons for Google and email. | Show the email form only after selection. Ask about importing records after verification. |
| `CaptureSheet` | Use the lock in the title bar to set the destination without a dialog. A draft stays in its original area. Authenticate on the first protected write. A calendar icon and date share a row with the record icon selector. Optional tools sit beside the writing area. | Open date granularity inside the date picker. Keep the bottom save action in reach above the keyboard. |
| `VoiceInput` | The note remains readable. A curved bottom scrim fades in and out below the note. | Show elapsed time and live input levels below the text. When native supplies partials, preview and replace while holding; commit once on release, restore on slide-up cancel, or insert only on final return when partials are unavailable. |
| `PhotoStart` / `KmsPhotoEditor` | Choose local OCR or whole-page AI before capture. AI starts off. | With AI on, go straight from camera or gallery to the editor. Show masking tools, recipient and cost notice next to 「发送整页给 AI」. Enabling AI, choosing a photo and editing never send it. Only a tap sends the current full flattened PNG once, including areas outside the zoomed view. No selection or adoption screen. |
| `PhotoDock` | Return to the current tab after sending. Keep one draggable status tab clear of the header and navigation. | Snap to either edge. Show a scan, the number awaiting review or a retry indicator. Tap to check progress, review or return to the editor. Hide behind forms and clear on lock. |
| `RecordRow` in photo review | Use the Today illustration, text, tags and date for each result. | Show the scope and actions on the current row only. A single 「通过」 commits the visible record. 「编辑」 opens corrections. Private items require authentication. Keep advanced tools under 「更多操作」 and draft actions in the exit drawer. Pages with a private mark in the current import and all review drafts, including resumed drafts, have no send action. Private records never go to AI. |
| `PrivacyVeil` | Opaque, theme-matched surface with no underlying text, image or counts. | Cover private and import content immediately. Remove sensitive accessibility nodes and restore private content only after local system authentication. |

Only ordinary records show sync status. Private records and derived content stay on the original device in the current local profile. The system prompt opens the local view. Lock the view when the app moves into the background or the user switches accounts. Show pending withdrawal for a former ordinary copy until the service confirms its removal.

When the user finishes or discards the import and exits, clear temporary photos and edits. Keep no photo fingerprint across imports. Choosing the original again starts a fresh import even when its bytes match. The previous consent and masking do not carry over. Mask sensitive areas again or use local OCR. Sending the new flattened page requires another explicit tap on 「发送整页给 AI」.

## Motion & Micro-interaction

See [大世记动效设计规范](./大世记动效设计规范.md) for the reference analysis, Web prototype timings, interruption rules and acceptance paths. The surface tokens below cover ordinary sheets. For records, plans, event chains and digests, expand the source card into a full page with a back arrow. Keep its title and illustration in view while the page grows around them. The Web prototype opens in 460 ms and returns in 350 ms. Selection and writing remain available throughout the transition.

Motion is **calm, purposeful, and non-distracting**, respecting the host’s reduced-motion setting. For reduced motion skip spatial transitions and show the final state immediately.

- **Immediate feedback (`100ms`):** Buttons and chips acknowledge input immediately. Show pending state until the operation succeeds.
- **Surface transitions (`250ms`–`300ms`):** Bottom sheets (quick capture, OCR verification) enter with MD3 emphasized deceleration (`cubic-bezier(0.2, 0, 0, 1)`) and exit crisply (`180ms`, `cubic-bezier(0.3, 0, 1, 1)`). Child drawers swap vertically only (new rises, old drops) over a shared static scrim, reverse on back, and continue from current progress when interrupted; detail card expansion and edge swipe stay unchanged.
- **Voice & Photo AI accents:** Voice hold fades a curved bottom overlay in and out. The photo AI enhancement toggle sweeps one soft glow around its perimeter then rests, and skips motion under reduced motion.
- **Privacy transitions:** Cover sensitive content synchronously (0 ms) on lock or loss of foreground visibility, before a task preview can expose it. No fades, blur-only masks or delayed callbacks.

```yaml
motion:
  privacy-cover:
    duration: 0ms
    delay: 0ms
  state-change:
    duration: 100ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 280ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
  surface-exit:
    duration: 180ms
    delay: 0ms
    timingFunction: cubic-bezier(0.3, 0, 1, 1)
```

## Voice & Content Strategy

- **Tone:** Direct, quiet, and respectful—like a well-organized personal ledger. Never chatty, never patronizing, and never fabricates emotional greetings or unrequested AI commentary.
- **Terminology:** Use 「今天」「时间线」「大事记」「提醒」「设置」「私密区」「AI 服务」 consistently. 「大事记」 includes 「月度」「年度」「事件链」. 「提醒」 includes due dates and recurring plans. Use 《大世记》 for the product.
- **Action Labels:** Name the exact outcome (e.g., 「确认完成」「稍后提醒」「移入私密区」「保留原话」, never 「确定」 or 「提交」 alone).
- **Dates & Numbers:** Use Gregorian dates. Use readable Chinese dates in headings and the capture control. Keep `YYYY-MM-DD` for structured dates and confirmations. Preserve partial dates. Show countdowns as explicit day counts (`还有 3 天` / `已逾期 1 天`), and intervals with both target and actual history (`设定 90 天 · 上次间隔 94 天`).
- **Empty & Privacy States:** When a section has no content, collapse it cleanly or state the plain fact with a direct action such as 「查看以后的计划」. Locked private areas never display counts, previews, or hints.
