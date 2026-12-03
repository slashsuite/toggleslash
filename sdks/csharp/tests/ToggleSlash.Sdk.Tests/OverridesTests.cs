using ToggleSlash.Sdk.Evaluation;
using ToggleSlash.Sdk.Json;
using ToggleSlash.Sdk.Tests.Support;

namespace ToggleSlash.Sdk.Tests;

/// <summary>Environment overrides (contract section 15).</summary>
public class OverridesTests
{
    private static readonly Dictionary<string, object?> Context = new() { ["key"] = "u" };

    // A client whose ruleset never loads.
    private static ToggleSlashClient Nowhere(IReadOnlyDictionary<string, string>? env, Action<string>? onWarning = null, bool? overrides = null) =>
        ToggleSlashClient.Create(new ClientOptions
        {
            Url = "http://127.0.0.1:9",
            SdkKey = "k",
            Stream = false,
            PollInterval = TimeSpan.FromMinutes(1),
            FlushInterval = TimeSpan.FromMinutes(1),
            RequestTimeout = TimeSpan.FromSeconds(1),
            Env = env,
            Overrides = overrides,
            OnWarning = onWarning ?? (_ => { }),
        });

    [Theory]
    [InlineData("checkout", "TGL_FLAG_CHECKOUT")]
    [InlineData("Checkout2", "TGL_FLAG_CHECKOUT2")]
    [InlineData("new-checkout.v2", "TGL_FLAG_NEW_CHECKOUT_V2")]
    [InlineData("a b/c", "TGL_FLAG_A_B_C")]
    [InlineData("caf\u00e9", "TGL_FLAG_CAF_")]
    [InlineData("stra\u00dfe", "TGL_FLAG_STRA_E")]
    [InlineData("go\U0001F680", "TGL_FLAG_GO__")]
    public void TheNameIsThePrefixAndOneCharacterPerUtf16Unit(string key, string name) => Assert.Equal(name, Overrides.Name(key));

    [Fact]
    public void KeysThatDifferOnlyOutsideAToZAnd0To9ShareAName() => Assert.Equal(Overrides.Name("new-checkout"), Overrides.Name("new_checkout"));

    [Theory]
    [InlineData("true", "true")]
    [InlineData("false", "false")]
    [InlineData("12.5", "12.5")]
    [InlineData("1", "1")]
    [InlineData("\"on\"", "\"on\"")]
    [InlineData("null", "null")]
    [InlineData(" { \"max\": 3 } ", "{\"max\":3}")]
    [InlineData("[1,2]", "[1,2]")]
    [InlineData("on", "\"on\"")]
    [InlineData("True", "\"True\"")]
    [InlineData("yes", "\"yes\"")]
    [InlineData("", "\"\"")]
    [InlineData("{max:3}", "\"{max:3}\"")]
    [InlineData("NaN", "\"NaN\"")]
    [InlineData("\uFEFFtrue", "\"\uFEFFtrue\"")]
    public void TheValueIsJsonOrElseTheTextWritten(string text, string json) =>
        Assert.True(JsonValue.DeepEquals(JsonValue.Parse(json), Overrides.Parse(text)), $"{text} -> {Overrides.Parse(text).ToJson()}");

    [Fact]
    public void OnlyTglFlagVariablesWithANameAfterThePrefixAreRead()
    {
        var read = Overrides.Read(new Dictionary<string, string?>
        {
            ["TGL_FLAG_CHECKOUT"] = "false",
            ["TGL_FLAG_"] = "true",
            ["tgl_flag_legacy"] = "true",
            ["PATH"] = "/usr/bin",
        });
        Assert.Equal(["TGL_FLAG_CHECKOUT"], read.Keys);
        Assert.Equal(JsonValue.False, read["TGL_FLAG_CHECKOUT"]);
    }

    [Fact]
    public void TheWarningNamesTheVariablesOnceAndNeverAValue()
    {
        var warnings = new List<string>();
        using (var client = Nowhere(
            new Dictionary<string, string> { ["TGL_FLAG_LEGACY"] = "\"secret-value\"", ["TGL_FLAG_CHECKOUT"] = "false", ["HOME"] = "/x" },
            warnings.Add))
        {
            client.BoolVariation("checkout", Context, true);
        }

        Assert.Equal(["toggleslash: environment overrides set: TGL_FLAG_CHECKOUT, TGL_FLAG_LEGACY"], warnings);
        Assert.DoesNotContain("secret-value", warnings[0], StringComparison.Ordinal);
    }

