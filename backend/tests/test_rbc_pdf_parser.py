"""Tests for the coordinate-based RBC PDF parser (synthetic PDFs, zero PII)."""
from __future__ import annotations

from app.models.account import AccountType
from app.services.ingestion.pdf_parser import parse_pdf_content


def _pdf_escape(text: str) -> str:
    return text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def _make_positioned_pdf(pages: list[list[tuple[float, float, str, bool]]]) -> bytes:
    """Build a valid multi-page PDF where each item is ``(x, y_top, text, upright)``.

    Uses a 612x792 page; ``y_top`` is measured down from the top edge (matching
    ``pdfplumber`` coordinates). When ``upright`` is False, writes rotated text
    (simulating RBC's vertical margin barcode).
    """
    page_objs: list[bytes] = []
    content_objs: list[bytes] = []
    page_refs: list[str] = []

    # Object numbers: 1=Catalog, 2=Pages, 3=Font, then pairs (page, content)
    for idx, items in enumerate(pages):
        page_num = 4 + idx * 2
        content_num = page_num + 1
        page_refs.append(f"{page_num} 0 R")

        ops = ["BT", "/F1 8 Tf"]
        for x, y_top, text, upright in items:
            y_pdf = 792.0 - y_top
            esc = _pdf_escape(text)
            if upright:
                ops.append(f"1 0 0 1 {x:.1f} {y_pdf:.1f} Tm ({esc}) Tj")
            else:
                ops.append(f"0 1 -1 0 {x:.1f} {y_pdf:.1f} Tm ({esc}) Tj")
        ops.append("ET")
        stream = "\n".join(ops).encode("latin-1")

        page_objs.append(
            f"{page_num} 0 obj\n"
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            f"/Resources << /Font << /F1 3 0 R >> >> /Contents {content_num} 0 R >>\n"
            f"endobj\n".encode("latin-1")
        )
        content_objs.append(
            f"{content_num} 0 obj\n<< /Length {len(stream)} >>\nstream\n".encode("latin-1")
            + stream
            + b"\nendstream\nendobj\n"
        )

    objs: list[bytes] = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        f"2 0 obj\n<< /Type /Pages /Kids [{' '.join(page_refs)}] /Count {len(pages)} >>\nendobj\n".encode("latin-1"),
        b"3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    ]
    for p_obj, c_obj in zip(page_objs, content_objs):
        objs.append(p_obj)
        objs.append(c_obj)

    buf = bytearray(b"%PDF-1.4\n")
    offsets: list[int] = []
    for obj in objs:
        offsets.append(len(buf))
        buf.extend(obj)

    xref_pos = len(buf)
    buf.extend(f"xref\n0 {len(objs) + 1}\n".encode("latin-1"))
    buf.extend(b"0000000000 65535 f \n")
    for off in offsets:
        buf.extend(f"{off:010d} 00000 n \n".encode("latin-1"))
    buf.extend(
        f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("latin-1")
    )
    return bytes(buf)


