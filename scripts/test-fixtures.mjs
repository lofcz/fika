/** Shared fixture catalog for `npm test` and `tests/all.test.ts`. */

export const unitScripts = [
  'scripts/check-agentic-bridge.mjs',
  'scripts/check-canvas-hit-test.mjs',
  'scripts/check-chart-series-contrast.mjs',
  'scripts/check-canvas-pointer.mjs',
  'scripts/check-canvas-zoom.mjs',
  'scripts/check-code-highlight.mjs',
  'scripts/check-composition.mjs',
  'scripts/check-commit-queue.mjs',
  'scripts/check-css-modules.mjs',
  'scripts/check-editor-caret.mjs',
  'scripts/check-element-order.mjs',
  'scripts/check-fn-utils.mjs',
  'scripts/check-import-apply.mjs',
  'scripts/check-job-progress.mjs',
  'scripts/check-latex-extract.mjs',
  'scripts/check-live-element-offset.mjs',
  'scripts/check-live-element-paint.mjs',
  'scripts/check-live-element-size.mjs',
  'scripts/check-perf-rail.mjs',
  'scripts/check-perf-snap.mjs',
  'scripts/check-placeholder-preview.mjs',
  'scripts/check-pptx-import-fidelity.mjs',
  'scripts/check-pptx-import-fonts.mjs',
  'scripts/check-pptx-import-picture.mjs',
  'scripts/check-pptx-unit.mjs',
  'scripts/check-preview-raster.mjs',
  'scripts/check-sb1-import.mjs',
  'scripts/check-slide-code-utils.mjs',
  'scripts/check-slide-reorder.mjs',
  'scripts/check-snap.mjs',
  'scripts/check-spatial.mjs',
  'scripts/check-table-cell-edit.mjs',
  'scripts/check-text-fit-scale.mjs',
  'scripts/check-text-selection.mjs',
  'scripts/check-text-style-panel.mjs',
  'scripts/check-theme-file.mjs',
  'scripts/check-theme-panel-rerender.mjs',
]

