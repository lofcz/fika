import { normalizeSlideElement, normalizeSlideUpdate, normalizeSlides } from '@/utils/slideModel'
import { drainCommitQueue } from '@/utils/commitQueue'
import { liveEditorIds } from '@/utils/prosemirror/caret'
import { clonePlain } from '@/utils/clonePlain'
import { reconcileFrameTransforms, frameDescendantIds } from '@/utils/nestedFrames'
import { transferPageElements } from '@/utils/transferPageElements'
import { create } from 'zustand'
import { immer } from 'zustand/middleware/immer'
import { setAutoFreeze } from 'immer'
import { useMainStore } from './main'
import { omit } from '@/utils/object'
import type { WorkspaceLabel, Slide, SlideTheme, PPTElement, PPTAnimation, SlideTemplate, ImportedSlideTemplate, TurningMode } from '@/types/slides'
import { DEFAULT_TURNING_MODE } from '@/configs/animation'
import { getLL } from '@/i18n/getLL'
import { markSourcePackageDirty } from '@/utils/pptxSourcePackage'
import { collectSlidesFonts, loadGoogleFonts } from '@/utils/font'
import { DEFAULT_THEME_COLORS } from '@/configs/theme'
import { applySlideBackgroundWithContrast } from '@/utils/textContrast'
import {
  deleteSlidesPreservingIdentity,
  insertSlidesPreservingIdentity,
  moveSlidePreservingIdentity,
  reorderSlidesPreservingIdentity,
  slideIndexAfterDelete,
} from '@/utils/slideOrder'

export type AddSlideOptions = {
  index?: number
  select?: boolean
  keepSectionTag?: boolean
}

interface AddElementOptions {
  slideId?: string
  index?: number
  animations?: PPTAnimation[]
}

export function buildDefaultTemplates(): SlideTemplate[] {
  return []
}

interface RemovePropData {
  id: string
  propName: string | string[]
}

interface UpdateElementData {
  id: string | string[]
  props: Partial<PPTElement>
  slideId?: string
}

export interface ApplyDocumentInput {
  title?: string
  slides: Slide[]
  theme?: Partial<SlideTheme>
  replaceTheme?: boolean
  viewportSize?: number
  viewportRatio?: number
  viewportWidthInches?: number
  hasViewportWidthInches?: boolean
  templates?: SlideTemplate[]
  slideIndex?: number
}

function createDefaultTheme(): SlideTheme {
  return {
    themeColors: [...DEFAULT_THEME_COLORS],
    fontColor: '#333',
    fontName: 'Calibri',
    backgroundColor: '#fff',
    shadow: { h: 3, v: 3, blur: 2, color: '#808080' },
    outline: { width: 2, color: '#525252', style: 'solid' },
  }
}

function readProp<T extends object>(obj: T, key: string): unknown {
  return obj[key as keyof T]
}

export interface FormatedAnimation {
  animations: PPTAnimation[]
  autoNext: boolean
}

export interface SlidesState {
  title: string
  theme: SlideTheme
  slides: Slide[]
  slideIndex: number
  viewportSize: number
  viewportRatio: number
  viewportWidthInches: number | undefined
  templates: SlideTemplate[]
  importedTemplates: ImportedSlideTemplate[]
  /** Used for newly added slides after "Use on every slide". Defaults to Rise. */
  defaultTurningMode: TurningMode
}

