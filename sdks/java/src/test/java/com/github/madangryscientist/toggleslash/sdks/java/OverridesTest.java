package com.github.madangryscientist.toggleslash.sdks.java;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.github.madangryscientist.toggleslash.sdks.java.eval.Ruleset;
import com.github.madangryscientist.toggleslash.sdks.java.testkit.Fake;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

/** Environment overrides (contract 15). */
@Timeout(60)
class OverridesTest {
  private static final Object CONTEXT = Context.of("u");

  /** A client whose ruleset never loads. */
  private static Client nowhere(Consumer<Options.Builder> tweak) {
    Options.Builder b =
        Options.builder().url("http://127.0.0.1:9").sdkKey("k").stream(false)
            .pollInterval(Duration.ofMinutes(1))
            .flushInterval(Duration.ofMinutes(1))
            .requestTimeout(Duration.ofSeconds(1))
            .onWarning(message -> {});
    tweak.accept(b);
    return Client.create(b.build());
  }

  @Test
  void theNameIsThePrefixAndTheUppercasedKey() {
    assertEquals("TGL_FLAG_CHECKOUT", Overrides.name("checkout"));
    assertEquals("TGL_FLAG_CHECKOUT2", Overrides.name("Checkout2"));
  }

  @Test
  void everyCharacterOutsideAToZAnd0To9IsAnUnderscore() {
    assertEquals("TGL_FLAG_NEW_CHECKOUT_V2", Overrides.name("new-checkout.v2"));
    assertEquals("TGL_FLAG_A_B_C", Overrides.name("a b/c"));
    assertEquals("TGL_FLAG_CAF_", Overrides.name("caf\u00e9"));
    assertEquals("TGL_FLAG_STRA_E", Overrides.name("stra\u00dfe"));
    assertEquals(Overrides.name("new-checkout"), Overrides.name("new_checkout"));
  }

  @Test
  void aCharacterOutsideTheBmpIsTwoUtf16UnitsSoTwoUnderscores() {
    assertEquals("TGL_FLAG_GO__", Overrides.name("go\uD83D\uDE80"));
  }

  @Test
  void jsonIsRead() {
    assertEquals(true, Overrides.parse("true"));
    assertEquals(false, Overrides.parse("false"));
    assertEquals(12.5, Overrides.parse("12.5"));
    assertEquals(1.0, Overrides.parse("1"));
    assertEquals("on", Overrides.parse("\"on\""));
    assertNull(Overrides.parse("null"));
    assertEquals(Map.of("max", 3.0), Overrides.parse(" { \"max\": 3 } "));
    assertEquals(List.of(1.0, 2.0), Overrides.parse("[1,2]"));
  }

  @Test
  void anythingThatIsNotJsonIsTheStringWritten() {
    for (String text : Arrays.asList("on", "True", "yes", "", "{max:3}", "NaN", "\uFEFFtrue")) {
      assertEquals(text, Overrides.parse(text));
    }
  }

  @Test
  void onlyTglFlagVariablesWithANameAfterThePrefixAreRead() {
    Map<String, String> env = new HashMap<>();
    env.put("TGL_FLAG_CHECKOUT", "false");
    env.put("TGL_FLAG_", "true");
    env.put("tgl_flag_legacy", "true");
    env.put("PATH", "/usr/bin");
    assertEquals(Map.of("TGL_FLAG_CHECKOUT", false), Overrides.read(env));
  }

  @Test
  void theWarningNamesTheVariablesOnceAndNeverAValue() {
    List<String> warnings = new ArrayList<>();
    try (Client client =
        nowhere(b ->
            b.env(
                    Map.of(
                        "TGL_FLAG_LEGACY", "\"secret-value\"",
                        "TGL_FLAG_CHECKOUT", "false",
                        "HOME", "/x"))
                .onWarning(warnings::add))) {
      client.boolVariation("checkout", CONTEXT, true);
    }
    assertEquals(
        List.of("toggleslash: environment overrides set: TGL_FLAG_CHECKOUT, TGL_FLAG_LEGACY"),
        warnings);
    assertFalse(warnings.get(0).contains("secret-value"));
  }

  @Test
  void noWarningWithoutAVariableOrWithOverridesOff() {
    List<String> warnings = new ArrayList<>();
    try (Client none = nowhere(b -> b.env(Map.of()).onWarning(warnings::add));
        Client off =
            nowhere(b ->
                b.env(Map.of("TGL_FLAG_CHECKOUT", "false"))
                    .overrides(false)
                    .onWarning(warnings::add))) {
      assertTrue(warnings.isEmpty());
      assertEquals(
          ErrorCode.NOT_READY,
          none.boolVariationDetail("checkout", CONTEXT, true).reason().errorCode());
      assertEquals(
          ErrorCode.NOT_READY,
          off.boolVariationDetail("checkout", CONTEXT, true).reason().errorCode());
    }
  }

