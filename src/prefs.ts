/**
 * Preferências de leitura/escrita do editor (v0.5) — persistidas em
 * localStorage e aplicadas como CSS custom properties no <html>.
 *
 * Fontes: o app é offline-first (zero CDN), então cada opção é uma pilha que
 * tenta primeiro as fontes pedidas pelo usuário SE estiverem instaladas na
 * máquina (Inter, Roboto, Open Sans, JetBrains Mono, Fira Code, Merriweather)
 * e cai nas vendorizadas (Newsreader/Manrope) ou nas de sistema.
 */

export interface EditorPrefs {
  /** Chave de FONT_OPTIONS. */
  fontFamily: string;
  /** Tamanho da fonte do corpo do editor, em px. */
  fontSize: number;
  /** Espaçamento entre linhas (multiplicador). */
  lineHeight: number;
  /** Peso da fonte do corpo. */
  fontWeight: number;
  /** Tema de leitura aplicado à área do editor. */
  readingTheme: "padrao" | "sepia" | "contraste";
}

export interface FontOption {
  key: string;
  label: string;
  /** Pilha CSS completa. */
  stack: string;
}

export const FONT_OPTIONS: FontOption[] = [
  {
    key: "newsreader",
    label: "Newsreader (serifa)",
    stack: '"Newsreader", Georgia, Cambria, serif',
  },
  {
    key: "merriweather",
    label: "Merriweather (serifa)",
    stack: '"Merriweather", "Newsreader", Georgia, serif',
  },
  {
    key: "manrope",
    label: "Manrope (sans)",
    stack: '"Manrope", system-ui, sans-serif',
  },
  {
    key: "inter",
    label: "Inter (sans)",
    stack: '"Inter", "Manrope", "Segoe UI", system-ui, sans-serif',
  },
  {
    key: "roboto",
    label: "Roboto (sans)",
    stack: '"Roboto", "Manrope", "Segoe UI", system-ui, sans-serif',
  },
  {
    key: "open-sans",
    label: "Open Sans (sans)",
    stack: '"Open Sans", "Manrope", "Segoe UI", system-ui, sans-serif',
  },
  {
    key: "jetbrains-mono",
    label: "JetBrains Mono (mono)",
    stack: '"JetBrains Mono", "Fira Code", Consolas, ui-monospace, monospace',
  },
  {
    key: "fira-code",
    label: "Fira Code (mono)",
    stack: '"Fira Code", "JetBrains Mono", Consolas, ui-monospace, monospace',
  },
];

export const READING_THEMES: { key: EditorPrefs["readingTheme"]; label: string }[] = [
  { key: "padrao", label: "Padrão" },
  { key: "sepia", label: "Sépia" },
  { key: "contraste", label: "Alto contraste" },
];

export const DEFAULT_PREFS: EditorPrefs = {
  fontFamily: "newsreader",
  fontSize: 19,
  lineHeight: 1.7,
  fontWeight: 400,
  readingTheme: "padrao",
};

const PREFS_KEY = "notas.editor.prefs";

export function loadPrefs(): EditorPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<EditorPrefs>;
    return { ...DEFAULT_PREFS, ...parsed };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function savePrefs(prefs: EditorPrefs): void {
  localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
}

/** Aplica as preferências como CSS vars/data-attr no elemento raiz. */
export function applyPrefs(prefs: EditorPrefs): void {
  const root = document.documentElement;
  const font = FONT_OPTIONS.find((f) => f.key === prefs.fontFamily) ?? FONT_OPTIONS[0];
  root.style.setProperty("--editor-font", font.stack);
  root.style.setProperty("--editor-size", `${prefs.fontSize}px`);
  root.style.setProperty("--editor-leading", String(prefs.lineHeight));
  root.style.setProperty("--editor-weight", String(prefs.fontWeight));
  root.setAttribute("data-reading", prefs.readingTheme);
}
