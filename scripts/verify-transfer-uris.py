"""Activate the synthetic PDF links with private Windows Shell verbs.

Use with verify-transfer-pdf.py. Never call the default open verb, register
a scheme or change a user's protocol choice.
"""
import ctypes as ct
from ctypes import wintypes as w
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import uuid
import winreg

import pymupdf

EXPECTED = {
    "https://example.org/plumb?q=1#test",
    "http://example.org/path%23name?p=%25#end",
    "mailto:qa@example.org?subject=Plumb%20test",
    "tel:+12025550123",
}


class ExecuteInfo(ct.Structure):
    _fields_ = [
        ("cbSize", w.DWORD), ("fMask", w.ULONG), ("hwnd", w.HWND),
        ("lpVerb", w.LPCWSTR), ("lpFile", w.LPCWSTR), ("lpParameters", w.LPCWSTR),
        ("lpDirectory", w.LPCWSTR), ("nShow", ct.c_int), ("hInstApp", w.HINSTANCE),
        ("lpIDList", w.LPVOID), ("lpClass", w.LPCWSTR), ("hkeyClass", w.HKEY),
        ("dwHotKey", w.DWORD), ("hIcon", w.HICON), ("hProcess", w.HANDLE),
    ]


def activate(uri, log):
    if uri not in EXPECTED:
        raise ValueError("Unexpected PDF target")
    shell = ct.WinDLL("shell32", use_last_error=True)
    kernel = ct.WinDLL("kernel32", use_last_error=True)
    shell.ShellExecuteExW.argtypes = [ct.POINTER(ExecuteInfo)]
    kernel.WaitForSingleObject.argtypes = [w.HANDLE, w.DWORD]
    kernel.CloseHandle.argtypes = [w.HANDLE]
    verb = "PlumbTest" + uuid.uuid4().hex
    path = "Software\\Classes\\" + verb
    parts = [path, path + "\\shell", path + "\\shell\\" + verb, path + "\\shell\\" + verb + "\\command"]
    created = []
    try:
        for part in parts:
            with winreg.CreateKey(winreg.HKEY_CURRENT_USER, part):
                created.append(part)
        command = subprocess.list2cmdline([sys.executable, "-I", "-S", str(log.parent / "record.py"), str(log)])
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, parts[-1], 0, winreg.KEY_WRITE) as key:
            winreg.SetValueEx(key, "", 0, winreg.REG_SZ, command + ' "%1"')
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, path, 0, winreg.KEY_READ | winreg.KEY_WRITE) as key:
            winreg.SetValueEx(key, "URL Protocol", 0, winreg.REG_SZ, "")
            winreg.SetValueEx(key, "UseOriginalUrlEncoding", 0, winreg.REG_DWORD, 1)
            # CLASSKEY | NOCLOSEPROCESS | NOASYNC | FLAG_NO_UI
            info = ExecuteInfo(ct.sizeof(ExecuteInfo), 0x543, None, verb, uri, hkeyClass=int(key))
            if not shell.ShellExecuteExW(ct.byref(info)):
                raise ct.WinError(ct.get_last_error())
            try:
                if not info.hProcess or kernel.WaitForSingleObject(info.hProcess, 10000):
                    raise RuntimeError("Handler did not finish")
            finally:
                if info.hProcess:
                    kernel.CloseHandle(info.hProcess)
        received = log.read_text(encoding="utf-8")
        if received != uri:
            raise RuntimeError((uri, received))
        print("Windows Shell received", received)
    finally:
        for part in reversed(created):
            winreg.DeleteKey(winreg.HKEY_CURRENT_USER, part)


def check(fixture):
    if not re.fullmatch("[a-f0-9]{8}", fixture):
        raise ValueError("Expected the transfer smoke fixture ID")
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        (root / "record.py").write_text(
            "import pathlib, sys\n"
            "assert len(sys.argv) == 3\n"
            "pathlib.Path(sys.argv[1]).write_text(sys.argv[2], encoding='utf-8')\n",
            encoding="utf-8",
        )
        for kind in ("gallery", "journal"):
            with pymupdf.open(Path(".tooling/desktop-smoke") / f"{kind}-{fixture}.pdf") as doc:
                links = [link for page in doc for link in page.get_links()]
                if {link.get("uri") for link in links} != EXPECTED:
                    raise ValueError(links)
                print(kind, len(doc), "pages, MuPDF", pymupdf.VersionFitz)
                for i, link in enumerate(links):
                    activate(link["uri"], root / f"{kind}-{i}.txt")


if __name__ == "__main__":
    check(sys.argv[1])
