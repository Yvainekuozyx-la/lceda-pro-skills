"""Archive format tests, without importing any code from the input archive."""
import json
import runpy
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

convert = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'scripts/import-epro2.py'))['convert']


def header(kind, uid):
    return '{"type":"DOCHEAD"}||' + json.dumps(dict(docType=kind, uuid=uid)) + '|\n'


class ArchiveTest(unittest.TestCase):
    def convert_content(self, name, body):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            file = root / 'sample.epro2'
            with ZipFile(file, 'w') as z:
                z.writestr(name, body)
            counts = convert(file, root)
            return counts, (root / 'PCB-1.epcb2').read_text(encoding='utf8')

    def test_split(self):
        pcb = header('PCB', 'board')
        counts, body = self.convert_content('nested/export.epru',
            header('SCH_PAGE', 'one') + header('SCH_PAGE', 'two') + pcb + header('DEVICE', 'ignore'))
        self.assertEqual(counts, {'PCB': 1, 'SCH_PAGE': 2, 'DEVICE': 1})
        self.assertEqual(body, pcb)

    def test_duplicate(self):
        with self.assertRaisesRegex(ValueError, 'repeated'):
            self.convert_content('doc.epru', header('PCB', 'board') * 2)

    def test_path(self):
        with self.assertRaisesRegex(ValueError, 'unsafe'):
            self.convert_content('../doc.epru', header('PCB', 'board'))

    def test_empty(self):
        with self.assertRaisesRegex(ValueError, 'No supported'):
            self.convert_content('doc.epru', header('DEVICE', 'ignore'))


if __name__ == '__main__':
    unittest.main()
