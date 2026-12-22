/**
 * Styled DrawingML fallback runs (`<mc:Fallback>`) for inline OMML equations.
 *
 * PowerPoint 2013+ renders `<mc:Choice Requires="a14">` (native editable OMML),
 * while LibreOffice Impress and other viewers that do not advertise `a14` render
 * `<mc:Fallback>` verbatim inline. This module parses LaTeX into crisp,
 * typographically styled DrawingML runs using Unicode math symbols, upright
 * operators/digits, italic Latin variables, and real DrawingML super/subscripts.
 */

import tinycolor from 'tinycolor2';
import type pptxgen from 'pptxgenjs-plus';

// oxlint-disable-next-line no-control-regex
const XML_ILLEGAL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

function stripXmlIllegalChars(text: string): string {
  return text.replace(XML_ILLEGAL_CHARS, '');
}

export interface OmmlFallbackStyle {
  color?: string;
  fontSize?: number;
  bold?: boolean;
  lang?: string;
}

export interface OmmlFallbackRun extends pptxgen.TextProps {
  text: string;
  options: pptxgen.TextPropsOptions;
}

// Use Cambria (not Cambria Math) for DrawingML `<mc:Fallback>` text runs:
// Cambria Math is an OpenType MATH font without a dedicated italic face, and
// its Linux substitute (DejaVu Math TeX Gyre) collapses horizontal spacing
// after italic variables (`x`, `k`) and math relations (`=`, `≠`, `∈`) when
// shaped as plain DrawingML runs in LibreOffice Impress. Cambria has a true
// italic face on Windows/macOS and metric-compatible Caladea on Linux.
const MATH_FALLBACK_FONT_FACE = 'Cambria';

const GREEK_MAP: Record<string, string> = {
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  epsilon: 'ϵ',
  varepsilon: 'ε',
  zeta: 'ζ',
  eta: 'η',
  theta: 'θ',
  vartheta: 'ϑ',
  iota: 'ι',
  kappa: 'κ',
  varkappa: 'ϰ',
  lambda: 'λ',
  mu: 'μ',
  nu: 'ν',
  xi: 'ξ',
  omicron: 'ο',
  pi: 'π',
  varpi: 'ϖ',
  rho: 'ρ',
  varrho: 'ϱ',
  sigma: 'σ',
  varsigma: 'ς',
  tau: 'τ',
  upsilon: 'υ',
  phi: 'ϕ',
  varphi: 'φ',
  chi: 'χ',
  psi: 'ψ',
  omega: 'ω',
  Gamma: 'Γ',
  Delta: 'Δ',
  Theta: 'Θ',
  Lambda: 'Λ',
  Xi: 'Ξ',
  Pi: 'Π',
  Sigma: 'Σ',
  Upsilon: 'Υ',
  Phi: 'Φ',
  Psi: 'Ψ',
  Omega: 'Ω',
};

const BLACKBOARD_MAP: Record<string, string> = {
  A: '𝔸',
  B: '𝔹',
  C: 'ℂ',
  D: '𝔻',
  E: '𝔼',
  F: '𝔽',
  G: '𝔾',
  H: 'ℍ',
  I: '𝕀',
  J: '𝕁',
  K: '𝕂',
  L: '𝕃',
  M: '𝕄',
  N: 'ℕ',
  O: '𝕆',
  P: 'ℙ',
  Q: 'ℚ',
  R: 'ℝ',
  S: '𝕊',
  T: '𝕋',
  U: '𝕌',
  V: '𝕍',
  W: '𝕎',
  X: '𝕏',
  Y: '𝕐',
  Z: 'ℤ',
};

const BLACKBOARD_SHORTHAND: Record<string, string> = {
  R: 'ℝ',
  Z: 'ℤ',
  N: 'ℕ',
  Q: 'ℚ',
  C: 'ℂ',
};

const OPERATOR_NAMES = new Set([
  'sin', 'cos', 'tan', 'tg', 'cot', 'cotg', 'sec', 'csc', 'cosec',
  'arcsin', 'arccos', 'arctan', 'arctg', 'arccot', 'arccotg',
  'sinh', 'cosh', 'tanh', 'tgh', 'coth', 'cotgh',
  'log', 'ln', 'lg', 'exp', 'lim', 'limsup', 'liminf',
  'max', 'min', 'sup', 'inf', 'arg', 'deg', 'det', 'dim',
  'gcd', 'lcm', 'hom', 'ker', 'Pr', 'sgn', 'mod', 'bmod',
]);

const REL_SYMBOLS: Record<string, string> = {
  neq: '≠',
  ne: '≠',
  leq: '≤',
  le: '≤',
  leqslant: '≤',
  geq: '≥',
  ge: '≥',
  geqslant: '≥',
  ll: '≪',
  gg: '≫',
  approx: '≈',
  equiv: '≡',
  sim: '∼',
  simeq: '≃',
  cong: '≅',
  propto: '∝',
  in: '∈',
  notin: '∉',
  ni: '∋',
  subset: '⊂',
  supset: '⊃',
  subseteq: '⊆',
  supseteq: '⊇',
  nsubseteq: '⊈',
  nsupseteq: '⊉',
  mid: '∣',
  parallel: '∥',
  perp: '⊥',
  to: '→',
  rightarrow: '→',
  leftarrow: '←',
  gets: '←',
  leftrightarrow: '↔',
  Rightarrow: '⇒',
  Leftarrow: '⇐',
  Leftrightarrow: '⇔',
  implies: '⇒',
  impliedby: '⇐',
  iff: '⇔',
  mapsto: '↦',
  longrightarrow: '⟶',
  longleftarrow: '⟵',
  Longrightarrow: '⟹',
  Longleftrightarrow: '⟺',
  coloneqq: '≔',
};

