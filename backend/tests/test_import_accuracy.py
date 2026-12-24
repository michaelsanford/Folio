"""Statement amounts, dates, signs and duplicates are imported as printed, or reported."""
import io
import uuid
from datetime import date, datetime

import pytest
from sqlalchemy.exc import OperationalError

from app.api import ingestion as ingestion_api
from app.core.visibility import clear_viewer, set_viewer
from app.models.account import Account, AccountType, AccountVisibility
from app.models.category import Category
from app.models.household import HouseholdMember
from app.models.transaction import Transaction, TransactionSplit
from app.services.categorization.transfer_matcher import link_offsetting_transfers
from app.services.ingestion.csv_parser import clean_amount_str, parse_csv_content
from app.services.ingestion.ofx_parser import parse_ofx_content
from app.services.ingestion.pdf_parser import parse_pdf_content
from app.services.ingestion.preview_common import (
    PrintedAmount,
    StatementFormatError,
    infer_day_first,
    parse_printed_amount,
    parse_statement_date,
    resolve_printed_signs,
)
from tests.test_ingestion_auto_accounts import _make_minimal_pdf

REF = date(2026, 1, 31)


@pytest.fixture
def card(db_session):
    account = Account(name="Example Card", type=AccountType.CREDIT_CARD, account_number_mask="*4321")
    db_session.add(account)
    db_session.commit()
    return account


# ------------------------------------------------------------------ amounts


@pytest.mark.parametrize(("raw", "expected"), [
    ("1,234", 1234), ("$1,000", 1000), ("1,234,567", 1234567), ("1.234", 1234), ("1.234,56", 1234.56),
    ("1,234.56", 1234.56), ("0,125", 0.125), ("1234.567", 1234.567), ("12,5", 12.5), (".50", 0.5), ("50.", 50),
    ("1 234,56 $", 1234.56), ("1\u00a0234,56", 1234.56), ("1'234.56", 1234.56), ("1 234", 1234),
    ("50.00-", -50), ("\u221250.00", -50), ("-$500.00", -500), ("$-500.00", -500), ("+5.00", 5), ("- $12.34", -12.34),
    ("(1,234.56)", -1234.56), ("$(50.00)", -50), ("50.00 CR", 50), ("50.00 DR", -50), ("-50.00 CR", 50),
    ("CAD 12.00", 12), ("US$12.00", 12), ("", 0), ("  ", 0), ("-", 0), ("\u2014", 0),
])
def test_amounts_are_read_as_printed(raw, expected):
    assert clean_amount_str(raw) == expected


@pytest.mark.parametrize("raw", [
    "n/a", "pending", "12 34", "1,23,4", "1.2.3", "6/27/2026", "CR", "--5--", "12.00 13.00", "99999999999.00",
])
def test_unreadable_amounts_are_not_zero(raw):
    assert parse_printed_amount(raw) is None


def test_csv_reports_an_unreadable_amount_instead_of_importing_zero(db_session, sample_checking_account):
    csv = "Date,Description,Amount\n2026-01-05,SHOP A,-10.00\n2026-01-06,SHOP B,pending\n"
    preview = parse_csv_content(db_session, sample_checking_account.id, csv, "a.csv")
    assert [i.raw_payee for i in preview.items] == ["SHOP A"]
    [error] = preview.row_errors
    assert (error.row_number, error.field, error.value, error.message) == (3, "Amount", "pending", "Unrecognized amount")


def test_csv_accepts_blank_debit_or_credit_cells(db_session, sample_checking_account):
    csv = 'Date,Description,Debit,Credit\n2026-01-05,SHOP A,"1,234",\n2026-01-06,PAY,,"$2,000"\n2026-01-07,SHOP C,-,5.00\n'
    preview = parse_csv_content(db_session, sample_checking_account.id, csv, "a.csv")
    assert [i.amount for i in preview.items] == [-1234, 2000, 5]
    assert preview.row_errors == []


# ------------------------------------------------------------------ dates


@pytest.mark.parametrize("raw", ["20240815", "15-Aug-24", "15AUG2024", "Aug 15, 2024", "2024-08-15T21:00:00Z", "08/15/24"])
def test_dates_with_a_year_keep_it(raw):
    assert parse_statement_date(raw, REF).date() == date(2024, 8, 15)


