import type { Transaction } from 'prosemirror-state';
import type { Mark, MarkType, Node as ProsemirrorNode } from 'prosemirror-model';
import type { EditorView } from 'prosemirror-view';
import type { TextAlign } from '@/types/slides';
export interface PlaceholderStyleOptions {
  fontSize: string;
  align: TextAlign;
  color: string;
  fontName?: string;
  bold?: boolean;
  italic?: boolean;
}
export interface EmptyPlaceholderStylePatch {
  placeholderFontSize?: number;
  placeholderAlign?: TextAlign;
  placeholderBold: boolean;
  placeholderItalic: boolean;
  defaultColor?: string;
  defaultFontName?: string;
  colorCleared: boolean;
}
export const isEmptyEditorDoc = (view: EditorView) => view.state.doc.textContent.trim().length === 0;
export const currentStoredMarks = (view: EditorView): readonly Mark[] => view.state.storedMarks ?? view.state.selection.$from.marks();
export const setStoredMark = (view: EditorView, mark: Mark) => {
  const next = [...currentStoredMarks(view).filter(item => item.type !== mark.type), mark];
  view.dispatch(view.state.tr.setStoredMarks(next));
};
export const clearStoredMark = (view: EditorView, type: MarkType) => {
  view.dispatch(view.state.tr.setStoredMarks(currentStoredMarks(view).filter(item => item.type !== type)));
};
export const readEmptyPlaceholderPatch = (view: EditorView): EmptyPlaceholderStylePatch => {
  const {
    schema
  } = view.state;
  const stored = currentStoredMarks(view);
  const fontsize = stored.find(mark => mark.type === schema.marks.fontsize)?.attrs.fontsize as string | undefined;
  const color = stored.find(mark => mark.type === schema.marks.forecolor)?.attrs.color as string | undefined;
  const fontName = stored.find(mark => mark.type === schema.marks.fontname)?.attrs.fontname as string | undefined;
  let align: TextAlign | undefined;
  view.state.doc.descendants(node => {
    if (align || !node.isTextblock) return;
    if (node.attrs.align) align = node.attrs.align as TextAlign;
  });
  return {
    placeholderFontSize: fontsize ? parseInt(fontsize, 10) : undefined,
    placeholderAlign: align,
    placeholderBold: stored.some(mark => mark.type === schema.marks.strong),
    placeholderItalic: stored.some(mark => mark.type === schema.marks.em),
    defaultColor: color,
    defaultFontName: fontName,
    colorCleared: !color
  };
};
const storedMarksFor = (
  schema: EditorView['state']['schema'],
  options: PlaceholderStyleOptions,
  phase: 'empty' | 'filled',
) => {
  const {
    fontsize,
    forecolor,
    fontname,
    strong,
    em
  } = schema.marks;
  const colorAndFont = [forecolor.create({
    color: options.color
  }), ...(options.fontName ? [fontname.create({
    fontname: options.fontName
  })] : [])];
  if (phase === 'empty') return colorAndFont;
  return [fontsize.create({
    fontsize: options.fontSize
  }), ...colorAndFont, ...(options.bold ? [strong.create()] : []), ...(options.italic ? [em.create()] : [])];
};
const alignAllTextblocks = (tr: Transaction, align: string) => {
  const updates: {
    pos: number;
    attrs: Record<string, unknown>;
  }[] = [];
  tr.doc.descendants((node, pos) => {
    if (!node.isTextblock) return;
    if ((node.attrs.align || '') === align) return;
    updates.push({
      pos,
      attrs: {
        ...node.attrs,
        align
      }
    });
  });
  for (const {
    pos,
    attrs
  } of updates) {
    tr = tr.setNodeMarkup(pos, undefined, attrs);
  }
  return tr;
};
const marksEq = (a: readonly Mark[], b: readonly Mark[]) => (
  a.length === b.length && a.every((mark, index) => mark.eq(b[index]))
);
const allTextblocksAligned = (doc: ProsemirrorNode, align: string) => {
  let ok = true;
  doc.descendants(node => {
    if (!ok || !node.isTextblock) return ok;
    if ((node.attrs.align || '') !== align) ok = false;
    return ok;
  });
  return ok;
};

export const paintFilledPlaceholderTr = (
  tr: Transaction,
  schema: EditorView['state']['schema'],
  options: PlaceholderStyleOptions,
) => {
  const storedMarks = storedMarksFor(schema, options, 'filled');
  // Supply defaults only for marks absent from the inserted text. Rich
  // clipboard content and an explicitly formatted caret keep their styles.
  tr.doc.descendants((node, pos) => {
    if (!node.isText) return;
    for (const mark of storedMarks) {
      if (!mark.type.isInSet(node.marks)) tr.addMark(pos, pos + node.nodeSize, mark);
    }
  });
  return tr.setStoredMarks(tr.selection.$from.marks());
};

/** Empty slots need alignment and caret color. The prompt size is CSS only. */
export const prepareEmptyPlaceholder = (view: EditorView, options: PlaceholderStyleOptions) => {
  const { state } = view;
  if (!isEmptyEditorDoc(view)) return;
  const marks = state.storedMarks ?? storedMarksFor(state.schema, options, 'empty');
  if (allTextblocksAligned(state.doc, options.align) && marksEq(currentStoredMarks(view), marks)) return;
  const tr = alignAllTextblocks(state.tr, options.align).setStoredMarks(marks);
  view.dispatch(tr.setMeta('fikaSyncValue', true).setMeta('addToHistory', false));
};
