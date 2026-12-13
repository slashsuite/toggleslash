using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Data.Sqlite;
using ToggleSlash.Server.Auth;
using ToggleSlash.Server.Data;

namespace ToggleSlash.Server.Tests;

/// <summary>The `backup` and `verify` verbs, on real SQLite files in WAL mode, with the server writing.</summary>
public sealed class DatabaseCommandTests : IDisposable
{
    private readonly TempDatabase source = new();
    private readonly DirectoryInfo backups = Directory.CreateTempSubdirectory("toggleslash-backups-");

    public void Dispose()
    {
        source.Dispose();
        SqliteConnection.ClearAllPools();
        backups.Delete(recursive: true);
    }

    private string Out(string name = "copy.db") => Path.Combine(backups.FullName, name);

    private string Setting => $"--{ServerDatabase.PathSetting}={source.Path}";

    private sealed record Ran(int Code, string Output, string Error);

    private static Ran Run(Func<TextWriter, TextWriter, int> command)
    {
        using var output = new StringWriter();
        using var error = new StringWriter();
        var code = command(output, error);
        return new(code, output.ToString(), error.ToString());
    }

    private static Ran Backup(params string[] args) => Run((output, error) => DatabaseCommands.Backup(args, output, error));

    private static Ran Verify(params string[] args) => Run((output, error) => DatabaseCommands.Verify(args, output, error));

    /// <summary>A database with the latest schema and one made-up flag, as a server leaves it.</summary>
    private void Migrated()
    {
        using var server = new ServerOn(source.Path);
        server.Start();
    }

