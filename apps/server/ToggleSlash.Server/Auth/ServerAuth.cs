using System.Security.Claims;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Authorization.Policy;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.IdentityModel.Protocols;
using ToggleSlash.Server.Data;

namespace ToggleSlash.Server.Auth;

public static class ServerAuth
{
    public const string AdminTokenSetting = "TOGGLESLASH_ADMIN_TOKEN";

    public const string AdminPolicy = "admin";
    public const string ServerKeyPolicy = "server-key";
    public const string ClientKeyPolicy = "client-key";

    /// <summary>Either kind of SDK key, and nothing else: not the admin token.</summary>
    public const string SdkKeyPolicy = "sdk-key";

    /// <summary>Who the bearer is: one of the three credential policy names, or <see cref="ScopedTokenPrincipal"/>.</summary>
    public const string PrincipalClaim = "toggleslash:principal";

    /// <summary>The environment an SDK key belongs to: <c>environments.id</c>.</summary>
    public const string EnvironmentClaim = "toggleslash:environment";

    /// <summary>The SDK key itself: <c>api_keys.id</c>, for a stream to ask whether it is still live.</summary>
    public const string KeyClaim = "toggleslash:key";

    /// <summary>A scoped admin token. Not a policy name: it reaches admin routes only through <see cref="MayUseAdminRoute"/>.</summary>
    public const string ScopedTokenPrincipal = "scoped-token";

    /// <summary>The scoped token itself: <c>admin_tokens.id</c>.</summary>
    public const string TokenClaim = "toggleslash:token";

    /// <summary>The key of the one project a scoped token reaches.</summary>
    public const string TokenProjectClaim = "toggleslash:token-project";

    /// <summary>A scoped token's permission: <see cref="ReadPermission"/> or <see cref="WritePermission"/>.</summary>
    public const string TokenPermissionClaim = "toggleslash:token-permission";

    /// <summary>A signed-in user's session. Not a policy name: like a scoped token, it reaches admin routes only through <see cref="MayUseAdminRoute"/>.</summary>
    public const string UserPrincipal = "user";

    /// <summary>The session itself: <c>user_sessions.id</c>, for sign-out.</summary>
    public const string SessionClaim = "toggleslash:session";

    /// <summary>One per grant the user has: <c>&lt;project key&gt; &lt;role&gt;</c>, read from the database on every request.</summary>
    public const string GrantClaim = "toggleslash:grant";

    public const string ReadPermission = "read";
    public const string WritePermission = "write";

    private const string ProjectRouteValue = "project";

    private const string Scheme = "bearer";

    /// <summary>The environment an authenticated SDK key belongs to.</summary>
    public static long EnvironmentId(ClaimsPrincipal user) =>
        long.Parse(user.FindFirst(EnvironmentClaim)!.Value, System.Globalization.CultureInfo.InvariantCulture);

    /// <summary>Whether the caller is a client key, which is public and sees only flags marked visible to client keys.</summary>
    public static bool IsClientKey(ClaimsPrincipal user) => user.FindFirst(PrincipalClaim)?.Value == ClientKeyPolicy;

    /// <summary>The authenticated SDK key's id.</summary>
    public static long KeyId(ClaimsPrincipal user) =>
        long.Parse(user.FindFirst(KeyClaim)!.Value, System.Globalization.CultureInfo.InvariantCulture);

    /// <summary>The project a scoped token is limited to; null for any other credential.</summary>
    public static string? TokenProject(ClaimsPrincipal user) => user.FindFirst(TokenProjectClaim)?.Value;

    /// <summary>
    /// The projects this caller may see in the project list: null for the root token (every project), the one project
    /// of a scoped token, the granted projects of a user.
    /// </summary>
    public static IReadOnlyList<string>? VisibleProjects(ClaimsPrincipal user) =>
        TokenProject(user) is { } own ? [own]
        : user.FindFirst(PrincipalClaim)?.Value == UserPrincipal ? [.. user.FindAll(GrantClaim).Select(c => c.Value.Split(' ')[0])]
        : null;

    /// <summary>The session of a signed-in user; null for any other credential.</summary>
    public static long? SessionId(ClaimsPrincipal user) =>
        user.FindFirst(SessionClaim)?.Value is { } id ? long.Parse(id, System.Globalization.CultureInfo.InvariantCulture) : null;

    /// <summary>A user's role on this project, from its grant claims; null with no grant there.</summary>
    private static string? RoleOn(ClaimsPrincipal user, string project) =>
        user.FindAll(GrantClaim).Select(c => c.Value.Split(' ')).FirstOrDefault(g => string.Equals(g[0], project, StringComparison.Ordinal))?[1];

    /// <summary>Null when the variable is unset or blank. The server never makes one up.</summary>
    public static string? AdminToken(IConfiguration configuration) =>
        string.IsNullOrWhiteSpace(configuration[AdminTokenSetting]) ? null : configuration[AdminTokenSetting];

    /// <summary>This is an admin route, and no admin token is configured: the request gets a 503 whatever it sent.</summary>
    public static bool AdminIsOffFor(IConfiguration configuration, HttpContext context) =>
        AdminToken(configuration) is null
        && context.GetEndpoint()?.Metadata.GetOrderedMetadata<IAuthorizeData>().Any(d => d.Policy == AdminPolicy) == true;

