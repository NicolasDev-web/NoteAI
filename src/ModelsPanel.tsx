import { useEffect, useState } from "react";
import {
  ModelInfo,
  ModelRecommendation,
  listModels,
  recommendModel,
} from "./ipc";

interface ModelsPanelProps {
  onClose: () => void;
}

function formatGb(mb: number): string {
  return `${(mb / 1024).toFixed(1)} GB`;
}

/**
 * Modal de onboarding/modelos de IA (v0.5): mostra o hardware detectado, o
 * modelo recomendado para esta máquina (regra de RAM no core — ver
 * `models::decide_model_id`) e a lista de modelos do registry.
 *
 * Somente leitura por enquanto: download e troca de modelo pelo usuário são
 * v0.8. Aberto automaticamente na primeira execução (ver App.tsx) e depois
 * pelo botão "Modelos de IA" da toolbar.
 */
export default function ModelsPanel({ onClose }: ModelsPanelProps) {
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [rec, setRec] = useState<ModelRecommendation | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([listModels(), recommendModel()])
      .then(([modelList, recommendation]) => {
        if (cancelled) return;
        setModels(modelList);
        setRec(recommendation);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-label="Modelos de IA"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span className={`led led-${error ? "error" : rec ? "done" : "busy"}`} />
          <strong>Modelos de IA</strong>
          <button className="ai-close" onClick={onClose} title="Fechar">
            ×
          </button>
        </div>

        {error && <div className="error-banner">{error}</div>}

        {rec && (
          <div className="models-recommendation">
            <div className="models-hardware">
              <span className="led led-done" />
              Hardware detectado: {formatGb(rec.detected_ram_total_mb)} de RAM
              ({formatGb(rec.detected_ram_available_mb)} livre)
              {rec.gpu_detected ? ", GPU dedicada" : ", sem GPU dedicada"}.
            </div>
            <div className="models-reason">{rec.reason}</div>
          </div>
        )}

        <ul className="models-list">
          {models.map((m) => {
            const isRecommendedHere = rec?.model_id === m.id;
            return (
              <li
                key={m.id}
                className={
                  isRecommendedHere ? "models-item models-item-rec" : "models-item"
                }
              >
                <div className="models-item-title">
                  {m.name}
                  {isRecommendedHere && (
                    <span className="models-badge">Sugerido para seu PC</span>
                  )}
                  {m.recommended && !isRecommendedHere && (
                    <span className="models-badge models-badge-muted">
                      Padrão
                    </span>
                  )}
                </div>
                <div className="models-item-meta">
                  {m.quantization && <span>{m.quantization}</span>}
                  {m.min_ram_mb > 0 && (
                    <span>mín. {formatGb(m.min_ram_mb)} RAM</span>
                  )}
                  {m.license && <span>{m.license}</span>}
                </div>
                {m.note && <div className="models-item-note">{m.note}</div>}
              </li>
            );
          })}
          {models.length === 0 && !error && (
            <li className="empty">Carregando modelos…</li>
          )}
        </ul>

        <p className="models-footnote">
          O download e a troca de modelo dentro do app chegam numa próxima
          versão. Por enquanto, o app usa o modelo já instalado na máquina.
        </p>
      </div>
    </div>
  );
}
