import contextlib
import io
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch
import migrate


class ImportTest(unittest.TestCase):
    def test_copy(self):
        source = sqlite3.connect(':memory:')
        source.row_factory = sqlite3.Row
        source.execute('CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY, name TEXT)')
        for file in sorted(Path('migrations').glob('*.sql')):
            source.executescript(file.read_text())
            source.execute('INSERT INTO d1_migrations(name) VALUES(?)', (file.name,))
        source.execute("INSERT INTO users VALUES('u','sub','Reader',NULL,1)")
        source.execute("INSERT INTO article_state(user_id,article_link,read_at,updated_at) VALUES('u','https://example.org',1,2)")
        dump = '\n'.join(source.iterdump())

        def api(path, payload=None, raw=False):
            if path.endswith('/query'):
                return {'result': [{'results': [dict(row) for row in source.execute(payload['sql'])]}]}
            if raw:
                return 'fixture'
            return {'result': [{'name':'aggregate'}], 'result_info':{}}

        with tempfile.TemporaryDirectory() as tmp, patch.object(migrate, 'DATA', Path(tmp)), \
             patch.object(migrate, 'api', api), patch.object(migrate, 'export_sql', return_value=dump), \
             contextlib.redirect_stdout(io.StringIO()):
            target = Path(tmp) / 'aster.db'
            source.execute("INSERT INTO users VALUES('v','other','Other',NULL,1)")
            with self.assertRaisesRegex(ValueError, 'Row count'):
                migrate.migrate()
            self.assertFalse(target.exists())
            source.execute("DELETE FROM users WHERE id='v'")
            migrate.migrate()
            with self.assertRaises(FileExistsError):
                migrate.migrate()
            db = sqlite3.connect(target)
            self.assertEqual(db.execute('SELECT read_at FROM article_state').fetchone(), (1,))
            self.assertEqual(db.execute('SELECT value FROM aster_kv').fetchone(), ('fixture',))
            db.close()
        source.close()


if __name__ == '__main__':
    unittest.main()
