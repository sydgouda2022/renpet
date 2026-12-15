# Renpet 8.2 — audit implementation

Baseline: `0b63e1acb8b08086d6d13ac417224cf302835eb8`.

This change applies the Renpet exact change specification to the application.
The three critical failures—editor focus from Appointments, revealing a search
match, and retaining alarms during unrelated edits—have dedicated regressions.
The [acceptance tracker](audit-acceptance.csv) covers **32 requirements and 96 acceptance statements**.
R09 reflects the corrected one-tap calendar navigation. The tracker lists automated
scenarios separately from manual verification.

## Implementation map

| Requirement | Result | Primary evidence |
| --- | --- | --- |
| R01 | One editor controller, inert background, named modal, return to launching list/view and focus | audit-experience; dialog-focus.mjs |
| R02 | Reveal exact item/occurrence below sticky date; overlap picker focuses match; hidden-calendar preview retains query and visibility | audit-experience |
| R03 | Shared edit adapter retains alarm/import metadata; detached reminder retains occurrence completion | audit-data; audit-experience; ics-roundtrip-browser |
| R04 | Full text retained in transient preflight; each oversized field requires approval or explicit skip; grapheme-safe shortening | audit-data; audit-experience |
| R05 | Direct VEVENT properties and each VALARM parsed separately; unsupported alarm combinations are explicit | audit-data; ICS suites |
| R06 | Serial preference writes; independent external leaves merge; conflicting leaves require a choice; failed writes retain pending values | audit-data; phase-one-data-safety |
| R07 | Cancel, dirty backdrop protection, Keep editing/Discard, per-type drafts, selection and viewport preservation | audit-experience; calendar-integrity |
| R08 | Visible alarm offsets; new alarms Off; 00:00 all-day anchor; foreground due engine, persistent delivery ledger, in-app fallback | audit-data; foreground-alerts-browser; foreground-alerts.mjs |
| R09 | The upper-right month name opens Month, and the year number in Month opens Year. Year displays its number as a label. Navigation retains the current date. | audit-experience; mobile-ux |
| R10 | Full native Day date and year remain available; Today distinct from selected date; save retains launching surface | audit-experience; midnight-rollover |
| R11 | 13px secondary dates; wide Month previews; compact seven/ten-day layouts preserve date identity | audit-experience; mobile-ux |
| R12 | Four Year cards at calendar width ≥700px, two below; minimum numeral size; natural vertical scrolling | audit-experience; seasonal suites |
| R13 | Shared parchment/ink/green palette, spacing/type tokens, decoration-only lighting and reduced motion | ui.css; seasonal suites |
| R14 | Shared header/body panel shell; Back/Close; in-app errors/confirmation; editor and panel width/height limits | audit-experience; backup.js |
| R15 | Full agenda date, time range, calendar/location/recurrence/completion metadata; Day completion; optional 336px nonmodal wide pane | audit-experience |
| R16 | Visible Hours/Minutes and Apply/Cancel; preview, roving choices and documented arrow/Enter/Escape stepping | audit-experience; time-editor tests |
| R17 | Fixed keyboard shell, scrollable signs, retained input/caret, retryable dictionary state and readable candidate provenance | audit-experience; keyboard tests |
| R18 | Grouped Settings; independent display switches and per-language week overrides; queue applies immediately | audit-experience; real-user-journeys |
| R19 | Edit every calendar name/color without changing ID; explicit required move destination; atomic move/delete | audit-experience |
| R20 | Choose → Preview → Apply → Result; preview revisions protected; atomic snapshot/restore and persistent Undo; no reload/dialog chain | audit-experience; ICS and data-safety browser suites |
| R21 | Optional Never/On native date/After 1–999 endings; valid starts counted before exclusions; finite ICS/JSON fidelity | audit-data; audit-experience |
| R22 | One Month/Year Tab entry; physical-direction arrows, row Home/End and native-month PageUp/PageDown | audit-experience |
| R23 | Named date endpoints, calendar visibility/completion controls and modal headings; Today/selection semantic state | audit-experience; dialog-focus.mjs |
| R24 | New messages centralized; existing native labels reused; title/skip text updated. **Qualified Coptic/Egyptian copy review remains open.** | translations-review.csv; release-readiness.json |
| R25 | Saved expires after 3s without repeated announcement; persistent errors; safe 8s delete Undo pauses on focus/hover; Data Undo persists | audit-experience; app.js |
| R26 | Query prompt/no-match distinct; empty-day/agenda actions; optional dependency retry; offline readiness asks installed worker to verify required cache | audit-experience; offline suites |
| R27 | Existing CSS viewport/keyboard guard retained; container queries account for agenda; safe areas and internally scrolling sheets | responsive-layout tests; audit-experience; mobile-ux |
| R28 | Minimum date/metadata/target sizes, focus outlines, parchment surfaces and reduced motion implemented. **Manual contrast/zoom/assistive checks remain open.** | audit-experience; release-readiness.json |
| R29 | Critical-path data and browser regressions added to mandatory CI; legacy assertions migrated to intentional return/menu/draft behavior | tests/audit-*.{mjs,cjs}; renpet-ci.yml |
| R30 | Chromium/WebKit/offline suites remain release gates. **Physical iPhone/iPad, installed PWA and permission delivery evidence remains open.** | release-readiness.json |
| R31 | Eight overlapping host stylesheets consolidated into one ui.css; 33 legacy palette declarations removed; exact duplicate rules removed; pinned keyboard APIs untouched | sync_keyboards.py --verify; stamp_assets.py |
| R32 | Requirement map, original acceptance list, copy review inventory, manual release gates and browser evidence retained | docs/; CI |