const BIN_SYMBOLS: Record<string, string> = {
  cdot: '·',
  cdotp: '·',
  times: '×',
  div: '÷',
  pm: '±',
  mp: '∓',
  setminus: '\\',
  smallsetminus: '\\',
  cup: '∪',
  cap: '∩',
  oplus: '⊕',
  otimes: '⊗',
  wedge: '∧',
  land: '∧',
  vee: '∨',
  lor: '∨',
  star: '⋆',
  ast: '∗',
  bullet: '•',
  circ: '∘',
};

const OPEN_DELIMS: Record<string, string> = {
  langle: '⟨',
  lang: '⟨',
  lfloor: '⌊',
  lceil: '⌈',
  lbrace: '{',
  lbrack: '[',
  lvert: '|',
  lVert: '‖',
};

const CLOSE_DELIMS: Record<string, string> = {
  rangle: '⟩',
  rang: '⟩',
  rfloor: '⌋',
  rceil: '⌉',
  rbrace: '}',
  rbrack: ']',
  rvert: '|',
  rVert: '‖',
};

const ORD_SYMBOLS: Record<string, string> = {
  infty: '∞',
  emptyset: '∅',
  varnothing: '∅',
  degree: '°',
  forall: '∀',
  exists: '∃',
  nexists: '∄',
  neg: '¬',
  lnot: '¬',
  partial: '∂',
  nabla: '∇',
  angle: '∠',
  measuredangle: '∡',
  triangle: '△',
  square: '□',
  therefore: '∴',
  because: '∵',
  ldots: '…',
  dots: '…',
  cdots: '⋯',
  vdots: '⋮',
  ddots: '⋱',
  prime: '′',
  hbar: 'ℏ',
  ell: 'ℓ',
  Re: 'ℜ',
  Im: 'ℑ',
  aleph: 'ℵ',
  sum: '∑',
  prod: '∏',
  coprod: '∐',
  int: '∫',
  iint: '∬',
  iiint: '∭',
  oint: '∮',
  bigcup: '⋃',
  bigcap: '⋂',
  vert: '|',
  Vert: '‖',
  uparrow: '↑',
  downarrow: '↓',
  updownarrow: '↕',
  surd: '√',
};

const COMBINING_ACCENTS: Record<string, string> = {
  vec: '\u20D7',
  bar: '\u0304',
  overline: '\u0304',
  hat: '\u0302',
  widehat: '\u0302',
  tilde: '\u0303',
  widetilde: '\u0303',
  dot: '\u0307',
  ddot: '\u0308',
  dddot: '\u20DB',
  acute: '\u0301',
  grave: '\u0300',
  check: '\u030C',
  widecheck: '\u030C',
  breve: '\u0306',
  mathring: '\u030A',
  overrightarrow: '\u20D7',
  overleftarrow: '\u20D6',
};

const IGNORED_COMMANDS = new Set([
  'left', 'right', 'middle',
  'big', 'Big', 'bigg', 'Bigg',
  'bigl', 'bigr', 'Bigl', 'Bigr', 'biggl', 'biggr', 'Biggl', 'Biggr',
  'displaystyle', 'textstyle', 'scriptstyle', 'scriptscriptstyle',
  'limits', 'nolimits', 'mathstrut', 'strut', 'relax',
]);

const SPACE_COMMANDS: Record<string, string> = {
  ',': '\u2009',
  ';': ' ',
  ':': ' ',
  '>': ' ',
  ' ': ' ',
  '!': '',
  quad: '  ',
  qquad: '   ',
  enspace: ' ',
  thinspace: '\u2009',
  medspace: ' ',
  thickspace: ' ',
};

type SymbolKind = 'bin' | 'rel' | 'punct' | 'open' | 'close' | 'ord' | 'decimal-comma' | 'unary-capable';

type MathNode =
  | { type: 'group'; children: MathNode[]; braced?: boolean; color?: string }
  | { type: 'ident'; value: string }
  | { type: 'number'; value: string }
  | { type: 'opname'; value: string }
  | { type: 'symbol'; value: string; kind: SymbolKind; rawCmd?: string }
  | { type: 'space'; value: string; isThin?: boolean }
  | { type: 'script'; base: MathNode | null; sub?: MathNode; sup?: MathNode }
  | { type: 'frac'; num: MathNode; den: MathNode }
  | { type: 'sqrt'; index?: MathNode; body: MathNode }
  | { type: 'accent'; combining: string; body: MathNode }
  | { type: 'style'; kind: 'text' | 'rm' | 'bf' | 'it' | 'bb' | 'bold-math'; body: MathNode };

class LatexParser {
  private readonly src: string;
  private pos = 0;

  constructor(src: string) {
    this.src = src;
  }

  private eof(): boolean {
    return this.pos >= this.src.length;
  }

  private peek(): string {
    return this.src[this.pos] ?? '';
  }

  private skipSpaces(): void {
    while (!this.eof() && /\s/.test(this.src[this.pos])) this.pos++;
  }

