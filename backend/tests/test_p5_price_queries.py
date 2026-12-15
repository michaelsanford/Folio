"""Bulk price upserts look quotes up once for the batch."""
from tests.b_query_counter import count_queries


def _quote_selects(statements):
    return [s for s in statements if s.lstrip().upper().startswith("SELECT") and "FROM price_quotes" in s]


def test_bulk_prices_use_one_quote_lookup(client, db_session):
    def batch(n, price):
        return {"quotes": [{"symbol": f"SYM{i}", "as_of_date": "2026-03-02", "price": price} for i in range(n)]}

    with count_queries(db_session) as one:
        assert client.post("/api/investments/prices/bulk", json=batch(1, 10)).status_code == 200
    with count_queries(db_session) as ten:
        r = client.post("/api/investments/prices/bulk", json=batch(10, 12))
    assert r.status_code == 200 and len(r.json()) == 10
    assert all(q["price"] == 12 for q in r.json())
    assert len(_quote_selects(one)) == len(_quote_selects(ten)) == 1
