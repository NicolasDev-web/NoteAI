/**
 * Contrato IPC com o core Rust.
 *
 * Estes tipos e wrappers são a ÚNICA fronteira entre o front-end e o backend.
 * Mantenha-os em sincronia com as structs Rust em `src-tauri/src/`.
 *
 * TODO(rust-core-agent): substituir por bindings gerados via ts-rs para eliminar
 * a manutenção manual deste arquivo (ver regras técnicas do agente).
 */
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/** Espelha `notes::Note` no Rust. Timestamps em Unix milissegundos. */
export interface Note {
  id: number;
  title: string;
  body: string;
  /** Grupo da nota (null = "Sem grupo"). */
  group_id: number | null;
  created_at: number;
  updated_at: number;
}

/** Espelha `groups::Group` no Rust. */
export interface Group {
  id: number;
  name: string;
  color: string;
  icon: string;
  position: number;
  note_count: number;
  created_at: number;
  updated_at: number;
}

// --- Notas (CRUD) — implementado no core -----------------------------------

export const notesList = (): Promise<Note[]> => invoke("notes_list");

export const notesGet = (id: number): Promise<Note> =>
  invoke("notes_get", { id });

export const notesCreate = (title: string, body: string): Promise<Note> =>
  invoke("notes_create", { title, body });

export const notesUpdate = (
  id: number,
  title: string,
  body: string,
): Promise<Note> => invoke("notes_update", { id, title, body });

export const notesDelete = (id: number): Promise<void> =>
  invoke("notes_delete", { id });

// --- Grupos de notas (v0.5) --------------------------------------------------

export const groupsList = (): Promise<Group[]> => invoke("groups_list");

export const groupsCreate = (
  name: string,
  color: string,
  icon = "",
): Promise<Group> => invoke("groups_create", { name, color, icon });

export const groupsUpdate = (
  id: number,
  name: string,
  color: string,
  icon = "",
): Promise<Group> => invoke("groups_update", { id, name, color, icon });

/** Exclui o grupo; as notas dele voltam para "Sem grupo". */
export const groupsDelete = (id: number): Promise<void> =>
  invoke("groups_delete", { id });

/** Move uma nota para um grupo (`null` = "Sem grupo"). */
export const notesSetGroup = (
  noteId: number,
  groupId: number | null,
): Promise<void> => invoke("notes_set_group", { noteId, groupId });

// --- Busca full-text (FTS5) — STUB no core -----------------------------------

export const searchNotes = (query: string): Promise<Note[]> =>
  invoke("search_notes", { query });

// --- Modelos de IA / hardware (v0.2 no core, UI de onboarding em v0.5) ------
// Espelham as structs de `src-tauri/src/models/mod.rs` (JSON snake_case).

/** Espelha `models::ModelInfo` — uma entrada do `ai/models-registry.json`. */
export interface ModelInfo {
  id: string;
  name: string;
  license: string;
  quantization: string;
  min_ram_mb: number;
  file: string;
  url: string;
  note: string;
  recommended: boolean;
}

/** Espelha `models::ModelRecommendation`. */
export interface ModelRecommendation {
  model_id: string;
  reason: string;
  detected_ram_total_mb: number;
  detected_ram_available_mb: number;
  gpu_detected: boolean;
}

/** Espelha `models::SystemInfo`. */
export interface SystemInfo {
  ram_total_mb: number;
  ram_available_mb: number;
  gpu_detected: boolean;
}

export const listModels = (): Promise<ModelInfo[]> => invoke("list_models");

export const recommendModel = (): Promise<ModelRecommendation> =>
  invoke("recommend_model");

export const systemInfo = (): Promise<SystemInfo> => invoke("system_info");

// --- Ações de IA — streaming via eventos do Tauri ---------------------------
// O `invoke` abaixo resolve com o texto completo, mas o backend emite eventos
// `ai://start` / `ai://token` / `ai://done` / `ai://error` durante a geração
// (o sidecar `llama-server` sobe sob demanda, então a primeira chamada pode
// demorar alguns segundos até o primeiro `ai://start`). Use `runAiStream`
// abaixo em vez de chamar estas funções diretamente, para consumir o stream.

export type AiAction =
  | "corrigir"
  | "resumir"
  | "reescrever"
  | "explicar"
  | "traduzir"
  | "mudar_tom";

/**
 * Comando IPC único para todas as ações de IA (espelha `ai_run` no Rust).
 * `param` é o parâmetro de ações parametrizadas: idioma-alvo em `traduzir`
 * (default "inglês" no backend), tom em `mudar_tom` (default "formal").
 */
export const aiRun = (
  action: AiAction,
  text: string,
  param?: string,
): Promise<string> => invoke("ai_run", { action, text, param: param ?? null });

/** Payloads exatos dos eventos emitidos pelo core Rust durante a geração. */
export interface AiStartEvent {
  request_id: string;
  action: string;
}
export interface AiTokenEvent {
  request_id: string;
  action: string;
  chunk: string;
}
export interface AiDoneEvent {
  request_id: string;
  action: string;
  text: string;
}
export interface AiErrorEvent {
  request_id: string;
  action: string;
  message: string;
}
export interface AiCancelledEvent {
  request_id: string;
  action: string;
  /** Texto parcial gerado até o momento do cancelamento (pode ser vazio). */
  text: string;
}