def test_rbc_personal_banking_multipage_shift_barcode_and_multiline_desc(db_session):
    p1 = [
        (45, 60, "Your RBC personal banking", True),
        (45, 74, "account statement", True),
        (45, 92, "From November 21, 2025 to December 20, 2025", True),
        (360, 92, "Your account number: 09231-5018908", True),
        (45, 130, "Summary of your account for this period", True),
        (45, 145, "RBC No Limit Banking 09231-5018908", True),
        (45, 420, "Details of your account activity", True),
        # Rotated vertical margin barcode (must be ignored)
        (15, 480, "0123456789-BARCODE", False),
        # Page 1 column headers (x=45..)
        (45, 446, "Date", True),
        (90, 446, "Description", True),
        (319, 446, "Withdrawals ($)", True),
        (424, 446, "Deposits ($)", True),
        (554, 446, "Balance ($)", True),
        (90, 460, "Opening Balance", True),
        (553, 460, "1,000.00", True),
        (45, 474, "25 Nov", True),
        (90, 474, "Payroll Deposit ACME CORP", True),
        (430, 474, "2,500.00", True),
        (553, 474, "3,500.00", True),
        # Same-day second transaction (inherits 25 Nov) + multi-line e-Transfer
        (90, 490, "e-Transfer sent", True),
        (98, 502, "Jane Doe REF123", True),
        (346, 502, "160.00", True),
        (553, 502, "3,340.00", True),
        # Mortgage text must NOT confuse account type detection
        (45, 520, "20 Dec", True),
        (90, 520, "Mortgage FN", True),
        (338, 520, "1,200.00", True),
        (570, 704, "1 of 2", True),
    ]
    # Page 2 shifts 28pt to the left (Date at x=17)
    p2 = [
        (17, 120, "Details of your account activity - continued", True),
        (17, 144, "Date", True),
        (62, 144, "Description", True),
        (291, 144, "Withdrawals ($)", True),
        (396, 144, "Deposits ($)", True),
        (526, 144, "Balance ($)", True),
        # Inherits 20 Dec from page 1
        (62, 162, "Monthly fee", True),
        (323, 162, "10.95", True),
        (62, 176, "MultiProduct rebate", True),
        (420, 176, "5.00", True),
        (525, 176, "2,134.05", True),
        (62, 192, "Closing Balance", True),
        (520, 192, "$2,134.05", True),
    ]
    pdf_bytes = _make_positioned_pdf([p1, p2])
    preview = parse_pdf_content(db_session, None, pdf_bytes, "Family Statement-8908 2025-12-20.pdf")

    assert len(preview.detected_accounts) == 1
    det = preview.detected_accounts[0]
    assert det.account_number_mask == "*8908"
    assert det.suggested_type == AccountType.CHECKING
    assert det.institution == "Royal Bank of Canada (RBC)"
    assert "09231-5018908" not in preview.model_dump_json()

    assert preview.total_parsed == 5
    rows = [(it.transaction_date, it.raw_payee, it.amount, it.notes) for it in preview.items]
    assert rows == [
        ("2025-11-25", "Payroll Deposit ACME CORP", 2500.00, None),
        ("2025-11-25", "e-Transfer sent", -160.00, "Jane Doe REF123"),
        ("2025-12-20", "Mortgage FN", -1200.00, None),
        ("2025-12-20", "Monthly fee", -10.95, None),
        ("2025-12-20", "MultiProduct rebate", 5.00, None),
    ]


def test_rbc_esavings_and_young_savers_account_types(db_session):
    esavings_pdf = _make_positioned_pdf([[
        (45, 60, "Your RBC personal savings account statement", True),
        (45, 80, "From October 21, 2026 to November 20, 2026", True),
        (360, 80, "Your account number: *****-***-331-2", True),
        (45, 110, "RBC High Interest eSavings *****-***-331-2", True),
        (45, 200, "Date", True),
        (90, 200, "Description", True),
        (319, 200, "Withdrawals ($)", True),
        (424, 200, "Deposits ($)", True),
        (554, 200, "Balance ($)", True),
        (45, 220, "27 Oct", True),
        (90, 220, "Online Transfer to Deposit Account-8563", True),
        (340, 220, "100.00", True),
        (550, 220, "900.00", True),
        (90, 240, "Closing Balance", True),
    ]])
    p_esav = parse_pdf_content(db_session, None, esavings_pdf, "eSavings-3312.pdf")
    assert p_esav.detected_accounts[0].account_number_mask == "*3312"
    assert p_esav.detected_accounts[0].suggested_type == AccountType.HISA
    assert p_esav.items[0].amount == -100.00

    leo_pdf = _make_positioned_pdf([[
        (45, 60, "Your RBC personal savings account statement", True),
        (45, 80, "From October 21, 2026 to November 20, 2026", True),
        (360, 80, "Your account number: *****-***-569-3", True),
        (45, 110, "RBC Leo's Young Savers Account *****-***-569-3", True),
        (45, 200, "Date", True),
        (90, 200, "Description", True),
        (319, 200, "Withdrawals ($)", True),
        (424, 200, "Deposits ($)", True),
        (554, 200, "Balance ($)", True),
        (45, 220, "-", True),
        (90, 220, "No activity for this period", True),
    ]])
    p_leo = parse_pdf_content(db_session, None, leo_pdf, "Leo-5693.pdf")
    assert p_leo.detected_accounts[0].account_number_mask == "*5693"
    assert p_leo.detected_accounts[0].suggested_type == AccountType.SAVINGS
    assert p_leo.total_parsed == 0


