//! CRUD de grupos de notas (v0.5) — organização da sidebar.
//!
//! Mesmo padrão do módulo `notes`: funções puras sobre `&Connection`,
//! chamadas pelos comandos IPC em `lib.rs`. O tipo `Group` atravessa o IPC —
//! mantenha em sincronia com `src/ipc.ts`.

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Group {
    pub id: i64,
    pub name: String,
    /// Cor de destaque do grupo na sidebar (hex, ex.: "#c9a15a").
    pub color: String,
    /// Emoji/ícone opcional (string vazia = sem ícone).
    pub icon: String,
    pub position: i64,
    /// Quantidade de notas no grupo (calculada, não persistida).
    pub note_count: i64,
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

fn row_to_group(row: &rusqlite::Row) -> rusqlite::Result<Group> {
    Ok(Group {
        id: row.get(0)?,
        name: row.get(1)?,
        color: row.get(2)?,
        icon: row.get(3)?,
        position: row.get(4)?,
        note_count: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

const SELECT: &str = "SELECT g.id, g.name, g.color, g.icon, g.position,
        (SELECT count(*) FROM notes n WHERE n.group_id = g.id) AS note_count,
        g.created_at, g.updated_at
     FROM groups g";

pub fn create(conn: &Connection, name: &str, color: &str, icon: &str) -> rusqlite::Result<Group> {
    let ts = now_ms();
    // Novo grupo entra no fim da lista.
    let position: i64 = conn.query_row(
        "SELECT coalesce(max(position), -1) + 1 FROM groups",
        [],
        |r| r.get(0),
    )?;
    conn.execute(
        "INSERT INTO groups (name, color, icon, position, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
        rusqlite::params![name, color, icon, position, ts],
    )?;
    get(conn, conn.last_insert_rowid())
}

pub fn get(conn: &Connection, id: i64) -> rusqlite::Result<Group> {
    conn.query_row(&format!("{SELECT} WHERE g.id = ?1"), [id], row_to_group)
}

pub fn list(conn: &Connection) -> rusqlite::Result<Vec<Group>> {
    let mut stmt = conn.prepare(&format!("{SELECT} ORDER BY g.position, g.id"))?;
    let rows = stmt.query_map([], row_to_group)?;
    rows.collect()
}

pub fn update(
    conn: &Connection,
    id: i64,
    name: &str,
    color: &str,
    icon: &str,
) -> rusqlite::Result<Group> {
    conn.execute(
        "UPDATE groups SET name = ?2, color = ?3, icon = ?4, updated_at = ?5 WHERE id = ?1",
        rusqlite::params![id, name, color, icon, now_ms()],
    )?;
    get(conn, id)
}

/// Exclui o grupo SEM excluir as notas: elas voltam para "Sem grupo"
/// (group_id NULL) na mesma transação.
pub fn delete(conn: &Connection, id: i64) -> rusqlite::Result<()> {
    conn.execute_batch("BEGIN")?;
    let result = (|| {
        conn.execute(
            "UPDATE notes SET group_id = NULL WHERE group_id = ?1",
            [id],
        )?;
        conn.execute("DELETE FROM groups WHERE id = ?1", [id])?;
        Ok(())
    })();
    match result {
        Ok(()) => conn.execute_batch("COMMIT"),
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(e)
        }
    }
}

/// Move uma nota para um grupo (ou para "Sem grupo", com `None`).
pub fn set_note_group(
    conn: &Connection,
    note_id: i64,
    group_id: Option<i64>,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE notes SET group_id = ?2 WHERE id = ?1",
        rusqlite::params![note_id, group_id],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{db, notes};

    #[test]
    fn crud_round_trip_with_note_count() {
        let conn = db::open_in_memory().unwrap();

        let g = create(&conn, "Estudos", "#c9a15a", "📚").unwrap();
        assert_eq!(g.name, "Estudos");
        assert_eq!(g.note_count, 0);

        let n = notes::create(&conn, "Nota", "corpo").unwrap();
        set_note_group(&conn, n.id, Some(g.id)).unwrap();
        assert_eq!(get(&conn, g.id).unwrap().note_count, 1);

        let updated = update(&conn, g.id, "Trabalho", "#e0796b", "").unwrap();
        assert_eq!(updated.name, "Trabalho");
        assert_eq!(updated.color, "#e0796b");

        // Excluir o grupo preserva a nota, que volta para "Sem grupo".
        delete(&conn, g.id).unwrap();
        assert!(list(&conn).unwrap().is_empty());
        let orphan = notes::get(&conn, n.id).unwrap();
        assert_eq!(orphan.group_id, None);
    }

    #[test]
    fn new_groups_append_to_the_end() {
        let conn = db::open_in_memory().unwrap();
        let a = create(&conn, "A", "#111111", "").unwrap();
        let b = create(&conn, "B", "#222222", "").unwrap();
        assert!(b.position > a.position);
        let all = list(&conn).unwrap();
        assert_eq!(all[0].id, a.id);
        assert_eq!(all[1].id, b.id);
    }
}
