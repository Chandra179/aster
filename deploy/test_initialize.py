import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from initialize import initialize


class FreshInstall(unittest.TestCase):
    @patch('initialize.sqlite3.connect')
    def test_create_once(self, connect):
        db = MagicMock()
        db.execute.return_value.fetchall.return_value = [('ok',)]
        db.execute.return_value.fetchone.return_value = None

        def create(path):
            path.touch()
            return db

        connect.side_effect = create
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp) / 'aster'
            initialize(data)
            path = data / 'aster.db'
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            migrations = sorted(Path('migrations').glob('*.sql'))
            self.assertEqual([call.args[0] for call in db.executescript.call_args_list],
                             [file.read_text() for file in migrations])
            db.commit.assert_called_once()
            db.close.assert_called_once()
            path.write_bytes(b'saved')
            with self.assertRaises(FileExistsError):
                initialize(data)
            connect.assert_called_once()
            self.assertEqual(path.read_bytes(), b'saved')


if __name__ == '__main__':
    unittest.main()
