//! CRUD de notas persistidas em SQLite.
//!
//! Estas funções recebem uma `&Connection` e são chamadas pelos comandos IPC
//! em `lib.rs`. O tipo `Note` é o shape que atravessa o IPC — mantenha-o em
//! sincronia com `src/ipc.ts` no front-end.

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

/// TODO(rust-core-agent): derivar `ts_rs::TS` para gerar `src/ipc.ts`
/// automaticamente e eliminar a manutenção manual do contrato.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Note {
    pub id: i64,
    pub title: String,
    pub body: String,
    /// Grupo ao qual a nota pertence (None = "Sem grupo"). Ver `groups`.
    pub group_id: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
}

fn now_ms() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

const COLS: &str = "id, title, body, group_id, created_at, updated_at";

fn row_to_note(row: &rusqlite::Row) -> rusqlite::Result<Note> {
    Ok(Note {
        id: row.get(0)?,
        title: row.get(1)?,
        body: row.get(2)?,
        group_id: row.get(3)?,
        created_at: row.get(4)?,
        updated_at: row.get(5)?,
    })
}

pub fn create(conn: &Connection, title: &str, body: &str) -> rusqlite::Result<Note> {
    let ts = now_ms();
    conn.execute(
        "INSERT INTO notes (title, body, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)",
        rusqlite::params![title, body, ts],
    )?;
    get(conn, conn.last_insert_rowid())
}

pub fn get(conn: &Connection, id: i64) -> rusqlite::Result<Note> {
    conn.query_row(
        &format!("SELECT {COLS} FROM notes WHERE id = ?1"),
        [id],
        row_to_note,
    )
}

pub fn list(conn: &Connection) -> rusqlite::Result<Vec<Note>> {
    let mut stmt =
        conn.prepare(&format!("SELECT {COLS} FROM notes ORDER BY updated_at DESC"))?;
    let rows = stmt.query_map([], row_to_note)?;
    rows.collect()
}

pub fn update(conn: &Connection, id: i64, title: &str, body: &str) -> rusqlite::Result<Note> {
    conn.execute(
        "UPDATE notes SET title = ?2, body = ?3, updated_at = ?4 WHERE id = ?1",
        rusqlite::params![id, title, body, now_ms()],
    )?;
    get(conn, id)
}

pub fn delete(conn: &Connection, id: i64) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM notes WHERE id = ?1", [id])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    #[test]
    fn crud_round_trip() {
        let conn = db::open_in_memory().unwrap();

        let n = create(&conn, "Título", "corpo").unwrap();
        assert_eq!(n.title, "Título");
        assert!(n.id > 0);

        let fetched = get(&conn, n.id).unwrap();
        assert_eq!(fetched.body, "corpo");

        let updated = update(&conn, n.id, "Novo", "novo corpo").unwrap();
        assert_eq!(updated.title, "Novo");
        assert!(updated.updated_at >= n.created_at);

        assert_eq!(list(&conn).unwrap().len(), 1);

        delete(&conn, n.id).unwrap();
        assert_eq!(list(&conn).unwrap().len(), 0);
    }
}
