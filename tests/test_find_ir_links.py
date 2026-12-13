from scripts.find_ir_links import parse_links

HEAD = ('<tr class="header_row"><th colspan="2">Эмитент</th><td class="chartrow">&nbsp;</td>'
        '<td><strong>2023</strong></td><td><strong>2024</strong></td></tr>')
ROW = ('<tr field="report_url"><th>Финансовый отчёт</th><th> </th><td class="chartrow"> </td>'
       '<td><a href="https://x.ru/a.pdf?i=1&amp;amp;j=2"></a></td>'
       '<td><a href="https://www.e-disclosure.ru/portal/FileLoad.ashx?Fileid=1"></a></td></tr>')


def test_year_column_aligned_and_edisclosure_kept():
    assert parse_links(HEAD + ROW, "y") == {"2023": "https://x.ru/a.pdf?i=1&j=2",
                                        "2024": "https://www.e-disclosure.ru/portal/FileLoad.ashx?Fileid=1"}


def test_download_unpacks_zip(tmp_path, monkeypatch):
    import io
    import zipfile

    from scripts import collect_ir_reports as ir
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("small.pdf", b"%PDF-1 a")
        z.writestr("big.pdf", b"%PDF-1 " + b"x" * 50)
    resp = type("R", (), {"status_code": 200, "content": buf.getvalue()})()
    monkeypatch.setattr(ir.requests, "get", lambda *a, **k: resp)
    out = ir.download("https://x/y", tmp_path / "o.pdf")
    assert out.read_bytes().startswith(b"%PDF-1 x")