export const e2eScripts = [
  'scripts/e2e-agent-focus-during-gesture.mjs',
  'scripts/e2e-chart-large-data.mjs',
  'scripts/e2e-quick-undo.mjs',
  'scripts/e2e-history-queue.mjs',
  'scripts/e2e-group-clipboard.mjs',
  'scripts/e2e-group-member-align.mjs',
  'scripts/e2e-order-selection-boundary.mjs',
  'scripts/e2e-order-frame-step.mjs',
  'scripts/e2e-position-input-sync.mjs',
  'scripts/e2e-position-ratio-minimum.mjs',
  'scripts/e2e-position-size-precision.mjs',
  'scripts/e2e-position-zero-size.mjs',
  'scripts/e2e-position-rotation-step.mjs',
  'scripts/e2e-number-input-disabled.mjs',
  'scripts/e2e-slider-touch.mjs',
  'scripts/e2e-slider-touch-cancel.mjs',
  'scripts/e2e-slider-selection-change.mjs',
  'scripts/e2e-style-sliders-selection.mjs',
  'scripts/e2e-style-slider-mouse-buttons.mjs',
  'scripts/e2e-image-reset-flips.mjs',
  'scripts/e2e-image-reset-crop-position.mjs',
  'scripts/e2e-image-crop-entry.mjs',
  'scripts/e2e-image-crop-cancel.mjs',
  'scripts/e2e-image-crop-mouse-buttons.mjs',
  'scripts/e2e-image-crop-small-bounds.mjs',
  'scripts/e2e-image-crop-ratio-bounds.mjs',
  'scripts/e2e-image-crop-live-modifier.mjs',
  'scripts/e2e-image-crop-noop.mjs',
  'scripts/e2e-image-crop-touch.mjs',
  'scripts/e2e-border-slider-undo.mjs',
  'scripts/e2e-style-sliders-touch-cancel.mjs',
  'scripts/e2e-multi-style-slider-selection.mjs',
  'scripts/e2e-multi-style-touch-cancel.mjs',
  'scripts/e2e-slider-fractional-limit.mjs',
  'scripts/e2e-gradient-slider-selection.mjs',
  'scripts/e2e-gradient-touch-cancel.mjs',
  'scripts/e2e-gradient-stops-selection.mjs',
  'scripts/e2e-gradient-empty-stops.mjs',
  'scripts/e2e-gradient-coincident-stops.mjs',
  'scripts/e2e-gradient-stops-undo.mjs',
  'scripts/e2e-gradient-angle-undo.mjs',
  'scripts/e2e-gradient-stops-touch.mjs',
  'scripts/e2e-gradient-stop-removal.mjs',
  'scripts/e2e-gradient-stops-external-update.mjs',
  'scripts/e2e-filter-slider-selection.mjs',
  'scripts/e2e-background-slider-navigation.mjs',
  'scripts/e2e-background-image-load.mjs',
  'scripts/e2e-shape-image-load.mjs',
  'scripts/e2e-video-poster-load.mjs',
  'scripts/e2e-video-poster-lock.mjs',
  'scripts/e2e-video-poster-generation.mjs',
  'scripts/e2e-video-generation-lock.mjs',
  'scripts/e2e-video-poster-failure.mjs',
  'scripts/e2e-video-poster-reset-pending.mjs',
  'scripts/e2e-image-replacement-load.mjs',
  'scripts/e2e-image-replacement-invalid.mjs',
  'scripts/e2e-image-read-failure.mjs',
  'scripts/e2e-image-intrinsic-size.mjs',
  'scripts/e2e-image-zero-size.mjs',
  'scripts/e2e-image-replacement-lock.mjs',
  'scripts/e2e-shape-image-lock.mjs',
  'scripts/e2e-number-input-finite.mjs',
  'scripts/e2e-number-input-unchanged.mjs',
  'scripts/e2e-number-input-step-bounds.mjs',
  'scripts/e2e-group-member-lock.mjs',
  'scripts/e2e-cut-clipboard.mjs',
  'scripts/e2e-table-clipboard.mjs',
  'scripts/e2e-table-rich-text.mjs',
  'scripts/e2e-table-keyboard.mjs',
  'scripts/e2e-table-keyboard-scope.mjs',
  'scripts/e2e-table-insert-merge.mjs',
  'scripts/e2e-table-delete-merge.mjs',
  'scripts/e2e-table-merge-regions.mjs',
  'scripts/e2e-clipboard-errors.mjs',
  'scripts/e2e-presentation-export.mjs',
  'scripts/e2e-table-math-export.mjs',
  'scripts/e2e-import-append.mjs',
  'scripts/e2e-imported-pptx-export.mjs',
  'scripts/e2e-myna-performance.mjs',
  'scripts/e2e-myna-editing-isolation.mjs',
  'scripts/e2e-myna-school-showcase.mjs',
  'scripts/e2e-myna-workspace-objects.mjs',
  'scripts/e2e-myna-workspace-zoom-spacing.mjs',
  'scripts/check-myna-svg-watermark.mjs',
  'scripts/e2e-myna-svg.mjs',
  'scripts/e2e-myna-nested-frame-export.mjs',
  'scripts/e2e-myna-nested-frame-ui.mjs',
  'scripts/e2e-myna-page-drag-stability.mjs',
  'scripts/e2e-myna-group-label-stability.mjs',
  'scripts/e2e-myna-cross-page-drag.mjs',
  'scripts/e2e-canvas-agentic.mjs',
  'scripts/e2e-myna-pasteboard-drop.mjs',
  'scripts/e2e-myna-middle-pan.mjs',
  'scripts/e2e-myna-page-canvas.mjs',
  'scripts/e2e-myna-page-snapping.mjs',
  'scripts/e2e-myna-workspace-labels.mjs',
  'scripts/e2e-myna-qr.mjs',
  'scripts/e2e-myna-zoom.mjs',
  'scripts/e2e-myna-library.mjs',
  'scripts/e2e-myna-export.mjs',
  'scripts/e2e-myna-outline.mjs',
  'scripts/e2e-myna-inspector.mjs',
  'scripts/e2e-myna-frames.mjs',
  'scripts/e2e-myna.mjs',
  'scripts/e2e-myna-view.mjs',
  'scripts/e2e-myna-rulers.mjs',
  'scripts/e2e-myna-guide-snap.mjs',
  'scripts/e2e-myna-overflow.mjs',
  'scripts/e2e-myna-elements.mjs',
  'scripts/e2e-myna-locales.mjs',
  'scripts/e2e-myna-layers.mjs',
  'scripts/e2e-myna-drawers.mjs',
  'scripts/e2e-myna-header.mjs',
  'scripts/e2e-guidelines.mjs',
  'scripts/e2e-autoheight-styles.mjs',
  'scripts/e2e-text-fit-preview-consistency.mjs',
  'scripts/e2e-imported-paragraph-parity.mjs',
  'scripts/e2e-font-load-parity.mjs',
  'scripts/e2e-paragraph-font-fit.mjs',
  'scripts/e2e-text-contrast-selection.mjs',
  'scripts/e2e-shape-text-surface-contrast.mjs',
  'scripts/e2e-autoheight-stuck.mjs',
  'scripts/e2e-placeholder-slot.mjs',
  'scripts/e2e-hit-retarget-guard.mjs',
  'scripts/e2e-hit-contained-click.mjs',
  'scripts/e2e-hit-placeholder-yield.mjs',
  'scripts/e2e-height-toggle.mjs',
  'scripts/e2e-houby-fixed-fit.mjs',
  'scripts/e2e-jan-hus-wrap.mjs',
  'scripts/e2e-chart-fidelity.mjs',
  'scripts/e2e-charts.mjs',
  'scripts/e2e-code-preview.mjs',
  'scripts/e2e-insert-elements.mjs',
  'scripts/e2e-live-paint.mjs',
  'scripts/e2e-present-commit-drain.mjs',
  'scripts/e2e-present-edit-sync.mjs',
  'scripts/e2e-preview-sync.mjs',
  'scripts/e2e-resize-commit-match.mjs',
  'scripts/e2e-resize-elements.mjs',
  'scripts/e2e-group-resize-minimum.mjs',
  'scripts/e2e-keyboard-selection.mjs',
  'scripts/e2e-toolbar-keyboard-focus.mjs',
  'scripts/e2e-history-redo-shortcuts.mjs',
  'scripts/e2e-creation-shortcut-modifiers.mjs',
  'scripts/e2e-select-escape.mjs',
  'scripts/e2e-search-literal.mjs',
  'scripts/e2e-search-replace-history.mjs',
  'scripts/e2e-search-shapes.mjs',
  'scripts/e2e-search-tables.mjs',
  'scripts/e2e-search-table-literals.mjs',
  'scripts/e2e-search-merged-cells.mjs',
  'scripts/e2e-search-entities.mjs',
  'scripts/e2e-search-text-boundaries.mjs',
  'scripts/e2e-search-navigation.mjs',
  'scripts/e2e-search-single.mjs',
  'scripts/e2e-search-authoring.mjs',
  'scripts/e2e-search-repeated-replacement.mjs',
  'scripts/e2e-search-replace-all-direct.mjs',
  'scripts/e2e-search-undo-results.mjs',
  'scripts/e2e-search-edit-guards.mjs',
  'scripts/e2e-search-empty-replacement.mjs',
  'scripts/e2e-search-selected-text.mjs',
  'scripts/e2e-search-unchanged-replacement.mjs',
  'scripts/e2e-search-escape.mjs',
  'scripts/e2e-search-composition.mjs',
  'scripts/e2e-modal-composition.mjs',
  'scripts/e2e-link-edit-guards.mjs',
  'scripts/e2e-link-validation.mjs',
  'scripts/e2e-link-deleted-slide.mjs',
  'scripts/e2e-panel-resize-buttons.mjs',
  'scripts/e2e-panel-multiple-buttons.mjs',
  'scripts/e2e-panel-drag-cleanup.mjs',
  'scripts/e2e-panel-small-viewport.mjs',
  'scripts/e2e-panel-window-resize.mjs',
  'scripts/e2e-notes-history.mjs',
  'scripts/e2e-notes-readonly.mjs',
  'scripts/e2e-notes-enter.mjs',
  'scripts/e2e-notes-reply-drafts.mjs',
  'scripts/e2e-notes-target-drafts.mjs',
  'scripts/e2e-remark-slide-switch.mjs',
  'scripts/e2e-remark-caret.mjs',
  'scripts/e2e-remark-history.mjs',
  'scripts/e2e-remark-readonly.mjs',
  'scripts/e2e-remark-resize-buttons.mjs',
  'scripts/e2e-frame-keyboard.mjs',
  'scripts/e2e-frame-marquee.mjs',
  'scripts/e2e-frame-pointer.mjs',
  'scripts/e2e-frame-layer-cycle.mjs',
  'scripts/e2e-photo-frame-lock-drop.mjs',
  'scripts/e2e-photo-frame-drop-order.mjs',
  'scripts/e2e-photo-frame-mixed-load.mjs',
  'scripts/e2e-photo-frame-clear-pending.mjs',
  'scripts/e2e-photo-frame-picker-lock.mjs',
  'scripts/e2e-frame-marquee-clipping.mjs',
  'scripts/e2e-rotated-marquee.mjs',
  'scripts/e2e-table-resize-floor.mjs',
  'scripts/e2e-resize-shapes.mjs',
  'scripts/e2e-shape-fixed-fit.mjs',
  'scripts/e2e-fixed-fit-never-clips.mjs',
  'scripts/e2e-height-mode-swap.mjs',
  'scripts/e2e-gutter-drag.mjs',
  'scripts/e2e-layer-cycle.mjs',
  'scripts/e2e-shift-select.mjs',
  'scripts/e2e-slide-reorder.mjs',
  'scripts/e2e-slide-mutate.mjs',
  'scripts/e2e-presentation-persistence.mjs',
  'scripts/e2e-embed-persistence.mjs',
  'scripts/e2e-thumb-snapshot.mjs',
  'scripts/e2e-agentic-commands.mjs',
  'scripts/e2e-gap-insert-and-media-slot.mjs',
  'scripts/e2e-image-source-replace.mjs',
]

