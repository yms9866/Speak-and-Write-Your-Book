from __future__ import annotations

import os
import sqlite3
from datetime import datetime
from pathlib import Path
from typing import Any


BASE_DIR = Path(__file__).resolve().parent
DB_PATH = Path(os.getenv("QALFLOW_DB", BASE_DIR / "data" / "qalflow.sqlite3"))


def connect() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(DB_PATH)
    connection.row_factory = sqlite3.Row
    return connection


def init_db() -> None:
    with connect() as db:
        db.executescript(
            """
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS projects (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS chapters (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_id INTEGER NOT NULL,
                title TEXT NOT NULL,
                body TEXT NOT NULL DEFAULT '',
                recording_path TEXT,
                recording_mime_type TEXT,
                recording_uploaded_at TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS chapter_versions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                chapter_id INTEGER NOT NULL,
                title TEXT NOT NULL,
                body TEXT NOT NULL,
                created_at TEXT NOT NULL,
                FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE CASCADE
            );
            """
        )
        ensure_column(db, "chapters", "recording_path", "TEXT")
        ensure_column(db, "chapters", "recording_mime_type", "TEXT")
        ensure_column(db, "chapters", "recording_uploaded_at", "TEXT")
        db.commit()


def ensure_column(db: sqlite3.Connection, table: str, column: str, column_type: str) -> None:
    columns = [row["name"] for row in db.execute(f"PRAGMA table_info({table})").fetchall()]
    if column not in columns:
        db.execute(f"ALTER TABLE {table} ADD COLUMN {column} {column_type}")


def ensure_seed_data() -> None:
    with connect() as db:
        count = db.execute("SELECT COUNT(*) AS count FROM projects").fetchone()["count"]
    if count:
        return

    project = create_project("QalFlow")
    create_chapter(project["id"], "ምዕራፍ 1")


def list_projects() -> list[dict[str, Any]]:
    with connect() as db:
        projects = [
            row_to_dict(row)
            for row in db.execute(
                "SELECT * FROM projects ORDER BY updated_at DESC, id DESC"
            ).fetchall()
        ]
        for project in projects:
            rows = db.execute(
                """
                SELECT id, project_id, title, created_at, updated_at,
                       length(body) AS body_length,
                       recording_path,
                       recording_mime_type,
                       recording_uploaded_at
                FROM chapters
                WHERE project_id = ?
                ORDER BY created_at ASC, id ASC
                """,
                (project["id"],),
            ).fetchall()
            project["chapters"] = [row_to_dict(row) for row in rows]
        return projects


def create_project(name: str) -> dict[str, Any]:
    now = utc_now()
    with connect() as db:
        cursor = db.execute(
            "INSERT INTO projects (name, created_at, updated_at) VALUES (?, ?, ?)",
            (name.strip(), now, now),
        )
        project_id = cursor.lastrowid
        db.commit()
    return get_project(project_id)


def rename_project(project_id: int, name: str) -> dict[str, Any] | None:
    now = utc_now()
    with connect() as db:
        cursor = db.execute(
            "UPDATE projects SET name = ?, updated_at = ? WHERE id = ?",
            (name.strip(), now, project_id),
        )
        db.commit()
    return get_project(project_id) if cursor.rowcount else None


def delete_project(project_id: int) -> bool:
    chapter_ids = []
    with connect() as db:
        rows = db.execute("SELECT id FROM chapters WHERE project_id = ?", (project_id,)).fetchall()
        chapter_ids = [row["id"] for row in rows]
        cursor = db.execute("DELETE FROM projects WHERE id = ?", (project_id,))
        db.commit()

    # The caller can delete recording files for these chapters.
    return cursor.rowcount > 0


def get_project(project_id: int) -> dict[str, Any]:
    with connect() as db:
        row = db.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
    return row_to_dict(row) if row else {}


def create_chapter(project_id: int, title: str) -> dict[str, Any]:
    now = utc_now()
    with connect() as db:
        cursor = db.execute(
            """
            INSERT INTO chapters (project_id, title, body, created_at, updated_at)
            VALUES (?, ?, '', ?, ?)
            """,
            (project_id, title.strip(), now, now),
        )
        db.execute(
            "UPDATE projects SET updated_at = ? WHERE id = ?",
            (now, project_id),
        )
        chapter_id = cursor.lastrowid
        db.commit()
    return get_chapter(chapter_id) or {}