    public static IServiceCollection AddServerAuth(this IServiceCollection services)
    {
        services.AddAuthentication(Scheme)
            .AddScheme<AuthenticationSchemeOptions, BearerAuthenticationHandler>(Scheme, null);
        services.AddSingleton<IAuthorizationMiddlewareResultHandler, AdminUnsetResultHandler>();
        // Under the 30 s request timeout, so an issuer that hangs is a 503 oidc_unavailable, not a 504.
        services.TryAddSingleton<IDocumentRetriever>(new HttpDocumentRetriever(new HttpClient { Timeout = TimeSpan.FromSeconds(10) }) { RequireHttps = true });
        services.AddSingleton<OidcVerifier>();
        services.AddAuthorizationBuilder()
            .AddPolicy(AdminPolicy, policy => policy.RequireAssertion(context => MayUseAdminRoute(context.User, context.Resource as HttpContext)))
            .AddPolicy(ServerKeyPolicy, policy => policy.RequireClaim(PrincipalClaim, ServerKeyPolicy))
            .AddPolicy(ClientKeyPolicy, policy => policy.RequireClaim(PrincipalClaim, ClientKeyPolicy))
            .AddPolicy(SdkKeyPolicy, policy => policy.RequireClaim(PrincipalClaim, ServerKeyPolicy, ClientKeyPolicy));
        return services;
    }

    public static string PermissionWord(AdminTokenPermission permission) =>
        permission == AdminTokenPermission.Write ? WritePermission : ReadPermission;

    /// <summary>
    /// The one place that says what may use an admin route. The root token may use all of them, and anyone may use the
    /// <see cref="SignInRoute"/>. A <see cref="RootOnlyRoute"/> is closed to everyone else. A user may use the
    /// <see cref="SessionRoute"/>s, which read or end its own session. Otherwise a scoped token or a user needs the route's <c>{project}</c>, and a route
    /// with no <c>{project}</c> is closed to it unless it is marked <see cref="OwnProjectListRoute"/>. On its project:
    /// a write token and a user's admin role may use every route; an editor every route but a
    /// <see cref="ProjectAdminRoute"/>; a read token a GET, a HEAD or a <see cref="ReadOnlyRoute"/>; a viewer the same
    /// but a <see cref="ProjectAdminRoute"/>. A credential, a permission or a role it does not know is a no. A new
    /// route under <c>{project}</c> is open by these rules until marked otherwise; the route table in AdminTokenTests
    /// is what makes someone decide.
    /// </summary>
    private static bool MayUseAdminRoute(ClaimsPrincipal user, HttpContext? http)
    {
        var principal = user.FindFirst(PrincipalClaim)?.Value;
        if (principal == AdminPolicy)
        {
            return true;
        }
        if (http?.GetEndpoint()?.Metadata is not { } metadata)
        {
            return false;
        }
        if (metadata.GetMetadata<SignInRoute>() is not null)
        {
            return true;
        }
        if (principal is not (ScopedTokenPrincipal or UserPrincipal) || metadata.GetMetadata<RootOnlyRoute>() is not null)
        {
            return false;
        }
        if (principal == UserPrincipal && metadata.GetMetadata<SessionRoute>() is not null)
        {
            return true;
        }
        if (http.Request.RouteValues[ProjectRouteValue] is not string project)
        {
            return metadata.GetMetadata<OwnProjectListRoute>() is not null;
        }

        var reads = HttpMethods.IsGet(http.Request.Method) || HttpMethods.IsHead(http.Request.Method) || metadata.GetMetadata<ReadOnlyRoute>() is not null;
        var projectAdmin = metadata.GetMetadata<ProjectAdminRoute>() is not null;
        if (principal == UserPrincipal)
        {
            return RoleOn(user, project) switch
            {
                ProjectRoles.Admin => true,
                ProjectRoles.Editor => !projectAdmin,
                ProjectRoles.Viewer => reads && !projectAdmin,
                _ => false,
            };
        }

        if (!string.Equals(project, TokenProject(user), StringComparison.Ordinal))
        {
            return false;
        }
        return user.FindFirst(TokenPermissionClaim)?.Value switch
        {
            WritePermission => true,
            ReadPermission => reads,
            _ => false,
        };
    }

    /// <summary>With no admin token configured, every admin route is a 503, whatever the request sent.</summary>
    private sealed class AdminUnsetResultHandler(IConfiguration configuration) : IAuthorizationMiddlewareResultHandler
    {
        private readonly AuthorizationMiddlewareResultHandler standard = new();

        public Task HandleAsync(RequestDelegate next, HttpContext context, AuthorizationPolicy policy, PolicyAuthorizationResult authorizeResult) =>
            AdminIsOffFor(configuration, context)
                ? ApiError.Write(context, StatusCodes.Status503ServiceUnavailable, "admin_token_unset", $"The admin API is off: {AdminTokenSetting} is not set on the server.")
                : standard.HandleAsync(next, context, policy, authorizeResult);
    }
}

/// <summary>Endpoint metadata: an admin route only the root token may use.</summary>
public sealed class RootOnlyRoute;

/// <summary>Endpoint metadata: an admin route that is not a GET and changes and records nothing, so a read token may use it.</summary>
public sealed class ReadOnlyRoute;

/// <summary>Endpoint metadata: an admin route with no <c>{project}</c> that shows a scoped token or a user its own projects and no other.</summary>
public sealed class OwnProjectListRoute;

/// <summary>Endpoint metadata: a route under <c>{project}</c> that manages credentials or environments, closed to a project's viewers and editors.</summary>
public sealed class ProjectAdminRoute;

/// <summary>Endpoint metadata: the sign-in route, which takes no bearer and is open to anyone while the admin API is on.</summary>
public sealed class SignInRoute;

/// <summary>Endpoint metadata: a route on the caller's own session (read it, end it), open to every signed-in user whatever its role.</summary>
public sealed class SessionRoute;
