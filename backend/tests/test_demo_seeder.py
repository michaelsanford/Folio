from app.models.account import Account
from app.models.budget import Budget
from app.models.fx_rate import FxRate
from app.models.household import HouseholdMember
from app.models.investment import Holding, InvestmentActivity, PriceQuote
from app.models.loan_term import LoanPrepayment, LoanTerm
from app.models.reconciliation import Reconciliation
from app.models.tag import Tag, TransactionTag
from app.models.transaction import Transaction, TransactionStatus
from app.services.analytics.attention import get_attention
from app.services.bills.service import list_bills
from app.services.seed.demo_seeder import seed_canadian_demo_dataset


def test_seed_canadian_demo_dataset_creates_complete_household(db_session):
    stats = seed_canadian_demo_dataset(db_session, force=True)

    assert stats["accounts_count"] == 10
    assert stats["household_members_count"] == 2
    assert stats["goals_count"] == 2
    assert stats["transactions_count"] >= 50
    assert stats["snapshots_count"] > 0

    # Household members
    michael = db_session.query(HouseholdMember).filter(HouseholdMember.name == "Michael").first()
    sarah = db_session.query(HouseholdMember).filter(HouseholdMember.name == "Sarah").first()
    assert michael is not None
    assert sarah is not None

    # Accounts
    chequing = db_session.query(Account).filter(Account.name == "Joint Chequing").first()
    hisa = db_session.query(Account).filter(Account.name == "Emergency HISA").first()
    tfsa = db_session.query(Account).filter(Account.name == "Michael's TFSA").first()
    rrsp = db_session.query(Account).filter(Account.name == "Sarah's RRSP").first()
    visa = db_session.query(Account).filter(Account.name == "Visa Infinite").first()
    mortgage = db_session.query(Account).filter(Account.name == "Home Mortgage").first()
    car_loan = db_session.query(Account).filter(Account.name == "Vehicle Loan").first()
    personal_loan = db_session.query(Account).filter(Account.name == "Personal Loan").first()
    tangerine = db_session.query(Account).filter(Account.name == "Tangerine Mastercard").first()
    old_chequing = db_session.query(Account).filter(Account.name == "Old Scotia Chequing").first()

    assert chequing is not None and chequing.current_balance_cents > 0
    assert hisa is not None and hisa.current_balance_cents == 150000
    assert personal_loan is not None and personal_loan.current_balance_cents == 1200000
    assert tangerine is not None and tangerine.current_balance_cents == 24500
    assert old_chequing is not None and old_chequing.is_active is False
    assert old_chequing.closed_on is not None and old_chequing.current_balance_cents == 0

    # Investment accounts with holdings are worth their holdings at the demo's
    # prices (quantity x today's quote), not the sum of their transactions.
    def holdings_value(account):
        total = 0
        for h in db_session.query(Holding).filter(Holding.account_id == account.id):
            quote = db_session.query(PriceQuote).filter(PriceQuote.security_id == h.security_id).one()
            total += sum(int(round(float(lot.quantity) * quote.price_cents)) for lot in h.lots)
        return total

    assert tfsa is not None and tfsa.current_balance_cents == holdings_value(tfsa) > 0
    assert rrsp is not None and rrsp.current_balance_cents == holdings_value(rrsp) > 0
    # Liabilities are stored as the positive amount owed.
    assert visa is not None and visa.current_balance_cents > 0
    assert mortgage is not None and mortgage.current_balance_cents == 38000000
    assert car_loan is not None and car_loan.current_balance_cents == 2450000

    # Quotes include prior close and activities are seeded, plus stored USD FX rate
    quotes = db_session.query(PriceQuote).all()
    assert len(quotes) == 3
    assert all(q.previous_close is not None for q in quotes)
    assert db_session.query(InvestmentActivity).count() >= 6
    assert db_session.get(FxRate, "USD") is not None

    # Loan terms & prepayments
    assert db_session.query(LoanTerm).count() == 3
    assert db_session.query(LoanPrepayment).count() == 1

    # Tags & transaction tags
    assert db_session.query(Tag).count() == 3
    assert db_session.query(TransactionTag).count() >= 5

    # Reconciliation
    assert db_session.query(Reconciliation).count() == 1
    assert (
        db_session.query(Transaction)
        .filter(Transaction.account_id == chequing.id, Transaction.status == TransactionStatus.RECONCILED)
        .count()
        > 0
    )

    # Transactions & Splits
    txns = db_session.query(Transaction).all()
    assert len(txns) >= 50

    # Check that transfers are paired
    transfers = [t for t in txns if t.transfer_transaction_id is not None]
    assert len(transfers) >= 8
    for t in transfers:
        counterpart = db_session.query(Transaction).filter(Transaction.id == t.transfer_transaction_id).first()
        assert counterpart is not None
        assert counterpart.transfer_transaction_id == t.id
        assert t.amount_cents == -counterpart.amount_cents

    # Check mortgage splits (payment + property tax escrow)
    mortgage_pmts = [t for t in txns if "DESJARDINS" in t.raw_payee]
    assert len(mortgage_pmts) == 3
    for m in mortgage_pmts:
        assert len(m.splits) == 2

    # Check uncategorized transactions to showcase auto-categorizer
    uncategorized = [t for t in txns if not t.splits or t.splits[0].category_id is None]
    assert len(uncategorized) >= 20

    # Check budget exists
    budget = db_session.query(Budget).first()
    assert budget is not None
    assert len(budget.items) > 0

    # All 8 Needs Attention states are populated
    attention = get_attention(db_session)
    items = attention.items
    assert any(i.kind == "shortfall" and i.lowest_balance < 0 and i.first_date != i.date for i in items)
    assert any(i.kind == "term_ending" and i.days < 0 for i in items)
    assert any(i.kind == "term_ending" and i.days == 0 for i in items)
    assert any(i.kind == "term_ending" and i.days > 0 for i in items)
    assert any(i.kind == "over_budget" and i.category_name == "Coffee" for i in items)
    assert any(
        i.kind == "price_increase" and i.name == "D J Wsj Nj" and i.previous_amount == 4.6 and i.amount == 18.38
        for i in items
    )
    assert any(i.kind == "stale_account" and i.account_name == "Tangerine Mastercard" for i in items)
    assert any(i.kind == "uncategorized" and i.count >= 20 for i in items)

    # Bills list includes price increase, confirmed bill, and manual bills
    bills = list_bills(db_session).items
    by_name = {b.name: b for b in bills}
    wsj = by_name["D J Wsj Nj"]
    assert wsj.previous_amount == 4.6
    assert wsj.amount == 18.38
    assert wsj.increased_on is not None
    assert by_name["Hydro-Québec"].status == "CONFIRMED"
    assert by_name["CAA Membership"].status == "MANUAL"
    assert by_name["Municipal Property Tax"].status == "MANUAL"


def test_seed_demo_data_api_endpoint(client, db_session):
    resp = client.post("/api/maintenance/seed-demo-data?force=true")
    assert resp.status_code == 200
    data = resp.json()
    assert data["accounts_count"] == 10
    assert data["transactions_count"] >= 50

    # Verify classification preview finds uncategorized transactions ready for auto-classification
    preview_resp = client.post("/api/classification/auto-classify-uncategorized", json={"dry_run": True})
    assert preview_resp.status_code == 200
    preview_data = preview_resp.json()
    assert preview_data["total_uncategorized"] >= 20
    assert preview_data["classified_count"] >= 15

    # Second call without force should report already exists
    resp2 = client.post("/api/maintenance/seed-demo-data?force=false")
    assert resp2.status_code == 200
    data2 = resp2.json()
    assert "already exist" in data2["message"]
