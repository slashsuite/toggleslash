package toggleslash

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/slashsuite/toggleslash/sdks/go/eval"
	"github.com/slashsuite/toggleslash/sdks/go/jsonval"
)

// overrideClient is a client whose ruleset never loads, made with the given
// override options on top.
func overrideClient(t *testing.T, env map[string]string, onWarning func(string)) *Client {
	t.Helper()
	opts := clockOptions(newFakeServer(t), newFakeClock())
	opts.Env = env
	opts.OnWarning = onWarning
	return newClient(t, opts)
}

func silent(string) {}

func loadRuleset(t *testing.T, text string) *eval.Ruleset {
	t.Helper()
	document, err := jsonval.Read(strings.NewReader(text), maxRulesetDepth)
	if err != nil {
		t.Fatalf("ruleset: %v", err)
	}
	object := document.(jsonval.Object)
	return eval.NewRuleset(object["flags"], object["segments"])
}

func TestOverrideNameIsThePrefixAndTheUppercasedKey(t *testing.T) {
	cases := map[string]string{
		"checkout":        "TGL_FLAG_CHECKOUT",
		"Checkout2":       "TGL_FLAG_CHECKOUT2",
		"new-checkout.v2": "TGL_FLAG_NEW_CHECKOUT_V2",
		"a b/c":           "TGL_FLAG_A_B_C",
		"café":            "TGL_FLAG_CAF_",
		"straße":          "TGL_FLAG_STRA_E",
		// A character outside the BMP is two UTF-16 units, so two underscores.
		"go\U0001F680": "TGL_FLAG_GO__",
	}
	for key, want := range cases {
		if got := overrideName(key); got != want {
			t.Errorf("overrideName(%q) = %q, want %q", key, got, want)
		}
	}
	if overrideName("new-checkout") != overrideName("new_checkout") {
		t.Error("keys that differ only in separators should share a name")
	}
}

func TestOverrideValuesAreJSONOrTheTextWritten(t *testing.T) {
	cases := map[string]jsonval.Value{
		"true":           jsonval.Bool(true),
		"false":          jsonval.Bool(false),
		"12.5":           jsonval.Number(12.5),
		"1":              jsonval.Number(1),
		`"on"`:           jsonval.String("on"),
		"null":           jsonval.Null{},
		` { "max": 3 } `: jsonval.Object{"max": jsonval.Number(3)},
		"[1,2]":          jsonval.Array{jsonval.Number(1), jsonval.Number(2)},
		"on":             jsonval.String("on"),
		"True":           jsonval.String("True"),
		"":               jsonval.String(""),
		"{max:3}":        jsonval.String("{max:3}"),
		"NaN":            jsonval.String("NaN"),
		"\ufefftrue":     jsonval.String("\ufefftrue"),
	}
	for text, want := range cases {
		if got := parseOverride(text); !jsonval.Equal(got, want) {
			t.Errorf("parseOverride(%q) = %#v, want %#v", text, got, want)
		}
	}
}

func TestOnlyPrefixedVariablesWithANameAreRead(t *testing.T) {
	got := readOverrides(map[string]string{
		"TGL_FLAG_CHECKOUT": "false", "TGL_FLAG_": "true", "tgl_flag_legacy": "true", "PATH": "/usr/bin",
	})
	if len(got) != 1 || !jsonval.Equal(got["TGL_FLAG_CHECKOUT"], jsonval.Bool(false)) {
		t.Fatalf("readOverrides = %#v", got)
	}
}

func TestTheWarningNamesTheVariablesOnceAndNeverAValue(t *testing.T) {
	var warnings []string
	client := overrideClient(t, map[string]string{
		"TGL_FLAG_LEGACY": `"secret-value"`, "TGL_FLAG_CHECKOUT": "false", "HOME": "/x",
	}, func(message string) { warnings = append(warnings, message) })
	client.BoolVariation("checkout", userContext("u"), true)
	want := "toggleslash: environment overrides set: TGL_FLAG_CHECKOUT, TGL_FLAG_LEGACY"
	if len(warnings) != 1 || warnings[0] != want {
		t.Fatalf("warnings = %q, want one %q", warnings, want)
	}
	if strings.Contains(warnings[0], "secret-value") {
		t.Fatal("the warning holds a value")
	}
}

func TestNoWarningWithoutAVariableOrWithOverridesOff(t *testing.T) {
	var warnings []string
	record := func(message string) { warnings = append(warnings, message) }
	overrideClient(t, map[string]string{}, record)
	opts := clockOptions(newFakeServer(t), newFakeClock())
	off := false
	opts.Overrides = &off
	opts.Env = map[string]string{"TGL_FLAG_CHECKOUT": "false"}
	opts.OnWarning = record
	client := newClient(t, opts)
	if len(warnings) != 0 {
		t.Fatalf("warnings = %q", warnings)
	}
	if code := client.BoolVariationDetail("checkout", userContext("u"), true).Reason.Code; code != CodeNotReady {
		t.Fatalf("code = %q, want NOT_READY", code)
	}
}

