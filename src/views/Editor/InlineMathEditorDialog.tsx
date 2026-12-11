import { bindStyles } from '@/utils/cssm'
import styles from './InlineMathEditorDialog.module.scss'
const cx = bindStyles(styles)
import { useRef, useCallback, memo, useState, useEffect } from 'react'

import emitter, { EmitterEvents, type OpenInlineMathPayload } from '@/utils/emitter'
import { dockMathVirtualKeyboard, ensureMathliveReady, renderMathToHtml } from '@/utils/math'
import message from '@/utils/message'
import { useI18nContext } from '@/i18n/useI18nContext'
import Modal from '@/components/Modal'
import Button from '@/components/Button'
import MathFieldSkeleton from '@/components/LaTeXEditor/MathFieldSkeleton'

type MathField = HTMLElement & {
  value: string
  getValue: (format?: string) => string
}

const InlineMathEditorDialog = memo(({ request }: { request?: { seq: number; payload: OpenInlineMathPayload } }) => {
  const { LL } = useI18nContext()
  const [editing, setEditing] = useState<OpenInlineMathPayload | null>(null)
  const [host, setHost] = useState<HTMLDivElement | null>(null)
  const [mathField, setMathField] = useState<MathField | null>(null)
  const handledSeqRef = useRef(0)

  // The dialog mounts its children on first open. Tie the field to that DOM
  // node and the current request, including when MathLive is already loaded.
  useEffect(() => {
    if (!host || !editing) return
    let cancelled = false
    let frame = 0
    let field: MathField | undefined
    void ensureMathliveReady().then(() => {
      if (cancelled) return
      dockMathVirtualKeyboard()
      field = document.createElement('math-field') as MathField
      field.setAttribute('math-virtual-keyboard-policy', 'sandboxed')
      field.value = editing.latex
      host.appendChild(field)
      setMathField(field)
      frame = requestAnimationFrame(() => field?.focus())
    })
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
      field?.remove()
      setMathField(null)
    }
  }, [editing, host])

  const close = useCallback(() => setEditing(null), [])
  const confirm = useCallback(() => {
    if (!editing || !mathField) return
    const latex = (mathField.getValue ? mathField.getValue('latex') : mathField.value).trim()
    if (!latex) {
      message.error(LL.components.inlineMathEditor.empty())
      return
    }
    emitter.emit(EmitterEvents.APPLY_INLINE_MATH, {
      elementId: editing.elementId,
      cellId: editing.cellId,
      pos: editing.pos,
      latex,
      html: renderMathToHtml(latex, editing.display),
      display: editing.display,
    })
    close()
  }, [editing, mathField, close, LL])

  useEffect(() => {
    if (!request) {
      emitter.on(EmitterEvents.OPEN_INLINE_MATH_EDITOR, setEditing)
      return () => {
        emitter.off(EmitterEvents.OPEN_INLINE_MATH_EDITOR, setEditing)
      }
    }
    if (request.seq === handledSeqRef.current) return
    handledSeqRef.current = request.seq
    setEditing(request.payload)
  }, [request])

  return (
    <Modal visible={!!editing} width={640} onClosed={close}>
      <div className={cx('inline-math-editor')}>
        <div className={cx('title')}>{LL.components.inlineMathEditor.title()}</div>
        <div className={cx('field')}>
          {!mathField ? <MathFieldSkeleton className={cx('field-skel')} /> : null}
          <div className={cx('field-host')} ref={setHost} />
        </div>
        <div className={cx('footer')}>
          <Button className={cx('btn')} onClick={close}>{LL.common.cancel()}</Button>
          <Button className={cx('btn')} type="primary" onClick={confirm}>{LL.common.ok()}</Button>
        </div>
      </div>
    </Modal>
  )
})

export default InlineMathEditorDialog
