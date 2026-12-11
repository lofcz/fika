import { DEFAULT_TEXT_INSET } from '@/utils/textInset';
import { bindStyles } from '@/utils/cssm'
import styles from './BaseTextElement.module.scss'
const cx = bindStyles(styles)
import { useRef, memo, useContext, useEffect, type CSSProperties } from 'react';
import type { CSSPropertiesWithVars } from '@/types/css';

import type { PPTTextElement, Slide, SlideBackground } from '@/types/slides';
import ElementOutline from '@/views/components/element/ElementOutline';
import useElementShadow from '@/views/components/element/hooks/useElementShadow';
import useTextFit from '@/views/components/element/hooks/useTextFit';
import { useOutlineRadiusCss } from '@/views/components/element/hooks/useElementOutline';
import { resolveTextBoxLayout, textBoxFlexColumn, textBoxJustify, textBoxLiveMode, textBoxPaintSize } from '@/utils/placeholderLayout';
import { emptyPlaceholderHtml, isEmptyRichText, placeholderBoxVars } from '@/utils/placeholderPaint';
import { resolveElementSurfaces, resolveLiveTextPaint, resolvePlaceholderColor } from '@/utils/textContrast';
import { serializeRichTextHtml } from '@/utils/prosemirror';
import { ensureMathliveReady, htmlContainsMath } from '@/utils/math';
import { useMathReadyVersion } from '@/hooks/useMathReadyVersion';
import { selectSlideById, useSlidesStore } from '@/store';
import { SlideIdContext } from '@/types/injectKey';
export type IBaseTextElementProps = {
  elementInfo: PPTTextElement;
  target?: string;
  slideType?: Slide['type'];
  showPlaceholders?: boolean;
  background?: SlideBackground;
  themeBackgroundColor?: string;
  themeFontColor?: string;
  className?: string;
  style?: CSSProperties;
};
const BaseTextElement = memo((vrProps: IBaseTextElementProps) => {
  const {
    elementInfo,
    target,
    slideType,
    showPlaceholders = false,
    background,
    themeBackgroundColor,
    themeFontColor,
    className,
    style
  } = vrProps;
  const isEmptyContent = isEmptyRichText(elementInfo.content);
  const showPlaceholderPreview = showPlaceholders && isEmptyContent && !!elementInfo.placeholder;
  const slideId = useContext(SlideIdContext);
  const themeFontName = useSlidesStore(s => s.theme.fontName);
  const slideElements = selectSlideById(useSlidesStore.getState(), slideId || undefined)?.elements;
  const { ink: defaultInkColor, html: contrastedHtml } = resolveLiveTextPaint(
    elementInfo.defaultColor || themeFontColor || '#333',
    elementInfo.content,
    {
      element: elementInfo,
      elements: slideElements,
      fill: elementInfo.fill,
      background,
      fallbackSurface: themeBackgroundColor,
      themeFontColor,
    },
  );
  const placeholderColor = resolvePlaceholderColor({
    author: elementInfo.placeholderColor,
    surfaces: resolveElementSurfaces({
      fill: elementInfo.fill,
      background,
      fallbackSurface: themeBackgroundColor
    })
  });
  const placeholderTypography = (() => {
    if (!elementInfo.placeholder) return {};
    if (isEmptyContent && !showPlaceholders) return {};
    return placeholderBoxVars(elementInfo, isEmptyContent, placeholderColor);
  })();
  const hasMath = !showPlaceholderPreview && htmlContainsMath(contrastedHtml);
  const mathVersion = useMathReadyVersion(hasMath);
  const paintedHtml = showPlaceholderPreview
    ? emptyPlaceholderHtml(elementInfo)
    : serializeRichTextHtml(contrastedHtml, mathVersion);
  useEffect(() => {
    if (hasMath) void ensureMathliveReady().catch(() => {});
  }, [hasMath]);
  const { shadowStyle } = useElementShadow(elementInfo.shadow);
  const inset = elementInfo.inset ?? DEFAULT_TEXT_INSET;
  const textFitHostRef = useRef<HTMLDivElement | null>(null);
  const { textFitPaintStyle } = useTextFit(elementInfo, undefined, textFitHostRef, {
    observeResize: target !== 'thumbnail'
  });
  const outlineBorderRadius = useOutlineRadiusCss(elementInfo.outline, elementInfo.width, elementInfo.height);
  const textBoxLayout = resolveTextBoxLayout(elementInfo, slideType);
  const paintSize = textBoxPaintSize(elementInfo, textBoxLayout);
  const contentBoxJustify = textBoxJustify(textBoxLayout);
  const useFlexColumn = textBoxFlexColumn(textBoxLayout);
  return <div className={cx('base-element-text', className)} style={{
    top: elementInfo.top + 'px',
    left: elementInfo.left + 'px',
    width: elementInfo.width + 'px',
    height: paintSize.height,
    minHeight: paintSize.minHeight,
    boxSizing: 'border-box',
    overflow: textBoxLayout.lockPaintHeight ? 'hidden' : undefined,
    ...style
  }}><div className={cx('rotate-wrapper')} style={{
      transform: `rotate(${elementInfo.rotate}deg)`,
      height: paintSize.height === 'auto' ? 'auto' : undefined
    }}><div className={cx('element-content', {
        'placeholder-element': !!elementInfo.placeholder,
        'show-placeholder': showPlaceholderPreview,
        'content-title-placeholder': textBoxLayout.flexCenterInLayoutBox,
        'v-align-box': useFlexColumn
      })} data-live-box data-text-box-mode={textBoxLiveMode(elementInfo, textBoxLayout)} {...(textBoxLayout.fixedHeight ? { 'data-fixed-height': '' } : {})} {...(paintSize.height === 'auto' ? { 'data-live-auto-height': '' } : {})} style={{
        width: paintSize.width,
        height: paintSize.height,
        minHeight: paintSize.minHeight,
        backgroundColor: elementInfo.fill,
        opacity: elementInfo.opacity,
        textShadow: shadowStyle,
        lineHeight: elementInfo.lineHeight,
        letterSpacing: (elementInfo.wordSpace || 0) + 'px',
        color: defaultInkColor,
        fontFamily: elementInfo.defaultFontName || themeFontName || undefined,
        ...placeholderTypography,
        writingMode: elementInfo.vertical ? 'vertical-rl' : 'horizontal-tb',
        padding: `${inset[0]}px ${inset[1]}px ${inset[2]}px ${inset[3]}px`,
        boxSizing: 'border-box',
        borderRadius: outlineBorderRadius,
        '--paragraphSpace': `${elementInfo.paragraphSpace === undefined ? 5 : elementInfo.paragraphSpace}px`
      } as CSSPropertiesWithVars}><ElementOutline width={elementInfo.width} height={elementInfo.height} outline={elementInfo.outline} /><div className={cx('paint-clip')} style={{ overflow: textBoxLayout.lockPaintHeight || outlineBorderRadius ? 'hidden' : undefined, borderRadius: outlineBorderRadius, display: useFlexColumn ? 'flex' : undefined, flexDirection: useFlexColumn ? 'column' : undefined, justifyContent: contentBoxJustify }}><div className={cx('text-fit-host')} ref={textFitHostRef} data-text-fit-host style={textFitPaintStyle}><div className={cx('text', { 'thumbnail': target === 'thumbnail' })}><div className={cx('prosemirror-editor')}><div className={cx('ProseMirror', 'ProseMirror-static')} dangerouslySetInnerHTML={{
              __html: paintedHtml
            }} /></div></div></div></div></div></div></div>;
});
export default BaseTextElement;
