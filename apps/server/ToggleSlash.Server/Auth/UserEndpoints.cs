using Microsoft.EntityFrameworkCore;
using ToggleSlash.Server.Audit;
using ToggleSlash.Server.Catalogue;
using ToggleSlash.Server.Data;
using static ToggleSlash.Server.Auth.SessionEndpoints;

namespace ToggleSlash.Server.Auth;

/// <summary>The roles a user may have on a project. Each includes what the one before it may do.</summary>
public static class ProjectRoles
{
    /// <summary>Reads, and the routes marked read only.</summary>
    public const string Viewer = "viewer";

    /// <summary>Every route under the project but a <see cref="ProjectAdminRoute"/>.</summary>
    public const string Editor = "editor";

    /// <summary>Every route under the project but a <see cref="RootOnlyRoute"/>.</summary>
    public const string Admin = "admin";

    public static bool IsRole(string? role) => role is Viewer or Editor or Admin;
}

/// <summary>
/// Users and their grants. Root token only: a user, even a project admin, cannot add a user or grant a role. A grant
/// change is recorded in its project's audit trail; adding a user is not, because it has no project yet.
/// </summary>
public static class UserEndpoints
{
    private const int MaxEmailLength = 254;

    public sealed record AddUserRequest(string? Email, string? DisplayName = null);

    public sealed record GrantRequest(string? Role);

    public sealed record UserSummary(string Email, string? DisplayName, DateTime CreatedAt, DateTime? LastSignInAt, GrantSummary[] Grants);

    public static void MapUserEndpoints(this IEndpointRouteBuilder routes)
    {
        var users = routes.MapGroup("/api/v1/users")
            .RequireAuthorization(ServerAuth.AdminPolicy)
            .WithMetadata(new RootOnlyRoute())
            .WithTags("Users");

        users.MapPost("", Add)
            .WithName("addUser")
            .Produces<UserSummary>(StatusCodes.Status201Created)
            .Produces<ApiError>(StatusCodes.Status400BadRequest)
            .Produces<ApiError>(StatusCodes.Status409Conflict);
        users.MapGet("", List)
            .WithName("listUsers")
            .Produces<UserSummary[]>();
        users.MapDelete("{email}", Remove)
            .WithName("removeUser")
            .Produces(StatusCodes.Status204NoContent)
            .Produces<ApiError>(StatusCodes.Status404NotFound);
        users.MapPut("{email}/grants/{project}", SetGrant)
            .WithName("setGrant")
            .Produces<GrantSummary>()
            .Produces<ApiError>(StatusCodes.Status400BadRequest)
            .Produces<ApiError>(StatusCodes.Status404NotFound)
            .Produces<ApiError>(StatusCodes.Status409Conflict);
        users.MapDelete("{email}/grants/{project}", RemoveGrant)
            .WithName("removeGrant")
            .Produces(StatusCodes.Status204NoContent)
            .Produces<ApiError>(StatusCodes.Status404NotFound);
    }

    /// <summary>A plain shape check, not a deliverability check: the issuer verified the address that signs in.</summary>
    private static string? EmailProblem(string? email) =>
        string.IsNullOrWhiteSpace(email) || email.Length > MaxEmailLength || email.Any(char.IsWhiteSpace)
            || email.Count(c => c == '@') != 1 || email.StartsWith('@') || email.EndsWith('@')
            ? $"email must be one address: a local part, one @ and a domain, no spaces, at most {MaxEmailLength} characters."
            : null;

    private static string Normal(string email) => email.Trim().ToLowerInvariant();

    private static async Task<IResult> Add(AddUserRequest request, ToggleSlashDbContext database, CancellationToken cancellation)
    {
        var email = request.Email?.Trim();
        if (EmailProblem(email) is { } problem)
        {
            return Failures.BadRequest(problem);
        }
        var user = new User
        {
            Email = Normal(email!),
            DisplayName = string.IsNullOrWhiteSpace(request.DisplayName) ? null : request.DisplayName.Trim(),
            CreatedAt = DateTime.UtcNow,
        };
        database.Users.Add(user);
        try
        {
            await database.SaveChangesAsync(cancellation);
        }
        catch (DbUpdateException exception) when (Failures.IsUniqueViolation(exception))
        {
            return Failures.Conflict($"A user with email \"{user.Email}\" already exists.");
        }
        return Results.Json(Summarise(user, []), statusCode: StatusCodes.Status201Created);
    }

