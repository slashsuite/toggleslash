"""Environment overrides (contract 15): the name rule, the value parse, the read and the warning."""

from __future__ import annotations

import contextlib
import io
import os
import unittest
from unittest import mock

import toggleslash
from support import FakeServer, flag_json, reply, ruleset_json
from toggleslash import ErrorCode, ReasonKind
from toggleslash._overrides import json_equal, override_name, parse_override, read_overrides

NOWHERE = "http://127.0.0.1:1"


def client(**options: object) -> toggleslash.Client:
    return toggleslash.create(url=NOWHERE, sdk_key="k", stream=False, **options)  # type: ignore[arg-type]


class Names(unittest.TestCase):
    def test_the_prefix_and_the_uppercased_key(self) -> None:
        self.assertEqual(override_name("checkout"), "TGL_FLAG_CHECKOUT")
        self.assertEqual(override_name("checkout2"), "TGL_FLAG_CHECKOUT2")

    def test_every_character_outside_a_to_z_and_0_to_9_is_an_underscore(self) -> None:
        self.assertEqual(override_name("new-checkout.v2"), "TGL_FLAG_NEW_CHECKOUT_V2")
        self.assertEqual(override_name("a b/c"), "TGL_FLAG_A_B_C")
        self.assertEqual(override_name("café"), "TGL_FLAG_CAF_")
        self.assertEqual(override_name("straße"), "TGL_FLAG_STRA_E")

    def test_a_character_outside_the_bmp_is_two_utf16_units_so_two_underscores(self) -> None:
        self.assertEqual(override_name("go\U0001f680"), "TGL_FLAG_GO__")

    def test_two_keys_that_differ_only_in_separators_share_a_name(self) -> None:
        self.assertEqual(override_name("new-checkout"), override_name("new_checkout"))


class Values(unittest.TestCase):
    def test_json_is_read(self) -> None:
        self.assertIs(parse_override("true"), True)
        self.assertIs(parse_override("false"), False)
        self.assertEqual(parse_override("12.5"), 12.5)
        self.assertEqual(parse_override("1"), 1)
        self.assertEqual(parse_override('"on"'), "on")
        self.assertIsNone(parse_override("null"))
        self.assertEqual(parse_override(' { "max": 3 } '), {"max": 3})
        self.assertEqual(parse_override("[1,2]"), [1, 2])

    def test_anything_that_is_not_json_is_the_string_written(self) -> None:
        for text in ("on", "True", "yes", "", "{max:3}", "NaN", "\ufefftrue"):
            with self.subTest(text=text):
                self.assertEqual(parse_override(text), text)

    def test_only_tgl_flag_variables_with_a_name_after_the_prefix_are_read(self) -> None:
        read = read_overrides(
            {
                "TGL_FLAG_CHECKOUT": "false",
                "TGL_FLAG_": "true",
                "tgl_flag_legacy": "true",
                "PATH": "/usr/bin",
            }
        )
        self.assertEqual(read, {"TGL_FLAG_CHECKOUT": False})

    def test_json_equality(self) -> None:
        self.assertTrue(json_equal({"a": 1, "b": [1, {"c": 2}]}, {"b": [1, {"c": 2}], "a": 1}))
        self.assertTrue(json_equal(1, 1.0))
        self.assertFalse(json_equal([1, 2], [2, 1]))
        self.assertFalse(json_equal({"a": 1}, {"a": 1, "b": 2}))
        self.assertFalse(json_equal([], {}))
        self.assertFalse(json_equal(None, {}))
        self.assertFalse(json_equal(True, 1))
        self.assertFalse(json_equal(0, False))


