"""Synthetic stored ZIP and independent comparison of a closed smoke library."""
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import sys
import zipfile

root = Path(".tooling/desktop-smoke")
seed = root / "large-seed.zip"
large = os.getenv("PLUMB_TEST_ZIP64") == "1"
files = [("large.bin", 4097 if large else 257), ("shared.bin", 5)]
space = "spaces/Alpha/notes/"
target = "spaces/Beta/notes/Target.md"
day = "spaces/Alpha/journal/2026/03/2026-03-01.md"


def bodies():
    for i in range(1001):
        title = f"N{i:04d}"
        text = title + " bytes " + "x" * (600000 if i == 2 else 17500)
        if i < 2:
            text += "\n\n[Other](../../../Beta/notes/Target.md)\n\n[Local](../F2/N0002.md)\n\n"
            text += "\n\n".join(f'[{name}](../../../../files/{k}/{name} "kakdela-file-v1")'
                                for k, (name, _) in enumerate(files, 1))
        yield space + f"F{i%5}/{title}.md", text
    yield day, "Journal marker"
    yield target, "Cross workspace"


def fixture():
    root.mkdir(exist_ok=True, parents=True)
    index = dict(version=1, names={}, spaces={"Alpha": "Alpha", "Beta": "Beta"}, notes={})
    with zipfile.ZipFile(seed, "w", compression=zipfile.ZIP_STORED) as archive:
        archive.comment = b"plumb-stored-v1"
        for path, text in bodies():
            archive.writestr(path, text)
            index["notes"][path] = dict(title="" if path == day else Path(path).stem,
                                       day="2026-03-01" if path == day else None,
                                       area="notes", wiki=[], folder=[Path(path).parent.name] if path.startswith(space) else [])
        for k, (name, size) in enumerate(files, 1):
            path = f"files/{k}/{name}"
            index["names"][path] = name
            with archive.open(path, "w", force_zip64=large) as out:
                for _ in range(size):
                    out.write(bytes([k]) * 1048576)
        archive.writestr("plumb.json", json.dumps(index))
    if large:
        # Match the Rust writer's ZIP32 sentinel fields. The checked ZIP64
        # footer holds the actual directory size and offset.
        with seed.open("r+b") as f:
            f.seek(-22-len(archive.comment), 2)
            assert f.read(4) == b"PK\x05\x06"
            f.seek(8, 1)
            f.write(b"\xff"*8)
    print(seed, seed.stat().st_size)


def compare(library):
    assert (library / ".plumb-smoke-profile").exists()
    with sqlite3.connect((library / "plumb.sqlite3").resolve().as_uri() + "?mode=ro", uri=True) as db:
        records = db.execute("""SELECT n.title,n.id,n.workspace_id,n.day,n.markdown,f.name
                                FROM notes n LEFT JOIN folders f ON n.folder_id=f.id""").fetchall()
        assert len(records) == 1003
        notes = {r[0]: r[1:] for r in records}
        assert len(notes) == len(records)
        assets = db.execute("SELECT id,name,filename,sha256 FROM attachments").fetchall()
        assert len(assets) == 2
        for uid, name, filename, digest in assets:
            k = [f[0] for f in files].index(name)
            expected = hashlib.sha256()
            for _ in range(files[k][1]):
                expected.update(bytes([k+1])*1048576)
            with (library / "media" / filename).open("rb") as f:
                assert hashlib.file_digest(f, "sha256").hexdigest() == digest == expected.hexdigest()
        for path, text in bodies():
            title = "" if path == day else Path(path).stem
            uid, workspace, date, actual, folder = notes[title]
            assert (workspace == notes["N0000"][1]) == (path != target)
            assert date == ("2026-03-01" if path == day else None)
            assert folder == (Path(path).parent.name if path.startswith(space) else None)
            text = text.replace("../../../Beta/notes/Target.md", f"/spaces/{notes['Target'][1]}/notes/{notes['Target'][0]}")
            text = text.replace("../F2/N0002.md", "/notes/"+notes["N0002"][0])
            for asset, name, _, _ in assets:
                k = [f[0] for f in files].index(name)
                text = text.replace(f"../../../../files/{k+1}/{name}", "/api/note-files/"+asset)
            assert text == actual, title
        print("Verified 1003 bodies, date, folders, spaces, actual IDs, two SHA-256 digests and shared media")


if __name__ == "__main__":
    if len(sys.argv) == 1:
        fixture()
    else:
        compare(Path(sys.argv[1]))
