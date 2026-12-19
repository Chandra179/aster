import sqlite3
import tempfile
import unittest
from pathlib import Path
from initialize import initialize


class FreshInstall(unittest.TestCase):
    def test_create_once(self):
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp) / 'aster'
            initialize(data)
            path = data / 'aster.db'
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            db = sqlite3.connect(path)
            try:
                files = sorted(p.name for p in Path('migrations').glob('*.sql'))
                self.assertEqual([r[0] for r in db.execute('SELECT name FROM d1_migrations ORDER BY id')], files)
                self.assertEqual(db.execute('SELECT COUNT(*) FROM users').fetchone(), (0,))
                db.execute("INSERT INTO aster_kv VALUES('test','saved',NULL)")
                db.commit()
                with self.assertRaises(FileExistsError):
                    initialize(data)
                self.assertEqual(db.execute('SELECT value FROM aster_kv').fetchone(), ('saved',))
            finally:
                db.close()


if __name__ == '__main__':
    unittest.main()
