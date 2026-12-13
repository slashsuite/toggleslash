using System.Security.Claims;
using Microsoft.EntityFrameworkCore;
using ToggleSlash.Server.Catalogue;
using ToggleSlash.Server.Data;
using ToggleSlash.Server.Limits;

namespace ToggleSlash.Server.Auth;

/// <summary>
/// Sign-in with an OIDC ID token, and sign-out. A session token is a bearer like any other: the bearer handler turns it
/// into a user with that user's grants, read again on every request.
/// </summary>
public static class SessionEndpoints
{
    /// <summary>How long a session lasts. It is not extended: after this, the user signs in again.</summary>
    public static readonly TimeSpan Lifetime = TimeSpan.FromHours(12);

    public sealed record SignInRequest(string? IdToken);

    public sealed record GrantSummary(string Project, string Role);

    public sealed record SessionUser(string Email, string? DisplayName, GrantSummary[] Grants);

    public sealed record SignInResponse(string Token, string Prefix, DateTime ExpiresAt, SessionUser User);

    public sealed record SessionStatus(string Email, string? DisplayName, GrantSummary[] Grants, DateTime ExpiresAt);

    public static void MapSessionEndpoints(this IEndpointRouteBuilder routes)
    {
        var sessions = routes.MapGroup("/api/v1/sessions")
            .RequireAuthorization(ServerAuth.AdminPolicy)
            .WithTags("Sessions");

        sessions.MapPost("", SignIn)
            .WithMetadata(new SignInRoute())
            .WithName("signIn")
            .Produces<SignInResponse>(StatusCodes.Status201Created)
            .Produces<ApiError>(StatusCodes.Status400BadRequest)
            .Produces<ApiError>(StatusCodes.Status401Unauthorized)
            .Produces<ApiError>(StatusCodes.Status403Forbidden)
            .Produces<ApiError>(StatusCodes.Status404NotFound)
            .Produces<ApiError>(StatusCodes.Status429TooManyRequests)
            .Produces<ApiError>(StatusCodes.Status503ServiceUnavailable);
        sessions.MapGet("current", Current)
            .WithMetadata(new SessionRoute())
            .WithName("currentSession")
            .Produces<SessionStatus>()
            .Produces<ApiError>(StatusCodes.Status404NotFound);
        sessions.MapDelete("current", SignOut)
            .WithMetadata(new SessionRoute())
            .WithName("signOut")
            .Produces(StatusCodes.Status204NoContent)
            .Produces<ApiError>(StatusCodes.Status404NotFound);
    }

