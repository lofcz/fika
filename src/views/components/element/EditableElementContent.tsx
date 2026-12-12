import { Suspense, createElement, useContext, useLayoutEffect, useState, type ComponentType, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { bindStyles } from '@/utils/cssm'
import styles from './EditableElementContent.module.scss'
import type { ContextmenuItem } from '@/components/Contextmenu/types'
import Button from '@/components/Button'
import { createRetryableLazy, LazyChunkBoundary } from '@/components/LazyChunkBoundary'
import { useI18nContext } from '@/i18n/useI18nContext'
import { SlideScaleContext } from '@/types/injectKey'
import { ElementTypes, type PPTElement } from '@/types/slides'
import ImageElement from '@/views/components/element/ImageElement/index'
import TextElement from '@/views/components/element/TextElement/index'
import ShapeElement from '@/views/components/element/ShapeElement/index'
import LineElement from '@/views/components/element/LineElement/index'
import TableElement from '@/views/components/element/TableElement/index'
import LatexElement from '@/views/components/element/LatexElement/index'
import VideoElement from '@/views/components/element/VideoElement/index'
import AudioElement from '@/views/components/element/AudioElement/index'
import { CodeElementPlaceholder } from '@/views/components/element/CodeElement/CodeBlockSkeleton'

const cx = bindStyles(styles)

const elementTypeMap = {
  [ElementTypes.IMAGE]: { Component: ImageElement },
  [ElementTypes.TEXT]: { Component: TextElement },
  [ElementTypes.SHAPE]: { Component: ShapeElement },
  [ElementTypes.LINE]: { Component: LineElement },
  [ElementTypes.TABLE]: { Component: TableElement },
  [ElementTypes.LATEX]: { Component: LatexElement },
  [ElementTypes.VIDEO]: { Component: VideoElement },
  [ElementTypes.AUDIO]: { Component: AudioElement },
  [ElementTypes.CHART]: createRetryableLazy(() => import('@/views/components/element/ChartElement/index')),
  [ElementTypes.MERMAID]: createRetryableLazy(() => import('@/views/components/element/MermaidElement/index')),
  [ElementTypes.CODE]: createRetryableLazy(() => import('@/views/components/element/CodeElement/index')),
}

type WrapperRef = RefObject<HTMLDivElement | null>

// The painted element sits underneath the selection hit layer. Give recovery
// controls the same viewport and pointer ownership as the other canvas controls.
function ElementRetry({ element, wrapperRef, retry }: {
  element: Exclude<PPTElement, { type: 'line' }>
  wrapperRef: WrapperRef
  retry: () => void
}) {
  const { LL } = useI18nContext()
  const scale = useContext(SlideScaleContext) ?? 1
  const [host, setHost] = useState<HTMLDivElement | null>(null)
  useLayoutEffect(() => { setHost(wrapperRef.current) }, [wrapperRef])
  if (!host) return null
  return createPortal(
    <div
      className={cx('element-retry')}
      data-element-retry={element.id}
      style={{ left: (element.left + element.width / 2) * scale, top: (element.top + element.height / 2) * scale }}
      onTouchStart={event => event.stopPropagation()}
      onMouseDown={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()}
    >
      <Button type="primary" onClick={retry}>{LL.canvas.retry()}</Button>
    </div>,
    host,
  )
}

type ElementProps = {
  elementInfo: PPTElement
  selectElement: (e: MouseEvent | TouchEvent, element: PPTElement, canMove?: boolean) => void
  contextmenus: () => ContextmenuItem[] | null
  isEditing?: boolean
}

export default function EditableElementContent({
  elementInfo, selectElement, contextmenus, wrapperRef, hidden, isEditing,
}: ElementProps & { wrapperRef: WrapperRef; hidden?: boolean }) {
  const entry = elementTypeMap[elementInfo.type]
  if (!entry) return null
  const content = (
    <Suspense fallback={elementInfo.type === ElementTypes.CODE ? <CodeElementPlaceholder elementInfo={elementInfo} /> : null}>
      {createElement(entry.Component as ComponentType<ElementProps>, {
        elementInfo,
        selectElement,
        contextmenus,
        ...((elementInfo.type === 'text' || elementInfo.type === 'shape' || elementInfo.type === 'table') ? { isEditing } : {}),
      })}
    </Suspense>
  )
  if (!('reset' in entry) || elementInfo.type === 'line') return content
  return (
    <LazyChunkBoundary
      onRetry={entry.reset}
      resetKey={elementInfo.id}
      fallback={retry => hidden ? null : <ElementRetry element={elementInfo} wrapperRef={wrapperRef} retry={retry} />}
    >
      {content}
    </LazyChunkBoundary>
  )
}
