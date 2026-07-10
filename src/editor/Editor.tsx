import { BubbleMenu, EditorContent, useEditor } from "@tiptap/react";
import type { Editor as TiptapEditor, Range } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import Table from "@tiptap/extension-table";
import TableRow from "@tiptap/extension-table-row";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";
import { useCallback, useEffect, useRef, useState } from "react";
import { AiAction, aiCancel, runAiStream } from "../ipc";
import { createSlashCommandExtension, type SlashCommandItem } from "./slashCommand";

interface EditorProps {
  /** Conteúdo inicial (HTML ou texto). */
  content: string;
  /** Chamado a cada mudança, com o conteúdo serializado como HTML. */
  onChange: (html: string) => void;
}

const AI_ACTION_LABELS: Record<AiAction, string> = {
  corrigir: "Corrigir",
  resumir: "Resumir",
  reescrever: "Reescrever",
  explicar: "Explicar",
  traduzir: "Traduzir",
  mudar_tom: "Mudar tom",
};

/** Ações do bubble menu que SUBSTITUEM a seleção pelo resultado. */
const REPLACE_ACTIONS: AiAction[] = ["corrigir", "resumir", "reescrever"];

/** Tons oferecidos pelo submenu "Mudar tom" (param da ação `mudar_tom`). */
const TONES = ["formal", "informal", "profissional", "amigável"] as const;

type InlineAiPhase = "idle" | "busy" | "done" | "error";

interface InlineAiOptions {
  /** Parâmetro da ação (idioma em `traduzir`, tom em `mudar_tom`). */
  param?: string;
  /**
   * Ação sugerida como primária no preview: inserir abaixo em vez de
   * substituir (usado por "Explicar", que não deve destruir o texto).
   */
  insertAfter?: boolean;
}

/** Tudo que é preciso para repetir a última geração inline (Tentar de novo). */
interface InlineRun {
  action: AiAction;
  options: InlineAiOptions;
  sourceText: string;
}

/**
 * Editor rich-text sobre TipTap (ProseMirror) com StarterKit + extensões de
 * estrutura (task list, tabela) e duas formas de descoberta da IA:
 *
 *  1. Toolbar de seleção flutuante (`BubbleMenu`) — corrigir/resumir/
 *     reescrever o texto selecionado, substituindo-o ao concluir.
 *  2. Slash commands (`/`) — comandos estruturais puros (sem IA) e atalhos
 *     de IA que operam sobre o bloco atual.
 *
 * Ambas as vias reutilizam `runAiStream` (mesmo contrato IPC das ações de
 * IA da nota inteira em App.tsx) e nunca bloqueiam o editor: o usuário
 * continua podendo digitar/navegar enquanto a IA gera em background. A
 * posição do texto-alvo é remapeada a cada transação (`editor.on("transaction")`)
 * para que edições concorrentes não corrompam a substituição final.
 */
