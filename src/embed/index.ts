export { exportPresentationPptx, exportPresentationPdf, type FikaExportOptions, type FikaExportProgress } from './export'
// Saved-deck rendering for background exports; does not mount an editor.
export { renderSlideImage, renderDeckAtlas } from "./render"
export { mountFika, unmountFika } from './mount'
export type {
  FikaAiSlideInsertAnchor,
  FikaAiSlideInsertCancelDetail,
  FikaAiSlideInsertConfig,
  FikaAiSlideInsertLabels,
  FikaController,
  FikaDocument,
  FikaHeaderMenuItem,
  FikaMountOptions,
  FikaMountResult,
  FikaDocumentLoader,
  FikaSlideGapPosition,
  FikaSlideInsertAnchorInput,
  FikaStarterPresentationOptions,
  FikaTemplateLoader,
  FikaTemplatePayload,
  FikaImportPptxOptions,
  FikaImportApplyMode,
  FikaViewMode,
} from './types'
export type {
  FikaDeckAtlasOptions,
  FikaDeckAtlasSheet,
  FikaDeckAtlasTile,
  FikaRenderSlideOptions,
} from './render'
export type { ExportTabId, FikaExportTabsConfig } from '@/configs/exportTabs'
export type { FikaExportMediaResolver } from '@/configs/exportMediaResolver'
export type {
  FikaExportWatermark,
  FikaExportWatermarkPosition,
  FikaExportWatermarkResolver,
  FikaWatermarkSurface,
} from '@/configs/exportWatermark'
export type {
  FikaExportMetadata,
  FikaExportMetadataContext,
  FikaExportMetadataResolver,
  FikaExportMetadataXmpNamespace,
} from '@/configs/exportMetadata'
export {
  createFikaMediaUploader,
} from '@/configs/mediaUpload'
export type {
  FikaMediaConfig,
  FikaMediaConstraints,
  FikaMediaKind,
  FikaMediaSizeLimit,
  FikaMediaUploadProgress,
  FikaMediaUploadRequest,
  FikaMediaUploadResult,
  FikaMediaUploader,
  FikaXhrMediaUploaderOptions,
} from '@/configs/mediaUpload'
export type * from './agentic/types'
export type { Locales as FikaLocales } from '@/i18n/locale'
export type {
  ChartData,
  ChartOptions,
  ChartType,
  ImageMediaFit,
  ImageMediaState,
  ImageMediaStatus,
  ImageMediaFit as FikaImageMediaFit,
  ImageMediaState as FikaImageMediaState,
  ImageMediaStatus as FikaImageMediaStatus,
  Note,
  NoteReply,
  PPTAnimation,
  PPTAudioElement,
  PPTChartElement,
  PPTElement,
  PPTElementLink,
  PPTImageElement,
  PPTLatexElement,
  PPTLineElement,
  PPTShapeElement,
  PPTTableElement,
  PPTTextElement,
  PPTVideoElement,
  ShapeText,
  Slide,
  SlideBackground,
  SlideTemplate,
  SlideTheme,
  TableCell,
  TableCellStyle,
  TextAlign,
  TurningMode,
} from '@/types/slides'

export type { FikaDesignTheme } from '@/configs/designThemes'
export { getFikaDefaultDesignThemes } from '@/configs/designThemes'

export { resizeDeckSlides, type SlideCanvas } from '@/utils/resizeDeck';

/** Myna design-mode capabilities and editable starter document. */
export { createMynaDocument, MYNA_FORMATS } from '@/views/Myna/catalog'

// The ESM module map in some browsers retains a failed import by URL.
// Rspack deduplicates pending and successful chunks, so it only asks for the
// same script again after a failure. Keep the first content-hashed URL intact.
if (typeof __webpack_get_script_filename__ === 'function') {
  const scriptFilename = __webpack_get_script_filename__
  const attempts = new Map<string | number, number>()
  __webpack_get_script_filename__ = id => {
    const file = scriptFilename(id)
    const attempt = attempts.get(id) ?? 0
    attempts.set(id, attempt + 1)
    return attempt ? `${file}?retry=${attempt}` : file
  }
}
