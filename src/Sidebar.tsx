import { useEffect, useRef, useState } from "react";
import { Group, Note } from "./ipc";

/** Paleta de cores dos grupos — clicar no ponto de cor avança para a próxima. */
const GROUP_COLORS = [
  "#c9a15a",
  "#e0796b",
  "#7ba05b",
  "#5b8aa0",
  "#9b6bb3",
  "#b3596b",
  "#5bb39b",
  "#8a8a5b",
];

export function nextGroupColor(current: string): string {
  const i = GROUP_COLORS.indexOf(current);
  return GROUP_COLORS[(i + 1) % GROUP_COLORS.length];
}

export function randomGroupColor(): string {
  return GROUP_COLORS[Math.floor(Math.random() * GROUP_COLORS.length)];
}

const COLLAPSED_KEY = "notas.groups.collapsed";

function loadCollapsed(): Set<number> {
  try {
    const raw = localStorage.getItem(COLLAPSED_KEY);
    return new Set(raw ? (JSON.parse(raw) as number[]) : []);
  } catch {
    return new Set();
  }
}

interface SidebarProps {
  notes: Note[];
  groups: Group[];
  selectedId: number | null;
  query: string;
  onSearch: (q: string) => void;
  onSelect: (id: number) => void;
  onNewNote: (groupId: number | null) => void;
  onDeleteNote: (id: number) => void;
  onOpenModels: () => void;
  onOpenPrefs: () => void;
  onCreateGroup: () => void;
  onRenameGroup: (g: Group, name: string) => void;
  onRecolorGroup: (g: Group) => void;
  onDeleteGroup: (g: Group) => void;
  onMoveNote: (noteId: number, groupId: number | null) => void;
}

const GEAR_ICON = (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </svg>
);

const PLUS_ICON = (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
    <path d="M12 5v14M5 12h14" />
  </svg>
);

/**
 * Sidebar com grupos de notas (v0.5): seções colapsáveis por grupo, renomear
 * inline (duplo clique), cor rotativa (clique no ponto), excluir (notas
 * voltam para "Sem grupo") e drag-and-drop de notas entre grupos. Durante uma
 * busca, a lista fica plana (resultados ranqueados > estrutura).
 */
