using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage.ValueConversion;
using ToggleSlash.Server.Audit;

namespace ToggleSlash.Server.Data;

public sealed partial class ToggleSlashDbContext(DbContextOptions<ToggleSlashDbContext> options)
    : DbContext(options)
{
    public DbSet<Project> Projects => Set<Project>();
    public DbSet<ProjectEnvironment> Environments => Set<ProjectEnvironment>();
    public DbSet<Flag> Flags => Set<Flag>();
    public DbSet<FlagEnvironmentConfig> FlagEnvironmentConfigs => Set<FlagEnvironmentConfig>();
    public DbSet<RolloutGuard> RolloutGuards => Set<RolloutGuard>();
    public DbSet<Segment> Segments => Set<Segment>();
    public DbSet<ApiKey> ApiKeys => Set<ApiKey>();
    public DbSet<AdminToken> AdminTokens => Set<AdminToken>();
    public DbSet<AuditEvent> AuditEvents => Set<AuditEvent>();
    public DbSet<User> Users => Set<User>();
    public DbSet<RoleGrant> RoleGrants => Set<RoleGrant>();
    public DbSet<UserSession> UserSessions => Set<UserSession>();
    public DbSet<FlagUsageDaily> FlagUsageDaily => Set<FlagUsageDaily>();
    public DbSet<StoredRuleset> RulesetSnapshots => Set<StoredRuleset>();

    /// <summary>Who this request's audit events name. The context is per request, and the auth handler sets this on success.</summary>
    public string AuditActor { get; set; } = AuditLog.Admin;

    protected override void ConfigureConventions(ModelConfigurationBuilder configurationBuilder)
    {
        // SQLite keeps a DateTime as text and hands it back with no kind. Every timestamp here is UTC.
        configurationBuilder.Properties<DateTime>().HaveConversion<UtcDateTimeConverter>();
    }

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.Entity<Project>(project =>
        {
            project.ToTable("projects");
            project.HasIndex(p => p.Key).IsUnique();
        });

        modelBuilder.Entity<ProjectEnvironment>(environment =>
        {
            environment.ToTable("environments");
            environment.HasOne<Project>().WithMany().HasForeignKey(e => e.ProjectId);
            environment.HasIndex(e => new { e.ProjectId, e.Key }).IsUnique();
        });

        modelBuilder.Entity<Flag>(flag =>
        {
            flag.ToTable("flags");
            flag.HasOne<Project>().WithMany().HasForeignKey(f => f.ProjectId);
            flag.HasIndex(f => new { f.ProjectId, f.Key }).IsUnique();
        });

        modelBuilder.Entity<FlagEnvironmentConfig>(config =>
        {
            config.ToTable("flag_environment_configs");
            config.HasOne<Flag>().WithMany().HasForeignKey(c => c.FlagId);
            config.HasOne<ProjectEnvironment>().WithMany().HasForeignKey(c => c.EnvironmentId);
            config.HasIndex(c => new { c.FlagId, c.EnvironmentId }).IsUnique();
        });

        modelBuilder.Entity<RolloutGuard>(guard =>
        {
            guard.ToTable("rollout_guards");
            guard.HasOne<FlagEnvironmentConfig>().WithMany().HasForeignKey(g => g.ConfigId);
            guard.HasIndex(g => new { g.ConfigId, g.Version }).IsUnique();
        });

        modelBuilder.Entity<Segment>(segment =>
        {
            segment.ToTable("segments");
            segment.HasOne<Project>().WithMany().HasForeignKey(s => s.ProjectId);
            segment.HasOne<ProjectEnvironment>().WithMany().HasForeignKey(s => s.EnvironmentId);
            segment.HasIndex(s => new { s.EnvironmentId, s.Key }).IsUnique();
            // The default is what segments from before versioning start at.
            segment.Property(s => s.Version).HasDefaultValue(1L);
            // Segments from before context kinds have no per-kind lists.
            segment.Property(s => s.IncludedContexts).HasDefaultValue("[]");
            segment.Property(s => s.ExcludedContexts).HasDefaultValue("[]");
        });

        modelBuilder.Entity<ApiKey>(key =>
        {
            key.ToTable("api_keys", table =>
                table.HasCheckConstraint("ck_api_keys_kind", "kind IN ('server', 'client')"));
            key.HasOne<ProjectEnvironment>().WithMany().HasForeignKey(k => k.EnvironmentId);
            key.Property(k => k.Kind).HasConversion(
                kind => kind == ApiKeyKind.Server ? "server" : "client",
                kind => kind == "server" ? ApiKeyKind.Server : ApiKeyKind.Client);
            key.HasIndex(k => k.Hash).IsUnique();
        });

        modelBuilder.Entity<AdminToken>(token =>
        {
            token.ToTable("admin_tokens", table =>
                table.HasCheckConstraint("ck_admin_tokens_permission", "permission IN ('read', 'write')"));
            token.HasOne<Project>().WithMany().HasForeignKey(t => t.ProjectId);
            token.Property(t => t.Permission).HasConversion(
                permission => permission == AdminTokenPermission.Write ? "write" : "read",
                permission => permission == "write" ? AdminTokenPermission.Write : AdminTokenPermission.Read);
            token.HasIndex(t => t.Hash).IsUnique();
        });

        modelBuilder.Entity<User>(user =>
        {
            user.ToTable("users");
            user.HasIndex(u => u.Email).IsUnique();
            // SQLite counts every NULL as distinct, so the rows not yet signed in do not clash.
            user.HasIndex(u => new { u.Issuer, u.Subject }).IsUnique();
        });

        modelBuilder.Entity<RoleGrant>(grant =>
        {
            grant.ToTable("role_grants", table =>
                table.HasCheckConstraint("ck_role_grants_role", "role IN ('viewer', 'editor', 'admin')"));
            grant.HasOne<User>().WithMany().HasForeignKey(g => g.UserId).OnDelete(DeleteBehavior.Cascade);
            grant.HasOne<Project>().WithMany().HasForeignKey(g => g.ProjectId);
            grant.HasIndex(g => new { g.UserId, g.ProjectId }).IsUnique();
        });

        modelBuilder.Entity<UserSession>(session =>
        {
            session.ToTable("user_sessions");
            session.HasOne<User>().WithMany().HasForeignKey(s => s.UserId).OnDelete(DeleteBehavior.Cascade);
            session.HasIndex(s => s.Hash).IsUnique();
        });

        modelBuilder.Entity<AuditEvent>(audit =>
        {
            audit.ToTable("audit_events");
            // The audit routes page newest first within a project, and a flag's history within that.
            audit.HasIndex(a => new { a.ProjectKey, a.Id });
            audit.HasIndex(a => new { a.ProjectKey, a.FlagKey, a.Id });
        });

        modelBuilder.Entity<FlagUsageDaily>(usage =>
        {
            usage.ToTable("flag_usage_daily");
            usage.HasKey(u => new { u.EnvironmentId, u.FlagId, u.Variation, u.Day });
            usage.HasOne<ProjectEnvironment>().WithMany().HasForeignKey(u => u.EnvironmentId);
            usage.HasOne<Flag>().WithMany().HasForeignKey(u => u.FlagId);
        });

        modelBuilder.Entity<StoredRuleset>(snapshot =>
        {
            snapshot.ToTable("ruleset_snapshots");
            snapshot.HasKey(s => new { s.EnvironmentId, s.Hash });
            snapshot.HasOne<ProjectEnvironment>().WithMany().HasForeignKey(s => s.EnvironmentId);
        });

        foreach (var property in modelBuilder.Model.GetEntityTypes().SelectMany(e => e.GetProperties()))
        {
            property.SetColumnName(WordStart().Replace(property.Name, "_$0").ToLowerInvariant());
        }
    }

    [GeneratedRegex("(?<!^)[A-Z]")]
    private static partial Regex WordStart();

    private sealed class UtcDateTimeConverter()
        : ValueConverter<DateTime, DateTime>(v => v.ToUniversalTime(), v => DateTime.SpecifyKind(v, DateTimeKind.Utc));
}
