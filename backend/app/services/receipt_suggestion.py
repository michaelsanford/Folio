"""A category for an uncategorized transaction, from the text of its receipts.

Only the local tiers of the categorization engine are used: nothing is sent
anywhere and nothing is written. Its rules were written for short bank payees,
so it is given single lines, never a whole receipt: the merchant's lines at the
top and, failing those, the item lines. Addresses, payments, taxes and the like
are dropped. A wrong suggestion is worse than none.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

from sqlalchemy.orm import Session

from app.core.period_lock import locked_before
from app.models.category import CategoryType
from app.models.receipt import Receipt
from app.models.transaction import Transaction
from app.schemas.receipt import ReceiptSuggestion
from app.services import receipts
from app.services.categorization.default_rules import is_built_in
from app.services.categorization.engine import (
    ClassificationContext,
    ClassificationEngine,
    ClassificationTier,
)
from app.services.receipt_fields import fold

# How far down the merchant's name can be, in printed lines.
HEADER_LINES = 4
MAX_ITEM_LINES = 40
# Leaves out the keyword tier's near misses (spelling variations, part matches).
MIN_CONFIDENCE = 0.85

# Strength of a match: the household's own rule, a built-in rule or past
# choice, a keyword.
_OWN, _KNOWN, _KEYWORD = 3, 2, 1

# All matched against folded text.
_NOISE = re.compile(
    # Addresses, phone numbers and web addresses.
    r"\b(?:rue|boul|boulevard|blvd|avenue|ave|av|chemin|rang|street|road|montee)\b"
    r"|\b[a-z][0-9][a-z] ?[0-9][a-z][0-9]\b|,\s*(?:qc|on|bc|ab|mb|sk|ns|nb|nl|pe)\b|\(qc\)"
    r"|[0-9]{3}[-. )] ?[0-9]{3}[-. ][0-9]{4}|www\.|https?:|@"
    r"|[0-9].*\b(?:drive|route|place|lane|suite|local|unit|autoroute)\b"
    # Payment.
    r"|\b(?:visa|mastercard|master card|amex|interac|debit|credit|comptant|cash|change|monnaie|paye|paid"
    r"|paiement|payment|approuvee?|approved|carte|card|solde|balance|auth\w*)\b"
    # Totals, taxes and savings.
    r"|total|\b(?:tps|tvq|tvh|tvp|gst|hst|pst|qst|tax|taxes|taxe|rabais|discount|saved?|savings|econom\w*"
    r"|points|tip|pourboire)\b"
    # The rest of the slip.
    r"|\b(?:merci|thanks?|facture|invoice|recu|receipt|transaction|caisse|caissiere?|cashier|serveu(?:r|se)"
    r"|server|table|commande|order|date|heure|time|retours?|returns?|rembours\w*|refunds?|echange|exchange"
    r"|garantie|warranty|copie|copy|client|customer)\b"
)
_STREET_NUMBER = re.compile(r"^[0-9]{2,}[ ,-]")
_GREETING = re.compile(r"^\s*(?:bienvenue|welcome)\b(?:\s+(?:chez|to|au|aux|a|\u00e0)\b)?", re.IGNORECASE)
# A price, with the tax letters some tills print after it.
_PRICE = re.compile(r"\$?\s?-?[0-9]+[.,]\s?[0-9]{2}(?![0-9%])\s?\$?(?:\s+[A-Z]{1,3}\b)?")
_WORD = re.compile(r"[^\W\d_]{3}")


@dataclass(frozen=True)
class _Match:
    category_id: str
    strength: int
    # The rule or keyword that matched.
    by: str


def _lines(text: str) -> tuple[list[str], list[str]]:
    """The receipt's ``(merchant lines, item lines)``, as printed, without prices."""
    printed = [line.strip() for line in text.split("\n") if line.strip()]
    priced = [bool(_PRICE.search(line)) for line in printed]

    header: list[str] = []
    end = 0
    while end < min(len(printed), HEADER_LINES) and not priced[end]:
        folded = fold(printed[end])
        line = _GREETING.sub("", printed[end]).strip()
        if _WORD.search(line) and not _NOISE.search(folded) and not _STREET_NUMBER.search(folded):
            header.append(line[:255])
        end += 1

    items: list[str] = []
    for i in range(end, len(printed)):
        line = _PRICE.sub(" ", printed[i]).strip()
        # The price can be on the line itself or alone on the next one.
        has_price = priced[i] or (i + 1 < len(printed) and priced[i + 1] and not _WORD.search(printed[i + 1]))
        if has_price and _WORD.search(line) and not _NOISE.search(fold(printed[i])):
            items.append(line[:255])
    return header, items[:MAX_ITEM_LINES]


