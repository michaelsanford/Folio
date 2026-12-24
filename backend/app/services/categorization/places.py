"""Place names in bank payees ("CHEZ EXEMPLE SAINT-LAMBERTQC").

Banks append the merchant's city and province. Those words say where a purchase
happened, not what it was, so the matchers must not compare on them.
"""
import re
import unicodedata

_PROVINCES = "QC|ON|BC|AB|MB|SK|NS|NB|NL|PE|YT|NT|NU"

# "SAINT" itself is dropped wherever it appears; the saint's name is listed with
# the cities below. A bare "ST" can mean "street", so it goes only when joined.
_SAINT_RE = re.compile(r"\b(?:SAINTE?S?(?!\w)|STE?[-.](?=\s*\w))", re.IGNORECASE)

# Places whose name contains a word the keyword matcher reads as a business.
_MISLEADING_PLACES_RE = re.compile(
    rf"\b(?:KITCHENER|WATERLOO|WATERVILLE|WATERFORD|PONT[- ](?:ROUGE|VIAU)|COLLEGE[- ]STREET)(?:{_PROVINCES})?\b",
    re.IGNORECASE,
)

_GLUED_PROVINCE_RE = re.compile(rf"^(\w{{4,}}?)(?:{_PROVINCES})$", re.IGNORECASE)

_CITIES = frozenset(
    """
    montreal laval longueuil brossard lambert bruno laurent hubert hilaire constant constan
    boucherville greenfield park delson candiac prairie chambly beloeil varennes repentigny
    terrebonne blainville boisbriand eustache jerome sauveur vaudreuil dorion dorval lachine
    lasalle verdun westmount outremont anjou pointe claire kirkland pierrefonds
    sherbrooke granby drummondville trois rivieres gatineau levis saguenay chateauguay
    toronto ottawa mississauga brampton hamilton london markham vaughan kitchener waterloo
    windsor oakville burlington barrie kingston scarborough etobicoke
    vancouver burnaby surrey richmond victoria calgary edmonton winnipeg regina saskatoon
    halifax dartmouth moncton fredericton john charlottetown
    saint sainte mont rive nord ouest canada quebec ontario
    """.split()
)

# Bank wording and business filler that unrelated merchants share.
_GENERIC_WORDS = frozenset(
    """
    interac purchase payment online banking deposit withdrawal transfer mobile contactless misc
    bill pmt paiement achat depot retrait virement paypal visa debit credit card carte atm cheque
    preauthorized monthly fee frais
    the les des and aux chez inc ltd ltee enr corp com www store magasin boutique restaurant
    resto cafe bar bistro service services centre center club shop marche market
    """.split()
)

_TOKEN_RE = re.compile(r"\w+")


def strip_place_words(text: str) -> str:
    """Remove place wording that keyword matching could mistake for a business."""
    stripped = _MISLEADING_PLACES_RE.sub(" ", _SAINT_RE.sub(" ", text))
    return re.sub(r"\s+", " ", stripped).strip()


def _fold(text: str) -> str:
    """Lowercase without accents."""
    decomposed = unicodedata.normalize("NFKD", text.lower())
    return "".join(ch for ch in decomposed if not unicodedata.combining(ch))


def distinctive_tokens(text: str | None) -> frozenset[str]:
    """The words of a payee that identify the merchant: no places, bank wording,
    reference numbers, or words under three letters."""
    found = set()
    for token in _TOKEN_RE.findall(_fold(text or "").replace("_", " ")):
        glued = _GLUED_PROVINCE_RE.match(token)
        if glued and glued.group(1) in _CITIES:
            continue
        if len(token) < 3 or sum(ch.isdigit() for ch in token) >= 3:
            continue
        if token in _CITIES or token in _GENERIC_WORDS:
            continue
        found.add(token)
    return frozenset(found)