def test_rbc_visa_sidebar_isolation_year_rollover_fx_and_signs(db_session):
    p1 = [
        (59, 60, "RBC Avion Visa Infinite", True),
        (59, 75, "JANE DOE  4514 01** **** 1880", True),
        (59, 90, "STATEMENT FROM DEC 07, 2025 TO JAN 6, 2026", True),
        (59, 110, "PREVIOUS ACCOUNT BALANCE $500.00", True),
        # Right sidebar noise (x >= 390) MUST be ignored
        (391, 162, "AVION POINTS", True),
        (391, 175, "Previous Points balance", True),
        (560, 175, "307,024", True),
        (391, 210, "Payment due date JAN 28, 2027", True),
        (59, 193, "TRANSACTION", True),
        (99, 193, "POSTING", True),
        (178, 196, "ACTIVITY DESCRIPTION", True),
        (318, 196, "AMOUNT ($)", True),
        # Row 1: Dec purchase with leading '^' and FX sub-line + 23-digit ref line
        (59, 212, "DEC 07", True),
        (95, 212, "DEC 09", True),
        (128, 212, "^CLOUD SERVICE OH", True),
        (320, 212, "$18.33", True),
        (128, 224, "24036296311744407180636", True),
        (128, 236, "Foreign Currency - USD 12.65 Exchange rate - 1.449011", True),
        # Row 2: Jan payment (negative on statement -> positive inflow in Folio)
        (59, 252, "JAN 02", True),
        (95, 252, "JAN 02", True),
        (128, 252, "AUTOMATIC PAYMENT - THANK YOU", True),
        (314, 252, "-$500.00", True),
        (59, 275, "TOTAL ACCOUNT BALANCE $18.33", True),
    ]
    pdf_bytes = _make_positioned_pdf([p1])
    preview = parse_pdf_content(db_session, None, pdf_bytes, "Visa Statement-1880 2026-01-06.pdf")

    assert len(preview.detected_accounts) == 1
    det = preview.detected_accounts[0]
    assert det.account_number_mask == "*1880"
    assert det.suggested_type == AccountType.CREDIT_CARD
    assert det.raw_account_type == "Visa"

    assert preview.total_parsed == 2
    assert preview.items[0].transaction_date == "2025-12-07"
    assert preview.items[0].raw_payee == "CLOUD SERVICE OH"
    assert preview.items[0].amount == -18.33
    assert preview.items[0].notes == "Foreign Currency - USD 12.65 Exchange rate - 1.449011"

    assert preview.items[1].transaction_date == "2026-01-02"
    assert preview.items[1].amount == 500.00


def test_rbc_credit_line_multipage_and_annual_summary(db_session):
    p1 = [
        (45, 60, "ROYAL BANK OF CANADA", True),
        (200, 60, "Your Royal Credit Line Statement", True),
        (45, 80, "From March 3, 2026 to March 31, 2026", True),
        (300, 95, "Your loan account number: 22379606-001", True),
        (45, 596, "Details of your account activity", True),
        (45, 617, "Date", True),
        (85, 617, "Description", True),
        (258, 617, "Interest/Fees/Insurance ($)", True),
        (375, 617, "Withdrawals ($)", True),
        (457, 617, "Payments ($)", True),
        (521, 617, "Balance owing ($)", True),
        # Memo interest payment -> skipped
        (47, 633, "3 Mar", True),
        (85, 633, "Interest Payment", True),
        (343, 633, "15.36", True),
        (556, 633, "-8,245.00", True),
        # Withdrawal -> negative
        (45, 649, "10 Mar", True),
        (85, 649, "WWW TFR MIN0-06011", True),
        (402, 649, "1,218.00", True),
        (556, 649, "-9,463.00", True),
        (572, 700, "1 of 2", True),
    ]
    # Page 2 shifts ~21pt left (Date at x=24)
    p2 = [
        (24, 123, "Details of your account activity - continued", True),
        (24, 144, "Date", True),
        (63, 144, "Description", True),
        (237, 144, "Interest/Fees/Insurance ($)", True),
        (354, 144, "Withdrawals ($)", True),
        (436, 144, "Payments ($)", True),
        (499, 144, "Balance owing ($)", True),
        # Two-line payment entry
        (24, 160, "18 Mar", True),
        (63, 160, "WWW PMT MIN0-05896 (522.48)", True),
        (63, 173, "Principal", True),
        (461, 173, "522.48", True),
        (534, 173, "-8,940.52", True),
        (216, 737, "Please retain this statement for your records.", True),
    ]
    pdf_bytes = _make_positioned_pdf([p1, p2])
    preview = parse_pdf_content(db_session, None, pdf_bytes, "Credit Line Statement-6001 2026-03-31.pdf")

    assert len(preview.detected_accounts) == 1
    det = preview.detected_accounts[0]
    assert det.account_number_mask == "*6001"
    assert det.suggested_type == AccountType.LINE_OF_CREDIT
    assert "22379606-001" not in preview.model_dump_json()

    assert preview.total_parsed == 2
    assert preview.items[0].raw_payee == "WWW TFR MIN0-06011"
    assert preview.items[0].amount == -1218.00
    assert preview.items[1].raw_payee == "WWW PMT MIN0-05896 (522.48)"
    assert preview.items[1].notes == "Principal"
    assert preview.items[1].amount == 522.48

    annual_pdf = _make_positioned_pdf([[
        (45, 60, "Royal Bank of Canada", True),
        (45, 80, "Annual Royal Credit Line Statement", True),
        (45, 100, "Loan Number: 22379606-001", True),
        (45, 120, "Statement Date: December 31, 2020", True),
    ]])
    annual_preview = parse_pdf_content(db_session, None, annual_pdf, "Credit Line Statement-6001 2021-01-11.pdf")
    assert annual_preview.total_parsed == 0
    assert annual_preview.detected_accounts[0].account_number_mask == "*6001"
    assert annual_preview.detected_accounts[0].suggested_type == AccountType.LINE_OF_CREDIT


