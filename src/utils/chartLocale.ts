import { getFikaExportLanguage } from '@/configs/exportLanguage';

const DECIMAL_COMMA_LANGS = new Set(['cs', 'sk', 'pl']);

const PPTX_LOCALE_LCID_PREFIX: Record<string, string> = {
  cs: '[$-405]',
  sk: '[$-41B]',
  pl: '[$-415]',
};

const INTL_LOCALE_TAG: Record<string, string> = {
  cs: 'cs-CZ',
  sk: 'sk-SK',
  pl: 'pl-PL',
};

const formatterCache = new Map<string, Intl.NumberFormat>();

function primaryLang(locale?: string | null): string {
  if (!locale) return '';
  return locale.trim().toLowerCase().split(/[-_]/)[0] || '';
}

/** True when the locale formats decimal numbers with a comma (cs, sk, pl). */
export function usesDecimalComma(locale?: string | null): boolean {
  return DECIMAL_COMMA_LANGS.has(primaryLang(locale));
}

/** Format a numeric chart tick/value using the locale's decimal separator. */
export function formatChartNumber(value: number, locale?: string | null): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return String(value ?? '');
  const lang = primaryLang(locale);
  if (!DECIMAL_COMMA_LANGS.has(lang)) return String(value);
  const tag = INTL_LOCALE_TAG[lang] || lang;
  let fmt = formatterCache.get(tag);
  if (!fmt) {
    fmt = new Intl.NumberFormat(tag, { maximumFractionDigits: 10 });
    formatterCache.set(tag, fmt);
  }
  return fmt.format(value);
}

/**
 * OOXML chart `<c:numFmt formatCode="..."/>` value for decimal-comma locales
 * (cs → `[$-405]General`, sk → `[$-41B]General`, pl → `[$-415]General`).
 */
export function pptxChartLocaleFormatCode(locale?: string | null): string | undefined {
  const prefix = PPTX_LOCALE_LCID_PREFIX[primaryLang(locale)];
  return prefix ? `${prefix}General` : undefined;
}

/** Resolve the effective locale for chart formatting without crashing outside the DOM. */
export function resolveChartLocale(explicitLocale?: string | null): string | null {
  if (explicitLocale) return explicitLocale;
  const exportLang = getFikaExportLanguage();
  if (exportLang) return exportLang;
  if (typeof document !== 'undefined' && document.documentElement?.lang) {
    return document.documentElement.lang;
  }
  return null;
}
