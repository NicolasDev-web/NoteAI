//! Conexão SQLite, PRAGMAs e migrations.
//!
//! WAL é ligado desde a primeira abertura (regra técnica do MVP): evita
//! contenção de escrita e dor de cabeça quando o app ganhar múltiplas janelas.

use rusqlite::Connection;
use std::path::Path;

/// Versão atual do schema. Incremente ao adicionar migrations.
const SCHEMA_VERSION: i64 = 2;

/// SQL das migrations, embutido no binário em ordem de aplicação.
const MIGRATIONS: &[(i64, &str)] = &[
    (1, include_str!("../../../database/migrations/0001_init.sql")),
    (2, include_str!("../../../database/migrations/0002_groups.sql")),
];

/// Abre (ou cria) o banco no caminho dado, aplica PRAGMAs e migrations pendentes.
pub fn open(path: &Path) -> Result<Connection, String> {
    let conn = Connection::open(path).map_err(|e| format!("abrir banco: {e}"))?;

    // Loopback de configuração — WAL + chaves estrangeiras + sync balanceado.
    conn.pragma_update(None, "journal_mode", "WAL")
        .map_err(|e| format!("WAL: {e}"))?;
    conn.pragma_update(None, "synchronous", "NORMAL")
        .map_err(|e| format!("synchronous: {e}"))?;
    conn.pragma_update(None, "foreign_keys", true)
        .map_err(|e| format!("foreign_keys: {e}"))?;

    run_migrations(&conn)?;
    Ok(conn)
}

/// Cria um banco em memória já migrado — usado pelos testes.
#[cfg(test)]
pub fn open_in_memory() -> Result<Connection, String> {
    let conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
    run_migrations(&conn)?;
    Ok(conn)
}

fn run_migrations(conn: &Connection) -> Result<(), String> {
    let current: i64 = conn
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .map_err(|e| format!("ler user_version: {e}"))?;

    for (version, sql) in MIGRATIONS {
        if *version > current {
            conn.execute_batch(sql)
                .map_err(|e| format!("migration {version}: {e}"))?;
        }
    }

    if current < SCHEMA_VERSION {
        conn.pragma_update(None, "user_version", SCHEMA_VERSION)
            .map_err(|e| format!("gravar user_version: {e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrations_create_notes_and_fts() {
        let conn = open_in_memory().unwrap();
        // A tabela base e a virtual table FTS devem existir.
        let count: i64 = conn
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE name IN ('notes','notes_fts')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 2);
    }
}
