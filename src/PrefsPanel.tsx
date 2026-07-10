import {
  EditorPrefs,
  FONT_OPTIONS,
  READING_THEMES,
  DEFAULT_PREFS,
} from "./prefs";

interface PrefsPanelProps {
  prefs: EditorPrefs;
  onChange: (prefs: EditorPrefs) => void;
  onClose: () => void;
}

/**
 * Painel de aparência do editor (v0.5): fonte, tamanho, espaçamento, peso e
 * tema de leitura. Cada mudança é aplicada na hora e salva automaticamente
 * (ver `applyPrefs`/`savePrefs` no App) — sem botão "Salvar".
 */
export default function PrefsPanel({ prefs, onChange, onClose }: PrefsPanelProps) {
  const set = <K extends keyof EditorPrefs>(key: K, value: EditorPrefs[K]) =>
    onChange({ ...prefs, [key]: value });

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal modal-prefs"
        role="dialog"
        aria-label="Aparência do editor"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <strong>Aparência do editor</strong>
          <button className="ai-close" onClick={onClose} title="Fechar">
            ×
          </button>
        </div>

        <label className="prefs-row">
          <span className="prefs-label">Fonte</span>
          <select
            className="prefs-select"
            value={prefs.fontFamily}
            onChange={(e) => set("fontFamily", e.target.value)}
          >
            {FONT_OPTIONS.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label}
              </option>
            ))}
          </select>
        </label>
        <p className="prefs-hint">
          Fontes não instaladas na máquina caem na alternativa mais próxima —
          nada é baixado da internet.
        </p>

        <label className="prefs-row">
          <span className="prefs-label">
            Tamanho <em>{prefs.fontSize}px</em>
          </span>
          <input
            type="range"
            min={14}
            max={26}
            step={1}
            value={prefs.fontSize}
            onChange={(e) => set("fontSize", Number(e.target.value))}
          />
        </label>

        <label className="prefs-row">
          <span className="prefs-label">
            Espaçamento <em>{prefs.lineHeight.toFixed(2)}</em>
          </span>
          <input
            type="range"
            min={1.3}
            max={2.2}
            step={0.05}
            value={prefs.lineHeight}
            onChange={(e) => set("lineHeight", Number(e.target.value))}
          />
        </label>

        <div className="prefs-row">
          <span className="prefs-label">Peso</span>
          <div className="prefs-segment">
            {[300, 400, 500, 600].map((w) => (
              <button
                key={w}
                className={
                  prefs.fontWeight === w
                    ? "prefs-segment-btn active"
                    : "prefs-segment-btn"
                }
                style={{ fontWeight: w }}
                onClick={() => set("fontWeight", w)}
              >
                Aa
              </button>
            ))}
          </div>
        </div>

        <div className="prefs-row">
          <span className="prefs-label">Tema de leitura</span>
          <div className="prefs-segment">
            {READING_THEMES.map((t) => (
              <button
                key={t.key}
                className={
                  prefs.readingTheme === t.key
                    ? "prefs-segment-btn active"
                    : "prefs-segment-btn"
                }
                onClick={() => set("readingTheme", t.key)}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="prefs-footer">
          <button className="ai-chip" onClick={() => onChange({ ...DEFAULT_PREFS })}>
            Restaurar padrão
          </button>
        </div>
      </div>
    </div>
  );
}