@pytest.mark.parametrize("raw", ["Jan 2026", "2026", "15", "12.50"])
def test_text_that_names_no_day_is_not_a_date(raw):
    with pytest.raises(ValueError):
        parse_statement_date(raw, REF)


def test_day_first_is_decided_by_the_whole_file():
    assert infer_day_first(["03/04/2026", "15/04/2026"])
    assert not infer_day_first(["03/04/2026", "04/15/2026"])
    assert not infer_day_first(["03/04/2026"])
    assert not infer_day_first(["15/04/2026", "04/15/2026"])
    # A leading year is never affected.
    assert parse_statement_date("2026-03-04", REF, day_first=True).date() == date(2026, 3, 4)


def test_csv_reads_every_row_day_first_when_one_must_be(db_session, sample_checking_account):
    csv = "Date,Description,Amount\n03/01/2026,SHOP A,-1.00\n15/01/2026,SHOP B,-2.00\n"
    preview = parse_csv_content(db_session, sample_checking_account.id, csv, "a.csv")
    assert [i.transaction_date for i in preview.items] == ["2026-01-03", "2026-01-15"]
    csv = csv.replace("15/01", "01/15")
    preview = parse_csv_content(db_session, sample_checking_account.id, csv, "a.csv")
    assert [i.transaction_date for i in preview.items] == ["2026-03-01", "2026-01-15"]


# ------------------------------------------------------------------ files without a header


@pytest.mark.parametrize(("csv", "amounts"), [
    ("01/15/2026,SHOP A,12.50,,100.00\n01/16/2026,PAYROLL,,200.00,300.00\n", [-12.5, 200]),
    ("01/15/2026,SHOP A,12.50,0.00,100.00\n01/16/2026,PAYROLL,0.00,200.00,300.00\n", [-12.5, 200]),
    ("2026-01-15,SHOP A,12.50,\n2026-01-16,PAYROLL,,200.00\n", [-12.5, 200]),
    ("2026-01-15,SHOP A,12.50,,4500********1234\n2026-01-16,THANKS,,20.00,4500********1234\n", [-12.5, 20]),
    ("2026-01-15,SHOP A,-12.50,87.50\n2026-01-16,PAYROLL,200.00,287.50\n", [-12.5, 200]),
    ("2026-01-15,SHOP A,-12.50\n2026-01-16,PAYROLL,200.00\n", [-12.5, 200]),
])
def test_a_file_without_a_header_keeps_its_first_row(db_session, sample_checking_account, csv, amounts):
    preview = parse_csv_content(db_session, sample_checking_account.id, csv, "a.csv")
    assert [i.amount for i in preview.items] == amounts
    assert preview.items[0].raw_payee == "SHOP A"


@pytest.mark.parametrize("csv", [
    "2026-01-15,12.50,SHOP A\n",  # another order
    "2026-01-15,SHOP A,12.50,30.00,100.00\n",  # both debit and credit filled
    "2026-01-15,SHOP A,12.50,\n2026-01-16,SHOP B,12.50,20.00\n",  # neither layout fits
    "2026-01-15,SHOP A,note\n",
])
def test_an_unclear_layout_is_an_error(client, sample_checking_account, csv):
    response = client.post(
        "/api/ingestion/upload-preview",
        data={"account_id": sample_checking_account.id},
        files={"file": ("a.csv", io.BytesIO(csv.encode()), "text/csv")},
    )
    assert response.status_code == 400
    assert "no header row" in response.json()["detail"]


def test_statement_format_error_is_a_value_error():
    assert issubclass(StatementFormatError, ValueError)


# ------------------------------------------------------------------ signs


CARD_CSV = "Date,Description,Amount\n01/05/2026,SHOP A,20.00\n01/06/2026,SHOP B,30.00\n01/07/2026,PAYMENT RECEIVED,-50.00\n"