def rename_chapter(chapter_id: int, title: str) -> dict[str, Any] | None:
    current = get_chapter(chapter_id)
    if not current:
        return None

    now = utc_now()
    with connect() as db:
        db.execute(
            "UPDATE chapters SET title = ?, updated_at = ? WHERE id = ?",
            (title.strip(), now, chapter_id),
        )
        db.execute(
            "UPDATE projects SET updated_at = ? WHERE id = ?",
            (now, current["project_id"]),
        )
        db.commit()
    return get_chapter(chapter_id)


def delete_chapter(chapter_id: int) -> dict[str, Any] | None:
    current = get_chapter(chapter_id)
    if not current:
        return None

    now = utc_now()
    with connect() as db:
        db.execute("DELETE FROM chapters WHERE id = ?", (chapter_id,))
        db.execute(
            "UPDATE projects SET updated_at = ? WHERE id = ?",
            (now, current["project_id"]),
        )
        db.commit()
    return current


def get_chapter(chapter_id: int) -> dict[str, Any] | None:
    with connect() as db:
        row = db.execute("SELECT * FROM chapters WHERE id = ?", (chapter_id,)).fetchone()
    return row_to_dict(row) if row else None


def update_chapter(chapter_id: int, title: str, body: str) -> dict[str, Any] | None:
    current = get_chapter(chapter_id)
    if not current:
        return None

    now = utc_now()
    with connect() as db:
        db.execute(
            """
            UPDATE chapters
            SET title = ?, body = ?, updated_at = ?
            WHERE id = ?
            """,
            (title.strip(), body, now, chapter_id),
        )
        db.execute(
            "UPDATE projects SET updated_at = ? WHERE id = ?",
            (now, current["project_id"]),
        )
        db.execute(
            """
            INSERT INTO chapter_versions (chapter_id, title, body, created_at)
            VALUES (?, ?, ?, ?)
            """,
            (chapter_id, title.strip(), body, now),
        )
        db.commit()
    return get_chapter(chapter_id)


def append_chapter_text(chapter_id: int, text: str) -> dict[str, Any] | None:
    current = get_chapter(chapter_id)
    if not current:
        return None

    separator = "\n" if current["body"].strip() else ""
    body = f"{current['body']}{separator}{text}"
    now = utc_now()
    with connect() as db:
        db.execute(
            """
            UPDATE chapters
            SET body = ?, updated_at = ?
            WHERE id = ?
            """,
            (body, now, chapter_id),
        )
        db.execute(
            "UPDATE projects SET updated_at = ? WHERE id = ?",
            (now, current["project_id"]),
        )
        db.commit()
    return get_chapter(chapter_id)


def set_chapter_recording(
    chapter_id: int,
    recording_path: str,
    mime_type: str | None,
) -> dict[str, Any] | None:
    current = get_chapter(chapter_id)
    if not current:
        return None

    now = utc_now()
    with connect() as db:
        db.execute(
            """
            UPDATE chapters
            SET recording_path = ?, recording_mime_type = ?, recording_uploaded_at = ?, updated_at = ?
            WHERE id = ?
            """,
            (recording_path, mime_type, now, now, chapter_id),
        )
        db.execute(
            "UPDATE projects SET updated_at = ? WHERE id = ?",
            (now, current["project_id"]),
        )
        db.commit()

    return get_chapter(chapter_id)


def clear_chapter_recording(chapter_id: int) -> dict[str, Any] | None:
    current = get_chapter(chapter_id)
    if not current:
        return None

    now = utc_now()
    with connect() as db:
        db.execute(
            """
            UPDATE chapters
            SET recording_path = NULL, recording_mime_type = NULL, recording_uploaded_at = NULL, updated_at = ?
            WHERE id = ?
            """,
            (now, chapter_id),
        )
        db.commit()
    return get_chapter(chapter_id)


def list_versions(chapter_id: int) -> list[dict[str, Any]]:
    with connect() as db:
        rows = db.execute(
            """
            SELECT * FROM chapter_versions
            WHERE chapter_id = ?
            ORDER BY created_at DESC, id DESC
            LIMIT 30
            """,
            (chapter_id,),
        ).fetchall()
    return [row_to_dict(row) for row in rows]


def row_to_dict(row: sqlite3.Row | None) -> dict[str, Any]:
    if row is None:
        return {}
    return {key: row[key] for key in row.keys()}


def utc_now() -> str:
    return datetime.utcnow().isoformat(timespec="seconds") + "Z"