  parseSequence(stopChar?: string, stopEnv?: string): MathNode[] {
    const nodes: MathNode[] = [];
    while (!this.eof()) {
      this.skipSpaces();
      if (this.eof()) break;
      const ch = this.peek();
      if (stopChar && ch === stopChar) {
        this.pos++;
        break;
      }
      if (stopEnv && this.src.startsWith(`\\end{${stopEnv}}`, this.pos)) {
        this.pos += `\\end{${stopEnv}}`.length;
        break;
      }
      const node = this.parseAtomWithScripts();
      if (node) nodes.push(node);
    }
    return nodes;
  }

  private parseAtomWithScripts(): MathNode | null {
    this.skipSpaces();
    if (this.eof()) return null;

    let base: MathNode | null = null;
    const ch = this.peek();
    if (ch !== '^' && ch !== '_') {
      base = this.parseAtom();
      if (!base) return null;
    }

    let sub: MathNode | undefined;
    let sup: MathNode | undefined;

    while (!this.eof()) {
      const saved = this.pos;
      this.skipSpaces();
      const next = this.peek();
      if (next === '^') {
        this.pos++;
        sup = this.parseArgument();
      } else if (next === '_') {
        this.pos++;
        sub = this.parseArgument();
      } else {
        this.pos = saved;
        break;
      }
    }

    if (sub || sup) {
      return { type: 'script', base, sub, sup };
    }
    return base;
  }

  private parseArgument(): MathNode {
    this.skipSpaces();
    if (this.eof()) return { type: 'group', children: [] };
    if (this.peek() === '{') {
      this.pos++;
      const children = this.parseSequence('}');
      return { type: 'group', children, braced: true };
    }
    const atom = this.parseAtom({ singleDigit: true });
    return atom ?? { type: 'group', children: [] };
  }

  private parseRawTextGroup(): string {
    this.skipSpaces();
    if (this.eof()) return '';
    if (this.peek() !== '{') {
      const ch = this.src[this.pos++];
      return ch;
    }
    this.pos++;
    let depth = 1;
    let out = '';
    while (!this.eof() && depth > 0) {
      const ch = this.src[this.pos++];
      if (ch === '{') {
        depth++;
        out += ch;
      } else if (ch === '}') {
        depth--;
        if (depth > 0) out += ch;
      } else if (ch === '\\' && !this.eof()) {
        const next = this.src[this.pos];
        if (next === '{' || next === '}' || next === '%' || next === '$' || next === '&' || next === '#' || next === '_') {
          out += next;
          this.pos++;
        } else if (next === ' ') {
          out += ' ';
          this.pos++;
        } else {
          out += ch;
        }
      } else {
        out += ch;
      }
    }
    return out;
  }

  private parseBracketOptional(): MathNode | undefined {
    const saved = this.pos;
    this.skipSpaces();
    if (this.peek() !== '[') {
      this.pos = saved;
      return undefined;
    }
    this.pos++;
    const children = this.parseSequence(']');
    return { type: 'group', children };
  }

  private readCommandName(): string {
    if (this.eof()) return '';
    const ch = this.src[this.pos];
    if (/[a-zA-Z]/.test(ch)) {
      const start = this.pos;
      while (!this.eof() && /[a-zA-Z]/.test(this.src[this.pos])) this.pos++;
      return this.src.slice(start, this.pos);
    }
    this.pos++;
    return ch;
  }

  private parseAtom(opts?: { singleDigit?: boolean }): MathNode | null {
    this.skipSpaces();
    if (this.eof()) return null;

    const ch = this.peek();

    // Braced group `{ ... }`
    if (ch === '{') {
      this.pos++;
      const children = this.parseSequence('}');
      // Czech/European decimal comma `{,}` must stay tight (e.g. `1{,}732` -> `1,732`)
      if (children.length === 1 && children[0].type === 'symbol' && children[0].value === ',') {
        return { type: 'symbol', value: ',', kind: 'decimal-comma' };
      }
      return { type: 'group', children, braced: true };
    }

    // Command `\...`
    if (ch === '\\') {
      this.pos++;
      const cmd = this.readCommandName();
      return this.parseCommand(cmd);
    }

    // Numbers
    if (/[0-9]/.test(ch)) {
      if (opts?.singleDigit) {
        this.pos++;
        return { type: 'number', value: ch };
      }
      const start = this.pos;
      while (!this.eof() && /[0-9]/.test(this.src[this.pos])) this.pos++;
      return { type: 'number', value: this.src.slice(start, this.pos) };
    }

    // Latin letters
    if (/[a-zA-Z]/.test(ch)) {
      this.pos++;
      return { type: 'ident', value: ch };
    }

    // Single-character punctuation, operators, delimiters
    this.pos++;
    if (ch === '-') return { type: 'symbol', value: '−', kind: 'unary-capable' };
    if (ch === '+') return { type: 'symbol', value: '+', kind: 'unary-capable' };
    if (ch === '=') return { type: 'symbol', value: '=', kind: 'rel' };
    if (ch === '<' || ch === '>') return { type: 'symbol', value: ch, kind: 'rel' };
    if (ch === ',' || ch === ';') return { type: 'symbol', value: ch, kind: 'punct' };
    if (ch === '(' || ch === '[') return { type: 'symbol', value: ch, kind: 'open' };
    if (ch === ')' || ch === ']') return { type: 'symbol', value: ch, kind: 'close' };
    if (ch === '~') return { type: 'space', value: '\u00A0' };
    if (ch === "'") return { type: 'symbol', value: '′', kind: 'ord' };
    if (ch === '*') return { type: 'symbol', value: '·', kind: 'bin' };
    if (ch === '°') return { type: 'symbol', value: '°', kind: 'ord' };
    if (ch === '&') return { type: 'space', value: ' ' };
    return { type: 'symbol', value: ch, kind: 'ord' };
  }

