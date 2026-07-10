//! Ponto de entrada do core Tauri: inicializa o banco, gerencia o estado e
//! expõe os comandos IPC para o front-end.
//!
//! Divisão de trabalho por módulo (ver docs de arquitetura):
//!   db/     — conexão SQLite, WAL, migrations
//!   notes/  — CRUD de notas
//!   search/ — busca full-text (FTS5)
//!   ai/     — orquestração de prompts + sidecar llama-server (scaffold)

mod ai;
mod db;
mod groups;
mod models;
mod notes;
mod search;
mod state;

use notes::Note;
use state::AppState;
use tauri::Manager;

// --- Comandos: notas --------------------------------------------------------
// Toda função exposta retorna Result<T, String> — a mensagem chega direto ao
// usuário no front-end.

#[tauri::command]
fn notes_create(state: tauri::State<AppState>, title: String, body: String) -> Result<Note, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    notes::create(&conn, &title, &body).map_err(|e| e.to_string())
}

#[tauri::command]
fn notes_get(state: tauri::State<AppState>, id: i64) -> Result<Note, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    notes::get(&conn, id).map_err(|e| e.to_string())
}

#[tauri::command]
fn notes_list(state: tauri::State<AppState>) -> Result<Vec<Note>, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    notes::list(&conn).map_err(|e| e.to_string())
}

#[tauri::command]
fn notes_update(
    state: tauri::State<AppState>,
    id: i64,
    title: String,
    body: String,
) -> Result<Note, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    notes::update(&conn, id, &title, &body).map_err(|e| e.to_string())
}

#[tauri::command]
fn notes_delete(state: tauri::State<AppState>, id: i64) -> Result<(), String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    notes::delete(&conn, id).map_err(|e| e.to_string())
}

// --- Comandos: grupos de notas (v0.5) ----------------------------------------

#[tauri::command]
fn groups_create(
    state: tauri::State<AppState>,
    name: String,
    color: String,
    icon: String,
) -> Result<groups::Group, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    groups::create(&conn, &name, &color, &icon).map_err(|e| e.to_string())
}

#[tauri::command]
fn groups_list(state: tauri::State<AppState>) -> Result<Vec<groups::Group>, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    groups::list(&conn).map_err(|e| e.to_string())
}

#[tauri::command]
fn groups_update(
    state: tauri::State<AppState>,
    id: i64,
    name: String,
    color: String,
    icon: String,
) -> Result<groups::Group, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    groups::update(&conn, id, &name, &color, &icon).map_err(|e| e.to_string())
}

/// Exclui o grupo; as notas dele voltam para "Sem grupo" (não são excluídas).
#[tauri::command]
fn groups_delete(state: tauri::State<AppState>, id: i64) -> Result<(), String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    groups::delete(&conn, id).map_err(|e| e.to_string())
}

/// Move uma nota para um grupo (`group_id: null` = "Sem grupo").
#[tauri::command]
fn notes_set_group(
    state: tauri::State<AppState>,
    note_id: i64,
    group_id: Option<i64>,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    groups::set_note_group(&conn, note_id, group_id).map_err(|e| e.to_string())
}

// --- Comando: busca ---------------------------------------------------------

#[tauri::command]
fn search_notes(state: tauri::State<AppState>, query: String) -> Result<Vec<Note>, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    search::search(&conn, &query).map_err(|e| e.to_string())
}

// --- Comandos: IA -------------------------------------------------------
// Streaming real: cada comando sobe o sidecar sob demanda, chama o
// llama-server e emite eventos `ai://start|token|done|error` conforme a
// resposta chega, além de devolver o texto completo ao final (ver seção
// "Contrato IPC atualizado" na resposta da tarefa).

/// Comando único para todas as ações de IA (v0.5) — `action` é o slug da
/// ação (ver `ai::Action::slug`) e `param` o parâmetro opcional de ações
/// parametrizadas (idioma-alvo em `traduzir`, tom em `mudar_tom`). Substitui
/// os antigos `ai_corrigir`/`ai_resumir`/`ai_reescrever`, um por ação, que
/// não escalavam para as 18 ações do roadmap.
#[tauri::command]
async fn ai_run(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    action: String,
    text: String,
    param: Option<String>,
) -> Result<String, String> {
    let action = ai::Action::from_slug(&action)
        .ok_or_else(|| format!("Ação de IA desconhecida: {action}"))?;
    let sidecar = state.ai.clone();
    let cancels = state.ai_cancels.clone();
    let cache = state.ai_cache.clone();
    ai::run_action(&app, &sidecar, &cancels, &cache, action, text, param).await
}

/// Cancela uma geração em andamento pelo `request_id` (vindo do evento
/// `ai://start`). O stream correspondente emite `ai://cancelled` com o texto
/// parcial e a conexão com o llama-server é derrubada (a inferência para de
/// verdade, não só a UI).
#[tauri::command]
fn ai_cancel(state: tauri::State<'_, AppState>, request_id: String) -> Result<(), String> {
    state.ai_cancels.cancel(&request_id);
    Ok(())
}

/// Chat lateral (v0.5): recebe o histórico da conversa + título/conteúdo da
/// nota atual (texto puro, extraído no front-end) e responde em streaming
/// pelos mesmos eventos `ai://*`, com `action: "chat"`.
#[tauri::command]
async fn ai_chat(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    messages: Vec<ai::ChatMessage>,
    note_title: Option<String>,
    note_text: Option<String>,
) -> Result<String, String> {
    let sidecar = state.ai.clone();
    let cancels = state.ai_cancels.clone();
    ai::run_chat(&app, &sidecar, &cancels, messages, note_title, note_text).await
}

// --- Comandos: seleção de modelo por hardware (v0.2) -------------------------
// Só detecção + recomendação — download/troca de modelo pelo usuário fica
// para v0.8 (ver src/models/mod.rs).

#[tauri::command]
fn list_models() -> Result<Vec<models::ModelInfo>, String> {
    models::list_models()
}

#[tauri::command]
fn recommend_model() -> Result<models::ModelRecommendation, String> {
    models::recommend_model()
}

#[tauri::command]
fn system_info() -> Result<models::SystemInfo, String> {
    models::system_info()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            // Banco fica no diretório de dados do app (%APPDATA% no Windows).
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let db_path = dir.join("notas.db");
            let conn = db::open(&db_path)?;
            app.manage(AppState {
                db: std::sync::Mutex::new(conn),
                ai: ai::sidecar::SidecarManager::new(),
                ai_cancels: ai::CancelRegistry::default(),
                ai_cache: ai::ResponseCache::default(),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            notes_create,
            notes_get,
            notes_list,
            notes_update,
            notes_delete,
            notes_set_group,
            groups_create,
            groups_list,
            groups_update,
            groups_delete,
            search_notes,
            ai_run,
            ai_chat,
            ai_cancel,
            list_models,
            recommend_model,
            system_info,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            // Encerra o sidecar do llama-server ao sair do app, para não
            // deixar o processo (e a RAM do modelo) órfão.
            if let tauri::RunEvent::Exit = event {
                let state: tauri::State<AppState> = app_handle.state();
                state.ai.shutdown_blocking();
            }
        });
}
