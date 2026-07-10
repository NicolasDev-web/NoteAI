import { useEffect, useRef, useState } from "react";
import { ChatMessage, aiCancel, runAiChatStream } from "./ipc";

interface ChatSidebarProps {
  noteTitle: string;
  /** Corpo da nota como HTML (TipTap) — convertido para texto puro aqui. */
  noteBody: string;
  onClose: () => void;
}

type ChatPhase = "idle" | "loading" | "streaming" | "error";

/**
 * Converte o HTML do TipTap em texto puro para servir de contexto ao modelo
 * (o system prompt do chat é montado no core — ver `ai/prompt-templates/chat.txt`).
 * Fechamentos de bloco viram quebras de linha para preservar a estrutura.
 */
function htmlToText(html: string): string {
  const withBreaks = html.replace(
    /<(br|\/p|\/h[1-6]|\/li|\/blockquote|\/tr|\/pre)[^>]*>/gi,
    "\n",
  );
  const doc = new DOMParser().parseFromString(withBreaks, "text/html");
  return (doc.body.textContent ?? "").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Chat lateral com a nota como contexto (v0.5). Multi-turno: o histórico
 * inteiro vai ao backend a cada envio (`ai_chat`), que injeta a nota no
 * system prompt e responde em streaming pelos eventos `ai://*` com
 * `action: "chat"` — sem interferir nas ações inline do editor, que filtram
 * pelos próprios slugs.
 *
 * O App remonta este componente com `key={noteId}`, então a conversa zera ao
 * trocar de nota (o contexto injetado é sempre o da nota aberta).
 */
export default function ChatSidebar({ noteTitle, noteBody, onClose }: ChatSidebarProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [phase, setPhase] = useState<ChatPhase>("idle");
  const [streamText, setStreamText] = useState("");
  const [error, setError] = useState<string | null>(null);

  const cleanupRef = useRef<(() => void) | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const requestIdRef = useRef<string | null>(null);

  // Autoscroll para o fim a cada mensagem/token novo.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, streamText]);

  // Não vazar listeners do Tauri ao desmontar (troca de nota fecha o stream).
  useEffect(() => {
    return () => {
      cleanupRef.current?.();
    };
  }, []);

  const busy = phase === "loading" || phase === "streaming";
  const ledState = busy ? "busy" : phase === "error" ? "error" : "idle";

  const send = async () => {
    const content = draft.trim();
    if (!content || busy) return;

    const history: ChatMessage[] = [...messages, { role: "user", content }];
    setMessages(history);
    setDraft("");
    setPhase("loading");
    setStreamText("");
    setError(null);

    cleanupRef.current?.();
    requestIdRef.current = null;
    cleanupRef.current = await runAiChatStream(
      history,
      {
        onStart: (e) => {
          requestIdRef.current = e.request_id;
          setPhase("streaming");
        },
        onToken: (e) => setStreamText((prev) => prev + e.chunk),
        onDone: (e) => {
          requestIdRef.current = null;
          setMessages((prev) => [...prev, { role: "assistant", content: e.text }]);
          setStreamText("");
          setPhase("idle");
        },
        onError: (e) => {
          requestIdRef.current = null;
          setError(e.message);
          setPhase("error");
        },
        onCancelled: (e) => {
          requestIdRef.current = null;
          // Preserva o parcial como mensagem, marcado como interrompido.
          if (e.text.trim()) {
            setMessages((prev) => [
              ...prev,
              { role: "assistant", content: `${e.text} […]` },
            ]);
          }
          setStreamText("");
          setPhase("idle");
        },
      },
      noteTitle,
      htmlToText(noteBody),
    );
  };

  const cancel = () => {
    const id = requestIdRef.current;
    if (id) {
      aiCancel(id).catch(() => {
        setStreamText("");
        setPhase("idle");
      });
    } else {
      cleanupRef.current?.();
      setStreamText("");
      setPhase("idle");
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  };

  return (
    <aside className="chat-sidebar">
      <div className="chat-header">
        <span className={`led led-${ledState}`} />
        <strong>Chat com a nota</strong>
        <button className="ai-close" onClick={onClose} title="Fechar">
          ×
        </button>
      </div>

      <div className="chat-messages" ref={scrollRef}>
        {messages.length === 0 && phase === "idle" && (
          <div className="chat-hint">
            Converse sobre a nota aberta: peça um brainstorm, organização em
            tópicos ou tire dúvidas sobre o que você escreveu.
          </div>
        )}
        {messages.map((m, i) => (
          <div
            key={i}
            className={m.role === "user" ? "chat-msg chat-msg-user" : "chat-msg chat-msg-ai"}
          >
            {m.content}
          </div>
        ))}
        {phase === "loading" && (
          <div className="chat-msg chat-msg-ai chat-msg-pending">
            <span className="led led-busy" /> Carregando modelo…
          </div>
        )}
        {phase === "streaming" && (
          <div className="chat-msg chat-msg-ai">
            {streamText}
            <span className="ai-cursor">▍</span>
          </div>
        )}
        {phase === "error" && <div className="chat-msg chat-msg-error">{error}</div>}
      </div>

      <div className="chat-input-row">
        <textarea
          className="chat-input"
          rows={2}
          placeholder="Pergunte algo sobre a nota… (Enter envia)"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
        />
        {busy ? (
          <button className="btn" onClick={cancel} title="Parar a geração">
            Parar
          </button>
        ) : (
          <button className="btn" onClick={send} disabled={!draft.trim()}>
            Enviar
          </button>
        )}
      </div>
    </aside>
  );
}