  private parseCommand(cmd: string): MathNode | null {
    if (!cmd) return null;

    if (IGNORED_COMMANDS.has(cmd)) {
      // `\left.` / `\right.` invisible delimiter
      if (cmd === 'left' || cmd === 'right' || cmd === 'middle') {
        const saved = this.pos;
        this.skipSpaces();
        if (this.peek() === '.') {
          this.pos++;
          return null;
        }
        this.pos = saved;
      }
      return null;
    }

    if (cmd === '\\') {
      return { type: 'symbol', value: ';', kind: 'punct' };
    }

    if (cmd === '{') return { type: 'symbol', value: '{', kind: 'open' };
    if (cmd === '}') return { type: 'symbol', value: '}', kind: 'close' };
    if (cmd === '|') return { type: 'symbol', value: '‖', kind: 'ord' };
    if (cmd === '%' || cmd === '$' || cmd === '&' || cmd === '#' || cmd === '_') {
      return { type: 'symbol', value: cmd, kind: 'ord' };
    }

    if (cmd in SPACE_COMMANDS) {
      const val = SPACE_COMMANDS[cmd];
      if (!val) return null;
      return { type: 'space', value: val, isThin: cmd === ',' || cmd === 'thinspace' };
    }

    if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac' || cmd === 'cfrac') {
      const num = this.parseArgument();
      const den = this.parseArgument();
      return { type: 'frac', num, den };
    }

    if (cmd === 'binom' || cmd === 'dbinom' || cmd === 'tbinom') {
      const n = this.parseArgument();
      const k = this.parseArgument();
      return {
        type: 'group',
        children: [
          { type: 'symbol', value: '(', kind: 'open' },
          n,
          { type: 'symbol', value: ';', kind: 'punct' },
          k,
          { type: 'symbol', value: ')', kind: 'close' },
        ],
      };
    }

    // `\genfrac{(}{)}{0pt}{}{n}{k}`: a fraction, or without a bar a binomial
    if (cmd === 'genfrac') {
      const open = this.parseArgument();
      const close = this.parseArgument();
      const thickness = this.parseRawTextGroup();
      this.parseRawTextGroup(); // style
      const num = this.parseArgument();
      const den = this.parseArgument();
      return {
        type: 'group',
        children: [
          open,
          ...(/^0(?:\D|$)/.test(thickness)
            ? [num, { type: 'symbol' as const, value: ';', kind: 'punct' as const }, den]
            : [{ type: 'frac' as const, num, den }]),
          close,
        ],
      };
    }

    if (cmd === 'sqrt') {
      const index = this.parseBracketOptional();
      const body = this.parseArgument();
      return { type: 'sqrt', index, body };
    }

    if (cmd === 'operatorname' || cmd === 'operatorname*') {
      if (this.peek() === '*') this.pos++;
      const name = this.parseRawTextGroup().trim();
      return name ? { type: 'opname', value: name } : null;
    }

    if (cmd === 'text' || cmd === 'textrm' || cmd === 'mbox' || cmd === 'hbox' || cmd === 'mathsf' || cmd === 'mathtt') {
      const raw = this.parseRawTextGroup();
      return raw ? { type: 'style', kind: 'text', body: { type: 'symbol', value: raw, kind: 'ord' } } : null;
    }

    if (cmd === 'textbf') {
      const raw = this.parseRawTextGroup();
      return raw ? { type: 'style', kind: 'bf', body: { type: 'symbol', value: raw, kind: 'ord' } } : null;
    }

    if (cmd === 'textit') {
      const raw = this.parseRawTextGroup();
      return raw ? { type: 'style', kind: 'it', body: { type: 'symbol', value: raw, kind: 'ord' } } : null;
    }

    if (cmd === 'mathrm' || cmd === 'rm') {
      const body = this.parseArgument();
      return { type: 'style', kind: 'rm', body };
    }

    if (cmd === 'mathbf' || cmd === 'bf') {
      const body = this.parseArgument();
      return { type: 'style', kind: 'bf', body };
    }

    if (cmd === 'boldsymbol' || cmd === 'bm') {
      const body = this.parseArgument();
      return { type: 'style', kind: 'bold-math', body };
    }

    if (cmd === 'mathit') {
      const body = this.parseArgument();
      return { type: 'style', kind: 'it', body };
    }

    if (cmd === 'mathbb' || cmd === 'Bbb') {
      const body = this.parseArgument();
      return { type: 'style', kind: 'bb', body };
    }

    if (cmd === 'mathcal' || cmd === 'mathfrak' || cmd === 'mathscr') {
      return this.parseArgument();
    }

    if (cmd === 'textcolor') {
      const color = tinycolor(this.parseRawTextGroup());
      return { type: 'group', children: [this.parseArgument()], ...(color.isValid() ? { color: color.toHex().toUpperCase() } : {}) };
    }

    if (cmd === 'color') {
      this.parseRawTextGroup();
      return null;
    }

    if (cmd === 'phantom' || cmd === 'hphantom' || cmd === 'vphantom') {
      this.parseArgument();
      return { type: 'space', value: ' ' };
    }