export interface SlidesActions {
  setTitle: (title: string) => void
  setTheme: (themeProps: Partial<SlideTheme>) => void
  setViewportSize: (size: number) => void
  setViewportRatio: (viewportRatio: number) => void
  setViewportWidthInches: (width: number | undefined) => void
  setSlides: (slides: Slide[], themeProps?: Partial<SlideTheme>, options?: { clone?: boolean }) => void
  applyDocument: (document: ApplyDocumentInput, options?: { clone?: boolean }) => void
  setTemplates: (templates: SlideTemplate[]) => void
  addImportedTemplate: (template: ImportedSlideTemplate) => void
  replaceSlide: (slide: Slide, slideId?: string) => void
  addSlide: (slide: Slide | Slide[], options?: AddSlideOptions) => void
  transferPageElements: (sourceId: string, targetId: string, ids: readonly string[]) => void
  updateWorkspace: (change: { positions?: Record<string, { x: number; y: number }>; annotation?: { owner: string; id: string; props: Partial<WorkspaceLabel> } }) => void
  updateSlide: (props: Partial<Slide>, slideId?: string) => void
  removeSlideProps: (data: RemovePropData) => void
  deleteSlide: (slideId: string | string[]) => void
  moveSlide: (fromIndex: number, toIndex: number) => void
  reorderSlides: (oldIndex: number, newIndex: number) => void
  updateSlideIndex: (index: number) => void
  setDefaultTurningMode: (mode: TurningMode) => void
  addElement: (element: PPTElement | PPTElement[], options?: AddElementOptions) => PPTElement[]
  deleteElement: (elementId: string | string[]) => void
  updateElement: (data: UpdateElementData) => void
  updateSlideElementGeometry: (slideId: string, patches: ReadonlyMap<string, { width?: number; height?: number }>) => void
  removeElementProps: (data: RemovePropData & { slideId?: string }) => void
}

export type SlidesStore = SlidesState & SlidesActions

export const selectCurrentSlide = (state: SlidesState) => state.slides[state.slideIndex]

const slideIndexCache = new WeakMap<Slide[], Map<string, Slide>>()

function getSlideMap(slides: Slide[]): Map<string, Slide> {
  let map = slideIndexCache.get(slides)
  if (!map) {
    map = new Map()
    for (let i = 0; i < slides.length; i++) {
      const slide = slides[i]
      if (!map.has(slide.id)) map.set(slide.id, slide)
    }
    slideIndexCache.set(slides, map)
  }
  return map
}

/**
 * Slide by id — the owning slide for a rendered slide tree. Contrast and
 * placeholder painting must resolve against THIS slide, not the editor's
 * current one, or off-screen renders (thumbnail captures, presenter preview)
 * inherit the wrong background/elements.
 */
export const selectSlideById = (state: SlidesState, slideId: string | undefined) => (
  slideId ? getSlideMap(state.slides).get(slideId) : undefined
)

export const selectIsEmptySlide = (state: SlidesState) => {
  if (state.slides.length === 0) return true
  if (state.slides.length > 1) return false
  return state.slides[0].elements.length === 0
}

export const selectSlideId = (state: SlidesState) => state.slides[state.slideIndex]?.id

export const selectElementById = (id: string) => (state: SlidesState): PPTElement | undefined => {
  const current = state.slides[state.slideIndex]
  const fromCurrent = current?.elements.find(el => el.id === id)
  if (fromCurrent) return fromCurrent
  for (const slide of state.slides) {
    if (slide === current) continue
    const found = slide.elements.find(el => el.id === id)
    if (found) return found
  }
  return undefined
}

const EMPTY_ANIMATIONS: PPTAnimation[] = []
const EMPTY_FORMATED_ANIMATIONS: FormatedAnimation[] = []

/**
 * Identity-keyed selector caches. Both selectors used to allocate fresh
 * arrays/objects per call, which made every `getSnapshot` unstable and could
 * loop React's external-store sync (e.g. on presentation start). Store writes
 * go through immer, so array identity is a reliable change key.
 */
let currentAnimationsCache: {
  animations: PPTAnimation[]
  elements: PPTElement[]
  result: PPTAnimation[]
} | null = null

let formatedAnimationsCache: {
  source: PPTAnimation[]
  result: FormatedAnimation[]
} | null = null