def test_card_purchases_printed_as_positive_become_spending(db_session, card, sample_checking_account):
    assert [i.amount for i in parse_csv_content(db_session, card.id, CARD_CSV, "a.csv").items] == [-20, -30, 50]
    # The same file in a chequing account is taken as printed.
    as_printed = parse_csv_content(db_session, sample_checking_account.id, CARD_CSV, "a.csv")
    assert [i.amount for i in as_printed.items] == [20, 30, -50]


def test_card_purchases_printed_as_negative_stay(db_session, card):
    csv = "Date,Description,Amount\n01/05/2026,SHOP A,-20.00\n01/06/2026,SHOP B,-30.00\n01/07/2026,PAYMENT - THANK YOU,50.00\n"
    assert [i.amount for i in parse_csv_content(db_session, card.id, csv, "a.csv").items] == [-20, -30, 50]
    lone = "Date,Description,Amount\n01/05/2026,SHOP A REFUND,20.00\n"  # too little to go on
    assert parse_csv_content(db_session, card.id, lone, "a.csv").items[0].amount == 20


def test_a_card_file_imported_as_printed_before_still_de_duplicates(client, db_session, card, monkeypatch):
    with monkeypatch.context() as m:
        m.setattr("app.services.ingestion.csv_parser._settle_signs", lambda db, rows, *_: rows)
        before = parse_csv_content(db_session, card.id, CARD_CSV, "a.csv")
    _commit(client, card.id, before.items)
    again = parse_csv_content(db_session, card.id, CARD_CSV + "01/08/2026,SHOP C,5.00\n", "a.csv")
    assert [i.is_duplicate for i in again.items] == [True, True, True, False]


def test_sign_conventions():
    def signs(rows, **kw):
        return resolve_printed_signs([(PrintedAmount(*a) if isinstance(a, tuple) else PrintedAmount(a), p) for a, p in rows], **kw)

    line = {"unsigned_is_outflow": True}
    assert signs([(5.0, "A"), ((7.0, "CR"), "B")], owes_money=False, unsigned_is_outflow=False) == [-5, 7]
    assert signs([(5.0, "A"), ((-7.0, "DR"), "B")], owes_money=False, **line) == [5, -7]
    assert signs([(-5.0, "A"), (7.0, "B")], owes_money=False, **line) == [-5, 7]
    # One reversal does not make a signed statement.
    assert signs([(5.0, "A")] * 9 + [(-7.0, "B")], owes_money=False, **line) == [-5] * 9 + [7]
    assert signs([(5.0, "A"), (9.0, "PAYMENT THANK YOU")], owes_money=True, **line) == [-5, 9]
    assert signs([(5.0, "A"), (9.0, "LATE PAYMENT FEE"), ((8.0, "CR"), "B")], owes_money=True, **line) == [-5, -9, 8]


# ------------------------------------------------------------------ PDF lines


def _pdf(db, account_id, lines):
    return parse_pdf_content(db, account_id, _make_minimal_pdf(lines), "statement.pdf")


def test_pdf_uses_the_amount_and_not_the_running_balance(db_session, sample_checking_account):
    preview = _pdf(db_session, sample_checking_account.id, [
        "Statement period Jan 1, 2026 to Jan 31, 2026",
        "OPENING BALANCE 1,000.00",
        "01/05 EXAMPLE EMPLOYER 2,000.00 3,000.00",
        "01/06 BALANCE YOGA 50.00 2,950.00",
        "01/07 CLOSING BALANCE 2,950.00",
    ])
    assert [(i.raw_payee, i.amount) for i in preview.items] == [("EXAMPLE EMPLOYER", 2000), ("BALANCE YOGA", -50)]
    assert preview.row_errors == []


def test_pdf_newest_first_balances(db_session, sample_checking_account):
    preview = _pdf(db_session, sample_checking_account.id, [
        "01/09/2026 SHOP B 20.00 130.00",
        "01/08/2026 EXAMPLE REFUND 50.00 150.00",
        "01/07/2026 SHOP A 10.00 100.00",
    ])
    assert [i.amount for i in preview.items] == [-20, 50, -10]