    if (cmd === 'boxed' || cmd === 'cancel' || cmd === 'bcancel' || cmd === 'xcancel' || cmd === 'smash' || cmd === 'overbrace' || cmd === 'underbrace' || cmd === 'underline' || cmd === 'mathord' || cmd === 'mathbin' || cmd === 'mathrel' || cmd === 'mathop') {
      return this.parseArgument();
    }

    if (cmd === 'overset' || cmd === 'stackrel') {
      const over = this.parseArgument();
      const base = this.parseArgument();
      return { type: 'group', children: [base, over] };
    }

    if (/^x(?:right|left|leftright|Right|Left|Leftright)arrow$/.test(cmd)) {
      const below = this.parseBracketOptional();
      const above = this.parseArgument();
      const arrow = cmd.slice(1);
      const base: MathNode = { type: 'symbol', value: REL_SYMBOLS[arrow] ?? '→', kind: 'rel', rawCmd: arrow };
      return { type: 'script', base, sub: below, sup: above };
    }

    if (cmd === 'underset') {
      const under = this.parseArgument();
      const base = this.parseArgument();
      return { type: 'script', base, sub: under };
    }

    if (cmd === 'pmod') {
      const body = this.parseArgument();
      return {
        type: 'group',
        children: [
          { type: 'space', value: ' ' },
          { type: 'symbol', value: '(', kind: 'open' },
          { type: 'opname', value: 'mod' },
          body,
          { type: 'symbol', value: ')', kind: 'close' },
        ],
      };
    }

    if (cmd in COMBINING_ACCENTS) {
      const body = this.parseArgument();
      return { type: 'accent', combining: COMBINING_ACCENTS[cmd], body };
    }

    if (cmd === 'begin') {
      const env = this.parseRawTextGroup().trim();
      if (env === 'array') this.parseRawTextGroup(); // column alignment
      const children = this.parseSequence(undefined, env);
      if (env === 'pmatrix' || env === 'smallmatrix') {
        return {
          type: 'group',
          children: [
            { type: 'symbol', value: '(', kind: 'open' },
            ...children,
            { type: 'symbol', value: ')', kind: 'close' },
          ],
        };
      }
      if (env === 'bmatrix') {
        return {
          type: 'group',
          children: [
            { type: 'symbol', value: '[', kind: 'open' },
            ...children,
            { type: 'symbol', value: ']', kind: 'close' },
          ],
        };
      }
      if (env === 'vmatrix') {
        return {
          type: 'group',
          children: [
            { type: 'symbol', value: '|', kind: 'open' },
            ...children,
            { type: 'symbol', value: '|', kind: 'close' },
          ],
        };
      }
      if (env === 'cases' || env === 'Bmatrix') {
        return {
          type: 'group',
          children: [
            { type: 'symbol', value: '{', kind: 'open' },
            ...children,
            ...(env === 'Bmatrix' ? [{ type: 'symbol' as const, value: '}', kind: 'close' as const }] : []),
          ],
        };
      }
      return { type: 'group', children };
    }

    if (cmd === 'end') {
      this.parseRawTextGroup();
      return null;
    }

    if (OPERATOR_NAMES.has(cmd)) {
      return { type: 'opname', value: cmd };
    }

    if (cmd in GREEK_MAP) {
      return { type: 'symbol', value: GREEK_MAP[cmd], kind: 'ord', rawCmd: cmd };
    }

    if (cmd in REL_SYMBOLS) {
      return { type: 'symbol', value: REL_SYMBOLS[cmd], kind: 'rel', rawCmd: cmd };
    }

    if (cmd in BIN_SYMBOLS) {
      const kind: SymbolKind = (cmd === 'pm' || cmd === 'mp') ? 'unary-capable' : 'bin';
      return { type: 'symbol', value: BIN_SYMBOLS[cmd], kind, rawCmd: cmd };
    }

    if (cmd in OPEN_DELIMS) {
      return { type: 'symbol', value: OPEN_DELIMS[cmd], kind: 'open', rawCmd: cmd };
    }

    if (cmd in CLOSE_DELIMS) {
      return { type: 'symbol', value: CLOSE_DELIMS[cmd], kind: 'close', rawCmd: cmd };
    }

    if (cmd in ORD_SYMBOLS) {
      return { type: 'symbol', value: ORD_SYMBOLS[cmd], kind: 'ord', rawCmd: cmd };
    }

    if (cmd in BLACKBOARD_SHORTHAND) {
      return { type: 'style', kind: 'bb', body: { type: 'ident', value: cmd } };
    }

    if (cmd === 'not') {
      const next = this.parseAtom();
      if (next?.type === 'symbol') {
        if (next.value === '=') return { type: 'symbol', value: '≠', kind: 'rel' };
        if (next.value === '∈') return { type: 'symbol', value: '∉', kind: 'rel' };
        if (next.value === '<') return { type: 'symbol', value: '≮', kind: 'rel' };
        if (next.value === '>') return { type: 'symbol', value: '≯', kind: 'rel' };
        if (next.value === '⊂') return { type: 'symbol', value: '⊄', kind: 'rel' };
        if (next.value === '⊆') return { type: 'symbol', value: '⊈', kind: 'rel' };
      }
      return next;
    }

    // Fallback for any unknown alphabetic command: emit text upright rather than dropping
    return { type: 'symbol', value: cmd, kind: 'ord' };
  }
}

