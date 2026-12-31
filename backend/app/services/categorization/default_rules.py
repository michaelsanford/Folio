"""The built-in categorization rules, and how to tell them from a household's own.

They live in the services layer so the rules engine can rank rules without
importing an API module.
"""
import uuid
from functools import lru_cache

from app.models.rule import CategorizationRule, RulePatternType

DEFAULT_RULES = [
    # --- Software, Cloud & AI Tools (slug: "software") ---
    {"pattern": "SUNO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "Suno AI", "priority": 3},
    {"pattern": "SUNO.AI", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "Suno AI", "priority": 3},
    {"pattern": "TIDAL", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Tidal", "priority": 3},
    {"pattern": "ELEVENLABS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "ElevenLabs", "priority": 3},
    {"pattern": "UDIO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Udio Music", "priority": 3},
    {"pattern": "RUNWAYML", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "RunwayML", "priority": 3},
    {"pattern": "TRADINGVIEW", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "TradingView", "priority": 3},
    {"pattern": "TRADING VIEW", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "TradingView", "priority": 3},
    {"pattern": "SEEKING ALPHA", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "Seeking Alpha", "priority": 3},
    {"pattern": "FINVIZ", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "Finviz", "priority": 3},
    {"pattern": "BENZINGA", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "Benzinga", "priority": 3},
    {"pattern": "CHATGPT", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "OpenAI / ChatGPT", "priority": 3},
    {"pattern": "OPENAI", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "OpenAI", "priority": 3},
    {"pattern": "ANTHROPIC", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "Anthropic Claude", "priority": 3},
    {"pattern": "CLAUDE.AI", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "Anthropic Claude", "priority": 3},
    {"pattern": "CURSOR", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "Cursor AI", "priority": 3},
    {"pattern": "MIDJOURNEY", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "Midjourney", "priority": 3},
    {"pattern": "PERPLEXITY", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "Perplexity AI", "priority": 3},
    {"pattern": "GITHUB", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "GitHub", "priority": 4},
    {"pattern": "JETBRAINS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "JetBrains", "priority": 4},
    {"pattern": "PADDLE.NET", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "Paddle.net", "priority": 4},
    {"pattern": "BRAIN.FM", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "Brain.fm", "priority": 3},
    {"pattern": "GOOGLE ONE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "Google One", "priority": 4},
    {"pattern": "GOOGLE PHOTOS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "Google Photos", "priority": 4},
    {"pattern": "SIMPLEFIN", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "Simplefin Bridge", "priority": 3},
    {"pattern": "NETFLIX", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Netflix", "priority": 4},
    {"pattern": "SPOTIFY", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Spotify", "priority": 4},
    {"pattern": "APPLE.COM/BILL", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Apple Services", "priority": 4},
    {"pattern": "ITUNES.COM", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Apple iTunes", "priority": 4},
    {"pattern": "GOOGLE *YOUTUBE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "YouTube Premium", "priority": 4},
    {"pattern": "GOOGLE *STORAGE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "Google One Storage", "priority": 4},
    {"pattern": "GOOGLE PLAY", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Google Play", "priority": 5},
    {"pattern": "DISNEY PLUS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Disney+", "priority": 4},
    {"pattern": "DISNEY+", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Disney+", "priority": 4},
    {"pattern": "HULU", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Hulu", "priority": 4},
    {"pattern": "HBO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Max (HBO)", "priority": 4},
    {"pattern": "HBOMAX", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Max (HBO)", "priority": 4},
    {"pattern": "MAX.COM", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Max", "priority": 4},
    {"pattern": "AMZN DIGITAL", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Amazon Digital", "priority": 4},
    {"pattern": "AMAZON PRIME", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Amazon Prime", "priority": 4},
    {"pattern": "PRIME VIDEO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "Prime Video", "priority": 4},
    {"pattern": "STEAM", "pattern_type": RulePatternType.CONTAINS, "category_slug": "gaming", "normalized_payee": "Steam Games", "priority": 4},
    {"pattern": "STEAMGAMES", "pattern_type": RulePatternType.CONTAINS, "category_slug": "gaming", "normalized_payee": "Steam Games", "priority": 4},
    {"pattern": "PLAYSTATION", "pattern_type": RulePatternType.CONTAINS, "category_slug": "gaming", "normalized_payee": "PlayStation Network", "priority": 4},
    {"pattern": "PSN *", "pattern_type": RulePatternType.CONTAINS, "category_slug": "gaming", "normalized_payee": "PlayStation Network", "priority": 4},
    {"pattern": "XBOX", "pattern_type": RulePatternType.CONTAINS, "category_slug": "gaming", "normalized_payee": "Xbox Live / Game Pass", "priority": 4},
    {"pattern": "SUPERCELL", "pattern_type": RulePatternType.CONTAINS, "category_slug": "gaming", "normalized_payee": "Supercell", "priority": 4},
    {"pattern": "EPIC GAMES", "pattern_type": RulePatternType.CONTAINS, "category_slug": "gaming", "normalized_payee": "Epic Games", "priority": 4},
    {"pattern": "RIOTGAMES", "pattern_type": RulePatternType.CONTAINS, "category_slug": "gaming", "normalized_payee": "Riot Games", "priority": 4},
    {"pattern": "NYTIMES", "pattern_type": RulePatternType.CONTAINS, "category_slug": "subscriptions", "normalized_payee": "New York Times", "priority": 4},
    {"pattern": "MICROSOFT*365", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "Microsoft 365", "priority": 4},
    {"pattern": "ADOBE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "Adobe Creative Cloud", "priority": 4},
    {"pattern": "1PASSWORD", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "1Password", "priority": 4},
    {"pattern": "DROPBOX", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "Dropbox", "priority": 4},
    {"pattern": "NORDVPN", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "NordVPN", "priority": 4},
    {"pattern": "PROTON", "pattern_type": RulePatternType.CONTAINS, "category_slug": "software", "normalized_payee": "Proton Mail / VPN", "priority": 4},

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
    {"pattern": "OPUSENLIGNE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "transportation", "normalized_payee": "Carte OPUS Transit", "priority": 4},
    {"pattern": "TTC ", "pattern_type": RulePatternType.CONTAINS, "category_slug": "transportation", "normalized_payee": "TTC Transit Toronto", "priority": 4},
    {"pattern": "PRESTO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "transportation", "normalized_payee": "Presto Transit Card", "priority": 4},
    {"pattern": "COMMUNAUTO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "transportation", "normalized_payee": "Communauto", "priority": 4},
    {"pattern": "BIXI", "pattern_type": RulePatternType.CONTAINS, "category_slug": "transportation", "normalized_payee": "BIXI Montréal", "priority": 4},
    {"pattern": "PARKING", "pattern_type": RulePatternType.CONTAINS, "category_slug": "transportation", "normalized_payee": None, "priority": 4},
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
    {"pattern": "PARKLAND", "pattern_type": RulePatternType.CONTAINS, "category_slug": "fuel", "normalized_payee": "Parkland / Ultramar", "priority": 4},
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
    {"pattern": "EXXONMOBIL", "pattern_type": RulePatternType.CONTAINS, "category_slug": "fuel", "normalized_payee": "ExxonMobil", "priority": 5},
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
    # Saint-Hubert is also a town, so the restaurant must lead the payee or be called a rotisserie.
    {"pattern": "ST-HUBERT", "pattern_type": RulePatternType.STARTS_WITH, "category_slug": "restaurants", "normalized_payee": "St-Hubert", "priority": 4},
    {"pattern": "SAINT-HUBERT", "pattern_type": RulePatternType.STARTS_WITH, "category_slug": "restaurants", "normalized_payee": "St-Hubert", "priority": 4},
    {"pattern": r"R[OÔ]TISSERIES?\s+(?:ST|SAINT)-HUBERT", "pattern_type": RulePatternType.REGEX, "category_slug": "restaurants", "normalized_payee": "St-Hubert", "priority": 4},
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
    {"pattern": "PIZZERIA", "pattern_type": RulePatternType.REGEX, "category_slug": "restaurants", "normalized_payee": "Pizzeria", "priority": 8},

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
    {"pattern": "PC EXPRESS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "groceries", "normalized_payee": "PC Express", "priority": 4},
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
    {"pattern": "IKEA", "pattern_type": RulePatternType.CONTAINS, "category_slug": "furniture", "normalized_payee": "IKEA", "priority": 4},
    {"pattern": "JYSK", "pattern_type": RulePatternType.CONTAINS, "category_slug": "furniture", "normalized_payee": "Jysk", "priority": 4},
    {"pattern": "TREVI", "pattern_type": RulePatternType.CONTAINS, "category_slug": "pool", "normalized_payee": "Trévi", "priority": 4},
    {"pattern": "DOLLARAMA", "pattern_type": RulePatternType.CONTAINS, "category_slug": "shopping", "normalized_payee": "Dollarama", "priority": 4},
    {"pattern": "DOLLAR TREE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "shopping", "normalized_payee": "Dollar Tree", "priority": 4},
    {"pattern": "WINNERS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "shopping", "normalized_payee": "Winners", "priority": 4},
    {"pattern": "HOMESENSE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "shopping", "normalized_payee": "HomeSense", "priority": 4},
    {"pattern": "MARSHALLS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "shopping", "normalized_payee": "Marshalls", "priority": 4},
    {"pattern": "SIMONS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "clothing", "normalized_payee": "La Maison Simons", "priority": 4},
    {"pattern": "UNIQLO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "clothing", "normalized_payee": "Uniqlo", "priority": 4},
    {"pattern": "DECATHLON", "pattern_type": RulePatternType.CONTAINS, "category_slug": "clothing", "normalized_payee": "Decathlon", "priority": 4},
    {"pattern": "STAPLES", "pattern_type": RulePatternType.CONTAINS, "category_slug": "office-supplies", "normalized_payee": "Staples", "priority": 4},
    {"pattern": "BUREAU EN GROS", "pattern_type": RulePatternType.CONTAINS, "category_slug": "office-supplies", "normalized_payee": "Bureau en Gros", "priority": 4},
    {"pattern": "VISTAPRINT", "pattern_type": RulePatternType.CONTAINS, "category_slug": "office-supplies", "normalized_payee": "Vistaprint", "priority": 4},
    {"pattern": "INDIGO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "shopping", "normalized_payee": "Indigo Books & Music", "priority": 4},
    {"pattern": "AMAZON", "pattern_type": RulePatternType.CONTAINS, "category_slug": "shopping", "normalized_payee": "Amazon", "priority": 7},
    {"pattern": "AMZN MKT", "pattern_type": RulePatternType.CONTAINS, "category_slug": "shopping", "normalized_payee": "Amazon Marketplace", "priority": 7},
    {"pattern": "BEST BUY", "pattern_type": RulePatternType.CONTAINS, "category_slug": "electronics", "normalized_payee": "Best Buy", "priority": 4},
    {"pattern": "BESTBUY", "pattern_type": RulePatternType.CONTAINS, "category_slug": "electronics", "normalized_payee": "Best Buy", "priority": 4},
    {"pattern": "GOOGLE STORE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "electronics", "normalized_payee": "Google Store", "priority": 4},
    {"pattern": "DELLCANADAI", "pattern_type": RulePatternType.CONTAINS, "category_slug": "electronics", "normalized_payee": "Dell Canada", "priority": 4},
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
    {"pattern": "GOOGLE*", "pattern_type": RulePatternType.STARTS_WITH, "category_slug": "subscriptions", "normalized_payee": None, "priority": 8},

    # --- Income & Salary (slug: "salary") ---
    {"pattern": "DIRECT DEP", "pattern_type": RulePatternType.CONTAINS, "category_slug": "salary", "normalized_payee": "Payroll Direct Deposit", "priority": 3},
    {"pattern": "PAYROLL", "pattern_type": RulePatternType.CONTAINS, "category_slug": "salary", "normalized_payee": "Payroll Deposit", "priority": 3},
    {"pattern": "SALARY", "pattern_type": RulePatternType.CONTAINS, "category_slug": "salary", "normalized_payee": "Salary Payment", "priority": 3},
    {"pattern": "GUSTO", "pattern_type": RulePatternType.CONTAINS, "category_slug": "salary", "normalized_payee": "Gusto Payroll", "priority": 3},
    {"pattern": "ADP ", "pattern_type": RulePatternType.CONTAINS, "category_slug": "salary", "normalized_payee": "ADP Payroll", "priority": 3},

    # --- Beer, Wine & Liquor (slug: "alcohol-bars") ---
    {"pattern": "BEER STORE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "alcohol-bars", "normalized_payee": "The Beer Store", "priority": 3},

    # --- Family & Care ---
    {"pattern": "GARDERIE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "childcare", "normalized_payee": "Garderie / Daycare", "priority": 3},
    {"pattern": "CPE ", "pattern_type": RulePatternType.CONTAINS, "category_slug": "childcare", "normalized_payee": "CPE Daycare", "priority": 3},
    {"pattern": "WWW.CPE", "pattern_type": RulePatternType.CONTAINS, "category_slug": "childcare", "normalized_payee": "CPE Daycare", "priority": 3},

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


@lru_cache(maxsize=1)
def _default_rule_ids() -> frozenset[str]:
    return frozenset(default_rule_id(r["pattern_type"], r["pattern"]) for r in DEFAULT_RULES)


def is_built_in(rule: CategorizationRule) -> bool:
    """True for a seeded rule, including one whose pattern or category was edited since.

    Vaults from before built-in rules had fixed ids hold them under random
    ones: those are recognised by their pattern and by having no author, since
    rules seeded outside a request record none.
    """
    if rule.id in _default_rule_ids():
        return True
    return rule.created_by is None and default_rule_id(rule.pattern_type, rule.pattern) in _default_rule_ids()


def rule_order(rule: CategorizationRule) -> tuple:
    """Sort key for evaluating (and listing) rules: the first match wins.

    The household's own rules, written or learned, come before the built-in
    ones, so correcting a payee sticks whatever priority its built-in rule
    has. Within each group the explicit priority decides, then age.
    """
    return (is_built_in(rule), rule.priority, rule.created_at, rule.id)
