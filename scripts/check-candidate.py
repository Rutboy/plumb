"""Validate the entire extracted installer set before running any of it."""
import hashlib
import json
import os
from pathlib import Path
from zipfile import ZipFile

version = json.loads(Path("package.json").read_text())["version"]
root = Path("candidate")
names = {
    "Windows": [f"Plumb_{version}_x64-setup.exe"],
    "macOS": ["Plumb-universal.app.zip", f"Plumb_{version}_universal.dmg"],
}[os.environ["RUNNER_OS"]]
media = "ffmpeg-8.1.4.tar.xz"
files = ["plumb-source.zip", media, *sorted("installer-artifacts/" + name for name in names)]
if {p.name for p in (root / "installer-artifacts").iterdir()} != set(names):
    raise SystemExit("Unexpected installer payload")
expected = []
for path in files:
    with (root / path).open("rb") as stream:
        digest = hashlib.sha256(stream.read()).hexdigest()
        if path == media and digest != "8155bdaf6640bfcec206d543a152832d1737a225eb64edf7d9e4f912f0f04bac":
            raise SystemExit("Wrong media source archive")
        expected.append(f"{digest}  {path}")
if (root / "SHA256SUMS").read_text().splitlines() != expected:
    raise SystemExit("Incomplete or mismatched checksums")
with ZipFile(root / files[0]) as source:
    if source.comment != os.environ["GITHUB_SHA"].encode("ascii"):
        raise SystemExit("Wrong source commit")
print(*expected, sep="\n")