def test_pdf_card_payments_and_foreign_amounts(db_session, card):
    preview = _pdf(db_session, card.id, [
        "01/05/2026 01/06/2026 SHOP A 1 234,56",
        "01/06/2026 7-11 STORE 20.00",
        "01/07/2026 PAYMENT -$500.00",
        "01/08/2026 ADJUSTMENT 5.00-",
        "01/09/2026 WEB SHOP USD 20.00 27.50",
        "01/10/2026 REBATE 3.00 CR",
    ])
    assert [(i.raw_payee, i.amount) for i in preview.items] == [
        ("SHOP A", -1234.56), ("7-11 STORE", -20), ("PAYMENT", 500), ("ADJUSTMENT", 5),
        ("WEB SHOP USD 20.00", -27.5), ("REBATE", 3),
    ]


def test_pdf_card_with_a_running_balance(db_session, card):
    preview = _pdf(db_session, card.id, [
        "01/05/2026 SHOP A 20.00 120.00",
        "01/06/2026 SHOP B 30.00 150.00",
        "01/07/2026 RECEIVED 100.00 50.00",
    ])
    assert [i.amount for i in preview.items] == [-20, -30, 100]


def test_pdf_reports_dated_lines_it_cannot_read(db_session, sample_checking_account):
    preview = _pdf(db_session, sample_checking_account.id, [
        "Jan 1 - Jan 31, 2026",
        "01/05/2026 SHOP A 20.00",
        "01/06/2026 SHOP WITH NO AMOUNT",
        "01/31/2026 Page 1 of 2",
        "Some other text",
    ])
    assert len(preview.items) == 1
    assert [e.value for e in preview.row_errors] == ["01/06/2026 SHOP WITH NO AMOUNT"]


# ------------------------------------------------------------------ OFX


def _ofx(*blocks):
    return "<OFX>" + "".join(blocks) + "</OFX>"


def _bank(acct, *rows, tag="STMTRS"):
    txns = "".join(f"<STMTTRN><DTPOSTED>{d}<TRNAMT>{a}<NAME>{n}\n</STMTTRN>" for d, a, n in rows)
    return f"<{tag}><CURDEF>CAD<ACCTID>{acct}\n<BANKTRANLIST>{txns}</BANKTRANLIST></{tag}>"


def test_ofx_fallback_keeps_bank_and_card_blocks_apart(db_session):
    content = _ofx(
        _bank("11112222", ("20260105", "+5.00", "SHOP A"), ("20260105", "-1234,56", "SHOP B")),
        _bank("33334444", ("20260106", "10.000", "SHOP C")),
        _bank("55556666", ("20260107", "-7.00", "SHOP D"), ("20260107", "abc", "SHOP E"), tag="CCSTMTRS"),
    )
    preview = parse_ofx_content(db_session, None, content, "a.ofx")
    assert [d.account_number_mask for d in preview.detected_accounts] == ["*2222", "*4444", "*6666"]
    assert preview.detected_accounts[2].suggested_type == AccountType.CREDIT_CARD
    assert [i.amount for i in preview.items] == [5, -1234.56, 10, -7]
    [error] = preview.row_errors
    assert (error.field, error.value) == ("TRNAMT", "abc")


def test_ofx_keeps_the_date_the_file_prints(client, db_session, sample_checking_account):
    content = """OFXHEADER:100
DATA:OFXSGML
VERSION:102
SECURITY:NONE
ENCODING:USASCII
CHARSET:1252
COMPRESSION:NONE
OLDFILEUID:NONE
NEWFILEUID:NONE

<OFX><SIGNONMSGSRSV1><SONRS><STATUS><CODE>0<SEVERITY>INFO</STATUS><DTSERVER>20270101<LANGUAGE>ENG</SONRS></SIGNONMSGSRSV1>
<BANKMSGSRSV1><STMTTRNRS><TRNUID>1<STATUS><CODE>0<SEVERITY>INFO</STATUS><STMTRS><CURDEF>CAD
<BANKACCTFROM><BANKID>1<ACCTID>1234<ACCTTYPE>CHECKING</BANKACCTFROM><BANKTRANLIST><DTSTART>20261201<DTEND>20270101
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261231210000[-5:EST]<TRNAMT>-4.00<FITID>EX1<NAME>SHOP A</STMTTRN>
</BANKTRANLIST><LEDGERBAL><BALAMT>1.00<DTASOF>20270101</LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>"""
    preview = parse_ofx_content(db_session, sample_checking_account.id, content, "a.ofx")
    assert [(i.transaction_date, i.import_hash) for i in preview.items] == [("2026-12-31", "EX1")]
    # Imported earlier under the shifted date: the bank's id still recognises it.
    shifted = preview.items[0].model_copy(update={"transaction_date": "2027-01-01"})
    _commit(client, sample_checking_account.id, [shifted])
    assert parse_ofx_content(db_session, sample_checking_account.id, content, "a.ofx").items[0].is_duplicate


