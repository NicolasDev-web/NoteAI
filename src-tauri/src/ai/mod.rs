//! Camada de IA local: orquestração de prompts + ciclo de vida do sidecar
//! `llama-server` (llama.cpp).
//!
//! `run_action` sobe o sidecar sob demanda (lazy load), chama o
//! llama-server em 127.0.0.1 via `/v1/chat/completions` (`stream: true`,
//! SSE) e repassa cada pedaço de texto ao front-end via eventos do Tauri em
//! tempo real — nunca aguarda a resposta inteira antes de começar a
//! notificar a UI. Ver a seção "Contrato IPC" documentada pelo
//! rust-core-agent para os nomes de evento e o shape dos payloads.

pub mod orchestrator;
pub mod sidecar;
pub mod sse;

use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use sidecar::SidecarManager;
use sse::SseEvent;

// --- Cancelamento -------------------------------------------------------------

/// Registro de pedidos de cancelamento por `request_id`. O comando IPC
/// `ai_cancel` insere aqui; o loop de streaming checa a cada chunk e, se o
/// pedido foi cancelado, derruba a conexão HTTP (o llama-server aborta a
/// geração quando o cliente desconecta — para de queimar CPU de verdade,
/// não só de atualizar a UI).
#[derive(Clone, Default)]
pub struct CancelRegistry(Arc<Mutex<HashSet<String>>>);

impl CancelRegistry {
    /// Marca um request para cancelamento. Devolve false se o id é vazio.
    pub fn cancel(&self, request_id: &str) -> bool {
        if request_id.is_empty() {
            return false;
        }
        self.0.lock().expect("cancel registry poisoned").insert(request_id.to_string())
    }

    /// Consome (checa e remove) um pedido de cancelamento pendente.
    fn take(&self, request_id: &str) -> bool {
        self.0.lock().expect("cancel registry poisoned").remove(request_id)
    }

    /// Descarta um pedido pendente ao fim do stream (evita acumular ids de
    /// cancelamentos que chegaram tarde demais).
    fn forget(&self, request_id: &str) {
        self.0.lock().expect("cancel registry poisoned").remove(request_id);
    }
}

// --- Cache de respostas ---------------------------------------------------------

/// Quantas respostas ficam em cache antes de um flush total (simplicidade >
/// LRU de verdade; 64 entradas de texto são poucos KB).
const RESPONSE_CACHE_CAP: usize = 64;

/// Cache de respostas das ações rápidas: a MESMA ação sobre o MESMO texto e
/// parâmetro devolve na hora, sem tocar no modelo (ex.: usuário pede
/// "Resumir" duas vezes seguidas para comparar). Chat fica de fora — cada
/// turno tem histórico diferente por construção.
#[derive(Clone, Default)]
pub struct ResponseCache(Arc<Mutex<HashMap<u64, String>>>);

impl ResponseCache {
    fn get(&self, key: u64) -> Option<String> {
        self.0.lock().expect("response cache poisoned").get(&key).cloned()
    }

    fn put(&self, key: u64, value: String) {
        let mut map = self.0.lock().expect("response cache poisoned");
        if map.len() >= RESPONSE_CACHE_CAP {
            map.clear();
        }
        map.insert(key, value);
    }
}

/// Chave de cache: ação + parâmetro + texto de entrada.
fn cache_key(action: Action, param: Option<&str>, text: &str) -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    action.slug().hash(&mut hasher);
    param.unwrap_or_default().hash(&mut hasher);
    text.hash(&mut hasher);
    hasher.finish()
}

// --- Limite de geração ----------------------------------------------------------

/// Teto de tokens de saída por ação — sem isso o modelo pode gerar
/// indefinidamente (ex.: "resumir" que devolve texto maior que o original),
/// que é o pior caso de lentidão em CPU. Estimativa: ~3 chars/token em pt-BR.
fn max_tokens_for(action: Action, input_chars: usize) -> u32 {
    let input_tokens = (input_chars / 3).max(32) as u32;
    match action {
        // Transformações ~1:1 com o texto de entrada + folga.
        Action::Corrigir | Action::Reescrever | Action::MudarTom | Action::Traduzir => {
            (input_tokens + input_tokens / 2 + 64).clamp(128, 1024)
        }
        // Resumo deve ser MENOR que a entrada.
        Action::Resumir => (input_tokens / 2 + 48).clamp(96, 384),
        // Explicação é aberta, mas curta por design de produto.
        Action::Explicar => 512,
    }
}

