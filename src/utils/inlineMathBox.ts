/** Canonical class on typeset math wrappers. Kept here so text-fit can stay MathLive-free. */
export const MATH_CLASS = 'fika-math'

export function htmlHasFikaMath(html: string): boolean {
  return !!html && (html.includes(MATH_CLASS) || html.includes('data-latex'))
}

const LATEX_FALLBACK_MACROS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\\pi(?![a-zA-Z])/g, 'π'],
  [/\\alpha(?![a-zA-Z])/g, 'α'],
  [/\\beta(?![a-zA-Z])/g, 'β'],
  [/\\gamma(?![a-zA-Z])/g, 'γ'],
  [/\\delta(?![a-zA-Z])/g, 'δ'],
  [/\\theta(?![a-zA-Z])/g, 'θ'],
  [/\\lambda(?![a-zA-Z])/g, 'λ'],
  [/\\omega(?![a-zA-Z])/g, 'ω'],
  [/\\(?:varphi|phi)(?![a-zA-Z])/g, 'φ'],
  [/\\Delta(?![a-zA-Z])/g, 'Δ'],
  [/\\Sigma(?![a-zA-Z])/g, 'Σ'],
  [/\\Omega(?![a-zA-Z])/g, 'Ω'],
  [/\\leq?(?![a-zA-Z])/g, '≤'],
  [/\\geq?(?![a-zA-Z])/g, '≥'],
  [/\\neq?(?![a-zA-Z])/g, '≠'],
  [/\\approx(?![a-zA-Z])/g, '≈'],
  [/\\pm(?![a-zA-Z])/g, '±'],
  [/\\times(?![a-zA-Z])/g, '×'],
  [/\\cdot(?![a-zA-Z])/g, '·'],
  [/\\div(?![a-zA-Z])/g, '÷'],
  [/\\infty(?![a-zA-Z])/g, '∞'],
  [/\\(?:rightarrow|to)(?![a-zA-Z])/g, '→'],
  [/\\(?:leftarrow|gets)(?![a-zA-Z])/g, '←'],
  [/\\(?:rightleftarrows|rightleftharpoons|leftrightarrow)(?![a-zA-Z])/g, '↔'],
  [/\\Rightarrow(?![a-zA-Z])/g, '⇒'],
  [/\\Leftarrow(?![a-zA-Z])/g, '⇐'],
  [/\\(?:Leftrightarrow|iff)(?![a-zA-Z])/g, '⇔'],
  [/\\implies(?![a-zA-Z])/g, '⇒'],
  [/\\setminus(?![a-zA-Z])/g, '∖'],
  [/\\parallel(?![a-zA-Z])/g, '∥'],
  [/\\(?:sphericalangle|angle)(?![a-zA-Z])/g, '∠'],
  [/\\perp(?![a-zA-Z])/g, '⊥'],
  [/\\in(?![a-zA-Z])/g, '∈'],
  [/\\notin(?![a-zA-Z])/g, '∉'],
  [/\\subseteq(?![a-zA-Z])/g, '⊆'],
  [/\\subset(?![a-zA-Z])/g, '⊂'],
  [/\\cup(?![a-zA-Z])/g, '∪'],
  [/\\cap(?![a-zA-Z])/g, '∩'],
  [/\\(?:emptyset|varnothing)(?![a-zA-Z])/g, '∅'],
  [/\\langle(?![a-zA-Z])/g, '⟨'],
  [/\\rangle(?![a-zA-Z])/g, '⟩'],
  [/\\degree(?![a-zA-Z])/g, '°'],
  [/\\(?:qquad|quad)(?![a-zA-Z])/g, ' '],
  [/\\(?:left|right)(?![a-zA-Z])/g, ''],
]

const SUBSCRIPT_DIGITS: Record<string, string> = {
  0: '₀',
  1: '₁',
  2: '₂',
  3: '₃',
  4: '₄',
  5: '₅',
  6: '₆',
  7: '₇',
  8: '₈',
  9: '₉',
}

/** Readable stand-in when a math raster has not arrived yet. Never leave a blank chip. */
export function latexFallbackText(latex: string): string {
  let out = latex
    .replace(/\{,\}/g, ',')
    .replace(/\^\{\s*\\circ\s*\}|\^\\circ/g, '°')

  // Unwrap text/operator wrappers and roots BEFORE fractions so expressions like
  // `\frac{\sqrt{3}}{2}` or `\frac{\text{a}}{2}` resolve cleanly without nested braces.
  for (let i = 0; i < 3; i++) {
    const next = out
      .replace(/\\text\{([^{}]+)\}/g, '$1')
      .replace(/\\mathrm\{([^{}]+)\}/g, '$1')
      .replace(/\\operatorname\*?\s*\{([^{}]+)\}/g, '$1')
      .replace(/\\sqrt\[3\]\{([^{}]+)\}/g, '³√($1)')
      .replace(/\\sqrt\[([^\]]+)\]\{([^{}]+)\}/g, '$1√($2)')
      .replace(/\\sqrt\{([^{}]+)\}/g, '√($1)')
    if (next === out) break
    out = next
  }

  // Loop up to 3 times to resolve nested fractions cleanly.
  for (let i = 0; i < 3; i++) {
    const next = out.replace(/\\(?:d|t)?frac\{([^{}]+)\}\{([^{}]+)\}/g, '($1)/($2)')
    if (next === out) break
    out = next
  }

  for (const [pattern, replacement] of LATEX_FALLBACK_MACROS) {
    out = out.replace(pattern, replacement)
  }

  return out
    .replace(/\^2/g, '²')
    .replace(/\^3/g, '³')
    .replace(/_\{([0-9]+)\}/g, (_, d: string) => Array.from(d).map(c => SUBSCRIPT_DIGITS[c] ?? c).join(''))
    .replace(/_([0-9])/g, (_, d: string) => SUBSCRIPT_DIGITS[d] ?? d)
    .replace(/_\{([^}]+)\}/g, '$1')
    .replace(/\\,/g, ' ')
    .replace(/[{}_\\]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Fallback box when MathLive is not loaded yet — wide enough to reserve wrap space. */
export function estimateInlineMathBox(latex: string, fontSize: number, display: boolean): {
  width: number
  height: number
} {
  const compact = latex.replace(/\\[a-zA-Z]+/g, 'x').replace(/[{}^_]/g, '')
  const tall = display || /\\frac|\\sqrt|\\dbinom|\\begin/.test(latex)
  return {
    width: Math.max(fontSize * 0.75, compact.length * fontSize * 0.42),
    height: fontSize * (tall ? 1.85 : 1.2),
  }
}

/**
 * Unstyled MathLive HTML collapses to a sliver (a few px wide, many em tall).
 * Stretching that box onto the canvas is what turns table snapshots into bars.
 */
export function isPlausibleInlineMathBox(
  box: { width: number; height: number },
  fontSize: number,
  estimate: { width: number; height: number },
): boolean {
  if (!(box.width > 0) || !(box.height > 0) || !(fontSize > 0)) return false
  if (box.width < fontSize * 0.35) return false
  if (box.height > fontSize * 4.5) return false
  if (box.width < estimate.width * 0.25) return false
  return true
}
