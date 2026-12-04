"""Check the release commands against a disposable local Git repository."""

import importlib.util
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/folio.py"
spec = importlib.util.spec_from_file_location("folio_release", SCRIPT)
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        temp = self.enterContext(tempfile.TemporaryDirectory())
        self.home = Path(temp) / "data"
        self.config = release.initialize(self.home)

    def test_config_generation_is_private_and_repeatable(self):
        values = release.settings(self.config)
        self.assertGreater(len(values["READER_SERVICE_TOKEN"]), 32)
        self.assertEqual(self.config.stat().st_mode & 0o777, 0o600)
        self.config.write_text(
            self.config.read_text().replace(
                "DEEPSEEK_API_KEY=\n", "DEEPSEEK_API_KEY=user-setting\n"
            )
        )
        release.initialize(self.home)
        self.assertEqual(
            release.settings(self.config)["DEEPSEEK_API_KEY"], "user-setting"
        )
        self.assertEqual(
            values["READER_SERVICE_TOKEN"],
            release.settings(self.config)["READER_SERVICE_TOKEN"],
        )

    def test_empty_token_and_colliding_ports_rejected(self):
        for edit in (
            lambda s: s.replace("17321", "17322"),
            lambda s: "READER_SERVICE_TOKEN=\n",
        ):
            original = self.config.read_text()
            self.config.write_text(edit(original))
            with self.assertRaises(ValueError):
                release.settings(self.config)
            self.config.write_text(original)

    def test_failed_install_preserves_selection_and_data_and_rollback_switches_code(
        self,
    ):
        repo = self.home.parent / "repo"
        repo.mkdir()

        def git(*args):
            return subprocess.check_output(["git", *args], cwd=repo, text=True).strip()

        git("init", "-q")
        (repo / "file").write_text("release candidate")
        git("add", "file")
        git(
            "-c",
            "user.name=Folio test",
            "-c",
            "user.email=folio@localhost",
            "commit",
            "-qm",
            "fixture",
        )
        sha = git("rev-parse", "HEAD")
        for name in ("old", "stable"):
            ready = self.home / "releases" / name / ".ready"
            ready.parent.mkdir()
            ready.touch()
        release.activate(self.home, "stable", "old")
        sentinel = self.home / "library" / "kept"
        sentinel.write_text("my paper")
        # This archive has no dependency lock. Fail before changing the active version.
        actual = subprocess.run

        def run(cmd, *args, **kwargs):
            if tuple(cmd[1:3]) == ("-m", "venv"):
                raise OSError("simulated broken environment")
            return actual(cmd, *args, **kwargs)

        with patch.object(release, "ROOT", repo), patch.object(subprocess, "run", run):
            with self.assertRaises(OSError):
                release.install(self.home, sha)
        self.assertFalse((self.home / "releases" / sha).exists())
        self.assertEqual(release.state(self.home)["current"], "stable")
        release.rollback(self.home)
        self.assertEqual(
            release.state(self.home), {"current": "old", "previous": "stable"}
        )
        self.assertEqual(sentinel.read_text(), "my paper")