/// Teto de tokens por turno do chat lateral.
const CHAT_MAX_TOKENS: u32 = 640;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn max_tokens_scales_with_input_but_stays_bounded() {
        // Texto curto: piso razoável para não truncar frases.
        assert_eq!(max_tokens_for(Action::Corrigir, 30), 128);
        // Resumo é sempre menor que a entrada e nunca passa do teto.
        assert!(max_tokens_for(Action::Resumir, 30_000) <= 384);
        // Transformações 1:1 têm teto duro mesmo com notas gigantes.
        assert!(max_tokens_for(Action::Reescrever, 100_000) <= 1024);
        // Escala com a entrada no meio do caminho.
        let small = max_tokens_for(Action::Reescrever, 600);
        let large = max_tokens_for(Action::Reescrever, 2400);
        assert!(large > small);
    }

    #[test]
    fn cache_key_distinguishes_action_param_and_text() {
        let base = cache_key(Action::Resumir, None, "texto");
        assert_eq!(base, cache_key(Action::Resumir, None, "texto"));
        assert_ne!(base, cache_key(Action::Corrigir, None, "texto"));
        assert_ne!(base, cache_key(Action::Resumir, Some("x"), "texto"));
        assert_ne!(base, cache_key(Action::Resumir, None, "outro"));
    }

    #[test]
    fn response_cache_hits_and_flushes_at_cap() {
        let cache = ResponseCache::default();
        cache.put(1, "resposta".into());
        assert_eq!(cache.get(1), Some("resposta".into()));
        for i in 0..(RESPONSE_CACHE_CAP as u64 + 4) {
            cache.put(i + 10, "x".into());
        }
        // Depois do flush no cap, a entrada antiga já não está garantida —
        // só o comportamento "não cresce sem limite" importa aqui.
        assert!(cache.0.lock().unwrap().len() <= RESPONSE_CACHE_CAP);
    }

    #[test]
    fn cancel_registry_take_consumes_the_request() {
        let reg = CancelRegistry::default();
        assert!(!reg.cancel(""));
        assert!(reg.cancel("req-1"));
        assert!(reg.take("req-1"));
        assert!(!reg.take("req-1"));
    }
}

/// Ações de IA suportadas. Cada uma mapeia para um template de prompt em
/// `ai/prompt-templates/<slug>.txt`. Ações com parâmetro (traduzir → idioma,
/// mudar_tom → tom) usam o placeholder `{{PARAM}}` no template.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Corrigir,
    Resumir,
    Reescrever,
    Explicar,
    Traduzir,
    MudarTom,
}

impl Action {
    pub fn slug(self) -> &'static str {
        match self {
            Action::Corrigir => "corrigir",
            Action::Resumir => "resumir",
            Action::Reescrever => "reescrever",
            Action::Explicar => "explicar",
            Action::Traduzir => "traduzir",
            Action::MudarTom => "mudar_tom",
        }
    }

    /// Inverso de `slug()` — usado pelo comando IPC genérico `ai_run` para
    /// converter a string vinda do front-end. `None` para slug desconhecido.
    pub fn from_slug(slug: &str) -> Option<Action> {
        match slug {
            "corrigir" => Some(Action::Corrigir),
            "resumir" => Some(Action::Resumir),
            "reescrever" => Some(Action::Reescrever),
            "explicar" => Some(Action::Explicar),
            "traduzir" => Some(Action::Traduzir),
            "mudar_tom" => Some(Action::MudarTom),
            _ => None,
        }
    }
}

// --- Contrato de eventos emitidos ao front-end ------------------------------
// Nomes estáveis — o frontend-editor-agent deve usar `listen(...)` com estes
// exatamente. Ver a seção "Contrato IPC atualizado" na resposta da tarefa.

pub const EVENT_START: &str = "ai://start";
pub const EVENT_TOKEN: &str = "ai://token";
pub const EVENT_DONE: &str = "ai://done";
pub const EVENT_ERROR: &str = "ai://error";
/// Emitido quando uma geração é interrompida via `ai_cancel`. O payload leva
/// o texto parcial gerado até o momento do cancelamento.
pub const EVENT_CANCELLED: &str = "ai://cancelled";

#[derive(Clone, Serialize)]
pub struct StartPayload {
    pub request_id: String,
    pub action: &'static str,
}

#[derive(Clone, Serialize)]
pub struct TokenPayload {
    pub request_id: String,
    pub action: &'static str,
    pub chunk: String,
}

#[derive(Clone, Serialize)]
pub struct DonePayload {
    pub request_id: String,
    pub action: &'static str,
    pub text: String,
}

#[derive(Clone, Serialize)]
pub struct ErrorPayload {
    pub request_id: String,
    pub action: &'static str,
    pub message: String,
}

#[derive(Clone, Serialize)]
pub struct CancelledPayload {
    pub request_id: String,
    pub action: &'static str,
    /// Texto parcial gerado até o cancelamento (pode ser vazio).
    pub text: String,
}

