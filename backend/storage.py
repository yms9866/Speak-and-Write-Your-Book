from __future__ import annotations

import sqlite3
from datetime import datetime, timezone
from html import escape
from pathlib import Path
from typing import Any


BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
DB_PATH = DATA_DIR / "qalflow.sqlite3"

DATA_DIR.mkdir(parents=True, exist_ok=True)


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def connect() -> sqlite3.Connection:
    connection = sqlite3.connect(DB_PATH)
    connection.row_factory = sqlite3.Row
    return connection


def init_db() -> None:
    with connect() as db:
        db.execute(
            """
            CREATE TABLE IF NOT EXISTS projects (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
            """
        )

        db.execute(
            """
            CREATE TABLE IF NOT EXISTS chapters (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_id INTEGER NOT NULL,
                title TEXT NOT NULL,
                body TEXT NOT NULL DEFAULT '',
                body_html TEXT NOT NULL DEFAULT '',
                recording_path TEXT,
                recording_mime_type TEXT,
                sort_order INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
            )
            """
        )

        db.execute(
            """
            CREATE TABLE IF NOT EXISTS chapter_versions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                chapter_id INTEGER NOT NULL,
                title TEXT NOT NULL,
                body TEXT NOT NULL,
                body_html TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                FOREIGN KEY(chapter_id) REFERENCES chapters(id) ON DELETE CASCADE
            )
            """
        )

        _ensure_column(db, "chapters", "recording_path", "TEXT")
        _ensure_column(db, "chapters", "recording_mime_type", "TEXT")
        _ensure_column(db, "chapters", "sort_order", "INTEGER NOT NULL DEFAULT 0")
        _ensure_column(db, "chapters", "body_html", "TEXT NOT NULL DEFAULT ''")
        _ensure_column(db, "chapter_versions", "body_html", "TEXT NOT NULL DEFAULT ''")
        _backfill_chapter_sort_order(db)
        _backfill_chapter_body_html(db)
        db.commit()


def _ensure_column(
    db: sqlite3.Connection,
    table_name: str,
    column_name: str,
    column_type: str,
) -> None:
    rows = db.execute(f"PRAGMA table_info({table_name})").fetchall()
    existing = {row["name"] for row in rows}

    if column_name not in existing:
        db.execute(f"ALTER TABLE {table_name} ADD COLUMN {column_name} {column_type}")


def _backfill_chapter_sort_order(db: sqlite3.Connection) -> None:
    project_ids = [
        row["project_id"]
        for row in db.execute("SELECT DISTINCT project_id FROM chapters")
    ]

    for project_id in project_ids:
        rows = db.execute(
            """
            SELECT id
            FROM chapters
            WHERE project_id = ?
            ORDER BY
                CASE WHEN sort_order IS NULL OR sort_order <= 0 THEN 1 ELSE 0 END,
                sort_order ASC,
                updated_at DESC,
                id DESC
            """,
            (project_id,),
        ).fetchall()

        for index, row in enumerate(rows, start=1):
            db.execute(
                "UPDATE chapters SET sort_order = ? WHERE id = ?",
                (index, row["id"]),
            )


def _backfill_chapter_body_html(db: sqlite3.Connection) -> None:
    rows = db.execute(
        """
        SELECT id, body
        FROM chapters
        WHERE COALESCE(body_html, '') = ''
          AND COALESCE(body, '') != ''
        """
    ).fetchall()

    for row in rows:
        db.execute(
            "UPDATE chapters SET body_html = ? WHERE id = ?",
            (plain_text_to_html(row["body"]), row["id"]),
        )


