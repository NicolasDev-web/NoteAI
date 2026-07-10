//! Decide qual ação de IA vira qual prompt.
//!
//! Ponto único de verdade dos prompts (evita duplicar lógica por ação). Os
//! templates ficam FORA do binário, em `ai/prompt-templates/*.txt`, para
//! poderem ser ajustados sem recompilar — carregados em runtime aqui, com
//! fallback embutido caso o arquivo não seja encontrado (garante que a
//! feature nunca quebra por causa de um asset ausente).

use std::path::PathBuf;

use super::Action;

/// Placeholder substituído pelo texto do usuário dentro do template.
const PLACEHOLDER: &str = "{{TEXT}}";

/// Placeholder do parâmetro da ação (idioma-alvo em `traduzir`, tom em
/// `mudar_tom`). Substituído pelo valor vindo do front-end ou, na ausência,
/// pelo default da ação em `default_param`.
const PARAM_PLACEHOLDER: &str = "{{PARAM}}";

/// Monta o prompt final para uma ação, carregando o template do disco.
/// `param` é o parâmetro opcional da ação (só relevante para ações cujo
/// template usa `{{PARAM}}`).
pub fn build_prompt(action: Action, text: &str, param: Option<&str>) -> Result<String, String> {
    build_prompt_from_dirs(action, text, param, &candidate_dirs())
}

fn build_prompt_from_dirs(
    action: Action,
    text: &str,
    param: Option<&str>,
    dirs: &[PathBuf],
) -> Result<String, String> {
    let template = load_template(action, dirs).unwrap_or_else(|| fallback_template(action).to_string());
    let param = param
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .unwrap_or_else(|| default_param(action));
    Ok(template
        .replace(PARAM_PLACEHOLDER, param)
        .replace(PLACEHOLDER, text))
}

/// Valor usado no `{{PARAM}}` quando o front-end não manda um explícito.
fn default_param(action: Action) -> &'static str {
    match action {
        Action::Traduzir => "inglês",
        Action::MudarTom => "formal",
        _ => "",
    }
}

/// Tenta carregar `ai/prompt-templates/<slug>.txt` de uma lista de
/// diretórios candidatos (dev, teste e produção empacotada), na ordem. O
/// primeiro que existir e for legível vence.
fn load_template(action: Action, dirs: &[PathBuf]) -> Option<String> {
    load_template_file(action.slug(), dirs)
}

fn load_template_file(slug: &str, dirs: &[PathBuf]) -> Option<String> {
    let filename = format!("{slug}.txt");
    dirs.iter()
        .map(|dir| dir.join(&filename))
        .find_map(|path| std::fs::read_to_string(&path).ok())
}

// --- Chat lateral -------------------------------------------------------------

/// Placeholder do título da nota no template do chat.
const TITLE_PLACEHOLDER: &str = "{{TITLE}}";

/// Limite de caracteres da nota injetada no system prompt do chat — protege a
/// janela de contexto do modelo em notas muito longas (chunking real é v0.8,
/// junto com a busca semântica).
const MAX_CHAT_NOTE_CHARS: usize = 6000;

const CHAT_FALLBACK_TEMPLATE: &str = "Você é o assistente de escrita do app NOTAS. O usuário está \
editando a nota abaixo e conversa com você sobre ela. Responda em português, de forma útil e \
concisa, usando a nota como contexto quando for relevante.\n\nTítulo da nota: {{TITLE}}\n\n\
Conteúdo da nota:\n{{TEXT}}";

/// Monta o system prompt do chat lateral a partir de
/// `ai/prompt-templates/chat.txt` (placeholders `{{TITLE}}` e `{{TEXT}}`),
/// com fallback embutido. A nota é truncada em `MAX_CHAT_NOTE_CHARS`.
pub fn build_chat_system_prompt(note_title: &str, note_text: &str) -> String {
    build_chat_system_prompt_from_dirs(note_title, note_text, &candidate_dirs())
}

fn build_chat_system_prompt_from_dirs(
    note_title: &str,
    note_text: &str,
    dirs: &[PathBuf],
) -> String {
    let template =
        load_template_file("chat", dirs).unwrap_or_else(|| CHAT_FALLBACK_TEMPLATE.to_string());

    let text = if note_text.chars().count() > MAX_CHAT_NOTE_CHARS {
        let truncated: String = note_text.chars().take(MAX_CHAT_NOTE_CHARS).collect();
        format!("{truncated}\n\n[nota truncada — conteúdo completo é maior que o exibido]")
    } else {
        note_text.to_string()
    };

    let title = if note_title.trim().is_empty() {
        "(sem título)"
    } else {
        note_title
    };

    template
        .replace(TITLE_PLACEHOLDER, title)
        .replace(PLACEHOLDER, &text)
}

fn candidate_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();

    if let Ok(env_dir) = std::env::var("NOTAS_PROMPT_TEMPLATES_DIR") {
        dirs.push(PathBuf::from(env_dir));
    }

    // Dev/test: relativo a este crate (src-tauri) -> ../ai/prompt-templates,
    // que é onde os templates realmente vivem no repo (ver estrutura do
    // projeto na doc de arquitetura).
    dirs.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../ai/prompt-templates"));

    // Produção: recursos empacotados ao lado do executável final.
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            dirs.push(exe_dir.join("resources").join("ai").join("prompt-templates"));
            dirs.push(exe_dir.join("ai").join("prompt-templates"));
        }
    }

    dirs
}