class _Matcher:
    def __init__(self, db: Session, txn: Transaction):
        self.db, self.txn = db, txn
        self.context = ClassificationContext.build(db)
        self.own_rules = {rule.id for rule in self.context.rules if not is_built_in(rule)}

    def _classify(self, line: str):
        return ClassificationEngine.classify_transaction(
            self.db,
            line,
            amount=self.txn.amount_cents / 100,
            account_id=self.txn.account_id,
            account_type=self.txn.account.type.value,
            enable_bedrock=False,  # Receipt text never goes to the AI tier.
            persist=False,
            min_confidence=MIN_CONFIDENCE,
            context=self.context,
        )

    def match(self, line: str) -> tuple[_Match, ClassificationTier] | None:
        result = self._classify(line)
        # Tills print with and without accents; rules are written either way.
        if result.tier != ClassificationTier.EXPLICIT_RULE and fold(line) != line.lower():
            plain = self._classify(fold(line))
            if plain.tier == ClassificationTier.EXPLICIT_RULE or not result.matched:
                result = plain
        category = self.context.categories_by_id.get(result.category_id)
        if category is None or category.type == CategoryType.TRANSFER:
            return None
        if result.tier == ClassificationTier.EXPLICIT_RULE:
            strength = _OWN if result.rule_id in self.own_rules else _KNOWN
        else:
            strength = _KNOWN if result.tier == ClassificationTier.USER_HISTORY else _KEYWORD
        # A return policy or a payroll company reads like money coming in: income
        # takes money that came in and the household's own rule or past choice.
        if category.type == CategoryType.INCOME and not (
            self.txn.amount_cents > 0
            and (strength == _OWN or result.tier == ClassificationTier.USER_HISTORY)
        ):
            return None
        return _Match(category.id, strength, result.rule_id or result.reason), result.tier

    def receipt(self, text: str) -> _Match | None:
        """The one category a receipt points to, if it is clear."""
        header, items = _lines(text)
        merchant = [found[0] for line in header if (found := self.match(line))]

        # Items speak only together: most of them, by two different words or rules.
        by_item = [
            found[0]
            for line in items
            if (found := self.match(line)) and found[1] != ClassificationTier.USER_HISTORY
        ]
        agreed = None
        if (
            len({m.category_id for m in by_item}) == 1
            and len({m.by for m in by_item}) >= 2
            and len(by_item) * 2 > len(items)
        ):
            agreed = by_item[0]

        if not merchant:
            return agreed
        strongest = max(m.strength for m in merchant)
        best = [m for m in merchant if m.strength == strongest]
        if len({m.category_id for m in best}) != 1:
            return None
        if agreed and strongest < _OWN and agreed.category_id != best[0].category_id:
            return None
        return best[0]


def suggest(db: Session, txn: Transaction) -> ReceiptSuggestion | None:
    """``txn`` must come from a visibility-filtered query."""
    if len(txn.splits) > 1 or any(split.category_id for split in txn.splits):
        return None
    if txn.transfer_transaction_id:
        return None
    boundary = locked_before(db)
    if boundary is not None and txn.transaction_date < boundary:
        return None
    read: list[Receipt] = [r for r in receipts.list_for(db, txn.id) if r.read_status == "read" and r.read_text]
    if not read:
        return None

    matcher = _Matcher(db, txn)
    found = [(match, receipt.id) for receipt in read if (match := matcher.receipt(receipt.read_text))]
    if len({match.category_id for match, _ in found}) != 1:
        return None
    match, receipt_id = max(found, key=lambda pair: pair[0].strength)
    category = matcher.context.categories_by_id[match.category_id]
    return ReceiptSuggestion(receipt_id=receipt_id, category_id=category.id, category_name=category.name)
