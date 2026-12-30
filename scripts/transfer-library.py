"""Synthetic stored ZIP and independent comparison of a closed smoke library."""
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import struct
import sys
import zipfile
import zlib

root = Path(".tooling/desktop-smoke")
stress = os.getenv("PLUMB_TEST_STRESS") == "1"
damaged = os.getenv("PLUMB_TEST_DAMAGED") == "1"
image = damaged or stress or os.getenv("PLUMB_TEST_IMAGE") == "1"
count = 32001 if stress else 1001
seed = root / ("stress-seed.zip" if stress else "large-seed.zip")
large = os.getenv("PLUMB_TEST_ZIP64") == "1"
files = [("large.bin", 4097 if large else 257), ("shared.bin", 5)]
space = "spaces/Alpha/notes/"
target = "spaces/Beta/notes/Target.md"
day = "spaces/Alpha/journal/2026/03/2026-03-01.md"


def bitmap():
    # 36 MiB, uncompressed 24-bit BMP, rows already aligned to four bytes.
    size = 4096 * 3072 * 3
    yield struct.pack("<2sIHHIIIIHHIIIIII", b"BM", size+54, 0, 0, 54, 40, 4096, 3072, 1, 24, 0, size, 0, 0, 0, 0)
    for _ in range(36):
        yield bytes([119]) * 1048576


def broken_png():
    # Valid PNG signature, dimensions and chunk CRCs. The IDAT data is
    # deliberately not a zlib stream. ZIP CRCs and the v2 seal remain valid.
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))

    yield b"\x89PNG\r\n\x1a\n"
    yield chunk(b"IHDR", struct.pack(">IIBBBBB", 4096, 3072, 8, 2, 0, 0, 0))
    for _ in range(33):
        yield chunk(b"IDAT", bytes(1048576))
    yield chunk(b"IEND", b"")


def folder_name(path):
    if not path.startswith(space):
        return None
    return Path(path).parent.name + ("Ж" * 190 if stress else "")


def bodies():
    for i in range(count):
        title = f"N{i:04d}"
        text = title + " bytes " + "x" * (600000 if i == 2 else 17500)
        if stress:
            text = title + " bytes " + '"' * (17 * 1048576 if i == 2 else 3000)
        if i < 2:
            text += "\n\n[Other](../../../Beta/notes/Target.md)\n\n[Local](../F2/N0002.md)\n\n"
            text += "\n\n".join(f'[{name}](../../../../files/{k}/{name} "kakdela-file-v1")'
                                for k, (name, _) in enumerate(files, 1))
            if image:
                text += "\n\n![Photo](../../../../images/original.bmp)"
            if damaged:
                text += "\n\n![Broken](../../../../images/broken.png)"
        yield space + f"F{i%5}/{title}.md", text
    yield day, "Journal marker"
    yield target, "Cross workspace"


def fixture():
    root.mkdir(exist_ok=True, parents=True)
    index = dict(version=2 if image else 1, names={}, spaces={"Alpha": "Alpha", "Beta": "Beta"}, notes={})
    seal = hashlib.sha256()

    def write(path, chunks, zip64=False):
        digest, size = hashlib.sha256(), 0
        with archive.open(path, "w", force_zip64=zip64) as out:
            for chunk in chunks:
                out.write(chunk)
                digest.update(chunk)
                size += len(chunk)
        seal.update(struct.pack("<Q", len(path.encode())) + path.encode() + struct.pack("<Q", size) + digest.hexdigest().encode())

    with zipfile.ZipFile(seed, "w", compression=zipfile.ZIP_STORED) as archive:
        archive.comment = b"plumb-stored-v2" if image else b"plumb-stored-v1"
        for path, text in bodies():
            write(path, [text.encode()])
            index["notes"][path] = dict(title="" if path == day else Path(path).stem,
                                       day="2026-03-01" if path == day else None,
                                       area="notes", wiki=[], folder=[folder_name(path)] if path.startswith(space) else [])
        for k, (name, size) in enumerate(files, 1):
            path = f"files/{k}/{name}"
            index["names"][path] = name
            write(path, (bytes([k]) * 1048576 for _ in range(size)), large)
        if image:
            index["names"]["images/original.bmp"] = "Оригинал.bmp"
            write("images/original.bmp", bitmap())
        if damaged:
            index["names"]["images/broken.png"] = "broken.png"
            write("images/broken.png", broken_png())
        write("plumb.json", [json.dumps(index).encode()])
        if image:
            archive.writestr("plumb.sha256", seal.hexdigest())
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
        assert len(records) == count + 2
        assert db.execute("SELECT COUNT(*) FROM workspaces").fetchone()[0] == 2
        notes = {r[0]: r[1:] for r in records}
        assert len(notes) == len(records)
        assets = db.execute("SELECT id,name,filename,sha256 FROM attachments").fetchall()
        assert len(assets) == 2 + int(image) + int(damaged)
        for uid, name, filename, digest in assets:
            expected = hashlib.sha256()
            if name == "Оригинал.bmp":
                for block in bitmap():
                    expected.update(block)
            elif name == "broken.png":
                for block in broken_png():
                    expected.update(block)
            else:
                k = [f[0] for f in files].index(name)
                for _ in range(files[k][1]):
                    expected.update(bytes([k+1])*1048576)
            assert (library / "media" / filename).stat().st_size == db.execute(
                "SELECT size FROM attachments WHERE id=?", [uid]).fetchone()[0]
            with (library / "media" / filename).open("rb") as f:
                assert hashlib.file_digest(f, "sha256").hexdigest() == digest == expected.hexdigest()
        for path, text in bodies():
            title = "" if path == day else Path(path).stem
            uid, workspace, date, actual, folder = notes[title]
            assert (workspace == notes["N0000"][1]) == (path != target)
            assert date == ("2026-03-01" if path == day else None)
            assert folder == folder_name(path)
            text = text.replace("../../../Beta/notes/Target.md", f"/spaces/{notes['Target'][1]}/notes/{notes['Target'][0]}")
            text = text.replace("../F2/N0002.md", "/notes/"+notes["N0002"][0])
            for asset, name, _, _ in assets:
                if name == "broken.png":
                    text = text.replace("../../../../images/broken.png", "/api/images/"+asset)
                    continue
                if name == "Оригинал.bmp":
                    text = text.replace("../../../../images/original.bmp", "/api/images/"+asset)
                    continue
                k = [f[0] for f in files].index(name)
                text = text.replace(f"../../../../files/{k+1}/{name}", "/api/note-files/"+asset)
            assert text == actual, title
        print("Verified", len(records), "bodies, date, folders, spaces, actual IDs,", len(assets), "SHA-256 digests and shared media")


if __name__ == "__main__":
    if len(sys.argv) == 1:
        fixture()
    else:
        compare(Path(sys.argv[1]))