func TestANilEnvReadsTheProcessEnvironment(t *testing.T) {
	t.Setenv("TGL_FLAG_CHECKOUT", "false")
	var warnings []string
	client := overrideClient(t, nil, func(message string) { warnings = append(warnings, message) })
	if client.BoolVariation("checkout", userContext("u"), true) {
		t.Fatal("the process environment's override was not served")
	}
	if len(warnings) != 1 || !strings.HasSuffix(warnings[0], "TGL_FLAG_CHECKOUT") {
		t.Fatalf("warnings = %q", warnings)
	}
}

func TestAnOverrideAnswersBeforeAnyRuleset(t *testing.T) {
	client := overrideClient(t, map[string]string{"TGL_FLAG_CHECKOUT": "false"}, silent)
	detail := client.BoolVariationDetail("checkout", userContext("u"), true)
	if detail.Value || detail.VariationIndex != nil || detail.Reason.Kind != ReasonOverride {
		t.Fatalf("detail = %+v", detail)
	}
	if code := client.BoolVariationDetail("legacy", userContext("u"), true).Reason.Code; code != CodeNotReady {
		t.Fatalf("a flag with no override: code %q, want NOT_READY", code)
	}
	mismatch := client.StringVariationDetail("checkout", userContext("u"), "x")
	if mismatch.Value != "x" || mismatch.Reason.Code != CodeTypeMismatch {
		t.Fatalf("mismatch = %+v", mismatch)
	}
}

func TestTheIntegerAccessorAppliesItsRuleToAnOverride(t *testing.T) {
	client := overrideClient(t, map[string]string{"TGL_FLAG_LIMIT": "3.0", "TGL_FLAG_HALF": "2.5"}, silent)
	if whole := client.IntVariationDetail("limit", userContext("u"), 1); whole.Value != 3 || whole.Reason.Kind != ReasonOverride {
		t.Fatalf("limit = %+v", whole)
	}
	if code := client.IntVariationDetail("half", userContext("u"), 1).Reason.Code; code != CodeTypeMismatch {
		t.Fatalf("half: code %q, want TYPE_MISMATCH", code)
	}
}

func TestAnOnWarningThatPanicsIsIgnored(t *testing.T) {
	client := overrideClient(t, map[string]string{"TGL_FLAG_CHECKOUT": "false"}, func(string) { panic("boom") })
	if client.BoolVariation("checkout", userContext("u"), true) {
		t.Fatal("the override was not served")
	}
}

func TestIndexOfFindsTheFirstEqualVariationOfAReadyFlag(t *testing.T) {
	flag := flagSpec{key: "limit", version: 4, variations: `[1, 2.0, 2, {"a":[1]}]`}.json()
	ruleset := loadRuleset(t, rulesetOf(flag))
	if index := ruleset.IndexOf("limit", jsonval.Number(2)); index == nil || *index != 1 {
		t.Fatalf("IndexOf(2) = %v, want 1", index)
	}
	if index := ruleset.IndexOf("limit", jsonval.Object{"a": jsonval.Array{jsonval.Number(1)}}); index == nil || *index != 3 {
		t.Fatalf("IndexOf(object) = %v, want 3", index)
	}
	if index := ruleset.IndexOf("limit", jsonval.Bool(true)); index != nil {
		t.Fatalf("IndexOf(true) = %v, want none", *index)
	}
	if index := ruleset.IndexOf("missing", jsonval.Number(1)); index != nil {
		t.Fatal("a missing flag has an index")
	}
}

func TestAReadyClientReportsTheFirstEqualVariationOfAnOverride(t *testing.T) {
	fake := newFakeServer(t)
	plan := flagSpec{key: "plan", version: 2, variations: `[false, "x", "x"]`}.json()
	theme := flagSpec{key: "theme", version: 1, variations: `["a", "b"]`}.json()
	fake.ruleset = func(w http.ResponseWriter, r *http.Request, body []byte) {
		w.Header().Set("ETag", `"v1"`)
		_, _ = w.Write([]byte(rulesetOf(plan, theme)))
	}
	opts := clockOptions(fake, newFakeClock())
	opts.Env = map[string]string{"TGL_FLAG_PLAN": "x", "TGL_FLAG_THEME": "c"}
	opts.OnWarning = silent
	client := newClient(t, opts)
	if !client.Ready(context.Background()) {
		t.Fatal("Ready = false, want true")
	}
	equal := client.StringVariationDetail("plan", userContext("u"), "fallback")
	if equal.Value != "x" || equal.Reason.Kind != ReasonOverride || equal.VariationIndex == nil || *equal.VariationIndex != 1 {
		t.Fatalf("plan = %+v, want x at index 1 with reason OVERRIDE", equal)
	}
	unequal := client.StringVariationDetail("theme", userContext("u"), "fallback")
	if unequal.Value != "c" || unequal.Reason.Kind != ReasonOverride || unequal.VariationIndex != nil {
		t.Fatalf("theme = %+v, want c with no index and reason OVERRIDE", unequal)
	}
}