interface RawRun {
  text: string;
  italic: boolean;
  bold: boolean;
  superscript: boolean;
  subscript: boolean;
  /** Separate run bucket for non-Cambria Unicode math symbols (e.g. ℝ, ℤ, ℕ) so LibreOffice never mixes 3+ fallback fonts in one `<a:r>`. */
  isolate?: boolean;
  /** Color of a part of the formula, from `\textcolor`, as six hex digits. */
  color?: string;
}

interface RenderContext {
  bold: boolean;
  color?: string;
  forceItalic?: boolean;
  script: 'normal' | 'sup' | 'sub';
}

function unwrapSingleGroup(node: MathNode): MathNode {
  let cur = node;
  while (cur.type === 'group' && cur.children.length === 1) {
    cur = cur.children[0];
  }
  return cur;
}

function getChildren(node: MathNode): MathNode[] {
  if (node.type === 'group') return node.children;
  return [node];
}

function isDegreeSuperscript(sup: MathNode): boolean {
  const inner = unwrapSingleGroup(sup);
  return inner.type === 'symbol' && (inner.rawCmd === 'circ' || inner.rawCmd === 'degree' || inner.value === '°');
}

function isPrimeSuperscript(sup: MathNode): string | null {
  const children = getChildren(sup);
  if (!children.length) return null;
  let count = 0;
  for (const c of children) {
    if (c.type === 'symbol' && (c.rawCmd === 'prime' || c.value === '′')) {
      count++;
    } else {
      return null;
    }
  }
  if (count === 1) return '′';
  if (count === 2) return '″';
  return '′'.repeat(count);
}

function isWrappedInParens(children: MathNode[]): boolean {
  if (children.length < 2) return false;
  const first = children[0];
  const last = children[children.length - 1];
  if (first.type !== 'symbol' || first.value !== '(' || last.type !== 'symbol' || last.value !== ')') {
    return false;
  }
  let depth = 0;
  for (let i = 0; i < children.length; i++) {
    const n = children[i];
    if (n.type === 'symbol' && n.value === '(') depth++;
    else if (n.type === 'symbol' && n.value === ')') {
      depth--;
      if (depth === 0 && i < children.length - 1) return false;
    }
  }
  return depth === 0;
}

function flattenTopLevel(node: MathNode): MathNode[] {
  if (node.type !== 'group') return [node];
  const out: MathNode[] = [];
  for (const child of node.children) {
    if (child.type === 'group') out.push(...flattenTopLevel(child));
    else out.push(child);
  }
  return out;
}

function hasTopLevelBinaryOrRel(node: MathNode): boolean {
  const children = flattenTopLevel(node);
  if (children.length <= 1) return false;
  if (isWrappedInParens(children)) return false;
  let parenDepth = 0;
  for (let i = 0; i < children.length; i++) {
    const n = children[i];
    if (n.type === 'symbol' && n.kind === 'open') {
      parenDepth++;
      continue;
    }
    if (n.type === 'symbol' && n.kind === 'close') {
      parenDepth = Math.max(0, parenDepth - 1);
      continue;
    }
    if (parenDepth > 0) continue;
    if (n.type === 'frac') return true;
    if (n.type === 'symbol') {
      if (n.kind === 'bin' || n.kind === 'rel') return true;
      if (n.kind === 'unary-capable' && i > 0) return true;
    }
  }
  return false;
}

function needsParensInSqrt(node: MathNode): boolean {
  const children = flattenTopLevel(node);
  if (children.length <= 1) return false;
  if (isWrappedInParens(children)) return false;
  // Single number/identifier/script or `a^n` does not need parens; compound ops/fracs/spaces do.
  let parenDepth = 0;
  for (let i = 0; i < children.length; i++) {
    const n = children[i];
    if (n.type === 'symbol' && n.kind === 'open') {
      parenDepth++;
      continue;
    }
    if (n.type === 'symbol' && n.kind === 'close') {
      parenDepth = Math.max(0, parenDepth - 1);
      continue;
    }
    if (parenDepth > 0) continue;
    if (n.type === 'frac') return true;
    if (n.type === 'space' && !n.isThin) return true;
    if (n.type === 'symbol' && (n.kind === 'bin' || n.kind === 'rel' || (n.kind === 'unary-capable' && i > 0))) {
      return true;
    }
  }
  return false;
}

function isDigitNode(node: MathNode | undefined): boolean {
  if (!node) return false;
  if (node.type === 'number') return true;
  if (node.type === 'group' && node.children.length > 0) {
    return isDigitNode(node.children[node.children.length - 1]);
  }
  return false;
}

function startsWithDigit(node: MathNode | undefined): boolean {
  if (!node) return false;
  if (node.type === 'number') return true;
  if (node.type === 'group' && node.children.length > 0) {
    return startsWithDigit(node.children[0]);
  }
  return false;
}

function needsSpaceAfterOperator(next: MathNode | undefined): boolean {
  if (!next) return false;
  if (next.type === 'space') return false;
  if (next.type === 'ident' || next.type === 'number' || next.type === 'opname' || next.type === 'sqrt' || next.type === 'frac' || next.type === 'accent') {
    return true;
  }
  if (next.type === 'script') {
    return next.base ? needsSpaceAfterOperator(next.base) : false;
  }
  if (next.type === 'style') {
    return true;
  }
  if (next.type === 'group') {
    return next.children.length > 0 && needsSpaceAfterOperator(next.children[0]);
  }
  if (next.type === 'symbol') {
    return next.kind === 'ord';
  }
  return false;
}

