using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;

namespace ToggleSlash.Server.Data;

/// <summary>
/// The server's two command verbs, `backup` and `verify`, run in place of the server when they are the first
/// argument. Each returns the process's exit code: 0 done, 1 refused or failed, 2 a usage error. Neither has an HTTP
/// route: a full copy of the data is reachable only from a shell on the host.
/// </summary>
public static class DatabaseCommands
{
    public const string BackupVerb = "backup";
    public const string VerifyVerb = "verify";

    private const string BackupUsage = "usage: ToggleSlash.Server backup <out-file> [--TOGGLESLASH_DB_PATH=<path>]";
    private const string VerifyUsage = "usage: ToggleSlash.Server verify <file>";

    /// <summary>Only these two words as the first argument are verbs; anything else starts the server.</summary>
    public static bool IsCommand(string[] args) => args is [BackupVerb or VerifyVerb, ..];

    public static int Run(string[] args, TextWriter output, TextWriter error)
    {
        ArgumentNullException.ThrowIfNull(args);
        return args[0] == BackupVerb ? Backup(args[1..], output, error) : Verify(args[1..], output, error);
    }

    /// <summary>
    /// Copies the server's database to a new file with `VACUUM INTO`, on a connection of its own. That reads one
    /// consistent snapshot and does not block the server's writes, so it runs while the server serves. The copy is
    /// switched out of WAL mode, so it is one file, and it is verified before it is kept.
    /// </summary>
    /// <param name="args">The out file, then configuration in the server's own form (`--TOGGLESLASH_DB_PATH=...`).</param>
    public static int Backup(string[] args, TextWriter output, TextWriter error)
    {
        ArgumentNullException.ThrowIfNull(args);
        ArgumentNullException.ThrowIfNull(output);
        ArgumentNullException.ThrowIfNull(error);
        if (args is not [var outArgument, ..] || string.IsNullOrWhiteSpace(outArgument) || outArgument.StartsWith('-'))
        {
            error.WriteLine(BackupUsage);
            return 2;
        }

        var configuration = new ConfigurationBuilder().AddEnvironmentVariables().AddCommandLine(args[1..]).Build();
        var source = Path.GetFullPath(ServerDatabase.PathFrom(configuration));
        var target = Path.GetFullPath(outArgument);
        if (!File.Exists(source))
        {
            error.WriteLine($"backup: no database at {source}");
            return 1;
        }
        if (File.Exists(target) || Directory.Exists(target))
        {
            error.WriteLine($"backup: {target} already exists; choose a new file");
            return 1;
        }

        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            using (var connection = Open(source, SqliteOpenMode.ReadWrite))
            using (var vacuum = connection.CreateCommand())
            {
                vacuum.CommandText = "VACUUM INTO $target";
                vacuum.Parameters.AddWithValue("$target", target);
                vacuum.ExecuteNonQuery();
            }
            // The copy keeps the source's WAL mode in its header; in DELETE mode reading it leaves no -wal or -shm beside it.
            using (var connection = Open(target, SqliteOpenMode.ReadWrite))
            using (var journal = connection.CreateCommand())
            {
                journal.CommandText = "PRAGMA journal_mode = DELETE";
                journal.ExecuteNonQuery();
            }
        }
        catch (Exception exception) when (exception is SqliteException or IOException or UnauthorizedAccessException)
        {
            Remove(target);
            error.WriteLine($"backup: {exception.Message}");
            return 1;
        }

        // The copy is in DELETE mode in a directory this command writes to, so it is checked where it is.
        var check = CheckInPlace(target);
        if (check.Problem is not null)
        {
            Remove(target);
            error.WriteLine($"backup: the copy failed verify, so it was removed: {check.Problem}");
            return 1;
        }