class Clients(unittest.TestCase):
    def test_the_warning_names_the_variables_once_and_never_a_value(self) -> None:
        warnings: list[str] = []
        with client(
            env={"TGL_FLAG_LEGACY": '"secret-value"', "TGL_FLAG_CHECKOUT": "false", "HOME": "/x"},
            on_warning=warnings.append,
        ) as made:
            made.variation("checkout", {"key": "u"}, True)
        self.assertEqual(
            warnings, ["toggleslash: environment overrides set: TGL_FLAG_CHECKOUT, TGL_FLAG_LEGACY"]
        )
        self.assertNotIn("secret-value", "".join(warnings))

    def test_no_warning_without_a_variable_or_with_overrides_off(self) -> None:
        warnings: list[str] = []
        with client(env={}, on_warning=warnings.append):
            pass
        with client(
            env={"TGL_FLAG_CHECKOUT": "false"}, overrides=False, on_warning=warnings.append
        ) as made:
            detail = made.variation_detail("checkout", {"key": "u"}, True)
        self.assertEqual(warnings, [])
        self.assertEqual(detail.reason.code, ErrorCode.NOT_READY)

    def test_the_default_reads_the_process_environment_and_writes_one_line_to_stderr(self) -> None:
        err = io.StringIO()
        with (
            mock.patch.dict(os.environ, {"TGL_FLAG_CHECKOUT": "false"}),
            contextlib.redirect_stderr(err),
            client() as made,
        ):
            detail = made.variation_detail("checkout", {"key": "u"}, True)
        self.assertEqual(
            err.getvalue(), "toggleslash: environment overrides set: TGL_FLAG_CHECKOUT\n"
        )
        self.assertIs(detail.value, False)

    def test_an_override_answers_before_any_ruleset(self) -> None:
        with client(env={"TGL_FLAG_CHECKOUT": "false"}, on_warning=lambda _m: None) as made:
            detail = made.variation_detail("checkout", {"key": "u"}, True)
            other = made.variation_detail("legacy", {"key": "u"}, True)
            mismatch = made.variation_detail("checkout", {"key": "u"}, "x")
        self.assertEqual((detail.value, detail.variation_index), (False, None))
        self.assertEqual(detail.reason.kind, ReasonKind.OVERRIDE)
        self.assertEqual(other.reason.code, ErrorCode.NOT_READY)
        self.assertEqual((mismatch.value, mismatch.reason.code), ("x", ErrorCode.TYPE_MISMATCH))

    def test_the_integer_accessor_applies_its_rule_to_an_override(self) -> None:
        env = {"TGL_FLAG_LIMIT": "3.0", "TGL_FLAG_HALF": "2.5"}
        with client(env=env, on_warning=lambda _m: None) as made:
            whole = made.int_variation_detail("limit", {"key": "u"}, 1)
            half = made.int_variation_detail("half", {"key": "u"}, 1)
        self.assertEqual(whole.value, 3)
        self.assertIsInstance(whole.value, int)
        self.assertEqual(half.reason.code, ErrorCode.TYPE_MISMATCH)

    def test_an_on_warning_that_raises_is_ignored(self) -> None:
        def boom(_message: str) -> None:
            raise RuntimeError("boom")

        with client(env={"TGL_FLAG_CHECKOUT": "false"}, on_warning=boom) as made:
            self.assertIs(made.variation("checkout", {"key": "u"}, True), False)


class ReadyClients(unittest.TestCase):
    def test_a_ready_client_reports_the_first_equal_variation_of_an_override(self) -> None:
        server = FakeServer()
        self.addCleanup(server.stop)
        flags = (flag_json("plan", [False, "x", "x"]), flag_json("theme", ["a", "b"]))
        server.on("GET", "/sdk/v1/ruleset", reply(200, ruleset_json(*flags), ETag='"v1"'))
        env = {"TGL_FLAG_PLAN": "x", "TGL_FLAG_THEME": "c"}
        with toggleslash.create(
            url=server.url, sdk_key="k", stream=False, env=env, on_warning=lambda _m: None
        ) as made:
            self.assertTrue(made.ready())
            equal = made.variation_detail("plan", {"key": "u"}, "fallback")
            unequal = made.variation_detail("theme", {"key": "u"}, "fallback")
        self.assertEqual((equal.value, equal.variation_index), ("x", 1))
        self.assertEqual(equal.reason.kind, ReasonKind.OVERRIDE)
        self.assertEqual((unequal.value, unequal.variation_index), ("c", None))
        self.assertEqual(unequal.reason.kind, ReasonKind.OVERRIDE)


if __name__ == "__main__":
    unittest.main()
