import { bindStyles } from '@/utils/cssm'
import styles from './Chart.module.scss'
const cx = bindStyles(styles)
import { useRef, useMemo, memo, useEffect } from 'react';

import type { ChartData, ChartOptions, ChartType } from '@/types/slides';
import { getFikaExportLanguage } from '@/configs/exportLanguage';
import { useI18nContext } from '@/i18n/useI18nContext';
import { expandChartThemeColors, getChartOption } from './chartOption';
import * as echarts from 'echarts/core';
import { BarChart, LineChart, PieChart, ScatterChart, RadarChart } from 'echarts/charts';
import { GridComponent, LegendComponent, RadarComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';

echarts.use([
  BarChart,
  LineChart,
  PieChart,
  ScatterChart,
  RadarChart,
  GridComponent,
  LegendComponent,
  RadarComponent,
  SVGRenderer,
]);

export type IChartProps = {
  width: number;
  height: number;
  type: ChartType;
  data: ChartData;
  themeColors: string[];
  textColor?: string;
  lineColor?: string;
  options?: ChartOptions;
};

const Chart = memo((props: IChartProps) => {
  const { locale: uiLocale } = useI18nContext();
  const locale = getFikaExportLanguage() || uiLocale;
  const chartRef = useRef<HTMLDivElement | null>(null);
  const chartInst = useRef<echarts.ECharts | null>(null);
  const type = props.type;
  const data = props.data;
  const themeColorsProp = props.themeColors;
  const textColor = props.textColor;
  const lineColor = props.lineColor;
  const options = props.options;
  const width = props.width;

  const themeColors = useMemo(() => expandChartThemeColors(themeColorsProp), [themeColorsProp]);

  const typeRef = useRef(type);
  const dataRef = useRef(data);
  const themeColorsRef = useRef(themeColors);
  const textColorRef = useRef(textColor);
  const lineColorRef = useRef(lineColor);
  const optionsRef = useRef(options);
  const widthRef = useRef(width);
  const localeRef = useRef(locale);
  typeRef.current = type;
  dataRef.current = data;
  themeColorsRef.current = themeColors;
  textColorRef.current = textColor;
  lineColorRef.current = lineColor;
  optionsRef.current = options;
  widthRef.current = width;
  localeRef.current = locale;

  const updateOption = () => {
    const option = getChartOption({
      type: typeRef.current,
      data: dataRef.current,
      themeColors: themeColorsRef.current,
      textColor: textColorRef.current,
      lineColor: lineColorRef.current,
      lineSmooth: optionsRef.current?.lineSmooth || false,
      stack: optionsRef.current?.stack || false,
      fontSize: optionsRef.current?.fontSize,
      width: widthRef.current,
      locale: localeRef.current
    });
    if (option) chartInst.current?.setOption(option, true);
  };

  useEffect(() => {
    const el = chartRef.current;
    if (!el) return;
    chartInst.current = echarts.init(el, null, { renderer: 'svg' });
    updateOption();
    let lastW = el.clientWidth;
    let lastH = el.clientHeight;
    const resizeListener = () => {
      const nextW = el.clientWidth;
      const nextH = el.clientHeight;
      if (nextW === lastW && nextH === lastH) return;
      lastW = nextW;
      lastH = nextH;
      chartInst.current?.resize();
    };
    const resizeObserver = new ResizeObserver(resizeListener);
    resizeObserver.observe(el);
    return () => {
      resizeObserver.disconnect();
      chartInst.current?.dispose();
      chartInst.current = null;
    };
  }, []);

  const didInitialOptionRef = useRef(false);
  useEffect(() => {
    if (!didInitialOptionRef.current) {
      didInitialOptionRef.current = true;
      return;
    }
    updateOption();
  }, [type, data, themeColorsProp, textColor, lineColor, options, width, locale]);

  return <div className={cx('chart')} ref={chartRef} />;
});
export default Chart;
