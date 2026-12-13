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
/// from its discovery document and JWKS, which the configuration manager caches and refreshes. There is no client
/// secret: the server only checks tokens, it never asks the issuer for one.
/// </summary>
public sealed class OidcVerifier
{
    public const string IssuerSetting = "TOGGLESLASH_OIDC_ISSUER";
    public const string AudienceSetting = "TOGGLESLASH_OIDC_AUDIENCE";

    private readonly string? issuer;
    private readonly string? audience;
    private readonly ConfigurationManager<OpenIdConnectConfiguration>? manager;
    private readonly JsonWebTokenHandler handler = new();

    public OidcVerifier(IConfiguration configuration, IDocumentRetriever retriever)
    {
        issuer = Setting(configuration, IssuerSetting);
        audience = Setting(configuration, AudienceSetting);
        if (issuer is not null && audience is not null)
        {
            manager = new ConfigurationManager<OpenIdConnectConfiguration>(
                issuer.TrimEnd('/') + "/.well-known/openid-configuration",
                new OpenIdConnectConfigurationRetriever(),
                retriever);
        }
    }

    public bool IsOn => manager is not null;

    /// <summary>
    /// The identity in a valid ID token, or null when the token fails a check: the signature, <c>iss</c>, <c>aud</c>,
    /// <c>exp</c>, a <c>sub</c> and an <c>email</c>, and <c>email_verified</c> true. Throws
    /// <see cref="OidcUnavailableException"/> when the issuer's keys cannot be read, which is not the token's fault.
    /// </summary>
    public async Task<VerifiedIdentity?> Verify(string idToken, CancellationToken cancellation)
    {
        if (manager is null)
        {
            throw new InvalidOperationException("OIDC is off.");
        }

        var result = await Validate(idToken, cancellation);
        if (!result.IsValid && result.Exception is SecurityTokenSignatureKeyNotFoundException)
        {
            // The issuer may have rotated its keys since they were cached. The manager limits how often this refetches.
            manager.RequestRefresh();
            result = await Validate(idToken, cancellation);
        }
        if (!result.IsValid || result.SecurityToken is not JsonWebToken token)
        {
            return null;
        }

        if (string.IsNullOrEmpty(token.Subject)
            || !token.TryGetPayloadValue<string>("email", out var email)
            || string.IsNullOrWhiteSpace(email)
            || !token.TryGetPayloadValue<object>("email_verified", out var verified)
            || !IsTrue(verified))
        {
            return null;
        }
        token.TryGetPayloadValue<string>("name", out var name);
        return new VerifiedIdentity(issuer!, token.Subject, email.Trim().ToLowerInvariant(), string.IsNullOrWhiteSpace(name) ? null : name.Trim());
    }

    private async Task<TokenValidationResult> Validate(string idToken, CancellationToken cancellation)
    {
        OpenIdConnectConfiguration configuration;
        try
        {
            configuration = await manager!.GetConfigurationAsync(cancellation);
        }
        catch (InvalidOperationException exception)
        {
            throw new OidcUnavailableException("The OIDC issuer's discovery document or keys could not be read.", exception);
        }

        return await handler.ValidateTokenAsync(idToken, new TokenValidationParameters
        {
            ValidIssuer = issuer,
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
