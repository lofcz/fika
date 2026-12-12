import { bindStyles } from '@/utils/cssm'
import styles from './EditableElement.module.scss'
const cx = bindStyles(styles)
import { useCallback, memo, type CSSProperties, type RefObject } from 'react'

import type { PPTElement } from '@/types/slides'
import type { ElementContextmenus } from './Operate/ContextMenuBridge'
import EditableElementContent from '@/views/components/element/EditableElementContent'
import { areEditableElementPropsEqual } from './EditableElement.equal'

export type IEditableElementProps = {
  elementInfo: PPTElement
  wrapperRef: RefObject<HTMLDivElement | null>
  elementIndex: number
  isMultiSelect: boolean
  isEditing?: boolean
  selectElement: (e: MouseEvent | TouchEvent, element: PPTElement, canMove?: boolean) => void
  getContextmenus: ElementContextmenus
  style?: CSSProperties
}

const EditableElement = memo((props: IEditableElementProps) => {
  const { elementInfo, elementIndex, isMultiSelect, isEditing, selectElement, getContextmenus, style } = props
  const contextmenus = useCallback(() => getContextmenus(elementInfo, isMultiSelect), [getContextmenus, elementInfo, isMultiSelect])

  return (
    <div className={cx('editable-element', { 'is-editing': isEditing })} id={`editable-element-${elementInfo.id}`} data-element-type={elementInfo.type} style={{ zIndex: elementIndex, ...style }}>
      <EditableElementContent
        elementInfo={elementInfo}
        selectElement={selectElement}
        contextmenus={contextmenus}
        isEditing={isEditing}
        wrapperRef={props.wrapperRef}
        hidden={style?.display === 'none'}
      />
    </div>
  )
}, areEditableElementPropsEqual)

EditableElement.displayName = 'EditableElement'

export default EditableElement