/// "Ação" sintética usada nos eventos do chat lateral (não é uma `Action` de
/// transformação de texto — o chat tem histórico multi-turno próprio).
pub const CHAT_SLUG: &str = "chat";

/// Uma mensagem do histórico do chat lateral, como vem do front-end.
/// `role` segue o padrão OpenAI: "user" | "assistant".
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

static REQUEST_COUNTER: AtomicU64 = AtomicU64::new(0);

fn next_request_id(slug: &str) -> String {
    let seq = REQUEST_COUNTER.fetch_add(1, Ordering::Relaxed);
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or_default();
    format!("{slug}-{millis}-{seq}")
}

/// Executa uma ação de IA sobre `text`: monta o prompt, sobe o sidecar sob
/// demanda, chama o llama-server em streaming e repassa cada pedaço de
/// texto ao front-end via eventos do Tauri conforme chega. Devolve o texto
/// completo ao final (para quem preferir só usar o retorno de `invoke` em
/// vez dos eventos incrementais).
pub async fn run_action(
    app: &AppHandle,
    sidecar: &SidecarManager,
    cancels: &CancelRegistry,
    cache: &ResponseCache,
    action: Action,
    text: String,
    param: Option<String>,
) -> Result<String, String> {
    let slug = action.slug();
    let request_id = next_request_id(slug);

    let _ = app.emit(
        EVENT_START,
        StartPayload {
            request_id: request_id.clone(),
            action: slug,
        },
    );

    // Cache: mesma ação + parâmetro + texto = resposta imediata, sem modelo.
    let key = cache_key(action, param.as_deref(), &text);
    if let Some(cached) = cache.get(key) {
        let _ = app.emit(
            EVENT_DONE,
            DonePayload {
                request_id,
                action: slug,
                text: cached.clone(),
            },
        );
        return Ok(cached);
    }

    let prompt = match orchestrator::build_prompt(action, &text, param.as_deref()) {
        Ok(p) => p,
        Err(e) => {
            let _ = app.emit(
                EVENT_ERROR,
                ErrorPayload {
                    request_id: request_id.clone(),
                    action: slug,
                    message: e.clone(),
                },
            );
            return Err(e);
        }
    };

    let messages = serde_json::json!([{ "role": "user", "content": prompt }]);
    let max_tokens = max_tokens_for(action, text.chars().count());
    let result =
        stream_chat_completion(app, sidecar, cancels, slug, request_id, messages, 0.3, max_tokens)
            .await?;

    // Só respostas completas entram no cache (cancelamento devolve Ok com
    // Outcome::Cancelled lá dentro e não passa por aqui — ver stream).
    if let StreamOutcome::Completed(full_text) = result {
        cache.put(key, full_text.clone());
        return Ok(full_text);
    }
    let StreamOutcome::Cancelled(partial) = result else {
        unreachable!()
    };
    Ok(partial)
}

/// Chat lateral com a nota como contexto: recebe o histórico completo da
/// conversa e injeta um system prompt com o conteúdo da nota (montado pelo
/// orchestrator a partir de `ai/prompt-templates/chat.txt`). Usa o MESMO
/// pipeline de streaming/eventos das ações rápidas, com `action: "chat"` nos
/// payloads.
pub async fn run_chat(
    app: &AppHandle,
    sidecar: &SidecarManager,
    cancels: &CancelRegistry,
    messages: Vec<ChatMessage>,
    note_title: Option<String>,
    note_text: Option<String>,
) -> Result<String, String> {
    let request_id = next_request_id(CHAT_SLUG);

    let _ = app.emit(
        EVENT_START,
        StartPayload {
            request_id: request_id.clone(),
            action: CHAT_SLUG,
        },
    );

    let system = orchestrator::build_chat_system_prompt(
        note_title.as_deref().unwrap_or(""),
        note_text.as_deref().unwrap_or(""),
    );

    let mut payload = vec![serde_json::json!({ "role": "system", "content": system })];
    payload.extend(messages.iter().filter(|m| !m.content.trim().is_empty()).map(|m| {
        // Só repassa roles válidas — qualquer outra vira "user" para não
        // quebrar o chat template do modelo.
        let role = match m.role.as_str() {
            "assistant" => "assistant",
            _ => "user",
        };
        serde_json::json!({ "role": role, "content": m.content })
    }));

    // Temperatura mais alta que as ações de edição: chat é conversa aberta.
    let outcome = stream_chat_completion(
        app,
        sidecar,
        cancels,
        CHAT_SLUG,
        request_id,
        serde_json::Value::Array(payload),
        0.7,
        CHAT_MAX_TOKENS,
    )
    .await?;
    Ok(outcome.into_text())
}

/// Como um stream terminou: geração completa ou interrompida pelo usuário.
enum StreamOutcome {
    Completed(String),
    Cancelled(String),
}

