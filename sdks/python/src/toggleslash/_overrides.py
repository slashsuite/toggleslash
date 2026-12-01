"""Environment overrides (contract 15): a `TGL_FLAG_<NAME>` variable pins one flag's value in this process,
whatever the ruleset says. The environment is read once, when the client is made."""

from __future__ import annotations

import contextlib
import os
import sys
from collections.abc import Callable, Mapping
from typing import Any

from . import _json

PREFIX = "TGL_FLAG_"


def override_name(flag_key: str) -> str:
    """`TGL_FLAG_` and the key with ASCII letters uppercased and one `_` per UTF-16 code unit of anything
    else outside `A-Z` and `0-9`. Two keys can map to one name; both take its value."""
    out = [PREFIX]
    for char in flag_key:
        if "a" <= char <= "z":
            out.append(char.upper())
        elif "A" <= char <= "Z" or "0" <= char <= "9":
            out.append(char)
        else:
            out.append("__" if ord(char) > 0xFFFF else "_")
    return "".join(out)


def parse_override(text: str) -> Any:
    """The variable's JSON when it parses, else the text as written. Nothing else is coerced. A leading
    U+FEFF is not JSON (the shared parser would skip it), so that text is a string too."""
    if text.startswith("\ufeff"):
        return text
    try:
        return _json.loads(text)
    except ValueError:
        return text


def read_overrides(env: Mapping[str, Any]) -> dict[str, Any]:
    """Every `TGL_FLAG_` variable in `env` with a name after the prefix, by name, with its parsed value."""
    overrides: dict[str, Any] = {}
    for name, text in env.items():
        if (
            isinstance(name, str)
            and name.startswith(PREFIX)
            and len(name) > len(PREFIX)
            and isinstance(text, str)
        ):
            overrides[name] = parse_override(text)
    return overrides


def json_equal(a: Any, b: Any) -> bool:
    """Equal as JSON values: same kind, numbers by value, arrays in order, object members in any order."""
    if isinstance(a, bool) or isinstance(b, bool):
        return isinstance(a, bool) and isinstance(b, bool) and a == b
    if isinstance(a, int | float) or isinstance(b, int | float):
        return isinstance(a, int | float) and isinstance(b, int | float) and a == b
    if isinstance(a, list | tuple) and isinstance(b, list | tuple):
        return len(a) == len(b) and all(json_equal(x, y) for x, y in zip(a, b, strict=True))
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(json_equal(value, b[name]) for name, value in a.items())
    if isinstance(a, str) and isinstance(b, str):
        return a == b
    return a is None and b is None


def _write_warning(message: str) -> None:
    sys.stderr.write(message + "\n")


def start_overrides(
    enabled: bool, env: Mapping[str, Any] | None, on_warning: Callable[[str], Any] | None
) -> dict[str, Any]:
    """Reads the overrides once and names them, never their values, through `on_warning` (contract 15)."""
    if not enabled:
        return {}
    try:
        overrides = read_overrides(os.environ if env is None else env)
    except Exception:
        return {}
    if overrides:
        message = "toggleslash: environment overrides set: " + ", ".join(sorted(overrides))
        # Contract 15: anything the warning raises is ignored.
        with contextlib.suppress(Exception):
            (on_warning or _write_warning)(message)
    return overrides