fn fallback_template(action: Action) -> &'static str {
    match action {
        Action::Corrigir => {
            "Corrija erros de ortografia e gramática do texto abaixo, \
             preservando o sentido e o tom. Responda apenas com o texto \
             corrigido.\n\n{{TEXT}}"
        }
        Action::Resumir => {
            "Resuma o texto abaixo em português, de forma concisa e fiel ao \
             conteúdo.\n\n{{TEXT}}"
        }
        Action::Reescrever => {
            "Reescreva o texto abaixo com mais clareza e fluidez, mantendo o \
             significado original.\n\n{{TEXT}}"
        }
        Action::Explicar => {
            "Explique o texto abaixo em português, de forma clara e concisa, \
             como se estivesse ensinando alguém leigo no assunto. Responda \
             apenas com a explicação.\n\n{{TEXT}}"
        }
        Action::Traduzir => {
            "Traduza o texto abaixo para {{PARAM}}, preservando o sentido, o \
             tom e a formatação. Responda apenas com a tradução.\n\n{{TEXT}}"
        }
        Action::MudarTom => {
            "Reescreva o texto abaixo mudando o tom para {{PARAM}}, mantendo \
             o idioma e o significado originais. Responda apenas com o texto \
             reescrito.\n\n{{TEXT}}"
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_real_template_from_disk_and_substitutes_placeholder() {
        // Este teste roda com CARGO_MANIFEST_DIR = src-tauri, então
        // ../ai/prompt-templates/corrigir.txt deve existir de verdade no
        // repo (não é um fixture isolado — valida a integração real).
        let prompt = build_prompt(Action::Corrigir, "ola mundo", None).unwrap();
        assert!(prompt.contains("ola mundo"));
        assert!(!prompt.contains(PLACEHOLDER));
    }

    #[test]
    fn falls_back_to_embedded_template_when_no_dir_has_the_file() {
        // Lista de diretórios candidatos vazia: nenhum arquivo real é
        // encontrado, então deve cair no fallback embutido em vez de falhar.
        let prompt = build_prompt_from_dirs(Action::Resumir, "texto x", None, &[]).unwrap();
        assert!(prompt.contains("texto x"));
        assert!(prompt.to_lowercase().contains("resuma"));
        assert_eq!(prompt, fallback_template(Action::Resumir).replace(PLACEHOLDER, "texto x"));
    }

    #[test]
    fn prefers_first_matching_dir_over_embedded_fallback() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(tmp.path().join("corrigir.txt"), "TEMPLATE CUSTOM {{TEXT}} FIM").unwrap();

        let prompt = build_prompt_from_dirs(Action::Corrigir, "abc", None, &[tmp.path().to_path_buf()]).unwrap();
        assert_eq!(prompt, "TEMPLATE CUSTOM abc FIM");
    }

    #[test]
    fn substitutes_param_placeholder_with_explicit_value() {
        let prompt = build_prompt(Action::Traduzir, "bom dia", Some("espanhol")).unwrap();
        assert!(prompt.contains("espanhol"));
        assert!(prompt.contains("bom dia"));
        assert!(!prompt.contains(PARAM_PLACEHOLDER));
    }

    #[test]
    fn param_falls_back_to_action_default_when_missing_or_blank() {
        // Ausente e em branco caem no default da ação.
        for param in [None, Some("   ")] {
            let prompt = build_prompt(Action::MudarTom, "oi", param).unwrap();
            assert!(prompt.contains("formal"), "prompt sem default: {prompt}");
            assert!(!prompt.contains(PARAM_PLACEHOLDER));
        }
        let prompt = build_prompt(Action::Traduzir, "oi", None).unwrap();
        assert!(prompt.contains("inglês"));
    }

    #[test]
    fn chat_system_prompt_includes_title_and_note_text() {
        let prompt = build_chat_system_prompt("Minha nota", "conteúdo da nota aqui");
        assert!(prompt.contains("Minha nota"));
        assert!(prompt.contains("conteúdo da nota aqui"));
        assert!(!prompt.contains(PLACEHOLDER));
        assert!(!prompt.contains(TITLE_PLACEHOLDER));
    }

    #[test]
    fn chat_system_prompt_truncates_very_long_notes() {
        let long_note = "x".repeat(MAX_CHAT_NOTE_CHARS + 500);
        let prompt = build_chat_system_prompt_from_dirs("t", &long_note, &[]);
        assert!(prompt.contains("[nota truncada"));
        assert!(prompt.len() < long_note.len() + CHAT_FALLBACK_TEMPLATE.len());
    }

    #[test]
    fn chat_system_prompt_handles_empty_title() {
        let prompt = build_chat_system_prompt_from_dirs("  ", "abc", &[]);
        assert!(prompt.contains("(sem título)"));
    }

    #[test]
    fn action_slug_roundtrips_through_from_slug() {
        for action in [
            Action::Corrigir,
            Action::Resumir,
            Action::Reescrever,
            Action::Explicar,
            Action::Traduzir,
            Action::MudarTom,
        ] {
            assert_eq!(Action::from_slug(action.slug()), Some(action));
        }
        assert_eq!(Action::from_slug("inexistente"), None);
    }
}
