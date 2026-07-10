//! Busca full-text sobre as notas via FTS5.
//!
//! Base funcional: casa o termo do usuário contra o índice `notes_fts` e
//! retorna as notas ordenadas por relevância (bm25).
//!
//! TODO(rust-core-agent): expandir para prefix search, highlight de trechos
//! (snippet()) e, em v0.8, fundir com a busca semântica (sqlite-vec).

use crate::notes::Note;
use rusqlite::Connection;

pub fn search(conn: &Connection, query: &str) -> rusqlite::Result<Vec<Note>> {
    let q = query.trim();
    if q.is_empty() {
        return crate::notes::list(conn);
    }

    // Trata a entrada do usuário como uma frase literal para não vazar a
    // sintaxe do FTS5 (aspas, `*`, operadores) e causar erro de parse.
    let phrase = format!("\"{}\"", q.replace('"', "\"\""));

    let mut stmt = conn.prepare(
        "SELECT n.id, n.title, n.body, n.group_id, n.created_at, n.updated_at \
         FROM notes_fts f JOIN notes n ON n.id = f.rowid \
         WHERE notes_fts MATCH ?1 \
         ORDER BY bm25(notes_fts)",
    )?;
    let rows = stmt.query_map([phrase], |row| {
        Ok(Note {
            id: row.get(0)?,
            title: row.get(1)?,
            body: row.get(2)?,
            group_id: row.get(3)?,
            created_at: row.get(4)?,
            updated_at: row.get(5)?,
        })
    })?;
    rows.collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{db, notes};

    #[test]
    fn finds_by_body_term() {
        let conn = db::open_in_memory().unwrap();
        notes::create(&conn, "Reunião", "discutir orçamento anual").unwrap();
        notes::create(&conn, "Compras", "leite e pão").unwrap();

        let hits = search(&conn, "orçamento").unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].title, "Reunião");

        // Query vazia devolve todas as notas.
        assert_eq!(search(&conn, "   ").unwrap().len(), 2);
    }
}
