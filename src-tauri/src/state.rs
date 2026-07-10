//! Estado global gerenciado pelo Tauri (compartilhado entre comandos IPC).

use rusqlite::Connection;
use std::sync::Mutex;

use crate::ai::sidecar::SidecarManager;
use crate::ai::{CancelRegistry, ResponseCache};

/// Uma única conexão protegida por Mutex é suficiente no MVP (uma janela).
/// TODO(v0.2): trocar por um pool (ex.: r2d2) quando houver múltiplas janelas.
pub struct AppState {
    pub db: Mutex<Connection>,
    /// Gerencia o ciclo de vida do sidecar `llama-server` (lazy load,
    /// health-check, auto-shutdown por ociosidade). Clonável/barato — ver
    /// `ai::sidecar::SidecarManager`.
    pub ai: SidecarManager,
    /// Pedidos de cancelamento pendentes por `request_id` (comando `ai_cancel`).
    pub ai_cancels: CancelRegistry,
    /// Cache LRU-simplificado de respostas das ações rápidas (não do chat).
    pub ai_cache: ResponseCache,
}
