"""Neutralise untrusted values before they reach a log line (log injection)."""
import re

_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f-\x9f  ]")


def safe(value: object, limit: int = 200) -> str:
    """``value`` as one short, single-line string.

    CR and LF are removed outright; every other control character becomes a
    space, and the result is truncated to ``limit`` characters.
    """
    text = str(value).replace("\r", "").replace("\n", "")
    text = _CONTROL_RE.sub(" ", text)
    if len(text) > limit:
        text = text[:limit] + "..."
    return text