    private static async Task<IResult> List(ToggleSlashDbContext database, CancellationToken cancellation)
    {
        var users = await database.Users.AsNoTracking().OrderBy(u => u.Email).ToListAsync(cancellation);
        var grants = (await database.RoleGrants.AsNoTracking()
            .Join(database.Projects, g => g.ProjectId, p => p.Id, (g, p) => new { g.UserId, p.Key, g.Role })
            .ToListAsync(cancellation))
            .ToLookup(g => g.UserId);
        return Results.Json(users.Select(u =>
            Summarise(u, [.. grants[u.Id].OrderBy(g => g.Key, StringComparer.Ordinal).Select(g => new GrantSummary(g.Key, g.Role))])));
    }

    /// <summary>Removes the user, its grants and its sessions. Each grant's removal is recorded in its project.</summary>
    private static async Task<IResult> Remove(string email, ToggleSlashDbContext database, CancellationToken cancellation)
    {
        var key = Normal(email);
        if (await database.Users.SingleOrDefaultAsync(u => u.Email == key, cancellation) is not { } user)
        {
            return UserNotFound();
        }

        foreach (var grant in await GrantsOf(database, user.Id, cancellation))
        {
            database.Record(AuditEntity.RoleGrant, user.Email, AuditAction.Deleted, new AuditScope(grant.Project), grant, null);
        }
        // The grants and the sessions go with the row (cascade), in the same save as the audit events.
        database.Users.Remove(user);
        await database.SaveChangesAsync(cancellation);
        return Results.NoContent();
    }

    /// <summary>Sets the user's one role on the project, replacing any it had there.</summary>
    private static async Task<IResult> SetGrant(string email, string project, GrantRequest request, ToggleSlashDbContext database, CancellationToken cancellation)
    {
        if (!ProjectRoles.IsRole(request.Role))
        {
            return Failures.BadRequest($"role must be \"{ProjectRoles.Viewer}\", \"{ProjectRoles.Editor}\" or \"{ProjectRoles.Admin}\".");
        }
        var key = Normal(email);
        if (await database.Users.SingleOrDefaultAsync(u => u.Email == key, cancellation) is not { } user)
        {
            return UserNotFound();
        }
        if (await database.Project(project, cancellation) is not { } owner)
        {
            return Failures.ProjectNotFound();
        }

        var after = new GrantSummary(owner.Key, request.Role!);
        var grant = await database.RoleGrants.SingleOrDefaultAsync(g => g.UserId == user.Id && g.ProjectId == owner.Id, cancellation);
        if (grant is null)
        {
            database.RoleGrants.Add(new RoleGrant { UserId = user.Id, ProjectId = owner.Id, Role = after.Role });
            database.Record(AuditEntity.RoleGrant, user.Email, AuditAction.Created, new AuditScope(owner.Key), null, after);
        }
        else if (grant.Role != after.Role)
        {
            var before = new GrantSummary(owner.Key, grant.Role);
            grant.Role = after.Role;
            database.Record(AuditEntity.RoleGrant, user.Email, AuditAction.Updated, new AuditScope(owner.Key), before, after);
        }
        else
        {
            // Like every write, a request that changes nothing still records one event, before equal to after.
            database.Record(AuditEntity.RoleGrant, user.Email, AuditAction.Updated, new AuditScope(owner.Key), after, after);
        }
        try
        {
            await database.SaveChangesAsync(cancellation);
        }
        catch (DbUpdateException exception) when (Failures.IsUniqueViolation(exception))
        {
            // Another request made this grant between the read and the save.
            return Failures.Conflict($"The grant for \"{user.Email}\" on \"{owner.Key}\" changed at the same time. Send the request again.");
        }
        return Results.Json(after);
    }

    private static async Task<IResult> RemoveGrant(string email, string project, ToggleSlashDbContext database, CancellationToken cancellation)
    {
        var key = Normal(email);
        if (await database.Users.SingleOrDefaultAsync(u => u.Email == key, cancellation) is not { } user)
        {
            return UserNotFound();
        }
        if (await database.Project(project, cancellation) is not { } owner)
        {
            return Failures.ProjectNotFound();
        }
        if (await database.RoleGrants.SingleOrDefaultAsync(g => g.UserId == user.Id && g.ProjectId == owner.Id, cancellation) is not { } grant)
        {
            return ApiError.Result(StatusCodes.Status404NotFound, "not_found", "This user has no grant on this project.");
        }

        database.RoleGrants.Remove(grant);
        database.Record(AuditEntity.RoleGrant, user.Email, AuditAction.Deleted, new AuditScope(owner.Key), new GrantSummary(owner.Key, grant.Role), null);
        await database.SaveChangesAsync(cancellation);
        return Results.NoContent();
    }

    private static IResult UserNotFound() => ApiError.Result(StatusCodes.Status404NotFound, "not_found", "No such user.");

    private static UserSummary Summarise(User user, GrantSummary[] grants) =>
        new(user.Email, user.DisplayName, user.CreatedAt, user.LastSignInAt, grants);
}
