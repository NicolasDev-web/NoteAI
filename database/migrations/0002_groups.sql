-- Grupos de notas (v0.5): organização da sidebar.
-- A exclusão de grupo NÃO exclui notas: o código zera notes.group_id antes
-- de apagar o grupo (sem ON DELETE para não depender do pragma foreign_keys
-- em conexões antigas).

CREATE TABLE groups (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT    NOT NULL,
    color      TEXT    NOT NULL DEFAULT '#c9a15a',
    icon       TEXT    NOT NULL DEFAULT '',
    position   INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

ALTER TABLE notes ADD COLUMN group_id INTEGER;

CREATE INDEX idx_notes_group_id ON notes(group_id);
