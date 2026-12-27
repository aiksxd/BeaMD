/* ======================================================
   BeaMD · features/math-symbols.js — 公式模板 / 符号数据表（数据驱动）
   ------------------------------------------------------
   MATH_TEMPLATES：工具栏模板（tex 里的 {} 为空槽，插入后光标落在第一个槽）
   MATH_SYMBOL_GROUPS：符号面板分组（[显示字形, 插入 TeX]）
   新增模板 / 符号只改数据，不改 blocks/math.js 逻辑。
   ====================================================== */

export const MATH_TEMPLATES = [
  { id: 'frac', glyph: 'a/b', title: '分式', tex: '\\frac{}{}' },
  { id: 'sqrt', glyph: '√', title: '根号', tex: '\\sqrt{}' },
  { id: 'sup', glyph: 'x²', title: '上标', tex: '^{}' },
  { id: 'sub', glyph: 'x₂', title: '下标', tex: '_{}' },
  { id: 'sum', glyph: '∑', title: '求和', tex: '\\sum_{}^{} ' },
  { id: 'int', glyph: '∫', title: '积分', tex: '\\int_{}^{} ' },
  { id: 'matrix', glyph: '▦', title: '矩阵（2×2）', tex: '\\begin{pmatrix} {} & {} \\\\ {} & {} \\end{pmatrix}' },
  { id: 'aligned', glyph: '≡', title: '多行对齐', tex: '\\begin{aligned} {} \\\\ {} \\end{aligned}' },
  { id: 'binom', glyph: 'C', title: '二项式', tex: '\\binom{}{}' },
  { id: 'deriv', glyph: 'd/dx', title: '导数', tex: '\\frac{d}{dx}\\left( {} \\right)' },
  { id: 'tag', glyph: '#', title: '公式编号', tex: '\\tag{}' },
];

/* Matrix builder: row/column steppers and bracket styles (data-only; add styles here). */
export const MATH_MATRIX_STYLES = [
  { id: 'pmatrix', env: 'pmatrix', glyph: '( )', title: '圆括号矩阵' },
  { id: 'bmatrix', env: 'bmatrix', glyph: '[ ]', title: '方括号矩阵' },
  { id: 'vmatrix', env: 'vmatrix', glyph: '| |', title: '竖线矩阵' },
  { id: 'Bmatrix', env: 'Bmatrix', glyph: '{ }', title: '大括号矩阵' },
  { id: 'matrix', env: 'matrix', glyph: '· ·', title: '无括号矩阵' },
];
export const MATH_MATRIX_LIMITS = { min: 1, max: 8, defaultRows: 2, defaultCols: 2 };

/** Build an empty rows×cols matrix TeX with `{}` slots for direct filling. */
export function buildMatrixTex(rows, cols, styleId){
  const lim = MATH_MATRIX_LIMITS;
  const r = Math.max(lim.min, Math.min(lim.max, rows | 0 || lim.defaultRows));
  const c = Math.max(lim.min, Math.min(lim.max, cols | 0 || lim.defaultCols));
  const style = MATH_MATRIX_STYLES.find(x => x.id === styleId) || MATH_MATRIX_STYLES[0];
  const rowTex = Array.from({ length: c }, () => '{}').join(' & ');
  const body = Array.from({ length: r }, () => rowTex).join(' \\\\ ');
  return '\\begin{' + style.env + '} ' + body + ' \\end{' + style.env + '}';
}

