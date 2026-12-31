"""Portable owner dispatch and actual isolated worker/one-shot integration."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import types
import unittest
from unittest import mock

from tools import pentad_file_tool as file_tool
import pentad_tools_file_client as owner
import test_pentad_worker as worker_suite


class RoutingTests(unittest.TestCase):
    def test_explicit_host_routes_and_portable_receipts(self):
        for op, options in [
            ('media.vertical', {'marks': 'on', 'game': 'fixture'}),
            ('media.vertical', {'audioMix': '[]'}),
            ('media.trim', {'precise': 'yes'}),
            ('media.trim', {'audioMix': '[]', 'audioSourceId': '1:2:3:4'}),
            ('media.fit', {'audioMix': '[]'}),
            ('media.gif', {'start': '1', 'end': '2'}),
            ('media.reel', {'name': 'Highlights_1'}),
            ('text.translate', {'target': 'en'}), ('image.barcode', {}),
        ]:
            with self.subTest(op=op, options=options):
                self.assertEqual(owner.route({'operation': op, 'options': options}), 'host')
        for op in owner.PORTABLE - {'image.barcode'}:
            self.assertEqual(owner.route({'operation': op, 'options': {}}), 'owner')
        self.assertEqual(owner.route({'operation': 'media.vertical', 'options': {'marks': 'off'}}), 'owner')
        self.assertEqual(owner.route({'operation': 'image.barcode', 'options': {'qrOnly': True}}), 'owner')
        for payload in [
            {'operation': 'media.vertical', 'options': {'marks': 'on', 'bogus': 'x'}},
            {'operation': 'media.subtitles', 'text': 'x'},
            {'operation': 'media.silence', 'options': []},
            {'operation': 'pdf.lock', 'unexpected': True},
        ]:
            with self.assertRaises(file_tool.ToolError):
                owner.route(payload)

    def test_missing_old_and_partial_host_owner_never_call_legacy_writer(self):
        class Fake:
            def __init__(self):
                raise AssertionError('must not dispatch')
            def run(self, payload, **kwargs): pass
            def cancel(self): pass
        payload = {'operation': 'archive.create', 'inputs': ['file:///fixture'], 'options': {'format': 'zip'}}
        for protocol, ops in ((2, {'archive.create': True}), (1, {})):
            package = types.ModuleType('pentad_tools'); package.__path__ = []
            api = types.ModuleType('pentad_tools.host'); api.HOST_PROTOCOL = protocol; api.FileSession = Fake
            catalog = types.ModuleType('pentad_tools.catalog'); catalog.TOOLS = ops
            with mock.patch.dict(sys.modules, {'pentad_tools': package, 'pentad_tools.host': api, 'pentad_tools.catalog': catalog}):
                with mock.patch.object(file_tool, 'execute', side_effect=AssertionError('legacy writer ran')):
                    with self.assertRaises(file_tool.ToolError) as error:
                        file_tool.dispatch(payload)
                    self.assertEqual(error.exception.reason, 'unavailable')
        with mock.patch.dict(sys.modules, {'pentad_tools.host': None}):
            with self.assertRaises(file_tool.ToolError) as error:
                file_tool.dispatch(payload)
            self.assertEqual(error.exception.reason, 'unavailable')

    def test_started_owner_failure_is_terminal_and_not_replayed(self):
        fake = mock.Mock()
        fake.run.return_value = {'ok': False, 'errorCode': 'unavailable', 'reason': 'Native backend missing'}
        payload = {'operation': 'pdf.lock', 'inputs': ['file:///fixture'], 'options': {'password': 'synthetic'}}
        with mock.patch.object(owner, 'owner_for', return_value=mock.Mock(return_value=fake)):
            with mock.patch.object(file_tool, 'execute', side_effect=AssertionError('duplicate writer')):
                with self.assertRaises(file_tool.ToolError) as error:
                    file_tool.dispatch(payload)
                self.assertEqual(error.exception.reason, 'unavailable')
                fake.run.assert_called_once_with(payload, progress=None)


@unittest.skipUnless(worker_suite.HAS_FILE_OWNER, "Requires compatible installed Pentad Tools host API")
class RealOwnerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.env = dict(os.environ, HOME=str(self.root), TMPDIR=str(self.root), XDG_CACHE_HOME=str(self.root/'cache'),
                        XDG_STATE_HOME=str(self.root/'state'), XDG_CONFIG_HOME=str(self.root/'config'))
        for name in ('DISPLAY', 'WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'HYPRLAND_INSTANCE_SIGNATURE'):
            self.env.pop(name, None)
        self.worker = worker_suite.WorkerProcess(self.env, self.root/'cache')
        self.addCleanup(self.worker.drain)
        self.assertEqual(self.worker.next()['type'], 'hello')

    def file_job(self, ident, operation, paths, **options):
        request = {'operation': operation, 'inputs': [p.as_uri() for p in paths], 'options': options}
        return self.worker.call(ident, 'file.run', request)

    def test_actual_worker_and_oneshot_share_new_archive_owner(self):
        source = self.root / 'Київ ; - source.txt'
        source.write_bytes(b'exact fixture')
        value = self.file_job(1, 'archive.create', [source], format='zip')
        self.assertTrue(value['ok'], value)
        packed = self.root / value['value']['outputs'][0]['name']
        self.assertEqual(packed.stat().st_mode & 0o777, 0o600)
        result = self.file_job(2, 'archive.extract', [packed])
        self.assertTrue(result['ok'], result)
        folder = self.root / result['value']['outputs'][0]['name']
        self.assertEqual((folder/source.name).read_bytes(),source.read_bytes())
        self.assertEqual(folder.stat().st_mode & 0o777, 0o700)
        # One-shot exec uses the exact same typed request and returns canonical
        # output permissions, no duplicate file publication or leftover job.
        req = {'operation': 'checksum', 'inputs': [], 'options': {}, 'text': 'synthetic Київ'}
        result = subprocess.run([sys.executable, '-I', str(Path(file_tool.__file__).resolve())],
                                input=json.dumps(req).encode(), cwd=self.root, env=self.env,
                                capture_output=True, timeout=15, check=True)
        other = self.worker.call(3, 'file.run', req)
        self.assertEqual(json.loads(result.stdout), other['value'])
        self.assertEqual(other['value']['text'],hashlib.sha256(req['text'].encode()).hexdigest())
        self.assertFalse(list(self.root.glob('.pentad-tool-*')))

    @unittest.skipUnless(shutil.which('qpdf') and shutil.which('magick'), "Requires native qpdf and ImageMagick")
    def test_actual_worker_and_oneshot_preserve_private_pdf_password_flow(self):
        source = self.root / 'fixture.pdf'
        subprocess.run(['magick','-size','120x160','xc:gray20',str(source)], check=True)
        before = source.read_bytes()
        password = '  Київ 💙  '
        result = self.file_job(1,'pdf.lock',[source],password=password)
        self.assertTrue(result['ok'],result)
        protected = self.root/result['value']['outputs'][0]['name']
        self.assertEqual(protected.stat().st_mode & 0o777,0o600)
        wrong=self.file_job(2,'pdf.unlock',[protected],password='wrong')
        self.assertFalse(wrong['ok'],wrong)
        req={'operation':'pdf.unlock','inputs':[protected.as_uri()],'options':{'password':password}}
        outcome=subprocess.run([sys.executable,'-I',str(Path(file_tool.__file__).resolve())],input=json.dumps(req).encode(),
                               cwd=self.root,env=self.env,capture_output=True,timeout=15,check=True)
        unlocked=self.root/json.loads(outcome.stdout)['outputs'][0]['name']
        self.assertEqual(unlocked.stat().st_mode & 0o777,0o600)
        self.assertEqual(source.read_bytes(),before)
        self.assertFalse(list(self.root.glob('.pentad-tool-*')))