function isOperatorOrScriptedOperator(node: MathNode): boolean {
  if (node.type === 'opname') return true;
  if (node.type === 'script' && node.base?.type === 'opname') return true;
  return false;
}

function isUnaryPredecessor(prev: MathNode | undefined): boolean {
  if (!prev) return true;
  if (prev.type === 'symbol') {
    return prev.kind === 'open' || prev.kind === 'rel' || prev.kind === 'bin' || prev.kind === 'unary-capable' || prev.kind === 'punct';
  }
  if (prev.type === 'opname') return true;
  return false;
}

function hasOperandBefore(nodes: MathNode[], index: number): boolean {
  for (let i = index - 1; i >= 0; i--) {
    const n = nodes[i];
    if (n.type === 'space') continue;
    if (n.type === 'symbol' && (n.kind === 'open' || n.kind === 'rel' || n.kind === 'bin' || n.kind === 'unary-capable' || n.kind === 'punct')) {
      return false;
    }
    return true;
  }
  return false;
}

function hasOperandAfter(nodes: MathNode[], index: number): boolean {
  for (let i = index + 1; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.type === 'space') continue;
    if (n.type === 'symbol' && (n.kind === 'close' || n.kind === 'punct')) {
      return false;
    }
    return true;
  }
  return false;
}

function extractBlackboardText(node: MathNode): string {
  if (node.type === 'ident') {
    return BLACKBOARD_MAP[node.value] ?? node.value;
  }
  if (node.type === 'number') return node.value;
  if (node.type === 'symbol') return BLACKBOARD_MAP[node.value] ?? node.value;
  if (node.type === 'group') return node.children.map(extractBlackboardText).join('');
  if (node.type === 'style') return extractBlackboardText(node.body);
  return '';
}

function renderSequence(nodes: MathNode[], ctx: RenderContext, out: RawRun[]): void {
  const push = (text: string, italic: boolean, bold = ctx.bold, isolate = false) => {
    if (!text) return;
    out.push({
      text,
      italic: ctx.forceItalic !== undefined ? ctx.forceItalic : italic,
      bold,
      superscript: ctx.script === 'sup',
      subscript: ctx.script === 'sub',
      isolate,
      color: ctx.color,
    });
  };

  const endsWithWhitespace = (): boolean => {
    if (!out.length) return true;
    const last = out[out.length - 1].text;
    return /[\s\u00A0\u2009]$/.test(last);
  };

  const ensureSpace = () => {
    if (!endsWithWhitespace()) push(' ', false);
  };

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const prev = i > 0 ? nodes[i - 1] : undefined;
    const next = i + 1 < nodes.length ? nodes[i + 1] : undefined;

    switch (node.type) {
      case 'group': {
        renderSequence(node.children, node.color ? { ...ctx, color: node.color } : ctx, out);
        break;
      }

      case 'ident': {
        push(node.value, true);
        break;
      }

      case 'number': {
        push(node.value, false);
        break;
      }

      case 'opname': {
        push(node.value, false);
        if (needsSpaceAfterOperator(next)) {
          push(' ', false);
        }
        break;
      }

      case 'space': {
        if (node.isThin && isDigitNode(prev) && startsWithDigit(next)) {
          // Czech / SI thousands separator like `1\,500` -> `1 500` using NBSP (universally present in fonts)
          push('\u00A0', false);
        } else if (node.value.length > 1) {
          push(node.value, false);
        } else if (!endsWithWhitespace()) {
          push(node.value === '\u00A0' ? '\u00A0' : ' ', false);
        }
        break;
      }

      case 'symbol': {
        const tight = ctx.script !== 'normal';
        if (node.kind === 'decimal-comma') {
          push(',', false);
        } else if (node.kind === 'punct') {
          push(node.value, false);
          if (
            !tight
            && next
            && next.type !== 'space'
            && !(next.type === 'symbol' && (next.kind === 'close' || next.kind === 'punct'))
          ) {
            push(' ', false);
          }
        } else if (node.kind === 'rel') {
          if (!tight && hasOperandBefore(nodes, i)) ensureSpace();
          push(node.value, false);
          if (!tight && hasOperandAfter(nodes, i) && next?.type !== 'space') push(' ', false);
        } else if (node.kind === 'bin') {
          const binary = hasOperandBefore(nodes, i) && hasOperandAfter(nodes, i);
          if (!tight && binary) ensureSpace();
          push(node.value, false);
          if (!tight && binary && next?.type !== 'space') push(' ', false);
        } else if (node.kind === 'unary-capable') {
          const isUnary = isUnaryPredecessor(prev);
          if (!tight && !isUnary) ensureSpace();
          push(node.value, false);
          if (!tight && !isUnary && next?.type !== 'space' && hasOperandAfter(nodes, i)) push(' ', false);
        } else {
          push(node.value, false);
        }
        break;
      }

      case 'script': {
        if (node.base) {
          renderSequence([node.base], ctx, out);
        }
        if (node.sub) {
          renderSequence(getChildren(node.sub), { ...ctx, script: 'sub' }, out);
        }
        if (node.sup) {
          if (isDegreeSuperscript(node.sup)) {
            push('°', false);
          } else {
            const primeText = isPrimeSuperscript(node.sup);
            if (primeText) {
              push(primeText, false);
            } else {
              renderSequence(getChildren(node.sup), { ...ctx, script: 'sup' }, out);
            }
          }
        }
        if (isOperatorOrScriptedOperator(node) && needsSpaceAfterOperator(next)) {
          push(' ', false);
        }
        break;
      }

      case 'frac': {
        const numNeedsParens = hasTopLevelBinaryOrRel(node.num);
        const denNeedsParens = hasTopLevelBinaryOrRel(node.den);

        const numRuns: RawRun[] = [];
        renderSequence(getChildren(node.num), ctx, numRuns);
        const denRuns: RawRun[] = [];
        renderSequence(getChildren(node.den), ctx, denRuns);

        const numHasSpace = !numNeedsParens && numRuns.some(r => /\s/.test(r.text));
        const denHasSpace = !denNeedsParens && denRuns.some(r => /\s/.test(r.text));
        const useSpacedSlash = ctx.script === 'normal' && (numHasSpace || denHasSpace);

        if (numNeedsParens) push('(', false);
        out.push(...numRuns);
        if (numNeedsParens) push(')', false);

        push(useSpacedSlash ? ' / ' : '/', false);

        if (denNeedsParens) push('(', false);
        out.push(...denRuns);
        if (denNeedsParens) push(')', false);
        break;
      }

      case 'sqrt': {
        if (node.index) {
          if (
            prev
            && (prev.type === 'number' || prev.type === 'ident' || prev.type === 'script' || (prev.type === 'symbol' && prev.kind === 'close'))
            && !endsWithWhitespace()
          ) {
            push('\u2009', false);
          }
          renderSequence(getChildren(node.index), { ...ctx, script: 'sup' }, out);
        }
        push('√', false);
        const wrap = needsParensInSqrt(node.body);
        if (wrap) push('(', false);
        renderSequence(getChildren(node.body), ctx, out);
        if (wrap) push(')', false);
        break;
      }

      case 'accent': {
        const innerRuns: RawRun[] = [];
        renderSequence(getChildren(node.body), ctx, innerRuns);
        if (innerRuns.length > 0) {
          const lastRun = innerRuns[innerRuns.length - 1];
          lastRun.text = `${lastRun.text}${node.combining}`;
        }
        out.push(...innerRuns);
        break;
      }

      case 'style': {
        switch (node.kind) {
          case 'text':
          case 'rm':
            renderSequence(getChildren(node.body), { ...ctx, forceItalic: false }, out);
            break;
          case 'bf':
            renderSequence(getChildren(node.body), { ...ctx, bold: true, forceItalic: false }, out);
            break;
          case 'bold-math':
            renderSequence(getChildren(node.body), { ...ctx, bold: true }, out);
            break;
          case 'it':
            renderSequence(getChildren(node.body), { ...ctx, forceItalic: true }, out);
            break;
          case 'bb': {
            const bb = extractBlackboardText(node.body);
            push(bb, false, ctx.bold, true);
            break;
          }
        }
        break;
      }
    }
  }
}