export default function Sidebar({
  notes,
  groups,
  selectedId,
  query,
  onSearch,
  onSelect,
  onNewNote,
  onDeleteNote,
  onOpenModels,
  onOpenPrefs,
  onCreateGroup,
  onRenameGroup,
  onRecolorGroup,
  onDeleteGroup,
  onMoveNote,
}: SidebarProps) {
  const [collapsed, setCollapsed] = useState<Set<number>>(loadCollapsed);
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  /** Grupo atualmente sob um drag de nota (-1 = "Sem grupo"). */
  const [dropTarget, setDropTarget] = useState<number | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed]));
  }, [collapsed]);

  useEffect(() => {
    if (renamingId !== null) renameInputRef.current?.select();
  }, [renamingId]);

  const toggleCollapsed = (id: number) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const startRename = (g: Group) => {
    setRenamingId(g.id);
    setRenameDraft(g.name);
  };

  const commitRename = (g: Group) => {
    const name = renameDraft.trim();
    setRenamingId(null);
    if (name && name !== g.name) onRenameGroup(g, name);
  };

  const searching = query.trim().length > 0;

  const noteItem = (n: Note) => (
    <li
      key={n.id}
      className={n.id === selectedId ? "note-item active" : "note-item"}
      draggable={!searching}
      onDragStart={(e) => {
        e.dataTransfer.setData("text/x-notas-note", String(n.id));
        e.dataTransfer.effectAllowed = "move";
      }}
      onClick={() => onSelect(n.id)}
    >
      <span className="note-title">{n.title || "Sem título"}</span>
      <button
        className="note-del"
        onClick={(e) => {
          e.stopPropagation();
          onDeleteNote(n.id);
        }}
        title="Excluir nota"
      >
        ×
      </button>
    </li>
  );

  /** Handlers de drop compartilhados por seção (header + lista). */
  const dropProps = (groupId: number | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (e.dataTransfer.types.includes("text/x-notas-note")) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setDropTarget(groupId ?? -1);
      }
    },
    onDragLeave: () => setDropTarget(null),
    onDrop: (e: React.DragEvent) => {
      const raw = e.dataTransfer.getData("text/x-notas-note");
      setDropTarget(null);
      if (!raw) return;
      e.preventDefault();
      onMoveNote(Number(raw), groupId);
    },
  });

  const section = (g: Group | null) => {
    const id = g?.id ?? null;
    const sectionNotes = notes.filter((n) => n.group_id === id);
    const isCollapsed = g ? collapsed.has(g.id) : false;
    const isDropTarget = dropTarget === (id ?? -1);
    // "Sem grupo" só aparece se tiver notas ou se não existir nenhum grupo.
    if (!g && sectionNotes.length === 0 && groups.length > 0) return null;

    return (
      <section
        key={id ?? "ungrouped"}
        className={isDropTarget ? "group-section group-drop" : "group-section"}
        {...dropProps(id)}
      >
        <div className="group-header">
          {g ? (
            <>
              <button
                className="group-chevron"
                onClick={() => toggleCollapsed(g.id)}
                title={isCollapsed ? "Expandir" : "Recolher"}
                aria-expanded={!isCollapsed}
              >
                {isCollapsed ? "▸" : "▾"}
              </button>
              <button
                className="group-dot"
                style={{ background: g.color }}
                onClick={() => onRecolorGroup(g)}
                title="Mudar cor"
              />
              {g.icon && <span className="group-icon">{g.icon}</span>}
              {renamingId === g.id ? (
                <input
                  ref={renameInputRef}
                  className="group-rename"
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onBlur={() => commitRename(g)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitRename(g);
                    if (e.key === "Escape") setRenamingId(null);
                  }}
                />
              ) : (
                <span
                  className="group-name"
                  onDoubleClick={() => startRename(g)}
                  title="Duplo clique para renomear"
                >
                  {g.name}
                </span>
              )}
              <span className="group-count">{sectionNotes.length}</span>
              <span className="group-actions">
                <button
                  className="group-action-btn"
                  onClick={() => onNewNote(g.id)}
                  title="Nova nota neste grupo"
                >
                  +
                </button>
                <button
                  className="group-action-btn"
                  onClick={() => startRename(g)}
                  title="Renomear grupo"
                >
                  ✎
                </button>
                <button
                  className="group-action-btn"
                  onClick={() => onDeleteGroup(g)}
                  title="Excluir grupo (as notas ficam em 'Sem grupo')"
                >
                  ×
                </button>
              </span>
            </>
          ) : (
            <>
              <span className="group-chevron group-chevron-static">▾</span>
              <span className="group-name group-name-muted">Sem grupo</span>
              <span className="group-count">{sectionNotes.length}</span>
            </>
          )}
        </div>
        {!isCollapsed && (
          <ul className="note-list">
            {sectionNotes.map(noteItem)}
            {sectionNotes.length === 0 && (
              <li className="empty empty-drop">Arraste notas para cá</li>
            )}
          </ul>
        )}
      </section>
    );
  };

  return (
    <aside className="sidebar">
      <div className="brand">
        <h1 className="brand-name">Notas</h1>
        <span className="brand-tag" title="A IA roda inteiramente na sua máquina">
          IA local
        </span>
      </div>
      <div className="sidebar-header">
        <input
          id="notas-search"
          className="search"
          placeholder="Buscar… (Ctrl+F)"
          value={query}
          onChange={(e) => onSearch(e.target.value)}
        />
        <button
          className="icon-btn"
          onClick={onOpenPrefs}
          title="Aparência do editor (fonte, tamanho, tema de leitura)"
        >
          Aa
        </button>
        <button
          className="icon-btn"
          onClick={onOpenModels}
          title="Modelos de IA e hardware detectado"
        >
          {GEAR_ICON}
        </button>
      </div>
      <div className="sidebar-actions">
        <button className="new-note-btn" onClick={() => onNewNote(null)}>
          {PLUS_ICON}
          Nova nota
        </button>
        <button
          className="new-group-btn"
          onClick={onCreateGroup}
          title="Criar grupo de notas"
        >
          + Grupo
        </button>
      </div>

      <div className="sidebar-scroll">
        {searching ? (
          <ul className="note-list">
            {notes.map(noteItem)}
            {notes.length === 0 && <li className="empty">Nenhum resultado.</li>}
          </ul>
        ) : (
          <>
            {groups.map((g) => section(g))}
            {section(null)}
            {notes.length === 0 && groups.length === 0 && (
              <p className="empty">Nenhuma nota ainda. Crie a primeira!</p>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