# ------------------------------------------------------------------ repeated rows


def _commit_item(item, **extra):
    fields = ("transaction_date", "raw_payee", "normalized_payee", "amount", "import_hash", "source_account_key", "duplicate_ordinal")
    return {f: getattr(item, f) for f in fields} | extra


def _commit(client, account_id, items, **extra):
    response = client.post(
        "/api/ingestion/commit",
        json={"account_id": account_id, "items": [_commit_item(i) for i in items], "auto_detect_transfers": False} | extra,
    )
    assert response.status_code == 200, response.text
    return response.json()


def _detected_csv(rows):
    return "Account Type,Account Number,Date,Description,Amount\n" + "".join(
        f"Chequing,99991234,2026-01-05,{payee},{amount}\n" for payee, amount in rows
    )


def _to_existing(preview, account):
    return [{
        "source_account_key": preview.detected_accounts[0].source_account_key,
        "existing_account_id": account.id, "type": "CHECKING", "currency": "CAD",
    }]


@pytest.mark.parametrize("with_ordinal", [True, False])
def test_a_repeat_sent_alone_is_not_taken_for_the_first(client, db_session, sample_checking_account, with_ordinal):
    account = sample_checking_account
    one = parse_csv_content(db_session, None, _detected_csv([("COFFEE", -4)]), "a.csv")
    assert _commit(client, None, one.items, accounts=_to_existing(one, account))["committed_count"] == 1

    two = parse_csv_content(db_session, None, _detected_csv([("COFFEE", -4), ("COFFEE", -4)]), "a.csv")
    assert [(i.is_duplicate, i.duplicate_ordinal) for i in two.items] == [(True, 0), (False, 1)]
    item = _commit_item(two.items[1])
    if not with_ordinal:  # an older client: numbered as before, and now at least reported
        del item["duplicate_ordinal"]
    result = client.post("/api/ingestion/commit", json={"accounts": _to_existing(two, account), "items": [item]}).json()
    expected = (1, 0) if with_ordinal else (0, 1)
    assert (result["committed_count"], result["skipped_duplicate_count"]) == expected
    if with_ordinal:
        again = _commit(client, None, two.items, accounts=_to_existing(two, account))
        assert (again["committed_count"], again["skipped_duplicate_count"]) == (0, 2)


@pytest.mark.parametrize("ordinal", [-1, 1_000_001, "x"])
def test_the_ordinal_is_bounds_checked(client, sample_checking_account, ordinal):
    item = {"transaction_date": "2026-01-05", "raw_payee": "A", "normalized_payee": "A", "amount": -1, "import_hash": "h"}
    body = {"account_id": sample_checking_account.id, "items": [item | {"duplicate_ordinal": ordinal}]}
    assert client.post("/api/ingestion/commit", json=body).status_code == 422


# ------------------------------------------------------------------ retries


def _new_account_body(client_id, name="Imported", type_="CHECKING"):
    return {
        "accounts": [{"source_account_key": "k", "name": name, "type": type_, "currency": "CAD", "client_account_id": client_id}],
        "items": [{
            "transaction_date": "2026-01-05", "raw_payee": "SHOP A", "normalized_payee": "Shop A", "amount": -1,
            "import_hash": "0" * 64, "source_account_key": "k", "duplicate_ordinal": 0,
        }],
    }


