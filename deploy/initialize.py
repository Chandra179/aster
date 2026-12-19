"""Create the first local Aster database without replacing existing state."""
import os
from pathlib import Path
import sqlite3
import tempfile


def initialize(directory):
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    target = directory / 'aster.db'
    if target.exists() or target.is_symlink() or any(directory.glob('aster.db-*')):
        raise FileExistsError('Refusing to replace an existing database or journal')
    with tempfile.TemporaryDirectory(dir=directory) as tmp:
        path = Path(tmp) / 'new.db'
        db = sqlite3.connect(path)
        try:
            db.execute('PRAGMA foreign_keys=ON')
            db.execute('CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL)')
            db.execute('CREATE TABLE aster_kv(key TEXT PRIMARY KEY, value TEXT NOT NULL, expires INTEGER)')
            for file in sorted(Path('migrations').glob('*.sql')):
                db.executescript(file.read_text())
                db.execute('INSERT INTO d1_migrations(name) VALUES(?)', (file.name,))
            db.commit()
            for table in ('users', 'article_state', 'news_posts', 'sessions'):
                db.execute(f'SELECT 1 FROM {table} LIMIT 1')
            if db.execute('PRAGMA integrity_check').fetchall() != [('ok',)] or db.execute('PRAGMA foreign_key_check').fetchone():
                raise ValueError('SQLite checks failed')
        finally:
            db.close()
        path.chmod(0o600)
        os.link(path, target)


if __name__ == '__main__':
    os.umask(0o077)
    initialize(Path.home() / '.local/share/aster')