    private static string LatestMigration(string path)
    {
        using var connection = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = path, Pooling = false }.ToString());
        connection.Open();
        using var command = connection.CreateCommand();
        command.CommandText = "SELECT max(MigrationId) FROM __EFMigrationsHistory";
        return (string)command.ExecuteScalar()!;
    }

    [Fact]
    public async Task A_backup_taken_while_the_server_writes_holds_every_flag_confirmed_before_it()
    {
        using var server = ApiServer.With(builder => builder.UseSetting(ServerDatabase.PathSetting, source.Path));
        // ApiServer makes its own file; this test backs up the one it serves, named by the setting above.
        await server.SeedProject();
        Assert.True(File.Exists(source.Path));
        var confirmed = new ConcurrentQueue<string>();
        var failures = new ConcurrentQueue<string>();
        var writes = new ConcurrentQueue<(long Start, long End)>();
        var backupDone = new TaskCompletionSource();
        var afterBackup = 0;

        // Back to back until a write fails or ten more are confirmed after the backup.
        var writer = Task.Run(async () =>
        {
            for (var i = 0; failures.IsEmpty; i++)
            {
                var key = $"made-up-{i}";
                var start = Stopwatch.GetTimestamp();
                var response = await server.Post("/api/v1/projects/shop/flags", new { key, name = key, variations = new[] { true, false } });
                writes.Enqueue((start, Stopwatch.GetTimestamp()));
                if (response.StatusCode != HttpStatusCode.Created)
                {
                    failures.Enqueue($"{key}: {response.StatusCode} {await response.Content.ReadAsStringAsync()}");
                    return;
                }
                confirmed.Enqueue(key);
                if (backupDone.Task.IsCompleted && Interlocked.Increment(ref afterBackup) >= 10)
                {
                    return;
                }
            }
        });

        while (confirmed.Count < 20 && !writer.IsCompleted)
        {
            await Task.Delay(5);
        }
        var before = confirmed.ToArray();
        var backupStart = Stopwatch.GetTimestamp();
        var backup = await Task.Run(() => Backup(Out(), Setting));
        var backupEnd = Stopwatch.GetTimestamp();
        backupDone.SetResult();
        await writer.WaitAsync(TimeSpan.FromSeconds(30));

        Assert.True(backup.Code == 0, backup.Error);
        Assert.Empty(failures);
        Assert.Equal(10, afterBackup);
        // The copy ran while a write was in flight, not in a gap between two.
        Assert.Contains(writes, write => write.Start < backupEnd && write.End > backupStart);
        Assert.Equal(0, Verify(Out()).Code);

        using var restored = new ServerOn(Out(), builder => builder.UseSetting(ServerAuth.AdminTokenSetting, ApiServer.AdminToken));
        using var client = restored.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", ApiServer.AdminToken);
        var listed = await ApiServer.Json(await client.GetAsync(new Uri("/api/v1/projects/shop/flags", UriKind.Relative)));
        var keys = listed.EnumerateArray().Select(flag => flag.GetProperty("key").GetString()!).ToHashSet();
        Assert.Subset(keys, before.ToHashSet());
    }

    [Fact]
    public void A_backup_prints_its_path_size_and_migration_and_leaves_one_file()
    {
        Migrated();
        var target = Out(Path.Combine("not-yet", "deeper", "copy.db"));

        var backup = Backup(target, Setting);

        Assert.True(backup.Code == 0, backup.Error);
        Assert.Equal($"{target} {new FileInfo(target).Length} bytes, migration {LatestMigration(source.Path)}{Environment.NewLine}", backup.Output);
        Assert.Equal(0, Verify(target).Code);
        Assert.Equal([target], Directory.GetFiles(Path.GetDirectoryName(target)!));
    }

    [Fact]
    public void A_backup_of_a_missing_database_refuses_and_writes_nothing()
    {
        var backup = Backup(Out(), Setting);

        Assert.Equal(1, backup.Code);
        Assert.Contains("no database", backup.Error);
        Assert.Empty(backups.GetFiles());
        Assert.False(File.Exists(source.Path));
    }

    [Fact]
    public void A_backup_onto_an_existing_file_refuses_and_leaves_it_as_it_was()
    {
        Migrated();
        File.WriteAllText(Out(), "an earlier backup");

        var backup = Backup(Out(), Setting);

        Assert.Equal(1, backup.Code);
        Assert.Contains("already exists", backup.Error);
        Assert.Equal("an earlier backup", File.ReadAllText(Out()));
        Assert.Equal([Out()], Directory.GetFiles(backups.FullName));
    }

    [Fact]
    public void A_backup_whose_directory_cannot_be_made_fails_with_one_line()
    {
        Migrated();
        File.WriteAllText(Out("a-file"), "not a directory");

        var backup = Backup(Path.Combine(Out("a-file"), "copy.db"), Setting);

        Assert.Equal(1, backup.Code);
        Assert.StartsWith("backup: ", backup.Error);
        Assert.Single(backup.Error.TrimEnd().Split('\n'));
        Assert.Equal([Out("a-file")], Directory.GetFiles(backups.FullName));
    }

    [Theory]
    [InlineData]
    [InlineData("")]
    [InlineData("--TOGGLESLASH_DB_PATH=x.db")]
    public void A_backup_with_no_out_file_is_a_usage_error(params string[] args)
    {
        var backup = Backup(args);

        Assert.Equal(2, backup.Code);
        Assert.StartsWith("usage:", backup.Error);
        Assert.Empty(backups.GetFiles());
    }

    [Fact]
    public void Verify_passes_a_good_backup()
    {
        Migrated();
        Assert.Equal(0, Backup(Out(), Setting).Code);

        var verify = Verify(Out());

        Assert.Equal(0, verify.Code);
        Assert.Equal($"ok {LatestMigration(source.Path)}{Environment.NewLine}", verify.Output);
        Assert.Equal([Out()], Directory.GetFiles(backups.FullName));
    }

    [Fact]
    public void Verify_fails_a_file_with_bytes_overwritten_in_the_middle()
    {
        Migrated();
        Assert.Equal(0, Backup(Out(), Setting).Code);
        var bytes = File.ReadAllBytes(Out());
        const int Page = 4096;
        var middle = bytes.Length / 2 / Page * Page;
        Array.Fill(bytes, (byte)0xA5, middle, Page);
        File.WriteAllBytes(Out(), bytes);

        var verify = Verify(Out());

        Assert.Equal(1, verify.Code);
        Assert.StartsWith("fail ", verify.Output);
    }

    [Fact]
    public void Verify_fails_a_file_that_records_a_migration_this_build_does_not_know()
    {
        Migrated();
        Assert.Equal(0, Backup(Out(), Setting).Code);
        using (var connection = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = Out(), Pooling = false }.ToString()))
        {
            connection.Open();
            using var command = connection.CreateCommand();
            command.CommandText = "INSERT INTO __EFMigrationsHistory (MigrationId, ProductVersion) VALUES ('29991231000000_FromALaterBuild', '10.0.15')";
            command.ExecuteNonQuery();
        }

        var verify = Verify(Out());

        Assert.Equal(1, verify.Code);
        Assert.Contains("29991231000000_FromALaterBuild", verify.Output);
    }

    /// <summary>The files in a directory and their bytes, to show a command changed nothing there.</summary>
    private static Dictionary<string, string> Snapshot(string directory) =>
        Directory.GetFiles(directory).ToDictionary(file => Path.GetFileName(file), file => Convert.ToHexString(File.ReadAllBytes(file)));

    /// <summary>A directory the test process cannot write to, as a read-only mount is to the container's user.</summary>
    private static void ReadOnly(string directory)
    {
        if (!OperatingSystem.IsWindows())
        {
            File.SetUnixFileMode(directory, UnixFileMode.UserRead | UnixFileMode.UserExecute);
        }
    }

    private static void Writable(string directory)
    {
        if (!OperatingSystem.IsWindows())
        {
            File.SetUnixFileMode(directory, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }
    }

    [Fact]
    public void Verify_passes_a_cold_copy_in_wal_mode_on_a_read_only_mount_and_writes_nothing_there()
    {
        // A cold backup is the server's own file, so its header says WAL. SQLite reads such a file only where it can
        // make a -shm beside it, which a read-only mount refuses.
        Migrated();
        SqliteConnection.ClearAllPools();
        var cold = Directory.CreateDirectory(Out("cold")).FullName;
        File.Copy(source.Path, Path.Combine(cold, "toggleslash.db"));
        var before = Snapshot(cold);
        ReadOnly(cold);
        try
        {
            var verify = Verify(Path.Combine(cold, "toggleslash.db"));

            Assert.True(verify.Code == 0, verify.Output);
            Assert.Equal($"ok {LatestMigration(source.Path)}{Environment.NewLine}", verify.Output);
            Assert.Equal(before, Snapshot(cold));
        }
        finally
        {
            Writable(cold);
        }
    }

    [Fact]
    public void Verify_reads_the_wal_beside_a_cold_copy_taken_after_an_unclean_stop()
    {
        Migrated();
        SqliteConnection.ClearAllPools();
        var live = Directory.CreateDirectory(Out("live")).FullName;
        var cold = Directory.CreateDirectory(Out("cold")).FullName;
        File.Copy(source.Path, Path.Combine(live, "toggleslash.db"));
        using (var writer = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = Path.Combine(live, "toggleslash.db"), Pooling = false }.ToString()))
        {
            writer.Open();
            using var command = writer.CreateCommand();
            // The row stays in the -wal only, as it does when the server is killed before a checkpoint.
            command.CommandText = "PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; INSERT INTO __EFMigrationsHistory (MigrationId, ProductVersion) VALUES ('29991231000000_OnlyInTheWal', '10.0.15')";
            command.ExecuteNonQuery();
            File.Copy(Path.Combine(live, "toggleslash.db"), Path.Combine(cold, "toggleslash.db"));
            File.Copy(Path.Combine(live, "toggleslash.db-wal"), Path.Combine(cold, "toggleslash.db-wal"));
        }
        var before = Snapshot(cold);
        ReadOnly(cold);
        try
        {
            var verify = Verify(Path.Combine(cold, "toggleslash.db"));

            Assert.Equal(1, verify.Code);
            Assert.Contains("29991231000000_OnlyInTheWal", verify.Output);
            Assert.Equal(before, Snapshot(cold));
        }
        finally
        {
            Writable(cold);
        }
    }

    [Fact]
    public void Verify_fails_a_missing_file()
    {
        var verify = Verify(Out("missing.db"));

        Assert.Equal(1, verify.Code);
        Assert.Contains("no such file", verify.Output);
        Assert.Empty(backups.GetFiles());
    }

    [Fact]
    public void Only_backup_and_verify_are_verbs()
    {
        Assert.True(DatabaseCommands.IsCommand(["backup", "x.db"]));
        Assert.True(DatabaseCommands.IsCommand(["verify"]));
        Assert.False(DatabaseCommands.IsCommand([]));
        Assert.False(DatabaseCommands.IsCommand(["--urls=http://127.0.0.1:0"]));
        Assert.False(DatabaseCommands.IsCommand(["restore", "x.db"]));
        Assert.False(DatabaseCommands.IsCommand(["--TOGGLESLASH_DB_PATH=x.db", "backup"]));
    }

    /// <summary>
    /// The server project's own build output, run the way the container's entrypoint runs it. `dotnet X.dll` needs
    /// X.runtimeconfig.json beside it, which the server's output has.
    /// </summary>
    private static string ServerDll()
    {
        var testOutput = new DirectoryInfo(AppContext.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar));
        var framework = testOutput.Name;
        var configuration = testOutput.Parent!.Name;
        var serverRoot = testOutput.Parent.Parent!.Parent!.Parent!.FullName;
        var dll = Path.Combine(serverRoot, "ToggleSlash.Server", "bin", configuration, framework, "ToggleSlash.Server.dll");
        Assert.True(File.Exists(dll), $"no server build at {dll}");
        return dll;
    }

    private static async Task<Ran> Process(string databasePath, params string[] args)
    {
        var start = new ProcessStartInfo(Environment.GetEnvironmentVariable("DOTNET_HOST_PATH") ?? "dotnet")
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        start.ArgumentList.Add(ServerDll());
        foreach (var arg in args)
        {
            start.ArgumentList.Add(arg);
        }
        start.Environment[ServerDatabase.PathSetting] = databasePath;
        using var process = System.Diagnostics.Process.Start(start)!;
        var output = process.StandardOutput.ReadToEndAsync();
        var error = process.StandardError.ReadToEndAsync();
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        try
        {
            await process.WaitForExitAsync(timeout.Token);
        }
        catch (OperationCanceledException)
        {
            process.Kill(entireProcessTree: true);
            throw;
        }
        return new(process.ExitCode, await output, await error);
    }

    [Fact]
    public async Task The_built_server_runs_the_verbs_and_does_not_start()
    {
        Migrated();
        SqliteConnection.ClearAllPools();

        var backup = await Process(source.Path, "backup", Out());
        Assert.True(backup.Code == 0, backup.Output + backup.Error);
        Assert.True(File.Exists(Out()));
        Assert.Equal(0, Verify(Out()).Code);

        var verify = await Process(source.Path, "verify", Out("missing.db"));
        Assert.Equal(1, verify.Code);
        Assert.Contains("no such file", verify.Output);
    }
}
