//! Ciclo de vida do processo `llama-server` (llama.cpp) como sidecar.
//!
//! Regras (inegociáveis):
//!  - Bind SEMPRE em 127.0.0.1 (loopback), NUNCA 0.0.0.0 — base da privacidade.
//!  - Lazy load: só sobe na primeira chamada de IA, não no boot do app.
//!  - Auto-shutdown após N minutos ocioso (padrão 10) para liberar RAM.
//!  - Porta aleatória livre, escolhida em runtime.

use std::net::TcpListener;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};
use tokio::process::{Child, Command};
use tokio::sync::Mutex as AsyncMutex;

/// Endereço de bind do sidecar. Loopback obrigatório.
pub const HOST: &str = "127.0.0.1";

/// Tempo ocioso antes de derrubar o processo e liberar RAM. 30 min: recarregar
/// o modelo custa ~10s em disco/CPU modestos, então derrubar cedo demais pune
/// exatamente o usuário que usa IA com frequência — o custo de manter é só a
/// RAM do modelo (~2-3 GB), devolvida quando a sessão de escrita acaba mesmo.
pub const IDLE_TIMEOUT: Duration = Duration::from_secs(30 * 60);

/// Intervalo de checagem do watchdog de ociosidade.
const IDLE_CHECK_INTERVAL: Duration = Duration::from_secs(30);

/// Tempo máximo esperando o `/health` responder antes de desistir de subir
/// o sidecar (carregar um modelo de alguns GB em disco pode demorar).
const STARTUP_TIMEOUT: Duration = Duration::from_secs(120);

const HEALTH_POLL_INTERVAL: Duration = Duration::from_millis(300);

/// Nome do arquivo do modelo default (Qwen3 4B, Q4_K_M) — espelha
/// `ai/models-registry.json` (`models[0].file`). Fixo no MVP.
/// TODO(v0.2): selecionar modelo por RAM disponível via models-registry.json
/// em vez de um arquivo fixo.
const DEFAULT_MODEL_FILE: &str = "qwen3-4b-q4_k_m.gguf";

/// Override explícito do caminho do .gguf via variável de ambiente —
/// sempre tem prioridade sobre o app_data_dir.
pub fn model_path_override() -> Option<String> {
    std::env::var("NOTAS_MODEL_PATH").ok()
}

struct RunningSidecar {
    child: Child,
    base_url: String,
    last_used: Instant,
}

struct Inner {
    state: AsyncMutex<Option<RunningSidecar>>,
}

/// Gerencia o ciclo de vida do processo `llama-server`. Barato de clonar
/// (Arc por dentro) — a mesma instância é compartilhada via `AppState` e
/// pela task de watchdog de ociosidade que ela mesma dispara.
#[derive(Clone)]
pub struct SidecarManager(Arc<Inner>);

impl Default for SidecarManager {
    fn default() -> Self {
        Self::new()
    }
}

impl SidecarManager {
    pub fn new() -> Self {
        Self(Arc::new(Inner {
            state: AsyncMutex::new(None),
        }))
    }