## Data contracts

- Storage revisions remain checked. A conflict cannot silently replace another
  tab's scheduler. A preview keeps the revision it actually reviewed.
- New notifications default to Off. All-day alerts use **00:00 device-local time**.
  Delivery is promised only while Renpet is open; closed-app push is not provided.
- Text limits remain 200/300/4000 UTF-16 units. Import never silently truncates.
  An unresolved long entry is excluded from ready items, with visible counts.
- `repeatEnd` is optional. Missing means unlimited. `onDate` includes starts on
  its day; `afterCount` counts valid generated starts before exclusions. Invalid
  leap/short-month dates remain skipped. Unsupported ICS rules are not guessed.
- Full JSON retains Renpet state. Egyptian monthly/yearly ICS export remains
  expanded into dated events over the declared horizon; use JSON for a full
  native recurrence backup.

## Validation and limits

`node --test tests/*.test.mjs` passes **47 tests**. The locked independent
keyboard modules verify successfully. The release build, icon/offline-source checks and all 14 browser scripts have
passed locally across the full run and focused reruns. Desktop automation does not certify physical iOS behavior,
linguistic accuracy or a real assistive-technology/200% zoom review.

The intermittent original single-tab settings warning is not declared to have a
proven cause. Controlled delayed writes demonstrate that the new queue does not
create its own stale-revision collision; real stale-tab protection remains tested.

New explanatory sentences intentionally have an explicit Arabic fallback where a
qualified native translation is absent. Existing Coptic/Egyptian labels remain
usable. The inventory records this honestly; it does not manufacture translations.
The deployment step checks [release-readiness.json](release-readiness.json) before
publishing this broader interface release. Preview/test CI can run while those
manual checks remain pending.

## Maintainer commands

```sh
node --test tests/*.test.mjs
bash tools/build_release.sh
python tools/sync_keyboards.py --verify
python tests/test_app_icons.py
python tests/test_service_worker_source.py
python tools/check_release_gates.py
# After serving web on http://127.0.0.1:8765, run the browser files in renpet-ci.yml.
```

Time-picker keyboard controls: Left/Right selects hour/minute; Up/Down steps the
selected part; Enter applies; Escape cancels the picker before closing an editor.

## Recorded verification

| Check | Result |
| --- | --- |
| Standalone calendar/storage/ICS/keyboard tests | 47 passed |
| New comprehensive UI audit | Chromium and WebKit passed; six widths × three language modes |
| Foreground alert integration | Both engines passed: one missed summary, persisted deduplication, exclusions/completion and in-app fallback |
| Phone/tablet navigation | Five viewport layouts passed |
| Real user journeys | 51 scenarios passed across three viewport layouts; no uncaught errors or horizontal overflow |
| WebKit save/reload | Four viewports × three languages passed |
| WebKit touch move/resize/delete | Two phone widths × three languages passed |
| Offline startup, redirected-shell fallback, stale tabs, restore rollback, midnight and ICS round-trip | Passed in their required engines |
| Build, source syntax, icon/CSP/offline-source checks and locked keyboard verification | Passed |
| Physical iOS, reviewed native copy, real assistive technology/zoom/contrast | Open; publication remains gated |

The offline checks distinguish Chromium's disconnected navigation from WebKit's
cached redirected-shell/origin-server-503 fallback test. They are not a substitute
for an installed iPhone/iPad PWA in airplane mode.

## Publication decision — 12 December 2026

After the pending manual reviews were disclosed, the repository owner explicitly
requested: “Integrate the updates and publish it to cloudflare”. That decision is
recorded for release 8.2.0 in release-readiness.json. It authorizes publication with
those reviews still pending; it does not claim they passed. Automated deployment
tests remain mandatory, and strict --require-complete continues to reject pending
reviews. A future release needs its own review evidence or publication decision.