  @Test
  void anOverrideAnswersBeforeAnyRuleset() {
    try (Client client = nowhere(b -> b.env(Map.of("TGL_FLAG_CHECKOUT", "false")))) {
      Detail<Boolean> detail = client.boolVariationDetail("checkout", CONTEXT, true);
      assertEquals(false, detail.value());
      assertNull(detail.variationIndex());
      assertEquals(ReasonKind.OVERRIDE, detail.reason().kind());
      assertEquals(
          ErrorCode.NOT_READY,
          client.boolVariationDetail("legacy", CONTEXT, true).reason().errorCode());
      Detail<String> mismatch = client.stringVariationDetail("checkout", CONTEXT, "x");
      assertEquals("x", mismatch.value());
      assertEquals(ErrorCode.TYPE_MISMATCH, mismatch.reason().errorCode());
    }
  }

  @Test
  void theIntegerAccessorAppliesItsRuleToAnOverride() {
    try (Client client =
        nowhere(b -> b.env(Map.of("TGL_FLAG_LIMIT", "3.0", "TGL_FLAG_HALF", "2.5")))) {
      assertEquals(3L, client.intVariation("limit", CONTEXT, 1));
      assertEquals(
          ErrorCode.TYPE_MISMATCH,
          client.intVariationDetail("half", CONTEXT, 1).reason().errorCode());
    }
  }

  @Test
  void anOnWarningThatThrowsIsIgnored() {
    try (Client client =
        nowhere(b ->
            b.env(Map.of("TGL_FLAG_CHECKOUT", "false"))
                .onWarning(message -> {
                  throw new IllegalStateException("boom");
                }))) {
      assertFalse(client.boolVariation("checkout", CONTEXT, true));
    }
  }

  @Test
  void aServedObjectIsReadOnly() {
    try (Client client = nowhere(b -> b.env(Map.of("TGL_FLAG_LIMITS", "{\"max\":[1]}")))) {
      Object value = client.jsonVariation("limits", CONTEXT, null);
      Map<?, ?> map = assertInstanceOf(Map.class, value);
      assertThrows(UnsupportedOperationException.class, () -> map.clear());
    }
  }

  @Test
  void indexOfFindsTheFirstEqualVariationOfAReadyFlag() throws Exception {
    Ruleset ruleset =
        Ruleset.create(
            Json.parse(
                "{\"flags\":[{\"key\":\"limit\",\"on\":true,\"version\":4,\"salt\":\"s\","
                    + "\"variations\":[1,2.0,2,{\"a\":[1]},-0],\"offVariation\":0,\"targets\":[],"
                    + "\"prerequisites\":[],\"rules\":[],\"fallthrough\":{\"variation\":0}}],"
                    + "\"segments\":[]}"));
    assertEquals(1, ruleset.indexOf("limit", 2.0));
    assertEquals(3, ruleset.indexOf("limit", Map.of("a", List.of(1.0))));
    assertEquals(4, ruleset.indexOf("limit", 0.0));
    assertNull(ruleset.indexOf("limit", true));
    assertNull(ruleset.indexOf("missing", 1.0));
  }

  @Test
  void aReadyClientReportsTheFirstEqualVariationOfAnOverride() throws Exception {
    String body =
        Fake.body(
            Fake.flag("plan", 2, "[false,\"x\",\"x\"]", 0),
            Fake.flag("theme", 1, "[\"a\",\"b\"]", 0));
    try (Fake fake = new Fake()) {
      fake.ruleset = x -> Fake.rulesetReply(x, "\"v1\"", body);
      Options options =
          Options.builder().url(fake.url()).sdkKey("k").stream(false)
              .requestTimeout(Duration.ofSeconds(3))
              .env(Map.of("TGL_FLAG_PLAN", "x", "TGL_FLAG_THEME", "c"))
              .onWarning(message -> {})
              .build();
      try (Client client = Client.create(options)) {
        assertTrue(client.ready());
        Detail<String> equal = client.stringVariationDetail("plan", CONTEXT, "fallback");
        assertEquals("x", equal.value());
        assertEquals(1, equal.variationIndex());
        assertEquals(ReasonKind.OVERRIDE, equal.reason().kind());
        Detail<String> unequal = client.stringVariationDetail("theme", CONTEXT, "fallback");
        assertEquals("c", unequal.value());
        assertNull(unequal.variationIndex());
        assertEquals(ReasonKind.OVERRIDE, unequal.reason().kind());
      }
    }
  }
}
