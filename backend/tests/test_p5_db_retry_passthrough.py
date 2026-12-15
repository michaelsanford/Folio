"""Reads and non-API paths skip the body buffering; writes keep replay."""
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from app.core.db_retry import DbRetryMiddleware


def _app():
    seen = {"reads": 0}
    app = FastAPI()

    @app.get("/api/thing")
    async def thing():
        return {"ok": True}

    @app.post("/static-post")
    async def static_post(request: Request):
        return {"len": len(await request.body())}

    @app.post("/api/thing")
    async def write(request: Request):
        return {"len": len(await request.body())}

    app.add_middleware(DbRetryMiddleware, delay_seconds=0)
    return app, seen


def test_reads_and_non_api_paths_are_not_buffered(monkeypatch):
    buffered: list[bool] = []
    original = DbRetryMiddleware._read_body

    async def spy(receive):
        buffered.append(True)
        return await original(receive)

    monkeypatch.setattr(DbRetryMiddleware, "_read_body", staticmethod(spy))
    app, _ = _app()
    client = TestClient(app)

    assert client.get("/api/thing").json() == {"ok": True}
    assert client.options("/api/thing").status_code in (200, 405)
    assert client.head("/api/thing").status_code in (200, 405)
    assert client.post("/static-post", content=b"abc").json() == {"len": 3}
    assert buffered == []

    assert client.post("/api/thing", content=b"abcd").json() == {"len": 4}
    assert buffered == [True]