export const MATH_SYMBOL_GROUPS = [
  {
    id: 'greek', label: '希腊', items: [
      ['α', '\\alpha'], ['β', '\\beta'], ['γ', '\\gamma'], ['δ', '\\delta'], ['ε', '\\varepsilon'],
      ['ζ', '\\zeta'], ['η', '\\eta'], ['θ', '\\theta'], ['λ', '\\lambda'], ['μ', '\\mu'],
      ['π', '\\pi'], ['ρ', '\\rho'], ['σ', '\\sigma'], ['τ', '\\tau'], ['φ', '\\varphi'],
      ['χ', '\\chi'], ['ψ', '\\psi'], ['ω', '\\omega'], ['Γ', '\\Gamma'], ['Δ', '\\Delta'],
      ['Θ', '\\Theta'], ['Λ', '\\Lambda'], ['Σ', '\\Sigma'], ['Φ', '\\Phi'], ['Ω', '\\Omega'],
    ],
  },
  {
    id: 'operators', label: '运算', items: [
      ['±', '\\pm'], ['∓', '\\mp'], ['×', '\\times'], ['÷', '\\div'], ['·', '\\cdot'],
      ['∗', '\\ast'], ['∘', '\\circ'], ['⊕', '\\oplus'], ['⊗', '\\otimes'], ['∑', '\\sum'],
      ['∏', '\\prod'], ['∫', '\\int'], ['∬', '\\iint'], ['∮', '\\oint'], ['∂', '\\partial'],
      ['∇', '\\nabla'], ['∞', '\\infty'], ['√', '\\sqrt{}'],
    ],
  },
  {
    id: 'relations', label: '关系', items: [
      ['=', '='], ['≠', '\\neq'], ['≈', '\\approx'], ['≡', '\\equiv'], ['∼', '\\sim'],
      ['≃', '\\simeq'], ['∝', '\\propto'], ['<', '<'], ['>', '>'], ['≤', '\\leq'],
      ['≥', '\\geq'], ['≪', '\\ll'], ['≫', '\\gg'], ['∈', '\\in'], ['∉', '\\notin'],
    ],
  },
  {
    id: 'sets', label: '集合', items: [
      ['∀', '\\forall'], ['∃', '\\exists'], ['¬', '\\neg'], ['∧', '\\wedge'], ['∨', '\\vee'],
      ['∅', '\\emptyset'], ['⊂', '\\subset'], ['⊆', '\\subseteq'], ['⊃', '\\supset'], ['⊇', '\\supseteq'],
      ['∪', '\\cup'], ['∩', '\\cap'], ['ℕ', '\\mathbb{N}'], ['ℤ', '\\mathbb{Z}'], ['ℝ', '\\mathbb{R}'],
      ['ℚ', '\\mathbb{Q}'], ['ℂ', '\\mathbb{C}'], ['∴', '\\therefore'], ['∵', '\\because'],
    ],
  },
];

/* ======================================================
   MATH_COMMANDS — \ 命令自动补全词表（数据驱动）
   ------------------------------------------------------
   每项 [触发键(不含反斜杠), 插入 TeX]；TeX 里的 $1/$2… 是光标槽位，
   应用补全时剥掉槽位记号，光标落进第一个 {}；非模板命令自动补尾随空格。
   数据迁自原 src/js/katex_commands.js（旧文件保留为转发壳，M6 一并移除）。
   ====================================================== */