    [Fact]
    public void NoWarningAndNoOverrideWithoutAVariableOrWithOverridesOff()
    {
        var warnings = new List<string>();
        using var none = Nowhere(new Dictionary<string, string>(), warnings.Add);
        using var off = Nowhere(new Dictionary<string, string> { ["TGL_FLAG_CHECKOUT"] = "false" }, warnings.Add, overrides: false);
        Assert.Empty(warnings);
        Assert.Equal(ErrorCode.NOT_READY, none.BoolVariationDetail("checkout", Context, true).Reason.ErrorCode);
        Assert.Equal(ErrorCode.NOT_READY, off.BoolVariationDetail("checkout", Context, true).Reason.ErrorCode);
    }

    [Fact]
    public void AnOverrideAnswersBeforeAnyRuleset()
    {
        using var client = Nowhere(new Dictionary<string, string> { ["TGL_FLAG_CHECKOUT"] = "false" });
        var detail = client.BoolVariationDetail("checkout", Context, true);
        Assert.False(detail.Value);
        Assert.Null(detail.VariationIndex);
        Assert.Equal(ReasonKind.OVERRIDE, detail.Reason.Kind);
        Assert.Equal(ErrorCode.NOT_READY, client.BoolVariationDetail("legacy", Context, true).Reason.ErrorCode);
        var mismatch = client.StringVariationDetail("checkout", Context, "x");
        Assert.Equal("x", mismatch.Value);
        Assert.Equal(ErrorCode.TYPE_MISMATCH, mismatch.Reason.ErrorCode);
    }

    [Fact]
    public void TheIntegerAccessorAppliesItsRuleToAnOverride()
    {
        using var client = Nowhere(new Dictionary<string, string> { ["TGL_FLAG_LIMIT"] = "3.0", ["TGL_FLAG_HALF"] = "2.5" });
        Assert.Equal(3L, client.IntVariation("limit", Context, 1));
        Assert.Equal(ErrorCode.TYPE_MISMATCH, client.IntVariationDetail("half", Context, 1).Reason.ErrorCode);
    }

    [Fact]
    public void AnOnWarningThatThrowsIsIgnored()
    {
        using var client = Nowhere(
            new Dictionary<string, string> { ["TGL_FLAG_CHECKOUT"] = "false" },
            _ => throw new InvalidOperationException("boom"));
        Assert.False(client.BoolVariation("checkout", Context, true));
    }

    [Fact]
    public void IndexOfFindsTheFirstEqualVariationOfAReadyFlag()
    {
        var ruleset = Ruleset.Load(Harness.Json(Rulesets.Ruleset(
            """{"key":"limit","on":true,"version":4,"salt":"s","variations":[1,2.0,2,{"a":[1]},-0],"offVariation":0,"targets":[],"prerequisites":[],"rules":[],"fallthrough":{"variation":0}}""")));
        Assert.Equal(1, ruleset.IndexOf("limit", JsonValue.From(2.0)));
        Assert.Equal(3, ruleset.IndexOf("limit", JsonValue.Parse("""{"a":[1]}""")!));
        Assert.Equal(4, ruleset.IndexOf("limit", JsonValue.From(0.0)));
        Assert.Null(ruleset.IndexOf("limit", JsonValue.True));
        Assert.Null(ruleset.IndexOf("missing", JsonValue.From(1.0)));
    }

    [Fact]
    public async Task AReadyClientReportsTheFirstEqualVariationOfAnOverride()
    {
        var ruleset = Rulesets.Ruleset(
            """{"key":"plan","on":true,"version":2,"salt":"s","variations":[false,"x","x"],"offVariation":0,"targets":[],"prerequisites":[],"rules":[],"fallthrough":{"variation":0}}""",
            """{"key":"theme","on":true,"version":1,"salt":"s","variations":["a","b"],"offVariation":0,"targets":[],"prerequisites":[],"rules":[],"fallthrough":{"variation":0}}""");
        using var server = new LoopbackServer(Rulesets.Backend(() => ruleset, () => "\"v1\""));
        using var client = Harness.Client(server, options =>
        {
            options.Env = new Dictionary<string, string> { ["TGL_FLAG_PLAN"] = "x", ["TGL_FLAG_THEME"] = "c" };
            options.OnWarning = _ => { };
        });
        Assert.True(await Wait.WithinAsync(client.ReadyAsync(), "ready"));
        var equal = client.StringVariationDetail("plan", Context, "fallback");
        Assert.Equal("x", equal.Value);
        Assert.Equal(1, equal.VariationIndex);
        Assert.Equal(ReasonKind.OVERRIDE, equal.Reason.Kind);
        var unequal = client.StringVariationDetail("theme", Context, "fallback");
        Assert.Equal("c", unequal.Value);
        Assert.Null(unequal.VariationIndex);
        Assert.Equal(ReasonKind.OVERRIDE, unequal.Reason.Kind);
    }
}
