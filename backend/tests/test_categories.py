from app.core.category_style import CATEGORY_COLORS, CATEGORY_ICONS
from app.models.category import Category, CategoryType


def test_seeded_categories_are_flat_with_a_known_style(client):
    resp = client.get("/api/categories")
    assert resp.status_code == 200
    categories = resp.json()
    slugs = {c["slug"] for c in categories}
    assert {
        "groceries",
        "mortgage-principal",
        "salary",
        "transportation",
        "donation",
        "office-supplies",
        "software",
        "electronics",
        "furniture",
        "pool",
        "clothing",
        "gaming",
        "home-improvements",
    } <= slugs
    assert slugs.isdisjoint({"mortgage-interest", "vehicle-loan-interest", "fast-food", "pets", "investments"})
    for cat in categories:
        assert "parent_id" not in cat
        assert cat["color"] in CATEGORY_COLORS
        assert cat["icon"] in CATEGORY_ICONS
    # Every slug a seeded rule points at exists (it was once a duplicate).
    assert len(slugs) == len(categories)


def test_category_tree_endpoint_is_gone(client):
    assert client.get("/api/categories/tree").status_code in (404, 405)


def test_new_category_defaults_to_slate_and_receipt(client):
    resp = client.post("/api/categories", json={"name": "Personal care", "type": CategoryType.EXPENSE.value})
    assert resp.status_code == 201
    body = resp.json()
    assert body["slug"] == "personal-care"
    assert body["color"] == "slate"
    assert body["icon"] == "receipt-text"


def test_create_takes_a_colour_icon_and_rollover(client):
    resp = client.post(
        "/api/categories",
        json={"name": "Haircuts", "type": "EXPENSE", "color": "plum", "icon": "scissors", "is_rollover": True},
    )
    assert resp.status_code == 201
    body = resp.json()
    assert (body["color"], body["icon"], body["is_rollover"]) == ("plum", "scissors", True)


def test_parent_id_is_refused_or_ignored(client):
    resp = client.post("/api/categories", json={"name": "Child", "parent_id": "x"})
    assert resp.status_code == 201
    assert "parent_id" not in resp.json()


def test_colour_and_icon_must_come_from_the_design_system(client):
    assert client.post("/api/categories", json={"name": "Hex", "color": "#ec4899"}).status_code == 422
    assert client.post("/api/categories", json={"name": "Odd", "icon": "Sparkles"}).status_code == 422
    cat_id = client.post("/api/categories", json={"name": "Gym"}).json()["id"]
    assert client.put(f"/api/categories/{cat_id}", json={"color": "red"}).status_code == 422


def test_update_style_and_delete(client):
    cat_id = client.post("/api/categories", json={"name": "Gym and fitness"}).json()["id"]
    resp = client.put(f"/api/categories/{cat_id}", json={"name": "Health and fitness", "color": "teal", "icon": "dumbbell"})
    assert resp.status_code == 200
    assert (resp.json()["name"], resp.json()["color"], resp.json()["icon"]) == ("Health and fitness", "teal", "dumbbell")
    deleted = client.delete(f"/api/categories/{cat_id}")
    assert deleted.status_code == 204


def test_a_legacy_hex_colour_reads_as_the_default(client, db_session):
    cat = Category(name="Legacy", slug="legacy", color="#6366F1", icon="tag", type=CategoryType.EXPENSE)
    db_session.add(cat)
    db_session.commit()
    legacy = next(c for c in client.get("/api/categories").json() if c["slug"] == "legacy")
    assert (legacy["color"], legacy["icon"]) == ("slate", "receipt-text")
