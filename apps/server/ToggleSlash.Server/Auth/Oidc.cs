using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Protocols;
using Microsoft.IdentityModel.Protocols.OpenIdConnect;
using Microsoft.IdentityModel.Tokens;

namespace ToggleSlash.Server.Auth;

/// <summary>Who an ID token says signed in, once every check has passed.</summary>
public sealed record VerifiedIdentity(string Issuer, string Subject, string Email, string? Name);

/// <summary>The issuer's discovery document or keys could not be read: nobody can sign in until they can.</summary>
public sealed class OidcUnavailableException(string message, Exception inner) : Exception(message, inner);

/// <summary>
/// Checks OIDC ID tokens against the one configured issuer. Off unless both settings are set. The issuer's keys come
/// from its discovery document and JWKS, cached here for 12 hours, and fetched again at once when a token's signature
/// does not match them (at most once per 5 minutes), so a key the issuer rotated in is found on its first use. There
/// is no client secret: the server only checks tokens, it never asks the issuer for one.
/// </summary>
public sealed class OidcVerifier : IDisposable
{
    public const string IssuerSetting = "TOGGLESLASH_OIDC_ISSUER";
    public const string AudienceSetting = "TOGGLESLASH_OIDC_AUDIENCE";

    private static readonly TimeSpan KeepFor = TimeSpan.FromHours(12);
    private static readonly TimeSpan RefetchAtMostEvery = TimeSpan.FromMinutes(5);
    private static readonly TimeSpan WaitAfterAFailedFetch = TimeSpan.FromSeconds(30);

    private readonly string? issuer;
    private readonly string? audience;
    private readonly string? discovery;
    private readonly IDocumentRetriever retriever;
    private readonly JsonWebTokenHandler handler = new();
    private readonly SemaphoreSlim fetching = new(1, 1);
    private OpenIdConnectConfiguration? cached;
    private DateTime nextFetch;
    private DateTime lastRefetch = DateTime.MinValue;
    private Exception? lastFailure;

    public OidcVerifier(IConfiguration configuration, IDocumentRetriever retriever)
    {
        this.retriever = retriever;
        issuer = Setting(configuration, IssuerSetting);
        audience = Setting(configuration, AudienceSetting);
        if (issuer is not null && audience is not null)
        {
            discovery = issuer.TrimEnd('/') + "/.well-known/openid-configuration";
        }
    }

    public bool IsOn => discovery is not null;

    public void Dispose() => fetching.Dispose();

    /// <summary>
    /// TokenValid covers signature, issuer, audience and lifetime. A valid token still needs a subject
    /// and a verified email to supply an identity. Throws
    /// <see cref="OidcUnavailableException"/> when the issuer's keys cannot be read, which is not the token's fault.
    /// </summary>
    public async Task<(bool TokenValid, VerifiedIdentity? Identity)> Verify(string idToken, CancellationToken cancellation)
    {
        if (discovery is null)
        {
            throw new InvalidOperationException("OIDC is off.");
        }

        var configuration = await Configuration(refetch: false, cancellation);
        var result = await Validate(idToken, configuration);
        if (!result.IsValid && result.Exception is SecurityTokenInvalidSignatureException)
        {
            // The issuer may have rotated its keys since they were cached (a key not found is a subclass of this).
            var fresh = await Configuration(refetch: true, cancellation);
            if (!ReferenceEquals(fresh, configuration))
            {
                result = await Validate(idToken, fresh);
            }
        }
        if (!result.IsValid || result.SecurityToken is not JsonWebToken token)
        {
            return (false, null);
        }

        if (string.IsNullOrEmpty(token.Subject)
            || !token.TryGetPayloadValue<string>("email", out var email)
            || string.IsNullOrWhiteSpace(email)
            || !token.TryGetPayloadValue<object>("email_verified", out var verified)
            || !IsTrue(verified))
        {
            return (true, null);
        }
        token.TryGetPayloadValue<string>("name", out var name);
        return (true, new VerifiedIdentity(token.Issuer, token.Subject, email.Trim().ToLowerInvariant(), string.IsNullOrWhiteSpace(name) ? null : name.Trim()));
    }

    /// <summary>
    /// The cached discovery document and keys, fetched when there are none or they are older than 12 hours. With
    /// <paramref name="refetch"/>, fetched again now unless that was done in the last 5 minutes, so a stream of bad
    /// signatures cannot make the server hammer the issuer. A failed fetch keeps the cached copy when there is one, and
    /// is not tried again for 30 seconds: until then, with nothing cached, a sign-in is refused at once instead of
    /// waiting in line behind another fetch to an issuer that is down.
    /// </summary>
    private async Task<OpenIdConnectConfiguration> Configuration(bool refetch, CancellationToken cancellation)
    {
        await fetching.WaitAsync(cancellation);
        try
        {
            var now = DateTime.UtcNow;
            var due = cached is null || now >= nextFetch;
            if (refetch && !due)
            {
                if (now - lastRefetch < RefetchAtMostEvery)
                {
                    return cached!;
                }
                lastRefetch = now;
                due = true;
            }
            if (!due)
            {
                return cached!;
            }
            if (cached is null && lastFailure is not null && now < nextFetch)
            {
                throw new OidcUnavailableException("The OIDC issuer's discovery document or keys could not be read.", lastFailure);
            }

            try
            {
                var fetched = await OpenIdConnectConfigurationRetriever.GetAsync(discovery!, retriever, cancellation);
                // OIDC Discovery: the document must name the issuer it was read from, the one every token's iss names.
                if (!string.Equals(fetched.Issuer?.TrimEnd('/'), issuer!.TrimEnd('/'), StringComparison.Ordinal))
                {
                    throw new InvalidOperationException($"The discovery document names the issuer \"{fetched.Issuer}\", not \"{issuer}\".");
                }
                cached = fetched;
                lastFailure = null;
                nextFetch = now + KeepFor;
            }
            // A timeout is a TaskCanceledException too: only the caller's own cancellation goes up as it is.
            catch (Exception exception) when (!cancellation.IsCancellationRequested)
            {
                lastFailure = exception;
                nextFetch = now + WaitAfterAFailedFetch;
                if (cached is null)
                {
                    throw new OidcUnavailableException("The OIDC issuer's discovery document or keys could not be read.", exception);
                }
            }
            return cached;
        }
        finally
        {
            fetching.Release();
        }
    }

    private async Task<TokenValidationResult> Validate(string idToken, OpenIdConnectConfiguration configuration)
    {
        return await handler.ValidateTokenAsync(idToken, new TokenValidationParameters
        {
            // The issuer exactly as the discovery document names it, so a trailing slash in the setting does not matter.
            ValidIssuer = configuration.Issuer,
            ValidAudience = audience,
            IssuerSigningKeys = configuration.SigningKeys,
            ValidateIssuer = true,
            ValidateAudience = true,
            ValidateLifetime = true,
            RequireExpirationTime = true,
            RequireSignedTokens = true,
            ValidateIssuerSigningKey = true,
        });
    }

    /// <summary>Most issuers send a JSON boolean; some send the string "true".</summary>
    private static bool IsTrue(object value) => value switch
    {
        bool b => b,
        string s => string.Equals(s, "true", StringComparison.OrdinalIgnoreCase),
        _ => false,
    };

    private static string? Setting(IConfiguration configuration, string name) =>
        string.IsNullOrWhiteSpace(configuration[name]) ? null : configuration[name]!.Trim();
}