        output.WriteLine($"{target} {new FileInfo(target).Length} bytes, migration {check.Latest}");
        return 0;
    }

    /// <summary>
    /// Checks a private copy of a database file and passes it when SQLite finds it intact and every migration it records is one
    /// this build knows, so the server would start on it without guessing at a newer schema.
    /// </summary>
    public static int Verify(string[] args, TextWriter output, TextWriter error)
    {
        ArgumentNullException.ThrowIfNull(args);
        ArgumentNullException.ThrowIfNull(output);
        ArgumentNullException.ThrowIfNull(error);
        if (args is not [var path] || string.IsNullOrWhiteSpace(path) || path.StartsWith('-'))
        {
            error.WriteLine(VerifyUsage);
            return 2;
        }

        var check = Check(Path.GetFullPath(path), error);
        if (check.Problem is not null)
        {
            output.WriteLine($"fail {check.Problem}");
            return 1;
        }
        output.WriteLine($"ok {check.Latest}");
        return 0;
    }

    private sealed record Result(string? Latest, string? Problem);

    /// <summary>
    /// Checks a copy, never the file itself. A cold backup is the server's own file, so its header says WAL, and SQLite
    /// reads a WAL-mode file only where it can make a -shm beside it: a read-only mount refuses that. The copy sits in a
    /// directory of its own with the -wal beside the file, when there is one, so a cold copy taken after an unclean stop
    /// is checked with the writes its -wal holds, and the file and its directory are left as they were.
    /// </summary>
    private static Result Check(string path, TextWriter error)
    {
        if (!File.Exists(path))
        {
            return new(null, $"no such file: {path}");
        }

        DirectoryInfo? scratch = null;
        try
        {
            scratch = Directory.CreateTempSubdirectory("toggleslash-verify-");
            var copy = Path.Combine(scratch.FullName, "verify.db");
            File.Copy(path, copy);
            if (File.Exists($"{path}-wal"))
            {
                File.Copy($"{path}-wal", $"{copy}-wal");
            }
            return CheckInPlace(copy);
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            return new(null, exception.Message);
        }
        finally
        {
            try
            {
                scratch?.Delete(recursive: true);
            }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
            {
                // The check already has its answer; the copy left behind holds the data, so say where it is.
                error.WriteLine($"warning: could not remove {scratch!.FullName}: {exception.Message}");
            }
        }
    }

    private static Result CheckInPlace(string path)
    {
        try
        {
            var connectionString = ConnectionString(path, SqliteOpenMode.ReadOnly);
            using var connection = new SqliteConnection(connectionString);
            connection.Open();

            var integrity = Strings(connection, "PRAGMA integrity_check");
            if (integrity is not ["ok"])
            {
                return new(null, $"integrity_check: {string.Join("; ", integrity.Take(5))}");
            }

            if (Strings(connection, "SELECT name FROM sqlite_master WHERE type = 'table' AND name = '__EFMigrationsHistory'").Count == 0)
            {
                return new(null, "no __EFMigrationsHistory table: not a ToggleSlash database");
            }
            var applied = Strings(connection, "SELECT MigrationId FROM __EFMigrationsHistory ORDER BY MigrationId");
            if (applied.Count == 0)
            {
                return new(null, "no migration applied");
            }

            // Read from this build's migrations assembly, not from the file.
            using var context = new ToggleSlashDbContext(
                new DbContextOptionsBuilder<ToggleSlashDbContext>().UseSqlite(connectionString).Options);
            var known = context.Database.GetMigrations().ToHashSet(StringComparer.Ordinal);
            var unknown = applied.Where(id => !known.Contains(id)).ToList();
            if (unknown.Count > 0)
            {
                return new(null, $"migration not known to this build: {string.Join(", ", unknown)}");
            }

            return new(applied[^1], null);
        }
        catch (SqliteException exception)
        {
            return new(null, exception.Message);
        }
    }

    private static List<string> Strings(SqliteConnection connection, string sql)
    {
        using var command = connection.CreateCommand();
        command.CommandText = sql;
        using var reader = command.ExecuteReader();
        var rows = new List<string>();
        while (reader.Read())
        {
            rows.Add(reader.GetString(0));
        }
        return rows;
    }

    /// <summary>Not pooled, so the file is closed when the command ends and a failed copy can be removed.</summary>
    private static string ConnectionString(string path, SqliteOpenMode mode) =>
        new SqliteConnectionStringBuilder { DataSource = path, Mode = mode, Pooling = false }.ToString();

    private static SqliteConnection Open(string path, SqliteOpenMode mode)
    {
        var connection = new SqliteConnection(ConnectionString(path, mode));
        connection.Open();
        return connection;
    }

    /// <summary>Best effort: when the copy could not be made at all, there is nothing to remove and nothing to say.</summary>
    private static void Remove(string target)
    {
        foreach (var file in new[] { target, $"{target}-journal", $"{target}-wal", $"{target}-shm" })
        {
            try
            {
                File.Delete(file);
            }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
            {
                // The directory is missing or not ours, so no copy was written there.
            }
        }
    }
}
