"""The folio.access record must be written before the final response body is sent."""
import asyncio
import logging

import pytest

from app.core.logging import RequestContextMiddleware

SCOPE = {"type": "http", "method": "GET", "path": "/x", "headers": [], "client": ("1.2.3.4", 1)}


class _Collector(logging.Handler):
    def __init__(self):
        super().__init__()
        self.records = []

    def emit(self, record):
        self.records.append(record)


@pytest.fixture
def access_records():
    logger = logging.getLogger("folio.access")
    handler = _Collector()
    old_level, old_disabled = logger.level, logger.disabled
    logger.addHandler(handler)
    logger.setLevel(logging.INFO)
    logger.disabled = False
    yield handler.records
    logger.removeHandler(handler)
    logger.setLevel(old_level)
    logger.disabled = old_disabled


def _run(app, send):
    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    asyncio.run(RequestContextMiddleware(app)(dict(SCOPE), receive, send))


def test_access_record_emitted_before_final_body(access_records):
    async def app(scope, receive, send):
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"ok"})

    seen = []

    async def send(message):
        if message["type"] == "http.response.body" and not message.get("more_body", False):
            seen.append(len(access_records))

    _run(app, send)
    assert seen == [1]
    assert len(access_records) == 1
    assert access_records[0].status == 200


def test_streamed_response_logs_once_at_final_chunk(access_records):
    async def app(scope, receive, send):
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"a", "more_body": True})
        await send({"type": "http.response.body", "body": b"b"})

    counts = []

    async def send(message):
        if message["type"] == "http.response.body":
            counts.append(len(access_records))

    _run(app, send)
    assert counts == [0, 1]
    assert len(access_records) == 1


def test_exception_before_response_logs_once_with_500(access_records):
    async def app(scope, receive, send):
        raise RuntimeError("boom")

    async def send(message):
        raise AssertionError("nothing should be sent")

    with pytest.raises(RuntimeError):
        _run(app, send)
    assert len(access_records) == 1
    assert access_records[0].status == 500