    /// Garante que o sidecar está de pé, subindo sob demanda (lazy load) se
    /// necessário. Devolve a base URL HTTP (`http://127.0.0.1:PORTA`).
    pub async fn ensure_started(&self, app: &AppHandle) -> Result<String, String> {
        let mut guard = self.0.state.lock().await;

        if let Some(running) = guard.as_mut() {
            match running.child.try_wait() {
                Ok(None) => {
                    // Ainda vivo — reusa e marca atividade.
                    running.last_used = Instant::now();
                    return Ok(running.base_url.clone());
                }
                _ => {
                    // Morreu sozinho (crash) ou erro checando status:
                    // religamos do zero abaixo.
                    *guard = None;
                }
            }
        }

        let binary = locate_binary()?;
        let model = locate_model(app)?;
        let port = pick_free_port()?;
        let base_url = format!("http://{HOST}:{port}");

        let child = Command::new(&binary)
            .arg("--host")
            .arg(HOST)
            .arg("--port")
            .arg(port.to_string())
            .arg("-m")
            .arg(&model)
            // --- Flags de performance (ver análise de gargalos, 07/2026) ---
            // Contexto fixo em 4096: modelos como Qwen3 anunciam janelas de
            // 32k+ e o llama-server aloca o KV cache do tamanho anunciado —
            // em CPU/RAM modestos isso custa GBs e atrasa o load. 4096 cobre
            // as ações de edição e o chat com nota truncada (6000 chars).
            .arg("-c")
            .arg("4096")
            // Threads = núcleos FÍSICOS (E-cores contam): o default do
            // llama-server nem sempre acerta em CPUs híbridas (ex.: i3-1215U
            // usava 4 de 6 núcleos).
            .arg("--threads")
            .arg(physical_threads().to_string())
            // Reusa o prefixo do KV cache entre pedidos do mesmo slot: o
            // system prompt + histórico do chat (e o template das ações) não
            // são reprocessados a cada chamada — maior ganho de latência de
            // primeira-palavra em conversas longas.
            .arg("--cache-reuse")
            .arg("256")
            // O chat template do Qwen3 (e o enable_thinking=false que o app
            // manda) dependem do motor jinja; explícito > implícito.
            .arg("--jinja")
            // Sem UI web: o servidor é privado do app (loopback).
            .arg("--no-webui")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| {
                format!(
                    "Falha ao iniciar o llama-server ('{}'): {e}. Verifique se o binário existe \
                     e é executável nesta plataforma.",
                    binary.display()
                )
            })?;

        wait_healthy(&base_url).await.map_err(|e| {
            format!(
                "llama-server subiu o processo mas não respondeu em /health dentro de {}s: {e}",
                STARTUP_TIMEOUT.as_secs()
            )
        })?;

        *guard = Some(RunningSidecar {
            child,
            base_url: base_url.clone(),
            last_used: Instant::now(),
        });
        drop(guard);

        self.spawn_idle_watchdog();

        Ok(base_url)
    }

    /// Marca atividade recente — chamar a cada pedaço recebido do
    /// streaming para adiar o auto-shutdown por ociosidade.
    pub async fn touch(&self) {
        if let Some(running) = self.0.state.lock().await.as_mut() {
            running.last_used = Instant::now();
        }
    }

    /// Dispara (uma vez por ciclo de vida do processo) a task que checa
    /// periodicamente se o sidecar ficou ocioso além de `IDLE_TIMEOUT` e,
    /// se sim, o encerra para devolver a RAM ao SO.
    fn spawn_idle_watchdog(&self) {
        let manager = self.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(IDLE_CHECK_INTERVAL).await;
                let mut guard = manager.0.state.lock().await;
                match guard.as_ref() {
                    Some(running) if running.last_used.elapsed() >= IDLE_TIMEOUT => {
                        if let Some(mut running) = guard.take() {
                            let _ = running.child.start_kill();
                        }
                        break; // um novo watchdog nasce no próximo ensure_started
                    }
                    Some(_) => continue,
                    None => break, // já foi encerrado por outra via (ex.: shutdown do app)
                }
            }
        });
    }

    /// Encerra o processo de forma síncrona e melhor-esforço — usado no
    /// shutdown do app, onde não há como `.await`.
    pub fn shutdown_blocking(&self) {
        if let Ok(mut guard) = self.0.state.try_lock() {
            if let Some(mut running) = guard.take() {
                let _ = running.child.start_kill();
            }
        }
    }
}

/// Número de threads de inferência: núcleos físicos da máquina (P+E cores),
/// com fallback conservador. Hyperthreads NÃO ajudam em GEMM denso — usar
/// núcleos lógicos degrada por contenção de cache.
fn physical_threads() -> usize {
    sysinfo::System::new()
        .physical_core_count()
        .unwrap_or(4)
        .max(1)
}

fn binary_filename() -> &'static str {
    if cfg!(windows) {
        "llama-server.exe"
    } else {
        "llama-server"
    }
}