def test_repeating_an_import_reuses_the_account_it_created(client, db_session):
    body = _new_account_body(str(uuid.uuid4()))
    first = client.post("/api/ingestion/commit", json=body).json()
    second = client.post("/api/ingestion/commit", json=body).json()
    assert (first["accounts_created_count"], second["accounts_created_count"]) == (1, 0)
    assert second["accounts"][0]["account_id"] == first["accounts"][0]["account_id"]
    assert (second["committed_count"], second["skipped_duplicate_count"]) == (0, 1)
    assert db_session.query(Account).count() == 1

    changed = client.post("/api/ingestion/commit", json=_new_account_body(body["accounts"][0]["client_account_id"], type_="SAVINGS"))
    assert changed.status_code == 409
    assert client.post("/api/ingestion/commit", json=_new_account_body("not-a-uuid")).status_code == 422


def test_a_client_id_never_reaches_an_account_it_did_not_create(client, db_session):
    victim = Account(id=str(uuid.uuid4()), name="Someone else's", type=AccountType.CHECKING)
    db_session.add(victim)
    db_session.commit()
    result = client.post("/api/ingestion/commit", json=_new_account_body(victim.id)).json()
    assert result["accounts"][0]["account_id"] != victim.id
    assert db_session.query(Transaction).filter(Transaction.account_id == victim.id).count() == 0


def test_an_account_hidden_since_is_a_conflict(client, db_session):
    alex, blair = HouseholdMember(name="Alex"), HouseholdMember(name="Blair")
    db_session.add_all([alex, blair])
    db_session.commit()
    body = _new_account_body(str(uuid.uuid4()))
    account_id = client.post("/api/ingestion/commit", json=body).json()["accounts"][0]["account_id"]
    account = db_session.get(Account, account_id)
    account.owners = [alex]
    account.visibility = AccountVisibility.PRIVATE
    db_session.commit()
    blair_id = blair.id
    db_session.expunge_all()

    actor = type("A", (), {"user_key": "x", "member_id": blair_id})()
    request = ingestion_api.IngestionAccountResolution(**body["accounts"][0])
    original = ingestion_api._imported_account_id
    try:
        ingestion_api._imported_account_id = lambda *_: account_id
        set_viewer(blair_id, unrestricted=False)
        assert ingestion_api._account_from_earlier_attempt(db_session, request, actor) is None
        with pytest.raises(ingestion_api.HTTPException) as caught:
            ingestion_api.commit_ingestion_batch(ingestion_api.IngestionCommitRequest(**body), actor=actor, db=db_session)
        assert caught.value.status_code == 409
    finally:
        ingestion_api._imported_account_id = original
        clear_viewer()


class _Conflict(Exception):
    sqlstate = "40001"


def test_a_conflict_after_a_partial_import_is_not_replayed(client, db_session, monkeypatch):
    monkeypatch.setattr(ingestion_api, "IMPORT_BATCH_ROWS", 2)
    calls = []

    def lose(*_args, **_kwargs):
        calls.append(1)
        raise OperationalError("commit", None, _Conflict())

    real = ingestion_api._create_account
    monkeypatch.setattr(ingestion_api, "auto_learn_rules_bulk", lose)
    created = []
    monkeypatch.setattr(ingestion_api, "_create_account", lambda *a: created.append(1) or real(*a))

    body = _new_account_body(str(uuid.uuid4()))
    body["items"] = [body["items"][0] | {"raw_payee": f"SHOP {c}"} for c in "ABC"]
    response = client.post("/api/ingestion/commit", json=body)
    assert response.status_code == 409
    assert "2 rows were already saved" in response.json()["detail"]
    assert (len(calls), len(created)) == (1, 1)
    [account] = db_session.query(Account).all()
    assert account.current_balance == -2  # settled to the rows that were saved
    assert db_session.query(Transaction).count() == 2


def test_a_conflict_before_anything_is_saved_is_still_replayed(client, db_session, monkeypatch):
    calls = []
    real = ingestion_api.auto_learn_rules_bulk

    def lose_once(*args, **kwargs):
        calls.append(1)
        if len(calls) == 1:
            raise OperationalError("commit", None, _Conflict())
        return real(*args, **kwargs)

    monkeypatch.setattr(ingestion_api, "auto_learn_rules_bulk", lose_once)
    response = client.post("/api/ingestion/commit", json=_new_account_body(str(uuid.uuid4())))
    assert response.status_code == 200, response.text
    assert (len(calls), db_session.query(Account).count()) == (2, 1)


