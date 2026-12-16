"""Regression tests for the code-scanning fixes (SSRF, ReDoS, path and log injection)."""
import re
import time

import pytest

from app.core.archive_store import safe_path
from app.core.log_safety import safe
from app.services.archive.yearly import create_year_archive, validated_year
from app.services.categorization.generic_payees import is_generic_bank_payee
from app.services.categorization import generic_payees
from app.services.investments import quote_fetcher


class _Client:
    def __init__(self):
        self.urls = []

    def get(self, url, timeout=None):
        self.urls.append(url)
        raise RuntimeError("no network in tests")


@pytest.mark.parametrize(
    "symbol",
    ["", "../etc/passwd", "A/B", "VFV.TO?x=1", "A B", "A#frag", "a\nb", "X" * 25, "@host", "A%2F", "ab:cd", "é"],
)
def test_invalid_symbols_are_rejected_without_a_request(symbol):
    client = _Client()
    assert quote_fetcher.fetch_yahoo_quote(symbol, client=client) == (None, "invalid symbol")
    assert client.urls == []


@pytest.mark.parametrize("symbol", ["VFV.TO", "^GSPC", "CAD=X", "BRK-B", "XEQT.TO", "AAPL"])
def test_valid_symbols_are_requested_encoded(symbol):
    client = _Client()
    quote_fetcher.fetch_yahoo_quote(symbol, client=client)
    from urllib.parse import quote

    assert len(client.urls) == 1
    assert f"/chart/{quote(symbol, safe='')}?" in client.urls[0]
    assert client.urls[0].startswith("https://query1.finance.yahoo.com/v8/finance/chart/")


def test_caret_is_percent_encoded_in_the_path():
    client = _Client()
    quote_fetcher.fetch_yahoo_quote("^GSPC", client=client)
    assert "/chart/%5EGSPC?" in client.urls[0]


def test_payee_regex_is_linear_on_adversarial_input():
    for text in ("A" + " " * 50_000 + "x", "A" + " 1" * 25_000 + " x", "A" + " " * 50_000 + "#"):
        start = time.perf_counter()
        is_generic_bank_payee(text)
        assert time.perf_counter() - start < 0.5


@pytest.mark.parametrize(
    "text",
    ["COSTCO #123", "STORE - 4567", "SHOP 12345", "SHOP 12", "SHOP # 12 - 3456 99999", "#55", "ABC", "AMAZON 1234 #9 - 8"],
)
def test_payee_ref_regex_matches_the_old_python_pattern(text):
    old = re.compile(r"(?:\s*#\s*\d+|\s*-\s*\d+|\s+\d{3,})+$")
    collapsed = generic_payees._collapse_upper(text)
    assert generic_payees._TRAILING_PAYEE_REF_RE.sub("", collapsed) == old.sub("", collapsed)


def test_generic_payee_examples():
    assert is_generic_bank_payee("  #1234 ")
    assert not is_generic_bank_payee("Costco #123")


@pytest.mark.parametrize("year", [1899, 2201, 0, -5, 10**9, True])
def test_out_of_range_year_is_rejected(year):
    with pytest.raises(ValueError):
        validated_year(year)


def test_create_year_archive_rejects_bad_year_before_touching_disk():
    with pytest.raises(ValueError):
        create_year_archive(None, 99999, None)


def test_valid_year_passes():
    assert validated_year(2024) == 2024


def test_safe_path_confines_to_base(tmp_path):
    base = tmp_path / "base"
    base.mkdir()
    assert safe_path(base / "a" / "b.zst", base) == (base / "a" / "b.zst").resolve()
    with pytest.raises(ValueError):
        safe_path(base / ".." / "evil", base)
    with pytest.raises(ValueError):
        safe_path(tmp_path / "other", base)
    with pytest.raises(ValueError):
        safe_path(base, base)


def test_safe_strips_newlines_and_control_chars():
    out = safe("a\r\nb\tc\x00d\x7fe\x1bf")
    assert "\r" not in out and "\n" not in out
    assert all(ord(ch) >= 32 and ord(ch) != 127 for ch in out)
    assert out.startswith("ab")


def test_safe_truncates_and_stringifies():
    assert len(safe("x" * 500)) <= 203
    assert safe("x" * 500, limit=10) == "x" * 10 + "..."
    assert safe(42) == "42"
    assert safe(ValueError("bad\nthing")) == "badthing"
