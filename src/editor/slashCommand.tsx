import { Extension } from "@tiptap/core";
import { ReactRenderer } from "@tiptap/react";
import Suggestion, { type SuggestionOptions } from "@tiptap/suggestion";
import tippy, { type Instance as TippyInstance } from "tippy.js";
import type { Editor, Range } from "@tiptap/core";
import type { AiAction } from "../ipc";
import SlashCommandList, {
  type SlashCommandListHandle,
} from "./SlashCommandList";

export interface SlashCommandItem {
  id: string;
  title: string;
  subtitle?: string;
  /** Comando estrutural puro (sem IA) — manipula o editor diretamente. */
  structural?: (editor: Editor, range: Range) => void;
  /** Comando de IA — resolvido via `aiRunner` (streaming, ver Editor.tsx). */
  aiAction?: AiAction;
  /** Parâmetro da ação de IA (idioma em `traduzir`, tom em `mudar_tom`). */
  aiParam?: string;
  /** Recurso ainda não implementado (fora de escopo desta fase). */
  todo?: string;
}

const STRUCTURAL_ITEMS: SlashCommandItem[] = [
  {
    id: "titulo",
    title: "/titulo",
    subtitle: "Título grande (H1)",
    structural: (editor, range) =>
      editor.chain().focus().deleteRange(range).setNode("heading", { level: 1 }).run(),
  },
  {
    id: "subtitulo",
    title: "/subtitulo",
    subtitle: "Subtítulo (H2)",
    structural: (editor, range) =>
      editor.chain().focus().deleteRange(range).setNode("heading", { level: 2 }).run(),
  },
  {
    id: "lista",
    title: "/lista",
    subtitle: "Lista com marcadores",
    structural: (editor, range) =>
      editor.chain().focus().deleteRange(range).toggleBulletList().run(),
  },
  {
    id: "checklist",
    title: "/checklist",
    subtitle: "Lista de tarefas",
    structural: (editor, range) =>
      editor.chain().focus().deleteRange(range).toggleTaskList().run(),
  },
  {
    id: "tabela",
    title: "/tabela",
    subtitle: "Tabela 3×3",
    structural: (editor, range) =>
      editor
        .chain()
        .focus()
        .deleteRange(range)
        .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
        .run(),
  },
  {
    id: "citacao",
    title: "/citacao",
    subtitle: "Bloco de citação",
    structural: (editor, range) =>
      editor.chain().focus().deleteRange(range).toggleBlockquote().run(),
  },
  {
    id: "codigo",
    title: "/codigo",
    subtitle: "Bloco de código",
    structural: (editor, range) =>
      editor.chain().focus().deleteRange(range).toggleCodeBlock().run(),
  },
];

const AI_ITEMS: SlashCommandItem[] = [
  { id: "corrigir", title: "/corrigir", subtitle: "IA corrige o bloco atual", aiAction: "corrigir" },
  { id: "resumir", title: "/resumir", subtitle: "IA resume o bloco atual", aiAction: "resumir" },
  { id: "reescrever", title: "/reescrever", subtitle: "IA reescreve o bloco atual", aiAction: "reescrever" },
  { id: "melhorar", title: "/melhorar", subtitle: "IA melhora o texto (reescrever)", aiAction: "reescrever" },
  { id: "traduzir", title: "/traduzir", subtitle: "IA traduz o bloco para inglês", aiAction: "traduzir", aiParam: "inglês" },
  { id: "traduzir-pt", title: "/traduzir-pt", subtitle: "IA traduz o bloco para português", aiAction: "traduzir", aiParam: "português" },
];

export const ALL_SLASH_ITEMS: SlashCommandItem[] = [
  ...STRUCTURAL_ITEMS,
  ...AI_ITEMS,
];

function filterItems(query: string): SlashCommandItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return ALL_SLASH_ITEMS;
  return ALL_SLASH_ITEMS.filter(
    (item) =>
      item.id.toLowerCase().includes(q) ||
      item.title.toLowerCase().includes(q.startsWith("/") ? q : `/${q}`),
  );
}

/** Chamado quando o usuário escolhe um item de IA ou um TODO no menu `/`. */
export type SlashAiHandler = (
  editor: Editor,
  range: Range,
  item: SlashCommandItem,
) => void;

/**
 * Cria a extensão do menu `/`. `aiHandlerRef` é um ref mutável mantido pelo
 * componente Editor — assim o `Suggestion` (criado uma única vez em
 * `useEditor`) sempre chama a versão mais recente do handler, com acesso ao
 * estado React atual (streaming em andamento, etc.).
 */
export function createSlashCommandExtension(
  aiHandlerRef: React.MutableRefObject<SlashAiHandler>,
) {
  return Extension.create({
    name: "slashCommand",

    addOptions() {
      return {
        suggestion: {
          char: "/",
          startOfLine: false,
          command: ({ editor, range, props }) => {
            const item = props as SlashCommandItem;
            if (item.structural) {
              item.structural(editor, range);
            } else if (item.aiAction || item.todo) {
              // O texto ainda não foi removido — o handler decide o que
              // fazer com o range (ex.: apagar o "/comando" antes de gerar).
              aiHandlerRef.current(editor, range, item);
            }
          },
          items: ({ query }: { query: string }) => filterItems(query),
          render: () => {
            let component: ReactRenderer<SlashCommandListHandle>;
            let popup: TippyInstance[];

            return {
              onStart: (props) => {
                component = new ReactRenderer(SlashCommandList, {
                  props,
                  editor: props.editor,
                });
                if (!props.clientRect) return;
                popup = tippy("body", {
                  getReferenceClientRect: props.clientRect as () => DOMRect,
                  appendTo: () => document.body,
                  content: component.element,
                  showOnCreate: true,
                  interactive: true,
                  trigger: "manual",
                  placement: "bottom-start",
                });
              },
              onUpdate: (props) => {
                component.updateProps(props);
                if (!props.clientRect) return;
                popup?.[0]?.setProps({
                  getReferenceClientRect: props.clientRect as () => DOMRect,
                });
              },
              onKeyDown: (props) => {
                if (props.event.key === "Escape") {
                  popup?.[0]?.hide();
                  return true;
                }
                return component.ref?.onKeyDown(props) ?? false;
              },
              onExit: () => {
                popup?.[0]?.destroy();
                component.destroy();
              },
            };
          },
        } satisfies Partial<SuggestionOptions<SlashCommandItem>>,
      };
    },

    addProseMirrorPlugins() {
      return [
        Suggestion({
          editor: this.editor,
          ...this.options.suggestion,
        }),
      ];
    },
  });
}
