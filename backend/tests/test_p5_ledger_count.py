"""The ledger total counts transactions, not joined split rows."""
from datetime import datetime

from app.models.account import Account, AccountType
from app.models.category import Category
from app.models.transaction import Transaction, TransactionSplit


def test_total_with_and_without_the_category_join(client, db_session):
    acc = Account(name="Chequing", type=AccountType.CHECKING)
    cat = Category(name="Groceries", slug="groceries-p5")
    db_session.add_all([acc, cat])
    db_session.flush()
    for i in range(3):
        txn = Transaction(account_id=acc.id, transaction_date=datetime(2026, 3, 1 + i), raw_payee=f"P{i}", amount_cents=-1000)
        # Two splits in the same category: the join yields two rows per transaction.
        txn.splits.append(TransactionSplit(amount_cents=-500, category_id=cat.id))
        txn.splits.append(TransactionSplit(amount_cents=-500, category_id=cat.id))
        db_session.add(txn)
    db_session.commit()

    plain = client.get("/api/transactions", params={"page_size": 2}).json()
    assert plain["total"] == 3 and len(plain["items"]) == 2
    joined = client.get("/api/transactions", params={"category_id": cat.id}).json()
    assert joined["total"] == 3
    assert client.get("/api/transactions", params={"search": "nomatch"}).json()["total"] == 0
