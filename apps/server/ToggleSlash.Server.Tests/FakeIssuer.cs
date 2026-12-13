using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Protocols;
using Microsoft.IdentityModel.Tokens;

namespace ToggleSlash.Server.Tests;

/// <summary>
/// An OIDC issuer that lives in this process: an RSA key of its own, and a discovery document and JWKS handed to the
/// server through its document retriever, so a test reaches no network. Every value here is made up.
/// </summary>
public sealed class FakeIssuer : IDisposable
{
    public const string Issuer = "https://issuer.example.test";
    public const string Audience = "toggleslash-test-client";
    private const string KeyId = "fake-issuer-key-1";

    private RSA key = RSA.Create(2048);
    private string keyId = KeyId;

    /// <summary>Replaces the issuer's key with a new one under a new key id, as an issuer does when it rotates.</summary>
    public void Rotate()
    {
        key.Dispose();
        key = RSA.Create(2048);
        keyId = "fake-issuer-key-2";
    }

    private int fetches;

    /// <summary>While set, every fetch times out, as from an issuer that is down.</summary>
    public bool Down { get; set; }

    /// <summary>How many documents (discovery and JWKS) the server has asked for, the failed ones too.</summary>
    public int Fetches => Volatile.Read(ref fetches);

    /// <summary>Turns OIDC on for a server and points it at this issuer.</summary>
    public void Configure(IWebHostBuilder builder)
    {
        // The setting names as text, not the server's constants, so the tests read the names the docs give.
        builder.UseSetting("TOGGLESLASH_OIDC_ISSUER", Issuer);
        builder.UseSetting("TOGGLESLASH_OIDC_AUDIENCE", Audience);
        builder.ConfigureTestServices(services => services.AddSingleton<IDocumentRetriever>(new Retriever(this)));
    }

    /// <summary>The subject a test gives a person when it does not care: one per email.</summary>
    public static string SubjectFor(string email) => $"subject-{email}";

    /// <summary>A valid ID token for this email, unless <paramref name="change"/> spoils it.</summary>
    public string Token(string email, string? subject = null, Action<SecurityTokenDescriptor>? change = null)
    {
        var now = DateTime.UtcNow;
        var descriptor = new SecurityTokenDescriptor
        {
            Issuer = Issuer,
            Audience = Audience,
            IssuedAt = now,
            NotBefore = now,
            Expires = now.AddMinutes(5),
            Claims = new Dictionary<string, object>
            {
                ["sub"] = subject ?? SubjectFor(email),
                ["email"] = email,
                ["email_verified"] = true,
            },
            SigningCredentials = new SigningCredentials(new RsaSecurityKey(key) { KeyId = keyId }, SecurityAlgorithms.RsaSha256),
        };
        change?.Invoke(descriptor);
        return new JsonWebTokenHandler().CreateToken(descriptor);
    }

    /// <summary>Credentials under this issuer's key id: with another key, a token that names the right key and fails its signature.</summary>
    public static SigningCredentials SignedBy(RSA rsa) => new(new RsaSecurityKey(rsa) { KeyId = KeyId }, SecurityAlgorithms.RsaSha256);

    public void Dispose() => key.Dispose();

    private string Jwks()
    {
        var parameters = key.ExportParameters(false);
        return JsonSerializer.Serialize(new
        {
            keys = new[]
            {
                new { kty = "RSA", use = "sig", alg = "RS256", kid = keyId, n = Base64UrlEncoder.Encode(parameters.Modulus), e = Base64UrlEncoder.Encode(parameters.Exponent) },
            },
        });
    }

    private sealed class Retriever(FakeIssuer issuer) : IDocumentRetriever
    {
        public Task<string> GetDocumentAsync(string address, CancellationToken cancel)
        {
            Interlocked.Increment(ref issuer.fetches);
            if (issuer.Down)
            {
                // What HttpClient throws when its timeout runs out.
                throw new TaskCanceledException("The fake issuer is down.");
            }
            return Task.FromResult(address switch
            {
                Issuer + "/.well-known/openid-configuration" => JsonSerializer.Serialize(new Dictionary<string, object>
                {
                    ["issuer"] = Issuer,
                    ["jwks_uri"] = Issuer + "/jwks",
                    ["id_token_signing_alg_values_supported"] = new[] { "RS256" },
                }),
                Issuer + "/jwks" => issuer.Jwks(),
                _ => throw new IOException($"The fake issuer serves nothing at {address}."),
            });
        }
    }
}

/// <summary>Users, grants and sign-in through the admin API, as a test needs them.</summary>
internal static class Accounts
{
    public const string Sessions = "/api/v1/sessions";

    public static async Task AddUser(this ApiServer server, string email)
    {
        await ApiServer.Expect(System.Net.HttpStatusCode.Created, await server.Post("/api/v1/users", new { email }));
    }

    public static async Task Grant(this ApiServer server, string email, string project, string role)
    {
        await ApiServer.Expect(System.Net.HttpStatusCode.OK, await server.Put($"/api/v1/users/{email}/grants/{project}", new { role }));
    }

    public static Task<HttpResponseMessage> SignInWith(this ApiServer server, string idToken) =>
        server.Send(HttpMethod.Post, Sessions, null, new { idToken });

    /// <summary>Adds the user with this one grant, signs it in and returns its session token.</summary>
    public static async Task<string> SignedIn(this ApiServer server, FakeIssuer issuer, string email, string project, string role)
    {
        await server.AddUser(email);
        await server.Grant(email, project, role);
        var response = await server.SignInWith(issuer.Token(email));
        await ApiServer.Expect(System.Net.HttpStatusCode.Created, response);
        return (await ApiServer.Json(response)).GetProperty("token").GetString()!;
    }
}