/// Localiza o binário `llama-server` empacotado. Não sobe automaticamente —
/// se não encontrar, devolve um erro claro e acionável (o binário não é
/// versionado no repo; precisa ser baixado/colocado manualmente por
/// enquanto — ver `ai/models-registry.json` e a doc de arquitetura).
fn locate_binary() -> Result<PathBuf, String> {
    let filename = binary_filename();
    let mut candidates = Vec::new();

    if let Ok(p) = std::env::var("NOTAS_LLAMA_SERVER_BIN") {
        candidates.push(PathBuf::from(p));
    }

    // Dev/test: relativo a este crate (src-tauri/binaries/...).
    candidates.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("binaries")
            .join(filename),
    );

    // Produção: ao lado do executável final (sidecar empacotado pelo Tauri).
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("binaries").join(filename));
            candidates.push(dir.join(filename));
        }
    }

    candidates.into_iter().find(|p| p.is_file()).ok_or_else(|| {
        format!(
            "Binário do llama-server não encontrado (procurado em src-tauri/binaries/{filename}, \
             ao lado do executável, e em NOTAS_LLAMA_SERVER_BIN se definida). Baixe um release do \
             llama.cpp para esta plataforma, extraia o binário `llama-server` (ou \
             `llama-server.exe` no Windows) e coloque-o em 'src-tauri/binaries/{filename}', ou \
             aponte a variável de ambiente NOTAS_LLAMA_SERVER_BIN para o caminho do executável."
        )
    })
}

/// Localiza o modelo GGUF: `NOTAS_MODEL_PATH` tem prioridade; senão procura
/// o arquivo default dentro do diretório de dados do app
/// (`<app_data_dir>/models/<DEFAULT_MODEL_FILE>`).
fn locate_model(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(p) = model_path_override() {
        let path = PathBuf::from(&p);
        return if path.is_file() {
            Ok(path)
        } else {
            Err(format!(
                "NOTAS_MODEL_PATH='{p}' aponta para um arquivo que não existe."
            ))
        };
    }

    let dir = app.path().app_data_dir().map_err(|e| {
        format!("Não foi possível resolver o diretório de dados do app para localizar o modelo GGUF: {e}")
    })?;
    let path = dir.join("models").join(DEFAULT_MODEL_FILE);

    if path.is_file() {
        Ok(path)
    } else {
        Err(format!(
            "Modelo GGUF não encontrado. Baixe o modelo padrão (Qwen3 4B, Q4_K_M — ver \
             ai/models-registry.json) e coloque-o em '{}', ou defina NOTAS_MODEL_PATH apontando \
             para um arquivo .gguf.",
            path.display()
        ))
    }
}

/// Reserva uma porta livre em 127.0.0.1 fazendo bind com porta 0 (o SO
/// escolhe) e devolvendo a porta escolhida. O listener é fechado logo em
/// seguida para o llama-server poder se ligar a ela.
///
/// TODO(v0.2): existe uma janela de corrida teórica entre soltar o
/// listener aqui e o llama-server dar bind na mesma porta (outro processo
/// poderia roubá-la nesse meio-tempo); aceitável para uso local de
/// single-user no MVP.
fn pick_free_port() -> Result<u16, String> {
    let listener = TcpListener::bind((HOST, 0))
        .map_err(|e| format!("Não foi possível reservar uma porta livre em {HOST}: {e}"))?;
    listener
        .local_addr()
        .map(|addr| addr.port())
        .map_err(|e| format!("Não foi possível ler a porta reservada: {e}"))
}

async fn wait_healthy(base_url: &str) -> Result<(), String> {
    let client = reqwest::Client::new();
    let url = format!("{base_url}/health");
    let deadline = Instant::now() + STARTUP_TIMEOUT;

    while Instant::now() < deadline {
        if let Ok(resp) = client.get(&url).send().await {
            if resp.status().is_success() {
                return Ok(());
            }
        }
        tokio::time::sleep(HEALTH_POLL_INTERVAL).await;
    }

    Err("timeout aguardando /health".into())
}