export default function Editor({ content, onChange }: EditorProps) {
  // Estado da ação de IA disparada por seleção/slash (uma por vez).
  const [inlineAiAction, setInlineAiAction] = useState<AiAction | null>(null);
  const [inlineAiPhase, setInlineAiPhase] = useState<InlineAiPhase>("idle");
  const [inlineAiError, setInlineAiError] = useState<string | null>(null);
  // Resultado aguardando decisão do usuário (preview no bubble menu). O
  // texto original NUNCA é tocado até o usuário escolher Substituir/Inserir.
  const [inlineResult, setInlineResult] = useState<string | null>(null);
  const [inlinePartial, setInlinePartial] = useState(false);
  const [inlineCopied, setInlineCopied] = useState(false);

  // Submenu de tons do botão "Mudar tom" no bubble menu.
  const [toneMenuOpen, setToneMenuOpen] = useState(false);

  const aiCleanupRef = useRef<(() => void) | null>(null);
  // Range do texto-alvo (seleção ou bloco), remapeado a cada transação do
  // ProseMirror enquanto uma geração está em andamento OU aguardando decisão.
  const targetRangeRef = useRef<{ from: number; to: number } | null>(null);
  // request_id da geração em andamento (de ai://start) — usado pelo Cancelar.
  const requestIdRef = useRef<string | null>(null);
  // Última execução, para "Tentar de novo" com o MESMO texto-fonte.
  const lastRunRef = useRef<InlineRun | null>(null);

  const resetInlineAi = useCallback(() => {
    aiCleanupRef.current?.();
    aiCleanupRef.current = null;
    requestIdRef.current = null;
    targetRangeRef.current = null;
    setInlineAiAction(null);
    setInlineAiPhase("idle");
    setInlineAiError(null);
    setInlineResult(null);
    setInlinePartial(false);
    setInlineCopied(false);
  }, []);

  const runInlineAi = useCallback(
    (
      editor: TiptapEditor,
      action: AiAction,
      range: { from: number; to: number },
      options: InlineAiOptions = {},
    ) => {
      const text = editor.state.doc.textBetween(range.from, range.to, "\n");
      if (!text.trim()) return;

      aiCleanupRef.current?.();
      targetRangeRef.current = { ...range };
      requestIdRef.current = null;
      lastRunRef.current = { action, options, sourceText: text };
      setInlineAiAction(action);
      setInlineAiPhase("busy");
      setInlineAiError(null);
      setInlineResult(null);
      setInlinePartial(false);
      setInlineCopied(false);

      runAiStream(
        action,
        text,
        {
          onStart: (e) => {
            requestIdRef.current = e.request_id;
          },
          onDone: (e) => {
            requestIdRef.current = null;
            if (!e.text.trim()) {
              setInlineAiError("A IA devolveu uma resposta vazia.");
              setInlineAiPhase("error");
              return;
            }
            // Preview: o usuário decide o que fazer com o resultado.
            setInlineResult(e.text);
            setInlineAiPhase("done");
          },
          onError: (e) => {
            requestIdRef.current = null;
            setInlineAiError(e.message);
            setInlineAiPhase("error");
          },
          onCancelled: (e) => {
            requestIdRef.current = null;
            if (e.text.trim()) {
              setInlineResult(e.text);
              setInlinePartial(true);
              setInlineAiPhase("done");
            } else {
              resetInlineAi();
            }
          },
        },
        options.param,
      ).then((cleanup) => {
        aiCleanupRef.current = cleanup;
      });
    },
    [resetInlineAi],
  );

  const cancelInlineAi = useCallback(() => {
    const id = requestIdRef.current;
    if (id) {
      aiCancel(id).catch(() => resetInlineAi());
    } else {
      resetInlineAi();
    }
  }, [resetInlineAi]);

  // Handler chamado pelo menu `/` para itens de IA/TODO. Mantido em ref
  // (ver slashCommand.tsx) para que a extensão — criada uma única vez —
  // sempre veja a versão mais recente com o estado React atual.
  const slashAiHandlerRef = useRef((editor: TiptapEditor, range: Range, item: SlashCommandItem) => {
    if (item.todo) {
      editor.chain().focus().deleteRange(range).run();
      window.alert(item.todo);
      return;
    }
    if (item.aiAction) {
      // Remove o "/comando" digitado e usa o bloco de texto restante no
      // parágrafo atual (ou a nota inteira, se o bloco ficar vazio) como
      // entrada da IA.
      editor.chain().focus().deleteRange(range).run();
      const { $from } = editor.state.selection;
      const blockStart = $from.start();
      const blockEnd = $from.end();
      let from = blockStart;
      let to = blockEnd;
      if (blockEnd <= blockStart) {
        from = 0;
        to = editor.state.doc.content.size;
      }
      runInlineAi(editor, item.aiAction, { from, to }, { param: item.aiParam });
    }
  });

  const slashExtension = useRef(createSlashCommandExtension(slashAiHandlerRef)).current;

  const editor = useEditor({
    extensions: [
      StarterKit,
      TaskList,
      TaskItem.configure({ nested: true }),
      Table.configure({ resizable: true }),
      TableRow,
      TableHeader,
      TableCell,
      slashExtension,
    ],
    content,
    onUpdate: ({ editor }) => onChange(editor.getHTML()),
  });

  // Remapeia o range-alvo a cada transação para acompanhar edições feitas
  // enquanto a IA ainda está gerando (o editor nunca é bloqueado/travado).
  useEffect(() => {
    if (!editor) return;
    const handler = ({ transaction }: { transaction: { docChanged: boolean; mapping: { map: (pos: number) => number } } }) => {
      if (targetRangeRef.current && transaction.docChanged) {
        targetRangeRef.current = {
          from: transaction.mapping.map(targetRangeRef.current.from),
          to: transaction.mapping.map(targetRangeRef.current.to),
        };
      }
    };
    editor.on("transaction", handler);
    return () => {
      editor.off("transaction", handler);
    };
  }, [editor]);

  // Recarrega o conteúdo quando a nota selecionada muda por fora do editor.
  useEffect(() => {
    if (editor && content !== editor.getHTML()) {
      editor.commands.setContent(content, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content]);

  // Limpa listeners de IA ao desmontar (não vazar handlers do Tauri).
  useEffect(() => {
    return () => {
      aiCleanupRef.current?.();
    };
  }, []);

  const runSelectionAi = (action: AiAction, options: InlineAiOptions = {}) => {
    if (!editor) return;
    setToneMenuOpen(false);
    const { from, to } = editor.state.selection;
    runInlineAi(editor, action, { from, to }, options);
  };

  /** Substitui o texto-alvo (range remapeado) pelo resultado do preview. */
  const applyInlineReplace = () => {
    const target = targetRangeRef.current;
    if (editor && target && inlineResult) {
      editor
        .chain()
        .focus()
        .insertContentAt({ from: target.from, to: target.to }, inlineResult)
        .run();
    }
    resetInlineAi();
  };

  /** Insere o resultado como citação logo após o texto-alvo (preserva o original). */
  const applyInlineInsertAfter = () => {
    const target = targetRangeRef.current;
    if (editor && target && inlineResult) {
      const paragraphs = inlineResult
        .split(/\n+/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => ({
          type: "paragraph",
          content: [{ type: "text", text: line }],
        }));
      editor
        .chain()
        .focus()
        .insertContentAt(target.to, {
          type: "blockquote",
          content: paragraphs.length ? paragraphs : [{ type: "paragraph" }],
        })
        .run();
    }
    resetInlineAi();
  };

  const copyInlineResult = async () => {
    if (!inlineResult) return;
    try {
      await navigator.clipboard.writeText(inlineResult);
      setInlineCopied(true);
      window.setTimeout(() => setInlineCopied(false), 1600);
    } catch {
      /* clipboard indisponível: sem feedback, o botão simplesmente não confirma */
    }
  };

  /** Repete a última geração com o mesmo texto-fonte e range remapeado. */
  const retryInlineAi = () => {
    const last = lastRunRef.current;
    const target = targetRangeRef.current;
    if (!editor || !last || !target) {
      resetInlineAi();
      return;
    }
    runInlineAi(editor, last.action, target, last.options);
  };

  const inlineAiBusy = inlineAiPhase === "busy";

  return (
    <div className="editor-wrap">
      {editor && (
        <BubbleMenu
          editor={editor}
          tippyOptions={{ duration: 100, maxWidth: 460 }}
          shouldShow={({ state }) => {
            const { from, to } = state.selection;
            // Mantém o menu visível durante a geração, no preview do
            // resultado e em erro — mesmo com a seleção colapsada.
            if (inlineAiBusy || inlineAiPhase === "done" || inlineAiPhase === "error") {
              return true;
            }
            return from !== to;
          }}
        >
          <div
            className={
              inlineAiPhase === "done"
                ? "selection-toolbar selection-toolbar-preview"
                : "selection-toolbar"
            }
          >
            {inlineAiPhase === "error" ? (
              <>
                <span className="selection-toolbar-error" title={inlineAiError ?? ""}>
                  Erro: {inlineAiError}
                </span>
                <button type="button" className="selection-toolbar-btn" onClick={retryInlineAi}>
                  Tentar de novo
                </button>
                <button type="button" className="selection-toolbar-btn" onClick={resetInlineAi}>
                  Fechar
                </button>
              </>
            ) : inlineAiPhase === "done" && inlineResult ? (
              <div className="inline-preview">
                <div className="inline-preview-header">
                  <span className="led led-done" />
                  <strong>
                    {inlineAiAction ? AI_ACTION_LABELS[inlineAiAction] : "IA"}
                  </strong>
                  {inlinePartial && (
                    <span className="inline-preview-partial">parcial</span>
                  )}
                </div>
                <div className="inline-preview-text">{inlineResult}</div>
                <div className="inline-preview-actions">
                  {lastRunRef.current?.options.insertAfter ? (
                    <>
                      <button type="button" className="selection-toolbar-btn selection-toolbar-btn-primary" onClick={applyInlineInsertAfter}>
                        Inserir abaixo
                      </button>
                      <button type="button" className="selection-toolbar-btn" onClick={applyInlineReplace}>
                        Substituir
                      </button>
                    </>
                  ) : (
                    <>
                      <button type="button" className="selection-toolbar-btn selection-toolbar-btn-primary" onClick={applyInlineReplace}>
                        Substituir
                      </button>
                      <button type="button" className="selection-toolbar-btn" onClick={applyInlineInsertAfter}>
                        Inserir abaixo
                      </button>
                    </>
                  )}
                  <button type="button" className="selection-toolbar-btn" onClick={copyInlineResult}>
                    {inlineCopied ? "Copiado ✓" : "Copiar"}
                  </button>
                  <button type="button" className="selection-toolbar-btn" onClick={retryInlineAi}>
                    Tentar de novo
                  </button>
                  <button type="button" className="selection-toolbar-btn" onClick={resetInlineAi}>
                    Fechar
                  </button>
                </div>
              </div>
            ) : inlineAiBusy ? (
              <>
                <span className="selection-toolbar-status">
                  <span className="led led-busy" />
                  Gerando{inlineAiAction ? ` (${AI_ACTION_LABELS[inlineAiAction]})` : ""}…
                </span>
                <button type="button" className="selection-toolbar-btn" onClick={cancelInlineAi}>
                  Cancelar
                </button>
              </>
            ) : toneMenuOpen ? (
              <>
                {TONES.map((tone) => (
                  <button
                    key={tone}
                    type="button"
                    className="selection-toolbar-btn"
                    onClick={() => runSelectionAi("mudar_tom", { param: tone })}
                  >
                    {tone[0].toUpperCase() + tone.slice(1)}
                  </button>
                ))}
                <button
                  type="button"
                  className="selection-toolbar-btn"
                  onClick={() => setToneMenuOpen(false)}
                  title="Voltar"
                >
                  ←
                </button>
              </>
            ) : (
              <>
                {REPLACE_ACTIONS.map((action) => (
                  <button
                    key={action}
                    type="button"
                    className="selection-toolbar-btn"
                    onClick={() => runSelectionAi(action)}
                  >
                    {AI_ACTION_LABELS[action]}
                  </button>
                ))}
                <button
                  type="button"
                  className="selection-toolbar-btn"
                  onClick={() => setToneMenuOpen(true)}
                  title="Reescrever a seleção em outro tom"
                >
                  Mudar tom
                </button>
                <button
                  type="button"
                  className="selection-toolbar-btn"
                  onClick={() => runSelectionAi("explicar", { insertAfter: true })}
                  title="Insere a explicação como citação abaixo da seleção"
                >
                  Explicar
                </button>
              </>
            )}
          </div>
        </BubbleMenu>
      )}
      <EditorContent editor={editor} className="editor" />
    </div>
  );
}