def test_rbc_mastercard_welcome_cover_page_and_deposit_newline_digits(db_session):
    # Page 1 is a welcome letter; statement header & transactions start on page 2.
    cover = [
        (45, 60, "Thank you for choosing the RBC Cash Back Mastercard", True),
        (45, 80, "Enjoy premium benefits and earn up to 2% cash back!", True),
    ]
    stmt = [
        (59, 60, "RBC Cash Back Mastercard", True),
        (59, 75, "JANE DOE  5415 90** **** 0321", True),
        (59, 90, "STATEMENT FROM SEP 17 TO OCT 16, 2026", True),
        (59, 193, "TRANSACTION", True),
        (99, 193, "POSTING", True),
        (178, 196, "ACTIVITY DESCRIPTION", True),
        (318, 196, "AMOUNT ($)", True),
        (59, 212, "OCT 01", True),
        (95, 212, "OCT 02", True),
        (128, 212, "DOLLARAMA #176 MONTREAL QC", True),
        (320, 212, "$25.50", True),
        (59, 240, "TOTAL ACCOUNT BALANCE $25.50", True),
    ]
    mc_preview = parse_pdf_content(
        db_session,
        None,
        _make_positioned_pdf([cover, stmt]),
        "MasterCard Statement-0321 2026-10-16.pdf",
    )
    assert len(mc_preview.detected_accounts) == 1
    assert mc_preview.detected_accounts[0].account_number_mask == "*0321"
    assert mc_preview.detected_accounts[0].raw_account_type == "MasterCard"
    assert mc_preview.total_parsed == 1
    assert mc_preview.items[0].transaction_date == "2026-10-01"
    assert mc_preview.items[0].amount == -25.50

    # Deposit statement where the next line starts with apartment/street digits ("601").
    dep = [[
        (45, 60, "Your RBC personal banking account statement", True),
        (45, 80, "From July 21, 2020 to August 21, 2020", True),
        (45, 100, "Your account number: 09231-5018908", True),
        (45, 114, "601", True),
        (45, 128, "80 AV LORNE", True),
        (45, 200, "Date", True),
        (90, 200, "Description", True),
        (319, 200, "Withdrawals ($)", True),
        (424, 200, "Deposits ($)", True),
        (554, 200, "Balance ($)", True),
        (90, 220, "No activity for this period", True),
    ]]
    dep_preview = parse_pdf_content(db_session, None, _make_positioned_pdf(dep), "Family Statement-8908.pdf")
    assert dep_preview.detected_accounts[0].account_number_mask == "*8908"
    assert dep_preview.detected_accounts[0].suggested_type == AccountType.CHECKING
