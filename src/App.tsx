import { useCallback, useEffect, useRef, useState } from "react";
import Editor from "./editor/Editor";
import ModelsPanel from "./ModelsPanel";
import ChatSidebar from "./ChatSidebar";
import Sidebar, { nextGroupColor, randomGroupColor } from "./Sidebar";
import PrefsPanel from "./PrefsPanel";
import { EditorPrefs, applyPrefs, loadPrefs, savePrefs } from "./prefs";
import {
  Note,
  notesList,
  notesCreate,
  notesUpdate,
  notesDelete,
  searchNotes,
  runAiStream,
  aiCancel,
  AiAction,
  Group,
  groupsList,
  groupsCreate,
  groupsUpdate,
  groupsDelete,
  notesSetGroup,
} from "./ipc";

// Subconjunto de `AiAction` oferecido na toolbar da nota inteira — as demais
// ações (explicar, traduzir, mudar_tom) vivem no bubble menu / slash do editor.
const AI_LABELS = {
  corrigir: "Corrigir",
  resumir: "Resumir",
  reescrever: "Reescrever",
} satisfies Partial<Record<AiAction, string>>;

type NoteAiAction = keyof typeof AI_LABELS;

type AiPhase = "idle" | "loading" | "streaming" | "done" | "error";

/** Converte texto puro da IA em HTML de parágrafos para o corpo da nota. */
function textToHtml(text: string): string {
  const escape = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return text
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => `<p>${escape(block).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

/* Ícones inline (SVGs copiados do mockup — offline-first, sem libs externas). */
const ICON_PROPS = {
  width: 17,
  height: 17,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

const AI_ICONS: Record<NoteAiAction, JSX.Element> = {
  corrigir: (
    <svg {...ICON_PROPS} aria-hidden="true">
      <path d="M20 6L9 17l-5-5" />
    </svg>
  ),
  resumir: (
    <svg {...ICON_PROPS} aria-hidden="true">
      <line x1="4" y1="6" x2="20" y2="6" />
      <line x1="4" y1="12" x2="14" y2="12" />
      <line x1="4" y1="18" x2="10" y2="18" />
    </svg>
  ),
  reescrever: (
    <svg {...ICON_PROPS} aria-hidden="true">
      <path d="M17 1l4 4-4 4" />
      <path d="M3 11V9a4 4 0 0 1 4-4h14" />
      <path d="M7 23l-4-4 4-4" />
      <path d="M21 13v2a4 4 0 0 1-4 4H3" />
    </svg>
  ),
};

const CHAT_ICON = (
  <svg {...ICON_PROPS} aria-hidden="true">
    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
  </svg>
);

/** Flag de "onboarding já visto" — abre o painel de modelos só na 1ª execução. */
const ONBOARDING_SEEN_KEY = "notas.onboarding.seen";

export default function App() {
  const [notes, setNotes] = useState<Note[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);

  // Estado da ação de IA em andamento (streaming token a token).
  const [aiAction, setAiAction] = useState<NoteAiAction | null>(null);
  const [aiPhase, setAiPhase] = useState<AiPhase>("idle");
  const [aiText, setAiText] = useState("");
  const [aiError, setAiError] = useState<string | null>(null);
  /** true quando o resultado exibido veio de uma geração cancelada (parcial). */
  const [aiPartial, setAiPartial] = useState(false);
  const [aiCopied, setAiCopied] = useState(false);
  const aiCleanupRef = useRef<(() => void) | null>(null);
  /** request_id da geração em andamento (de ai://start) — usado pelo Cancelar. */
  const aiRequestIdRef = useRef<string | null>(null);

  // Painel de modelos de IA: abre sozinho na primeira execução (onboarding)
  // e depois sob demanda pelo botão da toolbar.
  const [modelsOpen, setModelsOpen] = useState(
    () => !localStorage.getItem(ONBOARDING_SEEN_KEY),
  );
  const closeModels = () => {
    localStorage.setItem(ONBOARDING_SEEN_KEY, "1");
    setModelsOpen(false);
  };

  // Chat lateral com a nota (v0.5) — visível só com uma nota aberta.
  const [chatOpen, setChatOpen] = useState(false);

  // Preferências de aparência do editor: aplicadas como CSS vars e salvas
  // automaticamente a cada mudança.
  const [prefs, setPrefs] = useState<EditorPrefs>(loadPrefs);
  const [prefsOpen, setPrefsOpen] = useState(false);
  useEffect(() => {
    applyPrefs(prefs);
    savePrefs(prefs);
  }, [prefs]);

  const selected = notes.find((n) => n.id === selectedId) ?? null;
  const saveTimer = useRef<number | null>(null);

  // Carrega a lista de notas (ou resultados de busca) + grupos do backend.
  const refresh = useCallback(async (q: string) => {
    try {
      const [list, groupList] = await Promise.all([
        q.trim() ? searchNotes(q) : notesList(),
        groupsList(),
      ]);
      setNotes(list);
      setGroups(groupList);
      setError(null);
    } catch (e) {
      // Mostra a mensagem real do backend (Result<T, String>).
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    refresh("");
  }, [refresh]);

  const handleSearch = (q: string) => {
    setQuery(q);
    refresh(q);
  };

  const handleNew = async (groupId: number | null = null) => {
    try {
      const note = await notesCreate("Nova nota", "");
      if (groupId !== null) {
        await notesSetGroup(note.id, groupId);
        note.group_id = groupId;
      }
      setNotes((prev) => [note, ...prev]);
      setSelectedId(note.id);
      setError(null);
      refresh(query);
    } catch (e) {
      setError(String(e));
    }
  };

  // --- Grupos ---------------------------------------------------------------

  const handleCreateGroup = async () => {
    try {
      await groupsCreate("Novo grupo", randomGroupColor());
      refresh(query);
    } catch (e) {
      setError(String(e));
    }
  };

  const handleRenameGroup = async (g: Group, name: string) => {
    try {
      await groupsUpdate(g.id, name, g.color, g.icon);
      refresh(query);
    } catch (e) {
      setError(String(e));
    }
  };

  const handleRecolorGroup = async (g: Group) => {
    try {
      await groupsUpdate(g.id, g.name, nextGroupColor(g.color), g.icon);
      refresh(query);
    } catch (e) {
      setError(String(e));
    }
  };

  const handleDeleteGroup = async (g: Group) => {
    // Excluir grupo NÃO exclui notas (voltam para "Sem grupo") — ainda
    // assim, confirmação evita perda de organização por clique acidental.
    if (!window.confirm(`Excluir o grupo "${g.name}"? As notas dele voltam para "Sem grupo".`)) {
      return;
    }
    try {
      await groupsDelete(g.id);
      refresh(query);
    } catch (e) {
      setError(String(e));
    }
  };

  const handleMoveNote = async (noteId: number, groupId: number | null) => {
    try {
      await notesSetGroup(noteId, groupId);
      refresh(query);
    } catch (e) {
      setError(String(e));
    }
  };

  const handleDelete = async (id: number) => {
    try {
      await notesDelete(id);
      setNotes((prev) => prev.filter((n) => n.id !== id));
      if (selectedId === id) setSelectedId(null);
    } catch (e) {
      setError(String(e));
    }
  };

  // Salva com debounce enquanto o usuário digita (não bloqueia o editor).
  const handleEdit = (field: "title" | "body", value: string) => {
    if (!selected) return;
    const updated = { ...selected, [field]: value };
    setNotes((prev) => prev.map((n) => (n.id === updated.id ? updated : n)));
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(async () => {
      try {
        await notesUpdate(updated.id, updated.title, updated.body);
      } catch (e) {
        setError(String(e));
      }
    }, 400);
  };

  // Limpa os listeners de eventos de IA ao desmontar o app (não vazar handlers).
  useEffect(() => {
    return () => {
      aiCleanupRef.current?.();
    };
  }, []);

  // Ações de IA sobre a nota inteira, consumidas em streaming: os listeners
  // (`ai://start`/`ai://token`/`ai://done`/`ai://error`) são registrados antes
  // do `invoke`, então cada `chunk` de `ai://token` é aplicado incrementalmente
  // ao painel de IA. O editor continua livre para digitar/navegar enquanto
  // isso roda — nada aqui bloqueia a UI.
  // v0.2: IA sobre o texto selecionado (toolbar flutuante) e sobre o bloco
  // atual (slash commands `/corrigir`, `/resumir`, `/reescrever`,
  // `/melhorar`) foi movida para dentro do editor — ver src/editor/Editor.tsx
  // e src/editor/slashCommand.tsx. Os botões abaixo continuam agindo sobre a
  // NOTA INTEIRA (mantidos para o caso de uso "aplicar a tudo").
  const runAi = async (action: NoteAiAction) => {
    if (!selected) return;
    // Cancela um stream anterior ainda em andamento, se houver.
    aiCleanupRef.current?.();
    aiRequestIdRef.current = null;

    setAiAction(action);
    setAiPhase("loading"); // "Carregando modelo…" até o primeiro ai://start
    setAiText("");
    setAiError(null);
    setAiPartial(false);
    setAiCopied(false);

    const cleanup = await runAiStream(action, selected.body, {
      onStart: (e) => {
        aiRequestIdRef.current = e.request_id;
        setAiPhase("streaming");
      },
      onToken: (e) => setAiText((prev) => prev + e.chunk),
      onDone: (e) => {
        setAiText(e.text);
        setAiPhase("done");
        aiRequestIdRef.current = null;
      },
      onError: (e) => {
        setAiError(e.message);
        setAiPhase("error");
        aiRequestIdRef.current = null;
      },
      onCancelled: (e) => {
        aiRequestIdRef.current = null;
        if (e.text.trim()) {
          // Mantém o parcial com as mesmas opções (nunca jogar texto fora).
          setAiText(e.text);
          setAiPartial(true);
          setAiPhase("done");
        } else {
          closeAiPanel();
        }
      },
    });
    aiCleanupRef.current = cleanup;
  };

  const cancelAi = () => {
    const id = aiRequestIdRef.current;
    if (id) {
      // O backend emite ai://cancelled com o parcial; o handler acima decide.
      aiCancel(id).catch(() => closeAiPanel());
    } else {
      // Ainda em "Carregando modelo…" (sem request_id): só fecha a UI.
      closeAiPanel();
    }
  };

  const closeAiPanel = () => {
    aiCleanupRef.current?.();
    aiCleanupRef.current = null;
    aiRequestIdRef.current = null;
    setAiAction(null);
    setAiPhase("idle");
    setAiText("");
    setAiError(null);
    setAiPartial(false);
    setAiCopied(false);
  };

  /** Substitui o corpo da nota inteira pelo resultado da IA. */
  const applyAiReplace = () => {
    if (!selected || !aiText.trim()) return;
    handleEdit("body", textToHtml(aiText));
    closeAiPanel();
  };

  /** Insere o resultado ao fim da nota, preservando o texto original. */
  const applyAiAppend = () => {
    if (!selected || !aiText.trim()) return;
    handleEdit("body", selected.body + textToHtml(aiText));
    closeAiPanel();
  };

  const copyAiText = async () => {
    try {
      await navigator.clipboard.writeText(aiText);
      setAiCopied(true);
      window.setTimeout(() => setAiCopied(false), 1600);
    } catch {
      setAiError("Não foi possível copiar para a área de transferência.");
    }
  };

  const retryAi = () => {
    if (aiAction) runAi(aiAction);
  };

  const aiBusy = aiPhase === "loading" || aiPhase === "streaming";

  const chatVisible = chatOpen && selected !== null;

  // Atalhos globais: Ctrl+N nova nota, Ctrl+F busca, Esc fecha o painel/modal
  // mais "de cima". Sem lista de deps: re-registra a cada render para nunca
  // capturar estado velho (handler barato, um listener só).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (prefsOpen) setPrefsOpen(false);
        else if (modelsOpen) closeModels();
        else if (chatVisible) setChatOpen(false);
        else if (aiPhase !== "idle") (aiBusy ? cancelAi : closeAiPanel)();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "n") {
        e.preventDefault();
        handleNew(null);
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        document.getElementById("notas-search")?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className={chatVisible ? "app app--chat" : "app"}>
      <Sidebar
        notes={notes}
        groups={groups}
        selectedId={selectedId}
        query={query}
        onSearch={handleSearch}
        onSelect={setSelectedId}
        onNewNote={handleNew}
        onDeleteNote={handleDelete}
        onOpenModels={() => setModelsOpen(true)}
        onOpenPrefs={() => setPrefsOpen(true)}
        onCreateGroup={handleCreateGroup}
        onRenameGroup={handleRenameGroup}
        onRecolorGroup={handleRecolorGroup}
        onDeleteGroup={handleDeleteGroup}
        onMoveNote={handleMoveNote}
      />

      <main className="main">
        <div className="workspace">
          {error && (
            <div
              className="error-banner"
              role="alert"
              onClick={() => setError(null)}
              title="Clique para dispensar"
            >
              {error}
            </div>
          )}
          {selected ? (
            <>
              <input
                className="title-input"
                value={selected.title}
                onChange={(e) => handleEdit("title", e.target.value)}
                placeholder="Título"
              />
              <Editor
                content={selected.body}
                onChange={(html) => handleEdit("body", html)}
              />
            {aiPhase !== "idle" && (
              <div className="ai-panel" role="dialog" aria-label="Resultado da IA">
                <div className="ai-panel-header">
                  <strong>{aiAction ? AI_LABELS[aiAction] : ""}</strong>
                  {aiPhase === "loading" && (
                    <span className="ai-status">
                      <span className="led led-busy" />
                      Carregando modelo…
                    </span>
                  )}
                  {aiPhase === "streaming" && (
                    <span className="ai-status">
                      <span className="led led-busy" />
                      Gerando…
                    </span>
                  )}
                  {aiPhase === "done" && (
                    <span className="ai-status ai-status-done">
                      <span className="led led-done" />
                      {aiPartial ? "Cancelado — resultado parcial" : "Concluído"}
                    </span>
                  )}
                  {aiPhase === "error" && (
                    <span className="ai-status ai-status-error">
                      <span className="led led-error" />
                      Erro
                    </span>
                  )}
                  {aiBusy && (
                    <button className="ai-chip ai-chip-cancel" onClick={cancelAi}>
                      Cancelar
                    </button>
                  )}
                  <button
                    className="ai-close"
                    onClick={aiBusy ? cancelAi : closeAiPanel}
                    title={aiBusy ? "Cancelar e fechar" : "Fechar"}
                  >
                    ×
                  </button>
                </div>
                {aiPhase === "error" ? (
                  <>
                    <div className="ai-error">{aiError}</div>
                    <div className="ai-actions">
                      <button className="ai-chip" onClick={retryAi}>
                        Tentar novamente
                      </button>
                      <button className="ai-chip" onClick={closeAiPanel}>
                        Fechar
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="ai-text">
                      {aiText}
                      {aiPhase === "streaming" && (
                        <span className="ai-cursor">▍</span>
                      )}
                    </div>
                    {aiPhase === "done" && (
                      <div className="ai-actions">
                        <button className="ai-chip ai-chip-primary" onClick={applyAiReplace}>
                          Substituir nota
                        </button>
                        <button className="ai-chip" onClick={applyAiAppend}>
                          Inserir no fim
                        </button>
                        <button className="ai-chip" onClick={copyAiText}>
                          {aiCopied ? "Copiado ✓" : "Copiar"}
                        </button>
                        <button className="ai-chip" onClick={retryAi}>
                          Tentar novamente
                        </button>
                        <button className="ai-chip" onClick={closeAiPanel}>
                          Fechar
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
            </>
          ) : (
            <div className="placeholder">Selecione ou crie uma nota.</div>
          )}
        </div>

        {selected && (
          <div className="action-rail">
            {(Object.keys(AI_LABELS) as NoteAiAction[]).map((action) => (
              <button
                key={action}
                className="rail-btn"
                disabled={aiBusy}
                onClick={() => runAi(action)}
              >
                {AI_ICONS[action]}
                {AI_LABELS[action]}
              </button>
            ))}
            <div className="rail-divider" />
            <button
              className="rail-btn rail-btn-primary"
              onClick={() => setChatOpen((v) => !v)}
              title="Conversar com a IA usando esta nota como contexto"
            >
              {CHAT_ICON}
              {chatVisible ? "Fechar" : "Chat"}
            </button>
          </div>
        )}
      </main>

      {chatVisible && selected && (
        <ChatSidebar
          key={selected.id}
          noteTitle={selected.title}
          noteBody={selected.body}
          onClose={() => setChatOpen(false)}
        />
      )}

      {prefsOpen && (
        <PrefsPanel
          prefs={prefs}
          onChange={setPrefs}
          onClose={() => setPrefsOpen(false)}
        />
      )}

      {modelsOpen && <ModelsPanel onClose={closeModels} />}
    </div>
  );
}