const sameAnimationRefs = (a: PPTAnimation[], b: PPTAnimation[]) => {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

export const selectCurrentSlideAnimations = (state: SlidesState) => {
  const currentSlide = state.slides[state.slideIndex]
  const animations = currentSlide?.animations
  const elements = currentSlide?.elements
  if (!animations?.length || !elements) return EMPTY_ANIMATIONS
  const cache = currentAnimationsCache
  if (cache && cache.animations === animations && cache.elements === elements) return cache.result

  // Drop animations that point at deleted elements.
  const elIds = new Set(elements.map(el => el.id))
  const filtered = animations.filter(animation => elIds.has(animation.elId))
  const result = filtered.length === animations.length
    ? animations // nothing orphaned — reuse the store array's identity
    : filtered.length === 0
      ? EMPTY_ANIMATIONS
      : cache && sameAnimationRefs(cache.result, filtered)
        ? cache.result // element edit didn't change membership — keep identity
        : filtered
  currentAnimationsCache = { animations, elements, result }
  return result
}

const buildFormatedAnimations = (animations: PPTAnimation[]): FormatedAnimation[] => {
  const formatedAnimations: FormatedAnimation[] = []
  for (const animation of animations) {
    if (animation.trigger === 'click' || !formatedAnimations.length) {
      formatedAnimations.push({ animations: [animation], autoNext: false })
    }
    else if (animation.trigger === 'meantime') {
      const last = formatedAnimations[formatedAnimations.length - 1]
      last.animations = last.animations.filter(item => item.elId !== animation.elId)
      last.animations.push(animation)
    }
    else if (animation.trigger === 'auto') {
      const last = formatedAnimations[formatedAnimations.length - 1]
      last.autoNext = true
      formatedAnimations.push({ animations: [animation], autoNext: false })
    }
  }
  return formatedAnimations
}

export const selectFormatedAnimations = (state: SlidesState) => {
  const animations = selectCurrentSlideAnimations(state)
  if (!animations.length) return EMPTY_FORMATED_ANIMATIONS
  // Grouping depends only on the filtered animations, so keying on that array
  // keeps group identity stable across unrelated element edits.
  if (formatedAnimationsCache?.source === animations) return formatedAnimationsCache.result
  const result = buildFormatedAnimations(animations)
  formatedAnimationsCache = { source: animations, result }
  return result
}

/** Whether this element is still waiting for an unplayed enter animation. */
export const selectElementWaitsForInAnimation = (
  state: SlidesState,
  elementId: string,
  animationIndex: number,
) => {
  const groups = selectFormatedAnimations(state)
  const groupIndex = groups.findIndex(item => item.animations.some(animation => animation.elId === elementId))
  if (groupIndex === -1 || groupIndex < animationIndex) return false
  return groups[groupIndex].animations.find(animation => animation.elId === elementId)?.type === 'in'
}

setAutoFreeze(process.env.NODE_ENV !== 'production')

export const useSlidesStore = create<SlidesStore>()(
  immer((set, get) => ({
    title: getLL().editor.presentation.untitled(),
    theme: createDefaultTheme(),
    slides: [],
    slideIndex: 0,
    viewportSize: 1000,
    viewportRatio: 0.5625,
    viewportWidthInches: undefined,
    templates: buildDefaultTemplates(),
    importedTemplates: [],
    defaultTurningMode: DEFAULT_TURNING_MODE,

    setTitle(title) {
      set((state) => {
        state.title = title || getLL().editor.presentation.untitled()
      })
    },

    setTheme(themeProps) {
      set((state) => {
        state.theme = { ...state.theme, ...clonePlain(themeProps) }
      })
    },

    setViewportSize(size) {
      set((state) => {
        state.viewportSize = size
      })
    },

    setViewportWidthInches(width) {
      if (width !== undefined && (!Number.isFinite(width) || width <= 0)) throw new Error('Page width must be finite and positive')
      set((state) => { state.viewportWidthInches = width })
    },

    setViewportRatio(viewportRatio) {
      set((state) => {
        state.viewportRatio = viewportRatio
      })
    },

    setSlides(slides, themeProps, options) {
      get().applyDocument({ slides, theme: themeProps }, options)
    },

    applyDocument(document, options) {
      if (document.hasViewportWidthInches || document.viewportWidthInches !== undefined) {
        const width = document.viewportWidthInches
        if (width !== undefined && (!Number.isFinite(width) || width <= 0)) {
          throw new Error('Page width must be finite and positive')
        }
      }
      const prevIndex = get().slideIndex
      const shouldClone = options?.clone !== false
      const slides = shouldClone ? clonePlain(document.slides) : document.slides
      const nextSlides = normalizeSlides(slides)
      const nextIndex = document.slideIndex !== undefined
        ? (nextSlides.length === 0 ? 0 : Math.max(0, Math.min(Math.trunc(document.slideIndex), nextSlides.length - 1)))
        : (nextSlides.length === 0 ? 0 : Math.min(prevIndex, nextSlides.length - 1))
      set((state) => {
        if (document.title !== undefined) {
          state.title = document.title || getLL().editor.presentation.untitled()
        }
        state.slides = nextSlides
        state.slideIndex = nextIndex
        if (document.replaceTheme) {
          const baseTheme = createDefaultTheme()
          state.theme = document.theme
            ? { ...baseTheme, ...(shouldClone ? clonePlain(document.theme) : document.theme) }
            : baseTheme
        }
        else if (document.theme) {
          state.theme = { ...state.theme, ...(shouldClone ? clonePlain(document.theme) : document.theme) }
        }
        if (document.viewportSize !== undefined) state.viewportSize = document.viewportSize
        if (document.viewportRatio !== undefined) state.viewportRatio = document.viewportRatio
        if (document.hasViewportWidthInches || document.viewportWidthInches !== undefined) {
          state.viewportWidthInches = document.viewportWidthInches
        }
        if (document.templates !== undefined) {
          state.templates = shouldClone ? clonePlain(document.templates) : document.templates
        }
      })
      if (!nextSlides.every(slide => !!slide.sourcePackageId)) markSourcePackageDirty()
      const deckFonts = collectSlidesFonts(nextSlides)
      const themeFont = document.theme?.fontName ?? get().theme.fontName
      if (themeFont) deckFonts.push(themeFont)
      loadGoogleFonts(deckFonts)
    },

    setTemplates(templates) {
      set((state) => {
        state.templates = templates
      })
    },

    addImportedTemplate(template) {
      set((state) => {
        state.importedTemplates.push(template)
      })
    },

    replaceSlide(slide, slideId) {
      const current = get()
      const index = slideId ? current.slides.findIndex(item => item.id === slideId) : current.slideIndex
      if (!current.slides[index]) return
      const replacement = normalizeSlideUpdate(current.slides, current.slides[index], clonePlain(slide))
      set((state) => {
        state.slides[index] = replacement
      })
      markSourcePackageDirty()
    },

    setDefaultTurningMode(mode) {
      set((state) => {
        state.defaultTurningMode = mode
      })
    },

    addSlide(slide, options) {
      const source = Array.isArray(slide) ? slide : [slide]
      if (!source.length) return
      const current = get()
      const incoming = normalizeSlides(source, current.slides).map(item => {
        if (item.turningMode && (!item.sectionTag || options?.keepSectionTag)) return item
        const next = { ...item, turningMode: item.turningMode || current.defaultTurningMode }
        if (!options?.keepSectionTag) delete next.sectionTag
        return next
      })
      const addIndex = Math.max(0, Math.min(options?.index ?? current.slideIndex + 1, current.slides.length))
      const slides = insertSlidesPreservingIdentity(current.slides, addIndex, incoming)
      const slideIndex = options?.select === false && current.slides.length > 0
        ? (addIndex <= current.slideIndex ? current.slideIndex + incoming.length : current.slideIndex)
        : addIndex
      set((state) => {
        state.slides = slides
        state.slideIndex = slideIndex
      })
      markSourcePackageDirty()
      loadGoogleFonts(collectSlidesFonts(incoming))
    },

    transferPageElements(sourceId, targetId, ids) {
      set(state => {
        const next = transferPageElements(state.slides, sourceId, targetId, ids, state.viewportSize, state.viewportSize * state.viewportRatio)
        if (next === state.slides) return
        state.slides = next
        state.slideIndex = next.findIndex(page => page.id === targetId)
      })
      markSourcePackageDirty()
    },

    updateWorkspace({ positions, annotation }) {
      // One store publication per gesture frame, independent of the number of member pages.
      set(state => {
        for (const slide of state.slides) {
          const point = positions?.[slide.id]
          if (point && (slide.canvasPosition?.x !== point.x || slide.canvasPosition?.y !== point.y)) slide.canvasPosition = point
          if (annotation?.owner === slide.id) {
            const label = slide.workspaceLabels?.find(item => item.id === annotation.id)
            if (label) Object.assign(label, annotation.props)
          }
        }
      })
    },

    updateSlide(props, slideId) {
      const current = get()
      const index = slideId ? current.slides.findIndex(item => item.id === slideId) : current.slideIndex
      const old = current.slides[index]
      if (!old) return
      let next = { ...old, ...props }
      if (props.elements) {
        next = normalizeSlideUpdate(current.slides, old, next)
        next.elements = reconcileFrameTransforms(old.elements, next.elements)
      }
      // A patch that supplies content fulfils the skeleton.
      if (props.skeleton === false || (props.elements && props.skeleton === undefined)) {
        delete next.skeleton
        if (props.aiRequestId === undefined) delete next.aiRequestId
      }
      // Only a background change under existing text needs a contrast adjustment.
      if (props.background && !props.elements) {
        next = applySlideBackgroundWithContrast(next, {
          backgroundColor: current.theme.backgroundColor,
          fontColor: current.theme.fontColor,
        })
      }
      set((state) => { state.slides[index] = next })
      markSourcePackageDirty()
    },

    removeSlideProps(data) {
      set((state) => {
        const index = state.slides.findIndex(slide => slide.id === data.id)
        if (index < 0) return
        state.slides[index] = omit(state.slides[index], data.propName) as Slide
      })
    },

    deleteSlide(slideId) {
      const slidesId = Array.isArray(slideId) ? slideId : [slideId]
      const current = get()
      const { slides, deletedIndexes } = deleteSlidesPreservingIdentity(current.slides, slidesId)
      if (!deletedIndexes.length) return
      // Workspace annotations survive deletion of their storage page.
      const detachedLabels = current.slides.filter(slide => slidesId.includes(slide.id)).flatMap(slide => slide.workspaceLabels || [])
      if (slides.length && detachedLabels.length) {
        const existing = new Set(slides.flatMap(slide => (slide.workspaceLabels || []).map(label => label.id)))
        slides[0] = { ...slides[0], workspaceLabels: [...(slides[0].workspaceLabels || []), ...detachedLabels.filter(label => !existing.has(label.id))] }
      }
      for (let i = 0; i < slides.length; i++) if (slides[i].workspaceLabels?.some(label => label.kind === 'section')) slides[i] = { ...slides[i], workspaceLabels: slides[i].workspaceLabels?.map(label => label.kind === 'section' ? { ...label, pageIds: label.pageIds?.filter(id => !slidesId.includes(id)) } : label) }
      const slideIndex = slideIndexAfterDelete(
        current.slideIndex,
        current.slides,
        new Set(slidesId),
        slides.length,
        deletedIndexes,
      )
      set((state) => {
        state.slides = slides
        state.slideIndex = slideIndex
      })
      markSourcePackageDirty()
    },

    moveSlide(fromIndex, toIndex) {
      const { slides, index } = moveSlidePreservingIdentity(get().slides, fromIndex, toIndex)
      if (slides === get().slides) return
      set((state) => {
        state.slides = slides
        state.slideIndex = index
      })
    },

    reorderSlides(oldIndex, newIndex) {
      if (oldIndex === newIndex) return
      set((state) => {
        const next = reorderSlidesPreservingIdentity(state.slides, oldIndex, newIndex)
        if (next === state.slides) return
        state.slides = next
        state.slideIndex = newIndex
      })
    },

    updateSlideIndex(index) {
      if (get().slideIndex === index) return
      if (liveEditorIds().length > 0 || useMainStore.getState().editingElementId) {
        drainCommitQueue()
      }
      set((state) => {
        if (state.slideIndex === index) return
        state.slideIndex = index
      })
    },

    addElement(element, options) {
      const current = get()
      const index = options?.slideId ? current.slides.findIndex(item => item.id === options.slideId) : current.slideIndex
      const slide = current.slides[index]
      const elements = Array.isArray(element) ? element : [element]
      if (!slide || !elements.length) return []

      // Reserve existing ids before splicing, including when inserting at the
      // front. Return the new objects in request order even if frames reorder.
      const [inserted] = normalizeSlides([{ id: slide.id, elements, animations: options?.animations }], current.slides)
      const next = slide.elements.slice()
      next.splice(options?.index ?? next.length, 0, ...inserted.elements)
      set((state) => {
        const target = state.slides[index]
        target.elements = reconcileFrameTransforms(slide.elements, next)
        if (inserted.animations?.length) target.animations = [...(slide.animations ?? []), ...inserted.animations]
        delete target.skeleton
        delete target.aiRequestId
      })
      markSourcePackageDirty()
      return inserted.elements
    },

    deleteElement(elementId) {
      set((state) => {
        const ids = Array.isArray(elementId) ? elementId : [elementId]
        const elementIdList = frameDescendantIds(state.slides[state.slideIndex].elements, ids)
        const currentSlideEls = state.slides[state.slideIndex].elements
        state.slides[state.slideIndex].elements = currentSlideEls.filter(item => !elementIdList.includes(item.id))
      })
      markSourcePackageDirty()
    },

    updateElement(data) {
      const { id, props, slideId } = data
      const elIdList = typeof id === 'string' ? [id] : id
      const state = get()
      const slideIndex = slideId ? state.slides.findIndex(item => item.id === slideId) : state.slideIndex
      const slide = state.slides[slideIndex]
      if (!slide) return
      const needsWrite = slide.elements.some(el => {
        if (!elIdList.includes(el.id)) return false
        return Object.keys(props).some(key => !Object.is(readProp(el, key), readProp(props, key)))
      })
      if (!needsWrite) return
      set((state) => {
        const nextIndex = slideId ? state.slides.findIndex(item => item.id === slideId) : state.slideIndex
        const nextSlide = state.slides[nextIndex]
        if (!nextSlide) return
        nextSlide.elements = reconcileFrameTransforms(nextSlide.elements, nextSlide.elements.map(el => (
          elIdList.includes(el.id) ? normalizeSlideElement({ ...el, ...props } as PPTElement) : el
        )))
      })
      markSourcePackageDirty()
    },

    updateSlideElementGeometry(slideId, patches) {
      if (!patches.size) return
      const state = get()
      const slideIndex = state.slides.findIndex(item => item.id === slideId)
      const slide = state.slides[slideIndex]
      if (!slide) return
      let needsWrite = false
      for (let i = 0; i < slide.elements.length; i++) {
        const el = slide.elements[i]
        const patch = patches.get(el.id)
        if (!patch) continue
        if (patch.width !== undefined && !Object.is(el.width, patch.width)) {
          needsWrite = true
          break
        }
        if (patch.height !== undefined && 'height' in el && !Object.is(el.height, patch.height)) {
          needsWrite = true
          break
        }
      }
      if (!needsWrite) return
      set((draft) => {
        const nextIndex = draft.slides.findIndex(item => item.id === slideId)
        const nextSlide = draft.slides[nextIndex]
        if (!nextSlide) return
        // Only patch element width/height; never clear `skeleton` or `aiRequestId`.
        nextSlide.elements = reconcileFrameTransforms(
          nextSlide.elements,
          nextSlide.elements.map(el => {
            const patch = patches.get(el.id)
            if (!patch) return el
            const nextWidth = patch.width !== undefined ? patch.width : el.width
            const hasHeight = 'height' in el
            const nextHeight = hasHeight && patch.height !== undefined ? patch.height : (hasHeight ? el.height : undefined)
            if (Object.is(el.width, nextWidth) && (!hasHeight || Object.is(el.height, nextHeight))) {
              return el
            }
            return hasHeight
              ? { ...el, width: nextWidth, height: nextHeight } as PPTElement
              : { ...el, width: nextWidth } as PPTElement
          }),
        )
      })
    },

    removeElementProps(data) {
      set((state) => {
        const propsNames = typeof data.propName === 'string' ? [data.propName] : data.propName
        const slide = data.slideId ? state.slides.find(slide => slide.id === data.slideId) : state.slides[state.slideIndex]
        if (!slide) return
        slide.elements = slide.elements.map(el => (
          el.id === data.id ? omit(el, propsNames) : el
        )) as PPTElement[]
      })
      markSourcePackageDirty()
    },
  })),
)