export interface AiStreamHandlers {
  /** Geração começou (modelo já carregado / primeiro token a caminho). */
  onStart?: (e: AiStartEvent) => void;
  /** Um novo pedaço de texto chegou — faça append incremental. */
  onToken?: (e: AiTokenEvent) => void;
  /** Texto final completo. */
  onDone?: (e: AiDoneEvent) => void;
  /** Erro real do backend (ex.: sidecar/modelo ausente) — mostre `message`. */
  onError?: (e: AiErrorEvent) => void;
  /** Geração interrompida via `aiCancel` — `text` traz o parcial gerado. */
  onCancelled?: (e: AiCancelledEvent) => void;
}

/**
 * Cancela uma geração em andamento pelo `request_id` recebido em
 * `ai://start`. O backend derruba a conexão com o llama-server (a inferência
 * para de verdade) e emite `ai://cancelled` com o texto parcial.
 */
export const aiCancel = (requestId: string): Promise<void> =>
  invoke("ai_cancel", { requestId });

/**
 * Dispara uma ação de IA (qualquer `AiAction`) e consome o streaming via
 * eventos do Tauri. Registra os listeners ANTES de invocar o comando para
 * não perder o primeiro `ai://start`.
 *
 * Nesta fase o app roda no máximo uma ação de IA por vez (os botões ficam
 * desabilitados durante a geração — ver App.tsx), então não é necessário
 * filtrar múltiplos `request_id` concorrentes.
 * TODO(v0.2): correlacionar por `request_id` se permitir ações concorrentes.
 *
 * Retorna uma função de cleanup (unlisten) — chame-a ao desmontar/cancelar
 * para não vazar handlers. Os listeners também se auto-removem em
 * `ai://done` / `ai://error`.
 */
export async function runAiStream(
  action: AiAction,
  text: string,
  handlers: AiStreamHandlers,
  param?: string,
): Promise<() => void> {
  return streamViaEvents(action, handlers, () => aiRun(action, text, param));
}

// --- Chat lateral (v0.5) -----------------------------------------------------

/** Uma mensagem do histórico do chat (espelha `ai::ChatMessage` no Rust). */
export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export const aiChat = (
  messages: ChatMessage[],
  noteTitle?: string,
  noteText?: string,
): Promise<string> =>
  invoke("ai_chat", {
    messages,
    noteTitle: noteTitle ?? null,
    noteText: noteText ?? null,
  });

/**
 * Dispara um turno do chat lateral (histórico completo + nota como contexto)
 * e consome o streaming pelos mesmos eventos `ai://*` (action `"chat"`).
 */
export async function runAiChatStream(
  messages: ChatMessage[],
  handlers: AiStreamHandlers,
  noteTitle?: string,
  noteText?: string,
): Promise<() => void> {
  return streamViaEvents("chat", handlers, () =>
    aiChat(messages, noteTitle, noteText),
  );
}

/**
 * Núcleo comum do consumo de streaming: registra os listeners `ai://*`
 * ANTES de invocar o comando (para não perder o primeiro `ai://start`) e
 * filtra por `action` — chat lateral e ações inline podem coexistir sem um
 * receber os tokens do outro.
 */
async function streamViaEvents(
  action: string,
  handlers: AiStreamHandlers,
  invokeCommand: () => Promise<string>,
): Promise<() => void> {
  const unlistens: UnlistenFn[] = [];
  const cleanup = () => unlistens.splice(0).forEach((u) => u());

  unlistens.push(
    await listen<AiStartEvent>("ai://start", (e) => {
      if (e.payload.action === action) handlers.onStart?.(e.payload);
    }),
  );
  unlistens.push(
    await listen<AiTokenEvent>("ai://token", (e) => {
      if (e.payload.action === action) handlers.onToken?.(e.payload);
    }),
  );
  unlistens.push(
    await listen<AiDoneEvent>("ai://done", (e) => {
      if (e.payload.action !== action) return;
      handlers.onDone?.(e.payload);
      cleanup();
    }),
  );
  unlistens.push(
    await listen<AiErrorEvent>("ai://error", (e) => {
      if (e.payload.action !== action) return;
      handlers.onError?.(e.payload);
      cleanup();
    }),
  );
  unlistens.push(
    await listen<AiCancelledEvent>("ai://cancelled", (e) => {
      if (e.payload.action !== action) return;
      handlers.onCancelled?.(e.payload);
      cleanup();
    }),
  );

  // Dispara o comando depois que os listeners já estão registrados. Se o
  // `invoke` rejeitar sem um `ai://error` correspondente (ex.: comando
  // inexistente), tratamos como erro também.
  invokeCommand().catch((e) => {
    handlers.onError?.({ request_id: "", action, message: String(e) });
    cleanup();
  });

  return cleanup;
}
