//! Parsing do streaming SSE (Server-Sent Events) da API OpenAI-compatible do
//! `llama-server` (`/v1/chat/completions` com `stream: true`).
//!
//! Deliberadamente sem I/O: recebe pedaços de texto (como chegam de
//! `reqwest::Response::bytes_stream`, que não respeita fronteiras de linha)
//! e devolve eventos já estruturados. Isso permite testar o parser inteiro
//! com fixtures, sem subir o llama-server nem a rede.

use serde::Deserialize;

/// Um evento extraído de uma linha `data: ...` do stream.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SseEvent {
    /// Um pedaço de texto (`choices[0].delta.content`) para acrescentar à
    /// resposta em construção.
    Delta(String),
    /// Sentinela de fim de stream (`data: [DONE]`).
    Done,
}

#[derive(Debug, Deserialize)]
struct ChatCompletionChunk {
    #[serde(default)]
    choices: Vec<Choice>,
}

#[derive(Debug, Deserialize)]
struct Choice {
    #[serde(default)]
    delta: Delta,
}

#[derive(Debug, Default, Deserialize)]
struct Delta {
    #[serde(default)]
    content: Option<String>,
}

/// Acumula pedaços de texto brutos vindos da rede e extrai eventos SSE
/// completos assim que uma fronteira de evento (linha em branco dupla)
/// aparece. Mantém estado entre chamadas de `push` para lidar com
/// fragmentação arbitrária dos chunks de rede.
#[derive(Debug, Default)]
pub struct SseAccumulator {
    buffer: String,
}

impl SseAccumulator {
    pub fn new() -> Self {
        Self::default()
    }

    /// Alimenta um novo pedaço de texto recebido da rede. Devolve, em
    /// ordem, os eventos que puderam ser extraídos dos blocos já completos
    /// no buffer interno.
    pub fn push(&mut self, chunk: &str) -> Vec<SseEvent> {
        self.buffer.push_str(chunk);
        let mut events = Vec::new();

        // Eventos SSE terminam em uma linha em branco (\n\n). O
        // llama-server (como a maioria dos servidores OpenAI-compatible)
        // manda um evento `data: ...` por bloco.
        while let Some(pos) = self.buffer.find("\n\n") {
            let block: String = self.buffer.drain(..pos + 2).collect();
            events.extend(parse_sse_block(&block));
        }

        events
    }
}

/// Analisa um bloco SSE completo (uma ou mais linhas, incluindo a linha em
/// branco final) e devolve os eventos `data:` nele contidos.
fn parse_sse_block(block: &str) -> Vec<SseEvent> {
    block
        .lines()
        .filter_map(|line| line.strip_prefix("data:"))
        .map(str::trim)
        .filter(|payload| !payload.is_empty())
        .filter_map(parse_data_payload)
        .collect()
}

fn parse_data_payload(payload: &str) -> Option<SseEvent> {
    if payload == "[DONE]" {
        return Some(SseEvent::Done);
    }

    let chunk: ChatCompletionChunk = serde_json::from_str(payload).ok()?;
    let content = chunk.choices.into_iter().next()?.delta.content?;

    if content.is_empty() {
        None
    } else {
        Some(SseEvent::Delta(content))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_single_complete_block() {
        let mut acc = SseAccumulator::new();
        let events = acc.push(
            "data: {\"choices\":[{\"delta\":{\"content\":\"Ol\\u00e1\"}}]}\n\n",
        );
        assert_eq!(events, vec![SseEvent::Delta("Olá".to_string())]);
    }

    #[test]
    fn parses_multiple_blocks_in_one_push() {
        let mut acc = SseAccumulator::new();
        let raw = "data: {\"choices\":[{\"delta\":{\"content\":\"a\"}}]}\n\n\
                   data: {\"choices\":[{\"delta\":{\"content\":\"b\"}}]}\n\n\
                   data: [DONE]\n\n";
        let events = acc.push(raw);
        assert_eq!(
            events,
            vec![
                SseEvent::Delta("a".to_string()),
                SseEvent::Delta("b".to_string()),
                SseEvent::Done,
            ]
        );
    }

    #[test]
    fn handles_chunk_fragmented_mid_event() {
        // Simula fragmentação de rede: o bloco SSE chega partido em vários
        // pedaços, nenhum deles terminando exatamente em \n\n sozinho.
        let mut acc = SseAccumulator::new();
        let full = "data: {\"choices\":[{\"delta\":{\"content\":\"olá mundo\"}}]}\n\n";
        let mid = full.len() / 2;
        let (first, second) = full.split_at(mid);

        let mut events = acc.push(first);
        assert!(events.is_empty(), "não deve emitir evento antes do bloco completo");

        events = acc.push(second);
        assert_eq!(events, vec![SseEvent::Delta("olá mundo".to_string())]);
    }

    #[test]
    fn ignores_malformed_json_without_panicking() {
        let mut acc = SseAccumulator::new();
        let events = acc.push("data: {not valid json\n\n");
        assert!(events.is_empty());
    }

    #[test]
    fn ignores_empty_content_deltas() {
        let mut acc = SseAccumulator::new();
        // Primeiro chunk do llama-server costuma vir com content vazio ou
        // só role — não deve virar um evento Delta("").
        let events = acc.push(
            "data: {\"choices\":[{\"delta\":{\"role\":\"assistant\",\"content\":\"\"}}]}\n\n",
        );
        assert!(events.is_empty());
    }

    #[test]
    fn done_sentinel_is_recognized() {
        let mut acc = SseAccumulator::new();
        let events = acc.push("data: [DONE]\n\n");
        assert_eq!(events, vec![SseEvent::Done]);
    }
}
