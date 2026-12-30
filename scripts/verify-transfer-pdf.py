"""Independent MuPDF acceptance of the two WebView2 reimport smoke PDFs."""
from pathlib import Path
import sys
import pymupdf

root = Path(".tooling/desktop-smoke")
fixture = sys.argv[1]
for kind, marker, audio in [("gallery", "Gallery marker ", "Audio recording"),
                            ("journal", "Журнал ", "Аудиозапись")]:
    path = root / f"{kind}-{fixture}.pdf"
    with pymupdf.open(path) as doc:
        assert len(doc) > 1
        text = "\n".join(page.get_text() for page in doc)
        assert all(text.count(f"Row{i:03d}") == 1 for i in range(120))
        assert text.count("строка") == 120
        assert text.count("Кириллица") == 90
        assert text.count("same.txt") == 2
        assert all(label in text for label in [
            marker + fixture, audio, "Заголовок", "Проверка", "Цитата", "First",
            "Second", "[x] Done", "Next", "const n = 123;", "Внешняя ссылка",
        ])
        assert not any(label in text for label in [
            "Note actions", "Действия заметки", "Export PDF", "Choose files"
        ])
        assert any(page.search_for("Кириллица") for page in doc)
        assert any(page.search_for(marker + fixture) for page in doc)
        links = [link for page in doc for link in page.get_links()]
        assert links and all(link.get("uri") == "https://example.org/plumb?q=1#test" for link in links)
        assert sum(len(page.get_images()) for page in doc) >= 6
        for page in doc:
            assert all(x >= 35 and y >= 35 and right < 560 and bottom < 810
                       for x, y, right, bottom, *_ in page.get_text("words"))
            page.get_pixmap().save(root / f"{kind}-{fixture}-{page.number}.png")
        print(kind, len(doc), "pages, verified text, links, images and margins")