def ensure_seed_data() -> None:
    with connect() as db:
        existing = db.execute("SELECT COUNT(*) AS count FROM projects").fetchone()["count"]
        if existing:
            return

        now = utc_now()
        cursor = db.execute(
            "INSERT INTO projects (name, created_at, updated_at) VALUES (?, ?, ?)",
            ("የመጀመሪያ ፕሮጀክት", now, now),
        )
        project_id = cursor.lastrowid

        db.execute(
            """
            INSERT INTO chapters (project_id, title, body, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (project_id, "ምዕራፍ 1", "", now, now),
        )
        db.commit()


def list_projects() -> list[dict[str, Any]]:
    with connect() as db:
        projects = [
            row_to_dict(row)
            for row in db.execute("SELECT * FROM projects ORDER BY updated_at DESC, id DESC")
        ]

        for project in projects:
            chapters = [
                row_to_dict(row)
                for row in db.execute(
                    """
                    SELECT
                        id,
                        project_id,
                        title,
                        body,
                        recording_path,
                        recording_mime_type,
                        sort_order,
                        created_at,
                        updated_at,
                        LENGTH(body) AS body_length
                    FROM chapters
                    WHERE project_id = ?
                    ORDER BY sort_order ASC, id ASC
                    """,
                    (project["id"],),
                )
            ]
            project["chapters"] = chapters

        return projects


def create_project(name: str) -> dict[str, Any]:
    now = utc_now()

    with connect() as db:
        cursor = db.execute(
            "INSERT INTO projects (name, created_at, updated_at) VALUES (?, ?, ?)",
            (name, now, now),
        )
        db.commit()
        return get_project(cursor.lastrowid) or {"id": cursor.lastrowid, "name": name}


def get_project(project_id: int) -> dict[str, Any] | None:
    with connect() as db:
        row = db.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()

    return row_to_dict(row) if row else None


def rename_project(project_id: int, name: str) -> dict[str, Any] | None:
    now = utc_now()

    with connect() as db:
        result = db.execute(
            "UPDATE projects SET name = ?, updated_at = ? WHERE id = ?",
            (name, now, project_id),
        )
        db.commit()

    if result.rowcount == 0:
        return None

    return get_project(project_id)


def delete_project(project_id: int) -> bool:
    with connect() as db:
        result = db.execute("DELETE FROM projects WHERE id = ?", (project_id,))
        db.commit()

    return result.rowcount > 0


def create_chapter(project_id: int, title: str) -> dict[str, Any]:
    now = utc_now()

    with connect() as db:
        sort_order = db.execute(
            "SELECT COALESCE(MAX(sort_order), 0) + 1 AS next_order FROM chapters WHERE project_id = ?",
            (project_id,),
        ).fetchone()["next_order"]
        cursor = db.execute(
            """
            INSERT INTO chapters (project_id, title, body, sort_order, created_at, updated_at)
            VALUES (?, ?, '', ?, ?, ?)
            """,
            (project_id, title, sort_order, now, now),
        )
        db.execute(
            "UPDATE projects SET updated_at = ? WHERE id = ?",
            (now, project_id),
        )
        db.commit()

    return get_chapter(cursor.lastrowid) or {"id": cursor.lastrowid, "title": title}


def reorder_chapters(project_id: int, chapter_ids: list[int]) -> dict[str, Any] | None:
    with connect() as db:
        rows = db.execute(
            """
            SELECT id
            FROM chapters
            WHERE project_id = ?
            ORDER BY sort_order ASC, id ASC
            """,
            (project_id,),
        ).fetchall()

        existing_ids = [row["id"] for row in rows]

        if set(chapter_ids) != set(existing_ids) or len(chapter_ids) != len(existing_ids):
            return None

        now = utc_now()
        for index, chapter_id in enumerate(chapter_ids, start=1):
            db.execute(
                "UPDATE chapters SET sort_order = ? WHERE id = ?",
                (index, chapter_id),
            )

        db.execute(
            "UPDATE projects SET updated_at = ? WHERE id = ?",
            (now, project_id),
        )
        db.commit()

    return next((project for project in list_projects() if project["id"] == project_id), None)


def get_chapter(chapter_id: int) -> dict[str, Any] | None:
    with connect() as db:
        row = db.execute("SELECT * FROM chapters WHERE id = ?", (chapter_id,)).fetchone()

    return row_to_dict(row) if row else None


def rename_chapter(chapter_id: int, title: str) -> dict[str, Any] | None:
    chapter = get_chapter(chapter_id)
    if not chapter:
        return None

    now = utc_now()

    with connect() as db:
        db.execute(
            "UPDATE chapters SET title = ?, updated_at = ? WHERE id = ?",
            (title, now, chapter_id),
        )
        db.execute(
            "UPDATE projects SET updated_at = ? WHERE id = ?",
            (now, chapter["project_id"]),
        )
        db.commit()

    return get_chapter(chapter_id)


def update_chapter(
    chapter_id: int,
    title: str,
    body: str,
    body_html: str | None = None,
) -> dict[str, Any] | None:
    current = get_chapter(chapter_id)
    if not current:
        return None

    now = utc_now()
    next_body_html = body_html if body_html is not None else plain_text_to_html(body)

    with connect() as db:
        db.execute(
            """
            INSERT INTO chapter_versions (chapter_id, title, body, body_html, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (
                chapter_id,
                current["title"],
                current.get("body") or "",
                current.get("body_html") or plain_text_to_html(current.get("body") or ""),
                now,
            ),
        )
        db.execute(
            """
            UPDATE chapters
            SET title = ?, body = ?, body_html = ?, updated_at = ?
            WHERE id = ?
            """,
            (title, body, next_body_html, now, chapter_id),
        )
        db.execute(
            "UPDATE projects SET updated_at = ? WHERE id = ?",
            (now, current["project_id"]),
        )
        db.commit()

    return get_chapter(chapter_id)


def autosave_chapter(
    chapter_id: int,
    title: str,
    body: str,
    body_html: str | None = None,
) -> dict[str, Any] | None:
    current = get_chapter(chapter_id)
    if not current:
        return None

    now = utc_now()
    next_body_html = body_html if body_html is not None else plain_text_to_html(body)

    with connect() as db:
        db.execute(
            """
            UPDATE chapters
            SET title = ?, body = ?, body_html = ?, updated_at = ?
            WHERE id = ?
            """,
            (title, body, next_body_html, now, chapter_id),
        )
        db.execute(
            "UPDATE projects SET updated_at = ? WHERE id = ?",
            (now, current["project_id"]),
        )
        db.commit()

    return get_chapter(chapter_id)


def append_chapter_text(chapter_id: int, text: str) -> dict[str, Any] | None:
    current = get_chapter(chapter_id)
    if not current:
        return None

    existing = (current.get("body") or "").strip()
    addition = text.strip()

    if not addition:
        return current

    body = f"{existing}\n{addition}" if existing else addition
    existing_html = (current.get("body_html") or "").strip()
    addition_html = "".join(
        f"<p>{escape(line) or '<br>'}</p>"
        for line in addition.splitlines()
    )
    body_html = f"{existing_html}{addition_html}" if existing_html else plain_text_to_html(body)
    return update_chapter(chapter_id, current["title"], body, body_html)


def delete_chapter(chapter_id: int) -> bool:
    with connect() as db:
        row = db.execute(
            "SELECT project_id FROM chapters WHERE id = ?",
            (chapter_id,),
        ).fetchone()

        result = db.execute("DELETE FROM chapters WHERE id = ?", (chapter_id,))

        if row:
            db.execute(
                "UPDATE projects SET updated_at = ? WHERE id = ?",
                (utc_now(), row["project_id"]),
            )

        db.commit()

    return result.rowcount > 0


def list_versions(chapter_id: int) -> list[dict[str, Any]]:
    with connect() as db:
        return [
            row_to_dict(row)
            for row in db.execute(
                """
                SELECT * FROM chapter_versions
                WHERE chapter_id = ?
                ORDER BY id DESC
                LIMIT 30
                """,
                (chapter_id,),
            )
        ]


def set_chapter_recording(
    chapter_id: int,
    recording_path: str,
    recording_mime_type: str | None,
) -> dict[str, Any] | None:
    current = get_chapter(chapter_id)
    if not current:
        return None

    now = utc_now()

    with connect() as db:
        db.execute(
            """
            UPDATE chapters
            SET recording_path = ?, recording_mime_type = ?, updated_at = ?
            WHERE id = ?
            """,
            (recording_path, recording_mime_type, now, chapter_id),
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
            SET recording_path = NULL, recording_mime_type = NULL, updated_at = ?
            WHERE id = ?
            """,
            (now, chapter_id),
        )
        db.execute(
            "UPDATE projects SET updated_at = ? WHERE id = ?",
            (now, current["project_id"]),
        )
        db.commit()

    return get_chapter(chapter_id)


def row_to_dict(row: sqlite3.Row | None) -> dict[str, Any]:
    return dict(row) if row else {}


def plain_text_to_html(value: str) -> str:
    paragraphs = (value or "").splitlines() or [""]
    return "".join(f"<p>{escape(paragraph) or '<br>'}</p>" for paragraph in paragraphs)