impl StreamOutcome {
    fn into_text(self) -> String {
        match self {
            StreamOutcome::Completed(t) | StreamOutcome::Cancelled(t) => t,
        }
    }
}

/// Núcleo compartilhado das chamadas de IA: sobe o sidecar sob demanda, faz o
/// POST `/v1/chat/completions` em streaming e emite `ai://token|done|error`
/// conforme a resposta chega. Devolve o texto completo ao final.
#[allow(clippy::too_many_arguments)]
async fn stream_chat_completion(
    app: &AppHandle,
    sidecar: &SidecarManager,
    cancels: &CancelRegistry,
    slug: &'static str,
    request_id: String,
    messages: serde_json::Value,
    temperature: f32,
    max_tokens: u32,
) -> Result<StreamOutcome, String> {
    let emit_and_return_err = |app: &AppHandle, message: String| -> String {
        cancels.forget(&request_id);
        let _ = app.emit(
            EVENT_ERROR,
            ErrorPayload {
                request_id: request_id.clone(),
                action: slug,
                message: message.clone(),
            },
        );
        message
    };

    let base_url = match sidecar.ensure_started(app).await {
        Ok(url) => url,
        Err(e) => return Err(emit_and_return_err(app, e)),
    };

    let client = reqwest::Client::new();
    let body = serde_json::json!({
        "model": "local",
        "stream": true,
        "temperature": temperature,
        // Teto de geração — em CPU, tokens de saída são o custo dominante;
        // sem teto uma ação pode gerar indefinidamente (ver max_tokens_for).
        "max_tokens": max_tokens,
        // Desliga o modo "thinking" de modelos híbridos (ex.: Qwen3): sem isso,
        // o raciocínio vaza no `content` (ou some em `reasoning_content`) e as
        // ações rápidas de edição ficam lentas/vazias. É o mecanismo oficial do
        // Qwen3 e depende do jinja (habilitado por padrão no llama-server).
        // Validado com Qwen3 4B: resposta limpa e imediata.
        "chat_template_kwargs": { "enable_thinking": false },
        "messages": messages,
    });

    let response = match client
        .post(format!("{base_url}/v1/chat/completions"))
        .json(&body)
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            return Err(emit_and_return_err(
                app,
                format!("Falha ao chamar o llama-server em {base_url}: {e}"),
            ))
        }
    };

    if !response.status().is_success() {
        let status = response.status();
        let body_text = response.text().await.unwrap_or_default();
        return Err(emit_and_return_err(
            app,
            format!("llama-server respondeu {status}: {body_text}"),
        ));
    }

    let mut stream = response.bytes_stream();
    let mut acc = sse::SseAccumulator::new();
    let mut full_text = String::new();

    while let Some(chunk) = stream.next().await {
        // Cancelamento pedido pela UI: dropar `stream`/`response` fecha a
        // conexão HTTP e o llama-server aborta a geração deste slot — o
        // modelo para de queimar CPU imediatamente.
        if cancels.take(&request_id) {
            let _ = app.emit(
                EVENT_CANCELLED,
                CancelledPayload {
                    request_id: request_id.clone(),
                    action: slug,
                    text: full_text.clone(),
                },
            );
            return Ok(StreamOutcome::Cancelled(full_text));
        }

        let bytes = match chunk {
            Ok(b) => b,
            Err(e) => {
                return Err(emit_and_return_err(
                    app,
                    format!("Erro lendo o stream do llama-server: {e}"),
                ))
            }
        };

        let text_chunk = String::from_utf8_lossy(&bytes);
        for event in acc.push(&text_chunk) {
            match event {
                SseEvent::Delta(delta) => {
                    full_text.push_str(&delta);
                    let _ = app.emit(
                        EVENT_TOKEN,
                        TokenPayload {
                            request_id: request_id.clone(),
                            action: slug,
                            chunk: delta,
                        },
                    );
                    sidecar.touch().await;
                }
                SseEvent::Done => {
                    cancels.forget(&request_id);
                    let _ = app.emit(
                        EVENT_DONE,
                        DonePayload {
                            request_id: request_id.clone(),
                            action: slug,
                            text: full_text.clone(),
                        },
                    );
                    return Ok(StreamOutcome::Completed(full_text));
                }
            }
        }
    }

    // Alguns servidores fecham a conexão em vez de mandar o sentinel
    // `[DONE]` explícito — tratamos o fim do stream como conclusão normal.
    cancels.forget(&request_id);
    let _ = app.emit(
        EVENT_DONE,
        DonePayload {
            request_id: request_id.clone(),
            action: slug,
            text: full_text.clone(),
        },
    );
    Ok(StreamOutcome::Completed(full_text))
}