# ------------------------------------------------------------------ transfers


def _txn(db, account, cents, payee, slug=None, currency="CAD", day=5):
    category = db.query(Category).filter(Category.slug == slug).one() if slug else None
    txn = Transaction(
        account_id=account.id, transaction_date=datetime(2026, 1, day), raw_payee=payee, amount_cents=cents, currency=currency
    )
    txn.splits.append(TransactionSplit(amount_cents=cents, category_id=category.id if category else None))
    db.add(txn)
    db.flush()
    return txn


PAIRS = [
    # out payee, category, in payee, category, in account type, pairs?
    ("SHOP A", "groceries", "SHOP B REFUND", "shopping", "CREDIT_CARD", False),
    ("SHOP A", "groceries", "DEPOSIT", None, "SAVINGS", False),
    ("ONLINE TRANSFER", "groceries", "DEPOSIT", None, "SAVINGS", True),
    ("TO SAVINGS", None, "DEPOSIT", None, "SAVINGS", True),
    ("TO SAVINGS", None, "EXAMPLE EMPLOYER", "salary", "SAVINGS", False),
    ("CARD BILL", "cc-payment", "PAYMENT THANK YOU", "other-income", "CREDIT_CARD", True),
    ("WWW PAYMENT EXAMPLE", "shopping", "PAYMENT", None, "CREDIT_CARD", True),
    ("HYDRO PAYMENT", "utilities", "DEPOSIT", None, "SAVINGS", False),
    ("EXAMPLE CAISSE", "mortgage-principal", "RECEIVED", "mortgage-principal", "MORTGAGE", True),
    ("EXAMPLE MOTORS", "vehicle-loan-principal", "RECEIVED", None, "VEHICLE_LOAN", True),
]


@pytest.mark.parametrize(("out", "out_slug", "inn", "in_slug", "in_type", "pairs"), PAIRS)
def test_only_plausible_rows_are_linked_and_the_preview_agrees(
    db_session, sample_checking_account, out, out_slug, inn, in_slug, in_type, pairs
):
    other = Account(name="Other", type=AccountType(in_type))
    db_session.add(other)
    db_session.flush()
    incoming = _txn(db_session, other, 5000, inn, in_slug)
    db_session.commit()

    category = db_session.query(Category).filter(Category.slug == out_slug).one() if out_slug else None
    from app.schemas.ingestion import ParsedTransactionItem
    from app.services.categorization.transfer_matcher import apply_potential_transfers

    item = ParsedTransactionItem(
        transaction_date="2026-01-05", raw_payee=out, normalized_payee=out, amount=-50.0, currency="CAD", import_hash="h",
        account_id=sample_checking_account.id, suggested_category_id=category.id if category else None,
    )
    apply_potential_transfers(db_session, [item], [(sample_checking_account.id, datetime(2026, 1, 5), -50.0)], ["CHECKING"])
    assert (item.potential_transfer_account_name == "Other") is pairs

    outgoing = _txn(db_session, sample_checking_account, -5000, out, out_slug)
    db_session.commit()
    assert link_offsetting_transfers(db_session)[0] == int(pairs)
    assert (outgoing.transfer_transaction_id == incoming.id) is pairs


def test_transfers_need_one_currency(db_session, sample_checking_account):
    other = Account(name="USD", type=AccountType.SAVINGS, currency="USD")
    db_session.add(other)
    db_session.flush()
    out = _txn(db_session, sample_checking_account, -5000, "TRANSFER")
    _txn(db_session, other, 5000, "TRANSFER", currency="USD")
    db_session.commit()
    assert link_offsetting_transfers(db_session)[0] == 0
    # An implausible closer row does not use up the right partner.
    savings = Account(name="Savings", type=AccountType.SAVINGS)
    db_session.add(savings)
    db_session.flush()
    _txn(db_session, savings, 5000, "EXAMPLE EMPLOYER", "salary")
    right = _txn(db_session, savings, 5000, "TRANSFER", day=7)
    db_session.commit()
    assert link_offsetting_transfers(db_session, transaction_ids=[out.id]) == (1, 1)
    assert out.transfer_transaction_id == right.id