export const rstestFiles = [
  'tests/ai-slide-insert.test.ts',
  'tests/image-replace.test.ts',
  'tests/pending-image-slot.test.ts',
  'tests/speaker-notes.test.ts',
  'tests/pptx-source-package.test.ts',
  'tests/slides-empty-deck.test.ts',
  'tests/paste-elements.test.ts',
  'tests/clipboard-text.test.ts',
  'tests/spreadsheet-clipboard.test.ts',
  'tests/mynaQrCode.test.ts',
  'tests/mynaTemplateLibrary.test.ts',
  'tests/mynaExportPages.test.ts',
  'tests/photoFrames.test.ts',
  'tests/pageLayout.test.ts',
  'tests/pageSnapping.test.ts',
  'tests/nestedFrames.test.ts',
  'tests/myna.test.ts',
  'tests/pageGuides.test.ts',
  'tests/live-paint.test.ts',
  'tests/font-embed-css.test.ts',
  'tests/latex-box.test.ts',
  'tests/latex-omml.test.ts',
  'tests/text-wrap.test.ts',
]

const basename = (file) => file.replace(/^.*[\\/]/, '').replace(/\.test$/, '').replace(/\.(mjs|mts|ts)$/, '').replace(/\.test$/, '')

const extraAliases = (short) => {
  const aliases = []
  if (short.startsWith('live-element-')) aliases.push(short.replace('live-element-', 'live-'))
  return aliases
}

