import os
import tempfile

# Tests run without sign-in unless a test opts into a mode (see test_auth.py).
os.environ.setdefault("LIFEOS_AUTH", "none")
# Tests always use the committed sample config (config/*.example.json), never your own config/*.json.
os.environ["LIFEOS_CONFIG"] = tempfile.mkdtemp(prefix="lifeos-config-")
