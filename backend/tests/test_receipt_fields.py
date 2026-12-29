"""The figures found in receipt text. Every receipt here is made up."""
from datetime import date

import pytest

from app.services.receipt_fields import find_fields, fold, without_card_numbers

TODAY = date(2026, 12, 28)


def _find(text, near=None):
    return find_fields(text, near=near, today=TODAY)


def test_french_receipt_with_gst_and_qst():
    got = _find("QUINCAILLERIE DU COIN\nDate: 2026/12/03 14:02\nMarteau 19,99\nSous-total 19,99$\nTPS 5,000% 1,00$\nTVQ 9,975% 1,99$\nTotal 22,98$\nVisa 22,98$")
    assert (got.total_cents, got.date) == (2298, date(2026, 12, 3))
    assert (got.gst_cents, got.provincial_cents, got.provincial_kind) == (100, 199, "QST")


def test_gst_with_pst():
    got = _find("Prairie Hardware\nDec 3, 2026\nSubtotal $100.00\nGST 5% $5.00\nPST 7% $7.00\nTOTAL $112.00")
    assert (got.total_cents, got.date) == (11200, date(2026, 12, 3))
    assert (got.gst_cents, got.provincial_cents, got.provincial_kind) == (500, 700, "PST")


def test_hst():
    got = _find("Harbour Books\nSubtotal 20.00\nHST 13% 2.60\nTotal 22.60")
    assert (got.total_cents, got.hst_cents, got.gst_cents, got.provincial_cents) == (2260, 260, None, None)


@pytest.mark.parametrize("label", ["GST/PST", "TPS/TVQ", "Tax", "Taxes"])
def test_one_figure_for_all_taxes_is_not_split(label):
    got = _find(f"Items 48.00\nShipping 0.00\n{label} 7.19\nOrder total 55.19")
    assert (got.total_cents, got.tax_cents, got.gst_cents, got.provincial_cents) == (5519, 719, None, None)


def test_a_bilingual_label_is_one_tax():
    got = _find("Total partiel 40,00 $\nTPS/GST 2,00 $\nTVQ/QST 3,99 $\nTotal 45,99 $")
    assert (got.total_cents, got.gst_cents, got.provincial_cents, got.tax_cents) == (4599, 200, 399, None)


@pytest.mark.parametrize(("line", "kind"), [("TVP 9,975% 9,98", "QST"), ("TVP 7% 7,00", "PST")])
def test_the_rate_tells_quebec_from_other_provinces(line, kind):
    assert _find(f"TPS 5% 5,00\n{line}\nTotal 120,00").provincial_kind == kind


def test_labels_and_figures_in_separate_columns():
    got = _find("Sous-total\n50,00 $\nTPS\n2,50 $\nTVQ\n4,99 $\nTotal\n57,49 $")
    assert (got.total_cents, got.gst_cents, got.provincial_cents) == (5749, 250, 499)


@pytest.mark.parametrize(("label", "rate", "kind"), [("TVQ", "9,975 %", "QST"), ("TVP", "9,975 %", "QST"), ("PST", "7 %", "PST")])
def test_rate_in_a_column_of_its_own(label, rate, kind):
    got = _find(f"Sous-Total\n50,00\nTPS\n5,00 %\n2,50\n{label}\n{rate}\n4,99\nTOTAL\n57,49")
    assert (got.total_cents, got.gst_cents, got.provincial_cents, got.provincial_kind) == (5749, 250, 499, kind)


def test_a_rate_without_an_amount_is_blank():
    got = _find("TPS\n5,00 %\nTVQ\n9,975 %\nTotal 57,49")
    assert (got.gst_cents, got.provincial_cents) == (None, None)


def test_figure_printed_above_its_label():
    assert _find("154,37$\nTotal\nVisa\n154,37$").total_cents == 15437


@pytest.mark.parametrize("text", [
    "",
    "Thank you, come again",
    "Total 12.00\nTotal 45.00",  # two that disagree
    "Total saved 12.00",
    "Total articles 3",
    "TPS # R100000001\nTVQ # 1000000001",
    "Facture 12345678",
])
def test_nothing_certain_is_blank(text):
    assert _find(text).total_cents is None


def test_the_sum_settles_which_total():
    got = _find("Total 40.00\nSubtotal 50.00\nGST 2.50\nPST 3.50\nTotal 56.00")
    assert got.total_cents == 5600


def test_a_tax_too_large_for_its_total_is_dropped():
    got = _find("GST 45.00\nTotal 55.19")
    assert (got.total_cents, got.gst_cents) == (5519, None)


@pytest.mark.parametrize(("printed", "cents"), [("1 234,56", 123456), ("1,234.56", 123456), ("$ 1.234,56", 123456), ("0,99", 99)])
def test_ways_of_writing_an_amount(printed, cents):
    assert _find(f"Total {printed}").total_cents == cents


@pytest.mark.parametrize(("line", "want"), [
    ("Date: 2026-11-18", date(2026, 11, 18)),
    ("18/11/2026", date(2026, 11, 18)),
    ("11/18/2026", date(2026, 11, 18)),
    ("mardi 17 mars 2026", date(2026, 3, 17)),
    ("1er décembre 2026", date(2026, 12, 1)),
    ("December 1st, 2026", date(2026, 12, 1)),
    ("Date de naissance : 14 mai 2019", None),
    ("Expiry date 2026-09-30", None),
    ("2031-01-01", None),
    ("1999-01-01", None),
    ("31/02/2026", None),
    ("26-11-18", None),
])
def test_dates(line, want):
    assert _find(line).date == want


def test_an_unclear_date_needs_the_transaction():
    assert _find("03/04/2026").date is None
    assert _find("03/04/2026", near=date(2026, 4, 5)).date == date(2026, 4, 3)
    assert _find("03/04/2026", near=date(2026, 3, 5)).date == date(2026, 3, 4)
    assert _find("03/04/2026", near=date(2026, 9, 1)).date is None
    assert _find("Date: 26-11-18", near=date(2026, 11, 19)).date == date(2026, 11, 18)


def test_the_transaction_never_changes_a_clear_date():
    assert _find("2026-02-01", near=date(2026, 12, 1)).date == date(2026, 2, 1)


@pytest.mark.parametrize("near", [date(2026, 12, 24), date(2027, 1, 4)])
def test_the_right_day_in_the_wrong_year_is_in_doubt(near):
    assert _find("2025-12-22", near=near).date is None
    assert _find("2026-12-22", near=near).date == date(2026, 12, 22)


@pytest.mark.parametrize("number", ["4111 1111 1111 1111", "4111-1111-1111-1111", "4111111111111111", "378282246310005"])
def test_card_numbers_are_removed(number):
    cleaned = without_card_numbers(f"Visa {number} OK\nTotal 12.00")
    assert cleaned == "Visa [number removed] OK\nTotal 12.00"


def test_masked_cards_phones_and_amounts_stay():
    text = "**** **** **** 4099\n(450) 555-0142\n1 234,56"
    assert without_card_numbers(text) == text


def test_fold():
    assert fold("CAFÉ Strøm Œuf") == "cafe strom oeuf"


def test_long_input_is_quick():
    import time

    start = time.perf_counter()
    _find("\n".join(["1 " * 2000, "9" * 4000, "total " * 700, "a" * 4000]))
    without_card_numbers("1 " * 10_000)
    assert time.perf_counter() - start < 2