function coalesceRuns(rawRuns: RawRun[], style: OmmlFallbackStyle): OmmlFallbackRun[] {
  const normalizedColor = style.color
    ? (() => {
      const c = tinycolor(style.color);
      return c.isValid() ? c.toHex().toUpperCase() : undefined;
    })()
    : undefined;
  const fontSize = style.fontSize && Number.isFinite(style.fontSize) && style.fontSize > 0
    ? style.fontSize
    : undefined;

  const merged: RawRun[] = [];
  for (const run of rawRuns) {
    const cleanText = stripXmlIllegalChars(run.text);
    if (!cleanText) continue;
    const prev = merged[merged.length - 1];
    if (
      prev
      && !prev.isolate
      && !run.isolate
      && prev.italic === run.italic
      && prev.bold === run.bold
      && prev.superscript === run.superscript
      && prev.subscript === run.subscript
      && prev.color === run.color
    ) {
      prev.text += cleanText;
    } else {
      merged.push({ ...run, text: cleanText });
    }
  }

  return merged.map(run => {
    // Convert leading/trailing ASCII spaces on each run to NBSP so XML consumers
    // never trim run-boundary spaces and operators stay glued to their argument.
    const text = run.text.replace(/^ +| +$/g, spaces => '\u00A0'.repeat(spaces.length));
    const options: pptxgen.TextPropsOptions = {
      fontFace: MATH_FALLBACK_FONT_FACE,
      italic: run.italic,
    };
    const color = run.color ?? normalizedColor;
    if (color) options.color = color;
    if (fontSize) options.fontSize = fontSize;
    if (run.bold) options.bold = true;
    else if (style.bold === false) options.bold = false;
    if (style.lang) options.lang = style.lang;
    if (run.superscript) options.superscript = true;
    if (run.subscript) options.subscript = true;
    return { text, options };
  });
}

/**
 * Convert a LaTeX math expression into styled DrawingML fallback runs for
 * `<mc:Fallback>` inside inline OMML `<mc:AlternateContent>`.
 */
export function buildOmmlFallbackRuns(
  latex: string,
  style: OmmlFallbackStyle = {},
): OmmlFallbackRun[] {
  const cleaned = stripXmlIllegalChars(latex || '').trim();
  if (!cleaned) return [];

  const parser = new LatexParser(cleaned);
  const ast = parser.parseSequence();
  const rawRuns: RawRun[] = [];
  renderSequence(ast, { bold: Boolean(style.bold), script: 'normal' }, rawRuns);
  return coalesceRuns(rawRuns, style);
}