export const fixtureIdents = (file) => {
  const base = basename(file)
  const e2e = base.startsWith('e2e-')
  const short = base.replace(/^(check|e2e)-/, '')
  const idents = new Set([base, short, ...extraAliases(short)])
  if (e2e) {
    idents.add(`${short}:e2e`)
    idents.add(`e2e:${short}`)
  }
  return [...idents]
}

export const allScriptFixtures = () => [
  ...unitScripts.map(file => ({ file, kind: 'unit', idents: fixtureIdents(file) })),
  ...e2eScripts.map(file => ({ file, kind: 'e2e', idents: fixtureIdents(file) })),
]

export const allRstestFixtures = () => rstestFiles.map(file => ({
  file,
  kind: 'rstest',
  idents: fixtureIdents(file),
}))

const normalize = (query) => query.trim().toLowerCase().replace(/^test:/, '').replace(/_/g, '-')

export const matchFixtures = (queries) => {
  const scripts = []
  const rstest = []
  const seen = new Set()
  const catalog = [...allScriptFixtures(), ...allRstestFixtures()]
  const unknown = []

  for (const raw of queries) {
    const query = normalize(raw)
    if (!query) continue
    const e2eOnly = query.endsWith(':e2e') || query.startsWith('e2e-') || query.startsWith('e2e:')
    const eligible = catalog.filter(item => {
      if (e2eOnly && item.kind !== 'e2e') return false
      return true
    })
    const exact = eligible.filter(item => item.idents.some(ident => normalize(ident) === query))
    const hits = exact.length
      ? exact
      : eligible.filter(item => query.length >= 4 && item.idents.some(ident => normalize(ident).startsWith(query) || normalize(ident).includes(query)))
    if (!hits.length) {
      unknown.push(raw)
      continue
    }
    for (const hit of hits) {
      if (seen.has(hit.file)) continue
      seen.add(hit.file)
      if (hit.kind === 'rstest') rstest.push(hit.file)
      else scripts.push(hit.file)
    }
  }

  return { scripts, rstest, unknown }
}

export const listFixtureNames = () => {
  const rows = []
  for (const item of [...allScriptFixtures(), ...allRstestFixtures()]) {
    const preferred = item.kind === 'e2e'
      ? `${item.idents.find(id => id.endsWith(':e2e')) || item.idents[1]}`
      : (item.idents.find(id => id.startsWith('live-') && !id.includes('element')) || item.idents[1] || item.idents[0])
    rows.push({ name: preferred, file: item.file, kind: item.kind, idents: item.idents })
  }
  return rows
}
