"""Optional Bible-reading tracker: one bookmark per reading run. Chapter zero selects a book, never scores.

Logging a chapter checks the `bible-am` habit before local noon (LIFEOS_TZ) and `bible-pm` after, when those habits exist.
"""
import os
from datetime import datetime
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from pydantic import BaseModel, Field

# Day boundaries and reading times use one configurable zone (IANA name, e.g. America/New_York).
TZ_NAME = os.environ.get("LIFEOS_TZ", "UTC")
LOCAL_TZ = ZoneInfo(TZ_NAME)
BOOKS = {
    "Matthew": 28, "Mark": 16, "Luke": 24, "John": 21,
    "Acts": 28, "Romans": 16, "1 Corinthians": 16, "2 Corinthians": 13,
    "Galatians": 6, "Ephesians": 6, "Philippians": 4, "Colossians": 4,
    "1 Thessalonians": 5, "2 Thessalonians": 3, "1 Timothy": 6, "2 Timothy": 4,
    "Titus": 3, "Philemon": 1, "Hebrews": 13, "James": 5, "1 Peter": 5,
    "2 Peter": 3, "1 John": 5, "2 John": 1, "3 John": 1, "Jude": 1, "Revelation": 22,
}
SCHEMA = """
CREATE TABLE IF NOT EXISTS scripture (
    run TEXT, book TEXT NOT NULL, chapter INTEGER, updated_at INTEGER NOT NULL,
    deleted INTEGER DEFAULT 0, imported_day TEXT, PRIMARY KEY(run, chapter)
);
-- Starting book for each track (evening: the Gospels, morning: Acts to Revelation). Pick another in the app.
INSERT OR IGNORE INTO scripture(run,book,chapter,updated_at,imported_day) VALUES
 ('matthew','Matthew',0,1,NULL), ('secondjohn','2 John',0,1,NULL);
"""


class Reading(BaseModel):
    run: str = Field(pattern=r"^[a-zA-Z0-9_-]{6,64}$")
    book: str = Field(max_length=24)
    chapter: int = Field(ge=0, le=28)
    updated_at: int = Field(ge=1000000000000, le=4102444800000)
    deleted: bool = False


def apply(c, event):
    if event.chapter > BOOKS.get(event.book, -1) or (not event.chapter and event.deleted):
        raise HTTPException(422, "Invalid chapter or book")
    start = c.execute("SELECT book FROM scripture WHERE run=? AND chapter=0", (event.run,)).fetchone()
    if (start and start[0] != event.book) or (not start and event.chapter):
        raise HTTPException(422, "Unknown reading run")
    return c.execute("""INSERT INTO scripture(run,book,chapter,updated_at,deleted) VALUES(?,?,?,?,?)
        ON CONFLICT(run,chapter) DO UPDATE SET updated_at=excluded.updated_at,
        deleted=excluded.deleted, imported_day=NULL WHERE excluded.updated_at > scripture.updated_at
        AND excluded.chapter > 0""", (event.run, event.book, event.chapter, event.updated_at, event.deleted)).rowcount


def project(c, entries):
    # Derive automatic marks without destroying a separate manual check on undo.
    marks = {(e['habit_id'], e['day']): e for e in entries}
    events = []
    for row in c.execute("SELECT * FROM scripture ORDER BY updated_at, run, chapter"):
        e = dict(row)
        events.append(e)
        if not e['chapter'] or e['deleted'] or e['updated_at'] < 1000000000000:
            continue
        dt = datetime.fromtimestamp(e['updated_at']/1000, LOCAL_TZ)
        day = dt.date().isoformat()
        habit = 'bible-am' if dt.hour < 12 else 'bible-pm'
        if marks.get((habit, day), {}).get('updated_at', 0) < e['updated_at']:
            marks[habit, day] = dict(habit_id=habit, day=day, state='yes', value=None, updated_at=e['updated_at'])
    return dict(scripture=events, books_nt=BOOKS, entries=sorted(marks.values(), key=lambda e:e['day']),
                manual_bible=[e for e in entries if e['habit_id'].startswith('bible-')])
