"""Create a consistent snapshot even while SQLite is in WAL mode."""
import os
from pathlib import Path
import sqlite3
import tempfile
from datetime import datetime, timezone

os.umask(0o077)
root = Path.home() / '.local/share'
directory = root / 'aster-backups'
directory.mkdir(exist_ok=True, parents=True)
stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
with tempfile.TemporaryDirectory(dir=directory) as temp:
    path = Path(temp) / 'backup.db'
    source = sqlite3.connect((root / 'aster/aster.db').as_uri() + '?mode=ro', uri=True)
    dest = sqlite3.connect(path)
    source.backup(dest, pages=256)
    source.close()
    if dest.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
        raise ValueError('Invalid backup')
    dest.close()
    path.rename(directory / ('aster-' + stamp + '.db'))
for old in sorted(directory.glob('aster-*.db'))[:-14]:
    old.unlink()