    private static async Task<IResult> SignIn(
        SignInRequest? request,
        HttpContext http,
        OidcVerifier oidc,
        RequestLimiter limiter,
        ToggleSlashDbContext database,
        CancellationToken cancellation)
    {
        if (!oidc.IsOn)
        {
            return ApiError.Result(
                StatusCodes.Status404NotFound,
                "oidc_off",
                $"Sign-in is off: set {OidcVerifier.IssuerSetting} and {OidcVerifier.AudienceSetting} on the server.");
        }

        // The route takes no bearer, so the bearer handler's lockout check does not run here: this is the same check.
        var ip = RateLimiting.ClientAddress(http);
        if (limiter.IsLockedOut(ip, out var retryAfter))
        {
            await RateLimiting.Write(http, retryAfter, "This address has sent too many wrong credentials.");
            return Results.Empty;
        }

        if (string.IsNullOrWhiteSpace(request?.IdToken))
        {
            return Failures.BadRequest("idToken is required: the ID token from the OIDC issuer.");
        }

        VerifiedIdentity? identity;
        try
        {
            identity = await oidc.Verify(request.IdToken, cancellation);
        }
        catch (OidcUnavailableException)
        {
            return ApiError.Result(StatusCodes.Status503ServiceUnavailable, "oidc_unavailable", "The OIDC issuer's keys could not be read. Try again later.");
        }
        if (identity is null)
        {
            // A token that fails a check is a wrong credential, like a wrong bearer. One message for every check.
            limiter.RecordAuthFailure(ip);
            return ApiError.Result(StatusCodes.Status401Unauthorized, "invalid_token", "The ID token is not valid for this server.");
        }

        // By the bound subject first. By email only for a row no sign-in has bound yet, so another subject that
        // later says the same email cannot take a bound row over.
        var user = await database.Users.SingleOrDefaultAsync(u => u.Issuer == identity.Issuer && u.Subject == identity.Subject, cancellation)
            ?? await database.Users.SingleOrDefaultAsync(u => u.Email == identity.Email && u.Subject == null, cancellation);
        var grants = user is null ? [] : await GrantsOf(database, user.Id, cancellation);
        if (user is null || grants.Length == 0)
        {
            // A valid token from a person nobody let in: not a wrong credential, so it does not count, and no row is made.
            return ApiError.Result(StatusCodes.Status403Forbidden, "no_access", "This account has no access to this server. Ask an admin to add it.");
        }

        var now = DateTime.UtcNow;
        user.Issuer ??= identity.Issuer;
        user.Subject ??= identity.Subject;
        user.DisplayName ??= identity.Name;
        user.LastSignInAt = now;
        var secret = ApiKeySecret.GenerateSession();
        var session = new UserSession
        {
            UserId = user.Id,
            Hash = secret.Hash,
            Prefix = secret.Prefix,
            CreatedAt = now,
            ExpiresAt = now + Lifetime,
        };
        database.UserSessions.Add(session);
        await database.SaveChangesAsync(cancellation);

        // The only place the plain session token ever appears.
        return Results.Json(
            new SignInResponse(secret.Plaintext, session.Prefix, session.ExpiresAt, new SessionUser(user.Email, user.DisplayName, grants)),
            statusCode: StatusCodes.Status201Created);
    }

    /// <summary>
    /// The caller's own session: who it is, its grants read now, and when it ends. The root token has no session.
    /// </summary>
    private static async Task<IResult> Current(ClaimsPrincipal caller, ToggleSlashDbContext database, CancellationToken cancellation)
    {
        if (ServerAuth.SessionId(caller) is not { } id)
        {
            return ApiError.Result(StatusCodes.Status404NotFound, "not_found", "This credential is not a session.");
        }
        var session = await database.UserSessions.AsNoTracking()
            .Where(s => s.Id == id)
            .Join(database.Users, s => s.UserId, u => u.Id, (s, u) => new { UserId = u.Id, u.Email, u.DisplayName, s.ExpiresAt })
            .SingleOrDefaultAsync(cancellation);
        if (session is null)
        {
            return ApiError.Result(StatusCodes.Status404NotFound, "not_found", "This credential is not a session.");
        }
        var grants = await GrantsOf(database, session.UserId, cancellation);
        return Results.Json(new SessionStatus(session.Email, session.DisplayName, grants, session.ExpiresAt));
    }

    /// <summary>Ends the caller's own session. The root token has no session to end.</summary>
    private static async Task<IResult> SignOut(ClaimsPrincipal caller, ToggleSlashDbContext database, CancellationToken cancellation)
    {
        if (ServerAuth.SessionId(caller) is not { } id)
        {
            return ApiError.Result(StatusCodes.Status404NotFound, "not_found", "This credential is not a session.");
        }
        await database.UserSessions
            .Where(s => s.Id == id && s.RevokedAt == null)
            .ExecuteUpdateAsync(set => set.SetProperty(s => s.RevokedAt, DateTime.UtcNow), cancellation);
        return Results.NoContent();
    }

    internal static async Task<GrantSummary[]> GrantsOf(ToggleSlashDbContext database, long userId, CancellationToken cancellation) =>
        [.. (await database.RoleGrants.AsNoTracking()
            .Where(g => g.UserId == userId)
            .Join(database.Projects, g => g.ProjectId, p => p.Id, (g, p) => new { p.Key, g.Role })
            .OrderBy(g => g.Key)
            .ToListAsync(cancellation))
            .Select(g => new GrantSummary(g.Key, g.Role))];
}
