using System.Collections;
using ToggleSlash.Sdk.Json;

namespace ToggleSlash.Sdk;

/// <summary>
/// Environment overrides (contract section 15): a <c>TGL_FLAG_&lt;NAME&gt;</c> variable pins one flag's value in this
/// process, whatever the ruleset says. The environment is read once, when the client is made.
/// </summary>
internal static class Overrides
{
    internal const string Prefix = "TGL_FLAG_";
    internal const string Message = "toggleslash: environment overrides set: ";

    private static readonly IReadOnlyDictionary<string, JsonValue> None = new Dictionary<string, JsonValue>();

    /// <summary>
    /// The variable that overrides a flag: the prefix, then per UTF-16 code unit of the key a-z uppercased, A-Z and 0-9
    /// kept and anything else an underscore. A character outside the BMP is two units, so two underscores.
    /// </summary>
    internal static string Name(string flagKey) =>
        string.Create(Prefix.Length + flagKey.Length, flagKey, static (span, key) =>
        {
            Prefix.AsSpan().CopyTo(span);
            for (var i = 0; i < key.Length; i++)
            {
                var unit = key[i];
                span[Prefix.Length + i] = unit switch
                {
                    >= 'a' and <= 'z' => (char)(unit - 'a' + 'A'),
                    (>= 'A' and <= 'Z') or (>= '0' and <= '9') => unit,
                    _ => '_',
                };
            }
        });

    /// <summary>The value a variable sets: its text as JSON, or the text itself when it is not JSON. A leading
    /// U+FEFF is not JSON (the shared parser would skip it), so that text is a string too.</summary>
    internal static JsonValue Parse(string text) =>
        (text.StartsWith('\uFEFF') ? null : JsonValue.Parse(text)) ?? JsonValue.From(text);

    /// <summary>Every variable whose name is the prefix and more, parsed, by name.</summary>
    internal static Dictionary<string, JsonValue> Read(IEnumerable<KeyValuePair<string, string?>> env)
    {
        var overrides = new Dictionary<string, JsonValue>(StringComparer.Ordinal);
        foreach (var (name, text) in env)
        {
            if (name is not null && text is not null && name.Length > Prefix.Length && name.StartsWith(Prefix, StringComparison.Ordinal))
            {
                overrides[name] = Parse(text);
            }
        }

        return overrides;
    }

    /// <summary>
    /// Reads the overrides once: none when they are off, else from <see cref="ClientOptions.Env"/> or the process
    /// environment. When there are any, one warning names the variables, never a value; whatever it throws is ignored.
    /// </summary>
    internal static IReadOnlyDictionary<string, JsonValue> Start(ClientOptions options)
    {
        if (options.Overrides == false)
        {
            return None;
        }

        Dictionary<string, JsonValue> overrides;
        try
        {
            overrides = Read(options.Env is { } env
                ? env.Select(pair => new KeyValuePair<string, string?>(pair.Key, pair.Value))
                : ProcessEnvironment());
        }
        catch (Exception e) when (e is System.Security.SecurityException or InvalidOperationException)
        {
            return None;
        }

        if (overrides.Count == 0)
        {
            return None;
        }

        var names = overrides.Keys.Order(StringComparer.Ordinal);
        Warn(Message + string.Join(", ", names), options.OnWarning);
        return overrides;
    }

    private static IEnumerable<KeyValuePair<string, string?>> ProcessEnvironment()
    {
        foreach (DictionaryEntry variable in Environment.GetEnvironmentVariables())
        {
            yield return new KeyValuePair<string, string?>((string)variable.Key, variable.Value as string);
        }
    }

    // Contract 15: whatever the warning throws is ignored.
#pragma warning disable CA1031
    private static void Warn(string message, Action<string>? onWarning)
    {
        try
        {
            if (onWarning is null)
            {
                Console.Error.WriteLine(message);
            }
            else
            {
                onWarning(message);
            }
        }
        catch (Exception)
        {
        }
    }
#pragma warning restore CA1031
}