export const MATH_COMMANDS = [
  /* ---- Greek: lowercase ---- */
  ['alpha', '\\alpha'],
  ['beta', '\\beta'],
  ['gamma', '\\gamma'],
  ['delta', '\\delta'],
  ['epsilon', '\\epsilon'],
  ['varepsilon', '\\varepsilon'],
  ['zeta', '\\zeta'],
  ['eta', '\\eta'],
  ['theta', '\\theta'],
  ['vartheta', '\\vartheta'],
  ['iota', '\\iota'],
  ['kappa', '\\kappa'],
  ['lambda', '\\lambda'],
  ['mu', '\\mu'],
  ['nu', '\\nu'],
  ['xi', '\\xi'],
  ['pi', '\\pi'],
  ['varpi', '\\varpi'],
  ['rho', '\\rho'],
  ['varrho', '\\varrho'],
  ['sigma', '\\sigma'],
  ['varsigma', '\\varsigma'],
  ['tau', '\\tau'],
  ['upsilon', '\\upsilon'],
  ['phi', '\\phi'],
  ['varphi', '\\varphi'],
  ['chi', '\\chi'],
  ['psi', '\\psi'],
  ['omega', '\\omega'],

  /* ---- Greek: uppercase (KaTeX supports these 11) ---- */
  ['Gamma', '\\Gamma'],
  ['Delta', '\\Delta'],
  ['Theta', '\\Theta'],
  ['Lambda', '\\Lambda'],
  ['Xi', '\\Xi'],
  ['Pi', '\\Pi'],
  ['Sigma', '\\Sigma'],
  ['Upsilon', '\\Upsilon'],
  ['Phi', '\\Phi'],
  ['Psi', '\\Psi'],
  ['Omega', '\\Omega'],

  /* ---- Binary operators ---- */
  ['times', '\\times'],
  ['div', '\\div'],
  ['cdot', '\\cdot'],
  ['ast', '\\ast'],
  ['star', '\\star'],
  ['circ', '\\circ'],
  ['bullet', '\\bullet'],
  ['pm', '\\pm'],
  ['mp', '\\mp'],
  ['oplus', '\\oplus'],
  ['ominus', '\\ominus'],
  ['otimes', '\\otimes'],
  ['oslash', '\\oslash'],
  ['odot', '\\odot'],
  ['cup', '\\cup'],
  ['cap', '\\cap'],
  ['setminus', '\\setminus'],
  ['wedge', '\\wedge'],
  ['vee', '\\vee'],

  /* ---- Relations ---- */
  ['leq', '\\leq'],
  ['le', '\\le'],
  ['geq', '\\geq'],
  ['ge', '\\ge'],
  ['neq', '\\neq'],
  ['ne', '\\ne'],
  ['approx', '\\approx'],
  ['equiv', '\\equiv'],
  ['sim', '\\sim'],
  ['simeq', '\\simeq'],
  ['cong', '\\cong'],
  ['propto', '\\propto'],
  ['ll', '\\ll'],
  ['gg', '\\gg'],
  ['in', '\\in'],
  ['notin', '\\notin'],
  ['ni', '\\ni'],
  ['subset', '\\subset'],
  ['subseteq', '\\subseteq'],
  ['supset', '\\supset'],
  ['supseteq', '\\supseteq'],
  ['perp', '\\perp'],
  ['parallel', '\\parallel'],
  ['mid', '\\mid'],
  ['nmid', '\\nmid'],
  ['models', '\\models'],
  ['vdash', '\\vdash'],
  ['dashv', '\\dashv'],

  /* ---- Arrows ---- */
  ['to', '\\to'],
  ['rightarrow', '\\rightarrow'],
  ['leftarrow', '\\leftarrow'],
  ['leftrightarrow', '\\leftrightarrow'],
  ['Rightarrow', '\\Rightarrow'],
  ['Leftarrow', '\\Leftarrow'],
  ['Leftrightarrow', '\\Leftrightarrow'],
  ['implies', '\\implies'],
  ['impliedby', '\\impliedby'],
  ['iff', '\\iff'],
  ['mapsto', '\\mapsto'],
  ['longrightarrow', '\\longrightarrow'],
  ['longleftarrow', '\\longleftarrow'],
  ['uparrow', '\\uparrow'],
  ['downarrow', '\\downarrow'],
  ['updownarrow', '\\updownarrow'],
  ['Uparrow', '\\Uparrow'],
  ['Downarrow', '\\Downarrow'],
  ['Updownarrow', '\\Updownarrow'],

  /* ---- Sets and logic ---- */
  ['forall', '\\forall'],
  ['exists', '\\exists'],
  ['nexists', '\\nexists'],
  ['neg', '\\neg'],
  ['lnot', '\\lnot'],
  ['land', '\\land'],
  ['lor', '\\lor'],
  ['emptyset', '\\emptyset'],
  ['varnothing', '\\varnothing'],
  ['aleph', '\\aleph'],
  ['hbar', '\\hbar'],
  ['ell', '\\ell'],
  ['Re', '\\Re'],
  ['Im', '\\Im'],
  ['wp', '\\wp'],
  ['prime', '\\prime'],
  ['infty', '\\infty'],
  ['partial', '\\partial'],
  ['nabla', '\\nabla'],
  ['therefore', '\\therefore'],
  ['because', '\\because'],

  /* ---- Large operators (with limits templates) ---- */
  ['sum', '\\sum_{$1}^{$2}'],
  ['prod', '\\prod_{$1}^{$2}'],
  ['coprod', '\\coprod_{$1}^{$2}'],
  ['int', '\\int_{$1}^{$2}'],
  ['iint', '\\iint_{$1}^{$2}'],
  ['iiint', '\\iiint_{$1}^{$2}'],
  ['oint', '\\oint_{$1}^{$2}'],
  ['bigcup', '\\bigcup_{$1}^{$2}'],
  ['bigcap', '\\bigcap_{$1}^{$2}'],
  ['bigoplus', '\\bigoplus_{$1}^{$2}'],
  ['bigotimes', '\\bigotimes_{$1}^{$2}'],

  /* ---- Function names ---- */
  ['sin', '\\sin'],
  ['cos', '\\cos'],
  ['tan', '\\tan'],
  ['cot', '\\cot'],
  ['sec', '\\sec'],
  ['csc', '\\csc'],
  ['arcsin', '\\arcsin'],
  ['arccos', '\\arccos'],
  ['arctan', '\\arctan'],
  ['sinh', '\\sinh'],
  ['cosh', '\\cosh'],
  ['tanh', '\\tanh'],
  ['log', '\\log'],
  ['ln', '\\ln'],
  ['lg', '\\lg'],
  ['exp', '\\exp'],
  ['lim', '\\lim_{$1}'],
  ['liminf', '\\liminf_{$1}'],
  ['limsup', '\\limsup_{$1}'],
  ['max', '\\max_{$1}'],
  ['min', '\\min_{$1}'],
  ['sup', '\\sup_{$1}'],
  ['inf', '\\inf_{$1}'],
  ['det', '\\det'],
  ['dim', '\\dim'],
  ['ker', '\\ker'],
  ['hom', '\\hom'],
  ['gcd', '\\gcd'],
  ['deg', '\\deg'],
  ['arg', '\\arg'],
  ['Pr', '\\Pr'],

  /* ---- Structural templates ($n marks a caret slot) ---- */
  ['frac', '\\frac{$1}{$2}'],
  ['dfrac', '\\dfrac{$1}{$2}'],
  ['tfrac', '\\tfrac{$1}{$2}'],
  ['binom', '\\binom{$1}{$2}'],
  ['sqrt', '\\sqrt{$1}'],
  ['nthroot', '\\sqrt[$1]{$2}'],
  ['text', '\\text{$1}'],
  ['textbf', '\\textbf{$1}'],
  ['textit', '\\textit{$1}'],
  ['texttt', '\\texttt{$1}'],
  ['mathrm', '\\mathrm{$1}'],
  ['mathbf', '\\mathbf{$1}'],
  ['mathit', '\\mathit{$1}'],
  ['mathcal', '\\mathcal{$1}'],
  ['mathbb', '\\mathbb{$1}'],
  ['mathsf', '\\mathsf{$1}'],
  ['mathtt', '\\mathtt{$1}'],
  ['boldsymbol', '\\boldsymbol{$1}'],
  ['textcolor', '\\textcolor{red}{$1}'],
  ['boxed', '\\boxed{$1}'],
  ['overset', '\\overset{$1}{$2}'],
  ['underset', '\\underset{$1}{$2}'],
  ['stackrel', '\\stackrel{$1}{$2}'],
  ['left', '\\left($1\\right)'],
  ['abs', '\\left|$1\\right|'],
  ['norm', '\\left\\|$1\\right\\|'],
  ['ceil', '\\left\\lceil $1 \\right\\rceil'],
  ['floor', '\\left\\lfloor $1 \\right\\rfloor'],

  /* ---- Accents and modifiers ---- */
  ['hat', '\\hat{$1}'],
  ['bar', '\\bar{$1}'],
  ['vec', '\\vec{$1}'],
  ['tilde', '\\tilde{$1}'],
  ['dot', '\\dot{$1}'],
  ['ddot', '\\ddot{$1}'],
  ['acute', '\\acute{$1}'],
  ['grave', '\\grave{$1}'],
  ['breve', '\\breve{$1}'],
  ['check', '\\check{$1}'],
  ['mathring', '\\mathring{$1}'],
  ['overline', '\\overline{$1}'],
  ['underline', '\\underline{$1}'],
  ['overbrace', '\\overbrace{$1}^{$2}'],
  ['underbrace', '\\underbrace{$1}_{$2}'],
  ['overrightarrow', '\\overrightarrow{$1}'],
  ['overleftarrow', '\\overleftarrow{$1}'],

  /* ---- Brackets and delimiters ---- */
  ['langle', '\\langle'],
  ['rangle', '\\rangle'],
  ['lbrace', '\\lbrace'],
  ['rbrace', '\\rbrace'],
  ['lceil', '\\lceil'],
  ['rceil', '\\rceil'],
  ['lfloor', '\\lfloor'],
  ['rfloor', '\\rfloor'],
  ['vert', '\\vert'],
  ['Vert', '\\Vert'],
  ['lvert', '\\lvert'],
  ['rvert', '\\rvert'],

  /* ---- Ellipses, punctuation, and spacing ---- */
  ['dots', '\\dots'],
  ['ldots', '\\ldots'],
  ['cdots', '\\cdots'],
  ['vdots', '\\vdots'],
  ['ddots', '\\ddots'],
  ['colon', '\\colon'],
  ['quad', '\\quad'],
  ['qquad', '\\qquad'],
  ['thinspace', '\\,'],
  ['medspace', '\\:'],
  ['thickspace', '\\;'],
  ['negthinspace', '\\!'],

  /* ---- Miscellaneous symbols ---- */
  ['angle', '\\angle'],
  ['triangle', '\\triangle'],
  ['square', '\\square'],
  ['S', '\\S'],
  ['P', '\\P'],
  ['copyright', '\\copyright'],
  ['pounds', '\\pounds'],
  ['dagger', '\\dagger'],
  ['ddagger', '\\ddagger'],
  ['heartsuit', '\\heartsuit'],
  ['clubsuit', '\\clubsuit'],
  ['spadesuit', '\\spadesuit'],
  ['diamond', '\\diamond'],
  ['join', '\\Join'],
  ['smile', '\\smile'],
  ['frown', '\\frown'],

  /* ---- Environments (single-line only) ---- */
  ['matrix', '\\begin{matrix} $1 & $2 \\\\ $3 & $4 \\end{matrix}'],
  ['pmatrix', '\\begin{pmatrix} $1 & $2 \\\\ $3 & $4 \\end{pmatrix}'],
  ['bmatrix', '\\begin{bmatrix} $1 & $2 \\\\ $3 & $4 \\end{bmatrix}'],
  ['vmatrix', '\\begin{vmatrix} $1 & $2 \\\\ $3 & $4 \\end{vmatrix}'],
  ['Bmatrix', '\\begin{Bmatrix} $1 & $2 \\\\ $3 & $4 \\end{Bmatrix}'],
  ['cases', '\\begin{cases} $1 & $2 \\\\ $3 & $4 \\end{cases}'],
  ['aligned', '\\begin{aligned} $1 &= $2 \\\\ $3 &= $4 \\end{aligned}'],
  ['array', '\\begin{array}{cc} $1 & $2 \\\\ $3 & $4 \\end{array}'],
  ['gathered', '\\begin{gathered} $1 \\\\ $2 \\end{gathered}'],
];

/** Insertable symbol text: letter commands get a trailing space to avoid gluing to following input. */
export function symbolInsertText(tex){
  const s = tex == null ? '' : String(tex);
  return /\\[a-zA-Z]+$/.test(s) ? s + ' ' : s;
}