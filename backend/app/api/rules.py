import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session, joinedload, selectinload
from app.core.batching import batched_commits
from app.core.database import get_db
from app.core.visibility import unrestricted
from app.models.account import Account, AccountVisibility
from app.models.rule import CategorizationRule, RulePatternType
from app.models.category import Category
from app.core.period_lock import open_period
from app.models.transaction import Transaction, TransactionSplit
from app.schemas.rule import (
    CategorizationRuleCreate,
    CategorizationRuleUpdate,
    CategorizationRuleResponse,
    TestRuleMatchRequest,
    TestRuleMatchResponse,
)
from app.services.categorization.generic_payees import extract_learnable_pattern
from app.services.categorization.normalizer import normalize_payee
from app.services.categorization.rules_engine import evaluate_rules, regex_pattern_error

router = APIRouter(prefix="/rules", tags=["Categorization Rules"])

DEFAULT_RULES = [
    # --- Music, Media & AI Subscriptions (slug: "subscriptions") ---
    {"pattern": "SUNO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Suno AI", "priority": 3},
    {"pattern": "SUNO.AI", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Suno AI", "priority": 3},
    {"pattern": "TIDAL", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Tidal", "priority": 3},
    {"pattern": "ELEVENLABS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "ElevenLabs", "priority": 3},
    {"pattern": "UDIO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Udio Music", "priority": 3},
    {"pattern": "RUNWAYML", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "RunwayML", "priority": 3},
    {"pattern": "TRADINGVIEW", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "TradingView", "priority": 3},
    {"pattern": "TRADING VIEW", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "TradingView", "priority": 3},
    {"pattern": "SEEKING ALPHA", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Seeking Alpha", "priority": 3},
    {"pattern": "FINVIZ", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Finviz", "priority": 3},
    {"pattern": "BENZINGA", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Benzinga", "priority": 3},
    {"pattern": "CHATGPT", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "OpenAI / ChatGPT", "priority": 3},
    {"pattern": "OPENAI", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "OpenAI", "priority": 3},
    {"pattern": "ANTHROPIC", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Anthropic Claude", "priority": 3},
    {"pattern": "CLAUDE.AI", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Anthropic Claude", "priority": 3},
    {"pattern": "CURSOR", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Cursor AI", "priority": 3},
    {"pattern": "MIDJOURNEY", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Midjourney", "priority": 3},
    {"pattern": "PERPLEXITY", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Perplexity AI", "priority": 3},
    {"pattern": "GITHUB", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "GitHub", "priority": 4},
    {"pattern": "JETBRAINS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "JetBrains", "priority": 4},
    {"pattern": "NETFLIX", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Netflix", "priority": 4},
    {"pattern": "SPOTIFY", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Spotify", "priority": 4},
    {"pattern": "APPLE.COM/BILL", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Apple Services", "priority": 4},
    {"pattern": "ITUNES.COM", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Apple iTunes", "priority": 4},
    {"pattern": "GOOGLE *YOUTUBE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "YouTube Premium", "priority": 4},
    {"pattern": "GOOGLE *STORAGE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Google One Storage", "priority": 4},
    {"pattern": "GOOGLE PLAY", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Google Play", "priority": 5},
    {"pattern": "DISNEY PLUS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Disney+", "priority": 4},
    {"pattern": "DISNEY+", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Disney+", "priority": 4},
    {"pattern": "HULU", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Hulu", "priority": 4},
    {"pattern": "HBO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Max (HBO)", "priority": 4},
    {"pattern": "MAX.COM", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Max", "priority": 4},
    {"pattern": "AMZN DIGITAL", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Amazon Digital", "priority": 4},
    {"pattern": "AMAZON PRIME", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Amazon Prime", "priority": 4},
    {"pattern": "PRIME VIDEO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Prime Video", "priority": 4},
    {"pattern": "STEAM", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Steam Games", "priority": 4},
    {"pattern": "PLAYSTATION", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "PlayStation Network", "priority": 4},
    {"pattern": "PSN *", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "PlayStation Network", "priority": 4},
    {"pattern": "XBOX", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Xbox Live / Game Pass", "priority": 4},
    {"pattern": "NYTIMES", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "New York Times", "priority": 4},
    {"pattern": "MICROSOFT*365", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Microsoft 365", "priority": 4},
    {"pattern": "ADOBE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Adobe Creative Cloud", "priority": 4},
    {"pattern": "1PASSWORD", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "1Password", "priority": 4},
    {"pattern": "DROPBOX", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Dropbox", "priority": 4},
    {"pattern": "NORDVPN", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "NordVPN", "priority": 4},
    {"pattern": "PROTON", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Proton Mail / VPN", "priority": 4},

    # --- Transportation, Tolls, Transit & Rideshare (slug: "transportation") ---
    {"pattern": "A30 EXPRESS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "transportation", "normalized_payee": "A30 Express Tolls", "priority": 3},
    {"pattern": "A-30 EXPRESS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "transportation", "normalized_payee": "A30 Express Tolls", "priority": 3},
    {"pattern": "AUTOROUTE 30", "pattern_type": RulePatternType.CONTAINS, "category_slug": "transportation", "normalized_payee": "A30 Express Tolls", "priority": 3},
    {"pattern": "407 ETR", "pattern_type": RulePatternType.CONTAINS, "category_slug": "transportation", "normalized_payee": "407 ETR Tolls", "priority": 3},
    {"pattern": "PONT A25", "pattern_type": RulePatternType.CONTAINS, "category_slug": "transportation", "normalized_payee": "Pont A25 Tolls", "priority": 3},
    {"pattern": "E-ZPASS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "transportation", "normalized_payee": "E-ZPass Tolls", "priority": 3},
    {"pattern": "SUNPASS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "transportation", "normalized_payee": "SunPass Tolls", "priority": 3},
    {"pattern": "STM ", "pattern_type": RulePatternType.CONTAINS, "category_slug": "transportation", "normalized_payee": "STM Transit Montréal", "priority": 4},
    {"pattern": "OPUS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "transportation", "normalized_payee": "Carte OPUS Transit", "priority": 4},
    {"pattern": "TTC ", "pattern_type": RulePatternType.CONTAINS, "category_slug": "transportation", "normalized_payee": "TTC Transit Toronto", "priority": 4},
    {"pattern": "PRESTO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "transportation", "normalized_payee": "Presto Transit Card", "priority": 4},
    {"pattern": "COMMUNAUTO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "transportation", "normalized_payee": "Communauto", "priority": 4},
    {"pattern": "BIXI", "pattern_type": RulePatternType.CONTAINS, "category_slug": "transportation", "normalized_payee": "BIXI Montréal", "priority": 4},
    {"pattern": "INDIGO PARK", "pattern_type": RulePatternType.CONTAINS, "category_slug": "transportation", "normalized_payee": "Indigo Parking", "priority": 4},
    {"pattern": "IMPARK", "pattern_type": RulePatternType.CONTAINS, "category_slug": "transportation", "normalized_payee": "Impark", "priority": 4},
    {"pattern": "UBER TRIP", "pattern_type": RulePatternType.CONTAINS, "category_slug": "transportation", "normalized_payee": "Uber Rides", "priority": 4},
    {"pattern": "UBER *TRIP", "pattern_type": RulePatternType.CONTAINS, "category_slug": "transportation", "normalized_payee": "Uber Rides", "priority": 4},
    {"pattern": "LYFT", "pattern_type": RulePatternType.CONTAINS, "category_slug": "transportation", "normalized_payee": "Lyft", "priority": 4},

    # --- Health, Medical & Pharmacy (slug: "health-medical") ---
    {"pattern": "JEAN COUTU", "pattern_type": RulePatternType.CONTAINS, "category_slug": "health-medical", "normalized_payee": "Jean Coutu", "priority": 4},
    {"pattern": "JEAN-COUTU", "pattern_type": RulePatternType.CONTAINS, "category_slug": "health-medical", "normalized_payee": "Jean Coutu", "priority": 4},
    {"pattern": "PJC ", "pattern_type": RulePatternType.CONTAINS, "category_slug": "health-medical", "normalized_payee": "Jean Coutu", "priority": 5},
    {"pattern": "PRIVAMED", "pattern_type": RulePatternType.CONTAINS, "category_slug": "health-medical", "normalized_payee": "Clinique Privamed", "priority": 3},
    {"pattern": "CLINIQUE PRIVAMED", "pattern_type": RulePatternType.CONTAINS, "category_slug": "health-medical", "normalized_payee": "Clinique Privamed", "priority": 3},
    {"pattern": "PHARMAPRIX", "pattern_type": RulePatternType.CONTAINS, "category_slug": "health-medical", "normalized_payee": "Pharmaprix", "priority": 4},
    {"pattern": "SHOPPERS DRUG MART", "pattern_type": RulePatternType.CONTAINS, "category_slug": "health-medical", "normalized_payee": "Shoppers Drug Mart", "priority": 4},
    {"pattern": "SDM #", "pattern_type": RulePatternType.CONTAINS, "category_slug": "health-medical", "normalized_payee": "Shoppers Drug Mart", "priority": 5},
    {"pattern": "UNIPRIX", "pattern_type": RulePatternType.CONTAINS, "category_slug": "health-medical", "normalized_payee": "Uniprix", "priority": 4},
    {"pattern": "FAMILIPRIX", "pattern_type": RulePatternType.CONTAINS, "category_slug": "health-medical", "normalized_payee": "Familiprix", "priority": 4},
    {"pattern": "BRUNET", "pattern_type": RulePatternType.CONTAINS, "category_slug": "health-medical", "normalized_payee": "Brunet", "priority": 5},
    {"pattern": "CVS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "health-medical", "normalized_payee": "CVS Pharmacy", "priority": 5},
    {"pattern": "WALGREENS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "health-medical", "normalized_payee": "Walgreens", "priority": 5},
    {"pattern": "CLINIQUE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "health-medical", "normalized_payee": "Medical Clinic", "priority": 8},
    {"pattern": "DENTAIRE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "health-medical", "normalized_payee": "Dental Clinic", "priority": 7},
    {"pattern": "DENTAL", "pattern_type": RulePatternType.CONTAINS, "category_slug": "health-medical", "normalized_payee": "Dental Clinic", "priority": 7},
    {"pattern": "OPTIQUE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "health-medical", "normalized_payee": "Optometry & Eyewear", "priority": 7},
    {"pattern": "OPTOMETRY", "pattern_type": RulePatternType.CONTAINS, "category_slug": "health-medical", "normalized_payee": "Optometry & Eyewear", "priority": 7},
    {"pattern": "BIRON", "pattern_type": RulePatternType.CONTAINS, "category_slug": "health-medical", "normalized_payee": "Biron Health Diagnostics", "priority": 5},
    {"pattern": "LIFELABS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "health-medical", "normalized_payee": "LifeLabs Diagnostics", "priority": 5},

    # --- Gas & Fuel (slug: "fuel") ---
    {"pattern": "ULTRAMAR", "pattern_type": RulePatternType.CONTAINS, "category_slug": "fuel", "normalized_payee": "Ultramar", "priority": 4},
    {"pattern": "COUCHE-TARD", "pattern_type": RulePatternType.CONTAINS, "category_slug": "fuel", "normalized_payee": "Couche-Tard", "priority": 5},
    {"pattern": "COUCHE TARD", "pattern_type": RulePatternType.CONTAINS, "category_slug": "fuel", "normalized_payee": "Couche-Tard", "priority": 5},
    {"pattern": "CIRCLE K", "pattern_type": RulePatternType.CONTAINS, "category_slug": "fuel", "normalized_payee": "Circle K", "priority": 5},
    {"pattern": "HARNOIS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "fuel", "normalized_payee": "Harnois Énergies", "priority": 5},
    {"pattern": "CANADIAN TIRE GAS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "fuel", "normalized_payee": "Canadian Tire Gas+", "priority": 4},
    {"pattern": "IRVING", "pattern_type": RulePatternType.CONTAINS, "category_slug": "fuel", "normalized_payee": "Irving Oil", "priority": 5},
    {"pattern": "PIONEER", "pattern_type": RulePatternType.CONTAINS, "category_slug": "fuel", "normalized_payee": "Pioneer Energy", "priority": 5},
    {"pattern": "PETRO-CANADA", "pattern_type": RulePatternType.CONTAINS, "category_slug": "fuel", "normalized_payee": "Petro-Canada", "priority": 4},
    {"pattern": "PETROCAN", "pattern_type": RulePatternType.CONTAINS, "category_slug": "fuel", "normalized_payee": "Petro-Canada", "priority": 4},
    {"pattern": "ESSO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "fuel", "normalized_payee": "Esso", "priority": 5},
    {"pattern": "SHELL", "pattern_type": RulePatternType.CONTAINS, "category_slug": "fuel", "normalized_payee": "Shell", "priority": 5},
    {"pattern": "CHEVRON", "pattern_type": RulePatternType.CONTAINS, "category_slug": "fuel", "normalized_payee": "Chevron", "priority": 5},
    {"pattern": "EXXON", "pattern_type": RulePatternType.CONTAINS, "category_slug": "fuel", "normalized_payee": "ExxonMobil", "priority": 5},
    {"pattern": "MOBIL", "pattern_type": RulePatternType.CONTAINS, "category_slug": "fuel", "normalized_payee": "Mobil", "priority": 5},
    {"pattern": "SPEEDWAY", "pattern_type": RulePatternType.CONTAINS, "category_slug": "fuel", "normalized_payee": "Speedway", "priority": 5},
    {"pattern": "7-ELEVEN", "pattern_type": RulePatternType.CONTAINS, "category_slug": "fuel", "normalized_payee": "7-Eleven", "priority": 6},
    {"pattern": "7 ELEVEN", "pattern_type": RulePatternType.CONTAINS, "category_slug": "fuel", "normalized_payee": "7-Eleven", "priority": 6},

    # --- Restaurants, Fast Food & Dining (slug: "restaurants") ---
    {"pattern": "BOUSTAN", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Boustan", "priority": 4},
    {"pattern": "A&W", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "A&W", "priority": 4},
    {"pattern": "A & W", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "A&W", "priority": 4},
    {"pattern": "RAMEN", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Ramen Restaurant", "priority": 5},
    {"pattern": "KINTON", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Kinton Ramen", "priority": 4},
    {"pattern": "SANTOUKA", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Santouka Ramen", "priority": 4},
    {"pattern": "MISHOYA", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Ramen Mishoya", "priority": 4},
    {"pattern": "MARUTAMA", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Marutama Ramen", "priority": 4},
    {"pattern": "ST-HUBERT", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "St-Hubert", "priority": 4},
    {"pattern": "SAINT-HUBERT", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "St-Hubert", "priority": 4},
    {"pattern": "BELLE PROVINCE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "La Belle Province", "priority": 5},
    {"pattern": "ASHTON", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Chez Ashton", "priority": 4},
    {"pattern": "AMIR", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Restaurant Amir", "priority": 5},
    {"pattern": "BATON ROUGE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Bâton Rouge", "priority": 4},
    {"pattern": "THE KEG", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "The Keg Steakhouse", "priority": 4},
    {"pattern": "KEG STEAKHOUSE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "The Keg Steakhouse", "priority": 4},
    {"pattern": "BOSTON PIZZA", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Boston Pizza", "priority": 4},
    {"pattern": "HARVEY", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Harvey's", "priority": 5},
    {"pattern": "SWISS CHALET", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Swiss Chalet", "priority": 4},
    {"pattern": "MCDONALD", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "McDonald's", "priority": 4},
    {"pattern": "CHIPOTLE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Chipotle Mexican Grill", "priority": 4},
    {"pattern": "FIVE GUYS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Five Guys", "priority": 4},
    {"pattern": "POPEYE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Popeyes Louisiana Kitchen", "priority": 5},
    {"pattern": "UBER EATS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Uber Eats", "priority": 4},
    {"pattern": "UBEREATS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Uber Eats", "priority": 4},
    {"pattern": "DOORDASH", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "DoorDash", "priority": 4},
    {"pattern": "SKIPTHEDISHES", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "SkipTheDishes", "priority": 4},
    {"pattern": "GRUBHUB", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Grubhub", "priority": 4},
    {"pattern": "WENDY", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Wendy's", "priority": 5},
    {"pattern": "SUBWAY", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Subway", "priority": 5},
    {"pattern": "DOMINO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Domino's Pizza", "priority": 5},
    {"pattern": "PIZZA HUT", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Pizza Hut", "priority": 5},
    {"pattern": "TACO BELL", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Taco Bell", "priority": 5},
    {"pattern": "BURGER KING", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Burger King", "priority": 5},
    {"pattern": "CHICK-FIL-A", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Chick-fil-A", "priority": 5},
    {"pattern": "PANERA", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Panera Bread", "priority": 5},
    {"pattern": "SUSHI", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Sushi Restaurant", "priority": 7},
    {"pattern": "SHAWARMA", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Shawarma Restaurant", "priority": 7},
    {"pattern": "PIZZA", "pattern_type": RulePatternType.CONTAINS, "category_slug": "restaurants", "normalized_payee": "Pizzeria", "priority": 8},

    # --- Coffee Shops & Bakeries (slug: "coffee-shops") ---
    {"pattern": "TIM HORTON", "pattern_type": RulePatternType.CONTAINS, "category_slug": "coffee-shops", "normalized_payee": "Tim Hortons", "priority": 4},
    {"pattern": "TIMS #", "pattern_type": RulePatternType.CONTAINS, "category_slug": "coffee-shops", "normalized_payee": "Tim Hortons", "priority": 4},
    {"pattern": "STARBUCKS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "coffee-shops", "normalized_payee": "Starbucks", "priority": 4},
    {"pattern": "SECOND CUP", "pattern_type": RulePatternType.CONTAINS, "category_slug": "coffee-shops", "normalized_payee": "Second Cup", "priority": 4},
    {"pattern": "PREMIERE MOISSON", "pattern_type": RulePatternType.CONTAINS, "category_slug": "coffee-shops", "normalized_payee": "Première Moisson", "priority": 4},
    {"pattern": "VAN HOUTTE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "coffee-shops", "normalized_payee": "Café Van Houtte", "priority": 4},
    {"pattern": "BLUE BOTTLE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "coffee-shops", "normalized_payee": "Blue Bottle Coffee", "priority": 4},
    {"pattern": "DUNKIN", "pattern_type": RulePatternType.CONTAINS, "category_slug": "coffee-shops", "normalized_payee": "Dunkin'", "priority": 4},
    {"pattern": "PEET'S", "pattern_type": RulePatternType.CONTAINS, "category_slug": "coffee-shops", "normalized_payee": "Peet's Coffee", "priority": 4},

    # --- Groceries & Supermarkets (slug: "groceries") ---
    {"pattern": "IGA ", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "IGA", "priority": 4},
    {"pattern": "IGA EXTRA", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "IGA Extra", "priority": 4},
    {"pattern": "MAXI ", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "Maxi", "priority": 4},
    {"pattern": "MAXI & CIE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "Maxi & Cie", "priority": 4},
    {"pattern": "SUPER C", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "Super C", "priority": 4},
    {"pattern": "METRO ", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "Metro", "priority": 5},
    {"pattern": "PROVIGO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "Provigo", "priority": 4},
    {"pattern": "ADONIS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "Marché Adonis", "priority": 4},
    {"pattern": "T&T", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "T&T Supermarket", "priority": 4},
    {"pattern": "COSTCO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "Costco Wholesale", "priority": 4},
    {"pattern": "WALMART", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "Walmart", "priority": 5},
    {"pattern": "WAL-MART", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "Walmart", "priority": 5},
    {"pattern": "TRADER JOE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "Trader Joe's", "priority": 4},
    {"pattern": "WHOLE FOODS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "Whole Foods Market", "priority": 4},
    {"pattern": "WHOLEFDS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "Whole Foods Market", "priority": 4},
    {"pattern": "LOBLAWS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "Loblaws", "priority": 4},
    {"pattern": "NO FRILLS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "No Frills", "priority": 4},
    {"pattern": "SOBEYS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "Sobeys", "priority": 4},
    {"pattern": "SUPERSTORE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "Real Canadian Superstore", "priority": 4},
    {"pattern": "FARM BOY", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "Farm Boy", "priority": 4},
    {"pattern": "SAFEWAY", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "Safeway", "priority": 5},
    {"pattern": "KROGER", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "Kroger", "priority": 5},
    {"pattern": "ALDI", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "Aldi", "priority": 5},
    {"pattern": "TARGET", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "Target", "priority": 6},
    {"pattern": "WEGMANS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "Wegmans", "priority": 5},
    {"pattern": "PUBLIX", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "Publix", "priority": 5},

    # --- Shopping, Hardware & Retail (slug: "shopping" / "home-maintenance") ---
    {"pattern": "SAQ", "pattern_type": RulePatternType.CONTAINS, "category_slug": "alcohol-bars", "normalized_payee": "Société des alcools du Québec (SAQ)", "priority": 3},
    {"pattern": "LCBO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "alcohol-bars", "normalized_payee": "LCBO", "priority": 3},
    {"pattern": "CANADIAN TIRE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "shopping", "normalized_payee": "Canadian Tire", "priority": 5},
    {"pattern": "CAN TIRE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "shopping", "normalized_payee": "Canadian Tire", "priority": 5},
    {"pattern": "RONA", "pattern_type": RulePatternType.CONTAINS, "category_slug": "home-maintenance", "normalized_payee": "RONA", "priority": 4},
    {"pattern": "RENO-DEPOT", "pattern_type": RulePatternType.CONTAINS, "category_slug": "home-maintenance", "normalized_payee": "Réno-Dépôt", "priority": 4},
    {"pattern": "RENO DEPOT", "pattern_type": RulePatternType.CONTAINS, "category_slug": "home-maintenance", "normalized_payee": "Réno-Dépôt", "priority": 4},
    {"pattern": "HOME HARDWARE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "home-maintenance", "normalized_payee": "Home Hardware", "priority": 4},
    {"pattern": "HOME DEPOT", "pattern_type": RulePatternType.CONTAINS, "category_slug": "home-maintenance", "normalized_payee": "The Home Depot", "priority": 4},
    {"pattern": "LOWES", "pattern_type": RulePatternType.CONTAINS, "category_slug": "home-maintenance", "normalized_payee": "Lowe's", "priority": 4},
    {"pattern": "LOWE'S", "pattern_type": RulePatternType.CONTAINS, "category_slug": "home-maintenance", "normalized_payee": "Lowe's", "priority": 4},
    {"pattern": "IKEA", "pattern_type": RulePatternType.CONTAINS, "category_slug": "shopping", "normalized_payee": "IKEA", "priority": 4},
    {"pattern": "DOLLARAMA", "pattern_type": RulePatternType.CONTAINS, "category_slug": "shopping", "normalized_payee": "Dollarama", "priority": 4},
    {"pattern": "DOLLAR TREE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "shopping", "normalized_payee": "Dollar Tree", "priority": 4},
    {"pattern": "WINNERS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "shopping", "normalized_payee": "Winners", "priority": 4},
    {"pattern": "HOMESENSE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "shopping", "normalized_payee": "HomeSense", "priority": 4},
    {"pattern": "MARSHALLS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "shopping", "normalized_payee": "Marshalls", "priority": 4},
    {"pattern": "SIMONS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "shopping", "normalized_payee": "La Maison Simons", "priority": 4},
    {"pattern": "INDIGO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "shopping", "normalized_payee": "Indigo Books & Music", "priority": 4},
    {"pattern": "AMAZON", "pattern_type": RulePatternType.CONTAINS, "category_slug": "shopping", "normalized_payee": "Amazon", "priority": 7},
    {"pattern": "AMZN MKT", "pattern_type": RulePatternType.CONTAINS, "category_slug": "shopping", "normalized_payee": "Amazon Marketplace", "priority": 7},
    {"pattern": "BEST BUY", "pattern_type": RulePatternType.CONTAINS, "category_slug": "shopping", "normalized_payee": "Best Buy", "priority": 4},
    {"pattern": "BESTBUY", "pattern_type": RulePatternType.CONTAINS, "category_slug": "shopping", "normalized_payee": "Best Buy", "priority": 4},
    {"pattern": "EBAY", "pattern_type": RulePatternType.CONTAINS, "category_slug": "shopping", "normalized_payee": "eBay", "priority": 5},

    # --- Utilities & Telecom (slug: "utilities") ---
    {"pattern": "HYDRO-QUEBEC", "pattern_type": RulePatternType.CONTAINS, "category_slug": "utilities", "normalized_payee": "Hydro-Québec", "priority": 3},
    {"pattern": "HYDRO QUEBEC", "pattern_type": RulePatternType.CONTAINS, "category_slug": "utilities", "normalized_payee": "Hydro-Québec", "priority": 3},
    {"pattern": "HYDRO ONE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "utilities", "normalized_payee": "Hydro One", "priority": 3},
    {"pattern": "TORONTO HYDRO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "utilities", "normalized_payee": "Toronto Hydro", "priority": 3},
    {"pattern": "BC HYDRO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "utilities", "normalized_payee": "BC Hydro", "priority": 3},
    {"pattern": "ENERGIR", "pattern_type": RulePatternType.CONTAINS, "category_slug": "utilities", "normalized_payee": "Énergir", "priority": 3},
    {"pattern": "GAZ METRO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "utilities", "normalized_payee": "Énergir Gaz", "priority": 3},
    {"pattern": "ENBRIDGE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "utilities", "normalized_payee": "Enbridge Gas", "priority": 3},
    {"pattern": "VIDEOTRON", "pattern_type": RulePatternType.CONTAINS, "category_slug": "telecom", "normalized_payee": "Vidéotron", "priority": 3},
    {"pattern": "VIDÉOTRON", "pattern_type": RulePatternType.CONTAINS, "category_slug": "telecom", "normalized_payee": "Vidéotron", "priority": 3},
    {"pattern": "FIZZ", "pattern_type": RulePatternType.CONTAINS, "category_slug": "telecom", "normalized_payee": "Fizz Mobile & Internet", "priority": 4},
    {"pattern": "BELL MOBILITY", "pattern_type": RulePatternType.CONTAINS, "category_slug": "telecom", "normalized_payee": "Bell Mobility", "priority": 3},
    {"pattern": "BELL CANADA", "pattern_type": RulePatternType.CONTAINS, "category_slug": "telecom", "normalized_payee": "Bell Canada", "priority": 3},
    {"pattern": "TELUS MOBILITY", "pattern_type": RulePatternType.CONTAINS, "category_slug": "telecom", "normalized_payee": "Telus Mobility", "priority": 3},
    {"pattern": "TELUS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "telecom", "normalized_payee": "Telus", "priority": 4},
    {"pattern": "ROGERS WIRELESS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "telecom", "normalized_payee": "Rogers Wireless", "priority": 3},
    {"pattern": "ROGERS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "telecom", "normalized_payee": "Rogers", "priority": 4},
    {"pattern": "FIDO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "telecom", "normalized_payee": "Fido", "priority": 4},
    {"pattern": "KOODO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "telecom", "normalized_payee": "Koodo Mobile", "priority": 4},
    {"pattern": "VIRGIN PLUS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "telecom", "normalized_payee": "Virgin Plus", "priority": 4},
    {"pattern": "COMCAST", "pattern_type": RulePatternType.CONTAINS, "category_slug": "telecom", "normalized_payee": "Comcast Xfinity", "priority": 4},
    {"pattern": "XFINITY", "pattern_type": RulePatternType.CONTAINS, "category_slug": "telecom", "normalized_payee": "Xfinity", "priority": 4},
    {"pattern": "VERIZON", "pattern_type": RulePatternType.CONTAINS, "category_slug": "telecom", "normalized_payee": "Verizon Wireless", "priority": 4},
    {"pattern": "AT&T", "pattern_type": RulePatternType.CONTAINS, "category_slug": "telecom", "normalized_payee": "AT&T", "priority": 4},
    {"pattern": "T-MOBILE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "telecom", "normalized_payee": "T-Mobile", "priority": 4},
    {"pattern": "WATER", "pattern_type": RulePatternType.CONTAINS, "category_slug": "utilities", "normalized_payee": "Water Utility", "priority": 8},

    # --- Transfers & Payments (slug: "cc-payment" / "internal-transfer") ---
    {"pattern": "AUTOPAY PAYMENT", "pattern_type": RulePatternType.CONTAINS, "category_slug": "cc-payment", "normalized_payee": "Credit Card AutoPay", "priority": 3},
    {"pattern": "AUTOMATIC PAYMENT -THANK YOU", "pattern_type": RulePatternType.CONTAINS, "category_slug": "cc-payment", "normalized_payee": "Credit Card AutoPay", "priority": 3},
    {"pattern": "AUTOMATIC PAYMENT - THANK YOU", "pattern_type": RulePatternType.CONTAINS, "category_slug": "cc-payment", "normalized_payee": "Credit Card AutoPay", "priority": 3},
    {"pattern": "PAYMENT - THANK YOU", "pattern_type": RulePatternType.CONTAINS, "category_slug": "cc-payment", "normalized_payee": "Credit Card Payment", "priority": 3},
    {"pattern": "PAYMENT THANK YOU", "pattern_type": RulePatternType.CONTAINS, "category_slug": "cc-payment", "normalized_payee": "Credit Card Payment", "priority": 3},
    {"pattern": "PAIEMENT - MERCI", "pattern_type": RulePatternType.CONTAINS, "category_slug": "cc-payment", "normalized_payee": "Credit Card Payment", "priority": 3},
    {"pattern": "PAIEMENT AUTOMATIQUE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "cc-payment", "normalized_payee": "Credit Card AutoPay", "priority": 3},
    {"pattern": "RBC CREDIT CARD", "pattern_type": RulePatternType.CONTAINS, "category_slug": "cc-payment", "normalized_payee": "RBC Credit Card Payment", "priority": 3},
    {"pattern": "VISA PAYMENT", "pattern_type": RulePatternType.CONTAINS, "category_slug": "cc-payment", "normalized_payee": "Visa Payment", "priority": 3},
    {"pattern": "MASTERCARD PAYMENT", "pattern_type": RulePatternType.CONTAINS, "category_slug": "cc-payment", "normalized_payee": "Mastercard Payment", "priority": 3},
    {"pattern": "PAIEMENT CARTE DE CREDIT", "pattern_type": RulePatternType.CONTAINS, "category_slug": "cc-payment", "normalized_payee": "Credit Card Payment", "priority": 3},
    {"pattern": "ONLINE PAYMENT", "pattern_type": RulePatternType.CONTAINS, "category_slug": "cc-payment", "normalized_payee": "Online Payment", "priority": 4},
    {"pattern": "CREDIT CARD PAYMENT", "pattern_type": RulePatternType.CONTAINS, "category_slug": "cc-payment", "normalized_payee": "Credit Card Payment", "priority": 3},

    {"pattern": "WWW TRF", "pattern_type": RulePatternType.CONTAINS, "category_slug": "internal-transfer", "normalized_payee": "Online Account Transfer", "priority": 4},
    {"pattern": "WWW TFR", "pattern_type": RulePatternType.CONTAINS, "category_slug": "internal-transfer", "normalized_payee": "Online Account Transfer", "priority": 4},
    {"pattern": "WWW TRANSFER", "pattern_type": RulePatternType.CONTAINS, "category_slug": "internal-transfer", "normalized_payee": "Online Account Transfer", "priority": 4},
    {"pattern": "ONLINE TRANSFER", "pattern_type": RulePatternType.CONTAINS, "category_slug": "internal-transfer", "normalized_payee": "Online Account Transfer", "priority": 4},
    {"pattern": "ONLINE BANKING TRANSFER", "pattern_type": RulePatternType.CONTAINS, "category_slug": "internal-transfer", "normalized_payee": "Online Account Transfer", "priority": 4},
    {"pattern": "BR TO BR", "pattern_type": RulePatternType.CONTAINS, "category_slug": "internal-transfer", "normalized_payee": "Branch Transfer", "priority": 4},
    {"pattern": "E-TRANSFER", "pattern_type": RulePatternType.CONTAINS, "category_slug": "internal-transfer", "normalized_payee": "Interac e-Transfer", "priority": 5},
    {"pattern": "EMAIL TRFS", "pattern_type": RulePatternType.EXACT, "category_slug": "internal-transfer", "normalized_payee": "Interac e-Transfer", "priority": 6},
    {"pattern": "TRANSFER", "pattern_type": RulePatternType.EXACT, "category_slug": "internal-transfer", "normalized_payee": "Account Transfer", "priority": 6},
    {"pattern": "WWW PMT", "pattern_type": RulePatternType.STARTS_WITH, "category_slug": "internal-transfer", "normalized_payee": "Online Banking Payment", "priority": 7},

    # --- Mortgages, Auto Loans & Municipal Bills ---
    {"pattern": "MORTGAGE PAYMENT", "pattern_type": RulePatternType.CONTAINS, "category_slug": "mortgage-principal", "normalized_payee": "Mortgage Payment", "priority": 4},
    {"pattern": "MORTGAGE", "pattern_type": RulePatternType.EXACT, "category_slug": "mortgage-principal", "normalized_payee": "Mortgage Payment", "priority": 5},
    {"pattern": "HYPOTHEQUE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "mortgage-principal", "normalized_payee": "Mortgage Payment", "priority": 4},
    {"pattern": "HYPOTHÈQUE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "mortgage-principal", "normalized_payee": "Mortgage Payment", "priority": 4},
    {"pattern": "VW CREDIT", "pattern_type": RulePatternType.CONTAINS, "category_slug": "vehicle-loan-principal", "normalized_payee": "VW Credit Canada", "priority": 3},
    {"pattern": "TOYOTA FINANCIAL", "pattern_type": RulePatternType.CONTAINS, "category_slug": "vehicle-loan-principal", "normalized_payee": "Toyota Financial Services", "priority": 3},
    {"pattern": "HONDA FINANCIAL", "pattern_type": RulePatternType.CONTAINS, "category_slug": "vehicle-loan-principal", "normalized_payee": "Honda Financial Services", "priority": 3},
    {"pattern": "FORD CREDIT", "pattern_type": RulePatternType.CONTAINS, "category_slug": "vehicle-loan-principal", "normalized_payee": "Ford Credit", "priority": 3},
    {"pattern": "SCOTIA DEALER", "pattern_type": RulePatternType.CONTAINS, "category_slug": "vehicle-loan-principal", "normalized_payee": "Scotia Dealer Advantage", "priority": 3},
    {"pattern": "TD AUTO FINANCE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "vehicle-loan-principal", "normalized_payee": "TD Auto Finance", "priority": 3},
    {"pattern": "LOAN INTEREST", "pattern_type": RulePatternType.CONTAINS, "category_slug": "vehicle-loan-interest", "normalized_payee": "Loan Interest", "priority": 4},
    {"pattern": "LOAN PMT", "pattern_type": RulePatternType.EXACT, "category_slug": "vehicle-loan-principal", "normalized_payee": "Loan Payment", "priority": 6},
    {"pattern": "LOAN", "pattern_type": RulePatternType.EXACT, "category_slug": "vehicle-loan-principal", "normalized_payee": "Loan Payment", "priority": 7},
    {"pattern": r"(?:WWW\s+PAYMENT|BILL\s+P(?:AY)?M(?:EN)?T|PAIEMENT).*\b(?:VILLE|CITY\s+OF|MUNICIPALIT)", "pattern_type": RulePatternType.REGEX, "category_slug": "utilities", "normalized_payee": "Municipal Bill", "priority": 5},
    {"pattern": "VILLE DE ", "pattern_type": RulePatternType.STARTS_WITH, "category_slug": "utilities", "normalized_payee": "Municipal Bill", "priority": 5},
    {"pattern": "CITY OF ", "pattern_type": RulePatternType.STARTS_WITH, "category_slug": "utilities", "normalized_payee": "Municipal Bill", "priority": 5},

    # --- Bank Fees, Rebates & Deposit Interest ---
    {"pattern": "MULTIPRODUCT REBATE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "bank-fees", "normalized_payee": "RBC Multiproduct Rebate", "priority": 3},
    {"pattern": "MONTHLY FEE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "bank-fees", "normalized_payee": "Monthly Bank Fee", "priority": 4},
    {"pattern": "INTEREST PAYMENT", "pattern_type": RulePatternType.EXACT, "category_slug": "bank-fees", "normalized_payee": "Interest Charge", "priority": 6},
    {"pattern": "DEPOSIT INTEREST", "pattern_type": RulePatternType.CONTAINS, "category_slug": "other-income", "normalized_payee": "Deposit Interest", "priority": 4},
    {"pattern": "BONUS DEP INT", "pattern_type": RulePatternType.CONTAINS, "category_slug": "other-income", "normalized_payee": "Bonus Deposit Interest", "priority": 4},
    {"pattern": "RBC OFFER", "pattern_type": RulePatternType.CONTAINS, "category_slug": "other-income", "normalized_payee": "RBC Cashback Offer", "priority": 4},
    {"pattern": "CASH BACK", "pattern_type": RulePatternType.CONTAINS, "category_slug": "other-income", "normalized_payee": "Cash Back Reward", "priority": 5},

    # --- Additional Digital Subscriptions & App Stores ---
    {"pattern": "SIRIUSXM", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "SiriusXM", "priority": 4},
    {"pattern": "SIRIUS XM", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "SiriusXM", "priority": 4},
    {"pattern": "KINDLE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Amazon Kindle", "priority": 4},
    {"pattern": "AUDIBLE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Audible", "priority": 4},
    {"pattern": "APPLE.COM/CA", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Apple Services", "priority": 4},
    {"pattern": "GOOGLE *", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": None, "priority": 8},

    # --- Income & Salary (slug: "salary") ---
    {"pattern": "DIRECT DEP", "pattern_type": RulePatternType.CONTAINS, "category_slug": "salary", "normalized_payee": "Payroll Direct Deposit", "priority": 3},
    {"pattern": "PAYROLL", "pattern_type": RulePatternType.CONTAINS, "category_slug": "salary", "normalized_payee": "Payroll Deposit", "priority": 3},
    {"pattern": "SALARY", "pattern_type": RulePatternType.CONTAINS, "category_slug": "salary", "normalized_payee": "Salary Payment", "priority": 3},
    {"pattern": "GUSTO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "salary", "normalized_payee": "Gusto Payroll", "priority": 3},
    {"pattern": "ADP ", "pattern_type": RulePatternType.CONTAINS, "category_slug": "salary", "normalized_payee": "ADP Payroll", "priority": 3},

    # --- Beer, Wine & Liquor (slug: "alcohol-bars") ---
    {"pattern": "BEER STORE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "alcohol-bars", "normalized_payee": "The Beer Store", "priority": 3},

    # --- Family, Pets & Care ---
    {"pattern": "GARDERIE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "childcare", "normalized_payee": "Garderie / Daycare", "priority": 3},
    {"pattern": "CPE ", "pattern_type": RulePatternType.CONTAINS, "category_slug": "childcare", "normalized_payee": "CPE Daycare", "priority": 3},
    {"pattern": "PET VALU", "pattern_type": RulePatternType.CONTAINS, "category_slug": "pets", "normalized_payee": "Pet Valu", "priority": 3},
    {"pattern": "PETSMART", "pattern_type": RulePatternType.CONTAINS, "category_slug": "pets", "normalized_payee": "PetSmart", "priority": 3},
    {"pattern": "MONDOU", "pattern_type": RulePatternType.CONTAINS, "category_slug": "pets", "normalized_payee": "Mondou", "priority": 3},

    # --- Government Benefits (slug: "government-benefits") ---
    {"pattern": "CANADA RYC", "pattern_type": RulePatternType.CONTAINS, "category_slug": "government-benefits", "normalized_payee": "Canada Child Benefit (CCB)", "priority": 2},
    {"pattern": "CANADA PRO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "government-benefits", "normalized_payee": "CRA Provincial / GST Credit", "priority": 2},
    {"pattern": "CRA / ARC", "pattern_type": RulePatternType.CONTAINS, "category_slug": "government-benefits", "normalized_payee": "Canada Revenue Agency", "priority": 2},
    {"pattern": "DIRECT DEPOSIT CANADA", "pattern_type": RulePatternType.CONTAINS, "category_slug": "government-benefits", "normalized_payee": "Government of Canada Direct Deposit", "priority": 2},
]


DEFAULT_RULE_NAMESPACE = uuid.UUID("3a9c4e1b-7d2f-4b8e-9a1c-5e7f9b1d3c5a")


def default_rule_id(pattern_type: RulePatternType, pattern: str) -> str:
    """Deterministic UUIDv5 for built-in rules so cold starts share identical IDs."""
    return str(uuid.uuid5(DEFAULT_RULE_NAMESPACE, f"{pattern_type.value}:{pattern.upper()}"))


def seed_default_rules(db: Session):
    """Populates default categorization rules, adding any missing rules incrementally."""
    categories = db.query(Category).all()
    slug_map = {cat.slug: cat.id for cat in categories}

    existing_patterns = {r.pattern.upper() for r in db.query(CategorizationRule).all()}

    new_rules = []
    for rule_def in DEFAULT_RULES:
        if rule_def["pattern"].upper() in existing_patterns:
            continue

        cat_id = slug_map.get(rule_def["category_slug"])
        if not cat_id:
            continue

        new_rules.append(
            CategorizationRule(
                id=default_rule_id(rule_def["pattern_type"], rule_def["pattern"]),
                category_id=cat_id,
                priority=rule_def["priority"],
                pattern_type=rule_def["pattern_type"],
                pattern=rule_def["pattern"],
                normalized_payee_override=rule_def["normalized_payee"],
                is_active=True,
            )
        )

    if new_rules:
        db.add_all(new_rules)
        db.commit()


def _non_household_account_ids(db: Session, account_ids: set[str]) -> set[str]:
    """Ids among ``account_ids`` whose visibility is not HOUSEHOLD (NULL counts as HOUSEHOLD).

    Rules are readable by the whole household, so a payee seen only on a
    PRIVATE or TOTALS account must never be turned into one. The lookup runs
    unrestricted: the answer must not depend on who is asking.
    """
    if not account_ids:
        return set()
    with unrestricted():
        accounts = db.query(Account).filter(Account.id.in_(account_ids)).all()
    return {a.id for a in accounts if a.effective_visibility != AccountVisibility.HOUSEHOLD}


LEARNED_RULE_INDEX = "uq_categorization_rules_pattern"


class _LostRuleRace(Exception):
    """Another session added the same rule after this one's snapshot.

    Carries a serialization-failure SQLSTATE so the request is treated as a
    write conflict and replayed (core/db_retry.py); the replay sees the rule.
    """

    sqlstate = "40001"


def _is_learned_rule_conflict(exc: IntegrityError) -> bool:
    diag = getattr(exc.orig, "diag", None)
    name = getattr(diag, "constraint_name", None)
    return name == LEARNED_RULE_INDEX if name else LEARNED_RULE_INDEX in str(exc.orig)


def _learned_rules_for(db: Session, patterns: list[str]) -> dict[str, CategorizationRule]:
    """The rule each pattern already has: an active one of any type, else the
    (possibly inactive) CONTAINS rule a learned rule would collide with."""
    found: dict[str, CategorizationRule] = {}
    for i in range(0, len(patterns), 500):
        rules = (
            db.query(CategorizationRule)
            .filter(
                CategorizationRule.pattern.in_(patterns[i : i + 500]),
                or_(
                    CategorizationRule.is_active.is_(True),
                    CategorizationRule.pattern_type == RulePatternType.CONTAINS,
                ),
            )
            .order_by(CategorizationRule.is_active.desc())
            .all()
        )
        for rule in rules:
            found.setdefault(rule.pattern, rule)
    return found


def _learned_rule_for(db: Session, pattern: str) -> CategorizationRule | None:
    return _learned_rules_for(db, [pattern]).get(pattern)


def _relearn(rule: CategorizationRule, category_id: str, norm: str) -> None:
    """Point an existing rule at the category just chosen for its payee."""
    if rule.category_id != category_id:
        rule.category_id = category_id
        rule.normalized_payee_override = norm
    if not rule.is_active:
        # Choosing a category for the payee again turns its rule back on (this
        # used to add a second, active rule beside the inactive one).
        rule.is_active = True


def _new_learned_rule(category_id: str, pattern: str, norm: str) -> CategorizationRule:
    return CategorizationRule(
        category_id=category_id,
        priority=10,
        pattern_type=RulePatternType.CONTAINS,
        pattern=pattern,
        normalized_payee_override=norm,
        is_active=True,
    )


def _insert_learned_rules(db: Session, rules: list[CategorizationRule]) -> dict[str, CategorizationRule]:
    """Insert new learned rules; a pattern another session added meanwhile is
    reused instead. Returns the rule now in place for each pattern.

    The unique index on (pattern, pattern_type) settles the race. Each insert
    runs in a savepoint so losing it leaves the caller's transaction usable;
    the first attempt inserts the whole batch in one savepoint and only a
    conflict falls back to one savepoint per rule. The serverless database
    has no savepoints: there a lost race replays the request.
    """
    if not rules:
        return {}
    if db.get_bind().dialect.name == "auroradsql":
        db.add_all(rules)
        try:
            db.flush()
        except IntegrityError as exc:
            if not _is_learned_rule_conflict(exc):
                raise
            raise OperationalError("learn categorization rule", None, _LostRuleRace(str(exc.orig))) from exc
        return {r.pattern: r for r in rules}

    try:
        with db.begin_nested():
            db.add_all(rules)
        return {r.pattern: r for r in rules}
    except IntegrityError as exc:
        if not _is_learned_rule_conflict(exc):
            raise

    placed: dict[str, CategorizationRule] = {}
    for candidate in rules:
        # The rolled-back savepoint left each candidate transient: add a fresh copy.
        rule = _new_learned_rule(candidate.category_id, candidate.pattern, candidate.normalized_payee_override)
        try:
            with db.begin_nested():
                db.add(rule)
            placed[rule.pattern] = rule
            continue
        except IntegrityError as exc:
            if not _is_learned_rule_conflict(exc):
                raise
        winner = _learned_rule_for(db, rule.pattern)
        if winner is None:
            # Committed after this transaction's snapshot: not visible here.
            raise OperationalError("learn categorization rule", None, _LostRuleRace(rule.pattern))
        _relearn(winner, rule.category_id, rule.normalized_payee_override)
        placed[rule.pattern] = winner
    return placed


def auto_learn_rule(
    db: Session,
    raw_payee: str,
    category_id: str,
    normalized_payee: str | None = None,
    notes: str | None = None,
    account_id: str | None = None,
) -> CategorizationRule | None:
    """
    Adaptive Learning: When a user assigns a category to a transaction,
    Folio extracts a clean merchant pattern and automatically creates/updates
    a persistent CategorizationRule so future occurrences match seamlessly.

    Generic bank labels (e.g. ``MISC PAYMENT``, ``Transfer``) learn from
    ``notes`` when available, or skip creating an over-broad rule.

    Flush-only: the caller owns the transaction boundary. This used to commit,
    which meant a failure part-way through an import left the earlier rows
    permanently committed despite the surrounding rollback.
    """
    if not raw_payee or not category_id:
        return None

    if account_id is not None and _non_household_account_ids(db, {account_id}):
        return None

    cat = db.query(Category).filter(Category.id == category_id).first()
    if not cat:
        return None

    extracted = extract_learnable_pattern(
        raw_payee,
        normalized_payee=normalized_payee,
        notes=notes,
    )
    if not extracted:
        return None

    pattern, norm = extracted

    existing_rule = _learned_rule_for(db, pattern)
    if existing_rule is not None:
        _relearn(existing_rule, category_id, norm)
        return existing_rule
    return _insert_learned_rules(db, [_new_learned_rule(category_id, pattern, norm)]).get(pattern)


def auto_learn_rules_bulk(
    db: Session,
    learned: dict,
) -> int:
    """Apply a batch of learned merchant->category associations in one pass.

    Accepts ``{raw_payee: (category_id, normalized_payee)}`` as well as
    ``{(raw_payee, note_key): (category_id, normalized_payee, notes)}``.
    Collecting during a loop and applying once afterwards avoids the two queries
    per transaction that the per-row path incurred on every import.
    """
    if not learned:
        return 0

    # Same outcome as calling auto_learn_rule per entry in order, but with one
    # category query and one rule query per chunk of patterns rather than two
    # queries per entry.
    # A value may carry a trailing account id as a 4th element; learning from a
    # non-HOUSEHOLD account is skipped (see _non_household_account_ids).
    blocked = _non_household_account_ids(
        db, {v[3] for v in learned.values() if len(v) == 4 and v[3] is not None}
    )
    entries: list[tuple[str, str, str]] = []
    for key, val in learned.items():
        raw_payee = key[0] if isinstance(key, tuple) else key
        account_id = None
        if len(val) == 4:
            category_id, normalized_payee, notes, account_id = val
        elif len(val) == 3:
            category_id, normalized_payee, notes = val
        else:
            category_id, normalized_payee = val
            notes = key[1] if isinstance(key, tuple) and len(key) > 1 else None
        if not raw_payee or not category_id:
            continue
        if account_id in blocked:
            continue
        extracted = extract_learnable_pattern(raw_payee, normalized_payee=normalized_payee, notes=notes)
        if not extracted:
            continue
        pattern, norm = extracted
        entries.append((category_id, pattern, norm))

    if not entries:
        return 0

    category_ids = list({e[0] for e in entries})
    valid_categories = {
        row[0] for row in db.query(Category.id).filter(Category.id.in_(category_ids)).all()
    }

    existing = _learned_rules_for(db, list({e[1] for e in entries}))

    applied = 0
    new_rules: dict[str, CategorizationRule] = {}
    for category_id, pattern, norm in entries:
        if category_id not in valid_categories:
            continue
        rule = existing.get(pattern) or new_rules.get(pattern)
        if rule is not None:
            _relearn(rule, category_id, norm)
        else:
            new_rules[pattern] = _new_learned_rule(category_id, pattern, norm)
        applied += 1

    _insert_learned_rules(db, list(new_rules.values()))
    db.flush()
    return applied


@router.get("", response_model=list[CategorizationRuleResponse])
def list_rules(db: Session = Depends(get_db)):
    # Default rules are seeded at startup; a read must not write.
    return (
        db.query(CategorizationRule)
        .options(joinedload(CategorizationRule.category))
        .order_by(CategorizationRule.priority.asc(), CategorizationRule.created_at.desc())
        .all()
    )


def _reject_unusable_regex(pattern_type: RulePatternType | None, pattern: str | None) -> None:
    """A regex rule that can't be compiled would silently never match: refuse it."""
    if pattern_type != RulePatternType.REGEX or not pattern:
        return
    error = regex_pattern_error(pattern)
    if error:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=error)


DUPLICATE_RULE_MESSAGE = "A rule with that pattern and match type already exists."


def _commit_rule(db: Session) -> None:
    """Commit a created or edited rule; a second rule for the same pattern is a 409."""
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        if _is_learned_rule_conflict(exc):
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=DUPLICATE_RULE_MESSAGE) from exc
        raise


@router.post("", response_model=CategorizationRuleResponse, status_code=status.HTTP_201_CREATED)
def create_rule(rule_in: CategorizationRuleCreate, db: Session = Depends(get_db)):
    category = db.query(Category).filter(Category.id == rule_in.category_id).first()
    if not category:
        raise HTTPException(status_code=404, detail="Category not found")
    _reject_unusable_regex(rule_in.pattern_type, rule_in.pattern)

    rule = CategorizationRule(**rule_in.model_dump())
    db.add(rule)
    _commit_rule(db)
    db.refresh(rule)
    return rule


@router.put("/{rule_id}", response_model=CategorizationRuleResponse)
def update_rule(rule_id: str, rule_in: CategorizationRuleUpdate, db: Session = Depends(get_db)):
    rule = db.query(CategorizationRule).filter(CategorizationRule.id == rule_id).first()
    if not rule:
        raise HTTPException(status_code=404, detail="Rule not found")

    update_data = rule_in.model_dump(exclude_unset=True)
    _reject_unusable_regex(
        update_data.get("pattern_type") or rule.pattern_type,
        update_data.get("pattern") or rule.pattern,
    )
    for field, val in update_data.items():
        setattr(rule, field, val)

    _commit_rule(db)
    db.refresh(rule)
    return rule


@router.delete("/{rule_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_rule(rule_id: str, db: Session = Depends(get_db)):
    rule = db.query(CategorizationRule).filter(CategorizationRule.id == rule_id).first()
    if not rule:
        raise HTTPException(status_code=404, detail="Rule not found")

    db.delete(rule)
    db.commit()
    return None


@router.post("/test", response_model=TestRuleMatchResponse)
def test_rule_match(req: TestRuleMatchRequest, db: Session = Depends(get_db)):
    match_result = evaluate_rules(db, req.raw_payee, req.amount, req.account_id)
    if not match_result.matched:
        return TestRuleMatchResponse(matched=False, suggested_payee=match_result.normalized_payee)

    rule = db.query(CategorizationRule).filter(CategorizationRule.id == match_result.rule_id).first() if match_result.rule_id else None
    rule_resp = CategorizationRuleResponse.model_validate(rule) if rule else None

    return TestRuleMatchResponse(
        matched=True,
        matched_rule=rule_resp,
        suggested_category_id=match_result.category_id,
        suggested_payee=match_result.normalized_payee,
    )


@router.post("/apply-batch", status_code=status.HTTP_200_OK)
def apply_rules_batch(db: Session = Depends(get_db)):
    """
    Applies active categorization rules, user history, and semantic heuristics
    (including transaction notes) to all uncategorized transactions.
    """
    from app.services.categorization.engine import ClassificationEngine

    # Filter in SQL: only rows with no categorized split are loaded, instead of
    # every transaction in the vault being materialized and filtered in Python.
    has_category = (
        select(TransactionSplit.id)
        .where(
            TransactionSplit.transaction_id == Transaction.id,
            TransactionSplit.category_id.isnot(None),
        )
        .exists()
    )
    uncategorized_txns = (
        db.query(Transaction)
        .options(selectinload(Transaction.splits), joinedload(Transaction.account))
        .filter(~has_category, open_period(db))  # closed years stay as they were
        .all()
    )

    if not uncategorized_txns:
        return {"applied_count": 0}

    items = [
        {
            "raw_payee": txn.raw_payee,
            "notes": txn.notes,
            "amount": txn.amount,
            "account_id": txn.account_id,
            "account_type": (
                txn.account.type.value
                if txn.account and hasattr(txn.account.type, "value")
                else (str(txn.account.type) if txn.account else None)
            ),
        }
        for txn in uncategorized_txns
    ]

    results = ClassificationEngine.classify_batch(db, items, enable_bedrock=False)

    applied_count = 0
    # Rules the classifier learned are pending in the session; they go out with
    # the first batch.
    with batched_commits(db) as batch:
        for txn, match in zip(uncategorized_txns, results):
            if not match.matched or not match.category_id:
                continue
            if match.normalized_payee:
                txn.normalized_payee = match.normalized_payee

            if txn.splits:
                txn.splits[0].category_id = match.category_id
            else:
                txn.splits.append(TransactionSplit(category_id=match.category_id, amount=txn.amount))

            applied_count += 1
            batch.changed(2)

    return {"applied_count": applied_count}
