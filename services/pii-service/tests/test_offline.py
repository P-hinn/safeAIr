"""Die erste lokale E-Mail-Prüfung muss ohne Netz und ohne Cache funktionieren."""

import os
import subprocess
import sys


def test_presidio_email_validation_does_not_download_the_public_suffix_list(tmp_path):
    env = {**os.environ, "TLDEXTRACT_CACHE": str(tmp_path)}
    env.pop("TLDEXTRACT_PUBLIC_SUFFIX_LIST_URLS", None)
    # tldextract übernimmt seine Einstellungen beim ersten Import.
    code = """
from unittest.mock import patch
with patch('requests.sessions.Session.send', side_effect=AssertionError('Netzwerkzugriff')) as send:
    import app.main
    from presidio_analyzer.predefined_recognizers import EmailRecognizer
    assert EmailRecognizer().validate_result('lena@example.org')
    send.assert_not_called()
"""
    subprocess.run([sys.executable, "-c", code], env=env, check=True)
