using System.Net;
using System.Security.Cryptography;
using Microsoft.AspNetCore.Hosting;
using Microsoft.IdentityModel.Tokens;
using ToggleSlash.Server.Auth;
using ToggleSlash.Server.Limits;

namespace ToggleSlash.Server.Tests;

/// <summary>Sign-in with an OIDC ID token, the session it gives, and what a signed-in user is.</summary>
public sealed class SessionTests : IDisposable
{
    private const string Shop = "/api/v1/projects/shop";
    private const string Users = "/api/v1/users";
    private const string Ada = "ada@example.test";

    private readonly FakeIssuer issuer = new();
    private readonly ApiServer server;

    public SessionTests() => server = ApiServer.With(issuer.Configure);

    public void Dispose()
    {
        server.Dispose();
        issuer.Dispose();
    }

    private static string Bearer(string token) => $"Bearer {token}";

    private async Task SeedShop()
    {
        await server.SeedProject();
        await server.SeedEnvironment("shop", "prod");
        await server.SeedFlag("shop", "checkout");
    }

    private long CountOf(string table)
    {
        using var connection = server.OpenDatabase();
        using var command = connection.CreateCommand();
        command.CommandText = $"SELECT COUNT(*) FROM {table}";
        return (long)command.ExecuteScalar()!;
    }

    private string? SubjectOf(string email)
    {
        using var connection = server.OpenDatabase();
        using var command = connection.CreateCommand();
        command.CommandText = "SELECT subject FROM users WHERE email = $email";
        command.Parameters.AddWithValue("$email", email);
        return command.ExecuteScalar() as string;
    }

    [Fact]
    public async Task A_valid_token_for_a_granted_user_gives_a_twelve_hour_session_once()
    {
        await SeedShop();
        await server.AddUser(Ada);
        await server.Grant(Ada, "shop", "editor");

        var response = await server.SignInWith(issuer.Token(Ada));

        await ApiServer.Expect(HttpStatusCode.Created, response);
        var body = await ApiServer.Json(response);
        var token = body.GetProperty("token").GetString()!;
        Assert.Matches("^tgl_session_[0-9a-f]{64}$", token);
        Assert.StartsWith(body.GetProperty("prefix").GetString()!, token);
        var expiresIn = body.GetProperty("expiresAt").GetDateTime() - DateTime.UtcNow;
        Assert.InRange(expiresIn, TimeSpan.FromHours(12) - TimeSpan.FromMinutes(1), TimeSpan.FromHours(12));
        var user = body.GetProperty("user");
        Assert.Equal(Ada, user.GetProperty("email").GetString());
        var grant = Assert.Single(user.GetProperty("grants").EnumerateArray());
        Assert.Equal("shop", grant.GetProperty("project").GetString());
        Assert.Equal("editor", grant.GetProperty("role").GetString());

        await ApiServer.Expect(HttpStatusCode.OK, await server.Send(HttpMethod.Get, Shop, Bearer(token)));
        Assert.Equal(FakeIssuer.SubjectFor(Ada), SubjectOf(Ada));

        using var connection = server.OpenDatabase();
        using var command = connection.CreateCommand();
        command.CommandText = "SELECT * FROM user_sessions";
        using var reader = command.ExecuteReader();
        Assert.True(reader.Read());
        var columns = Enumerable.Range(0, reader.FieldCount).Select(i => reader.IsDBNull(i) ? "" : reader.GetValue(i).ToString()).ToList();
        Assert.DoesNotContain(columns, column => column!.Contains(token, StringComparison.Ordinal));
        Assert.Contains(ApiKeySecret.HashOf(token), columns);
    }

    public static TheoryData<string> BadTokens => new() { "wrong issuer", "wrong audience", "expired", "bad signature", "email not verified", "no email_verified" };

    private string Spoiled(string how) => issuer.Token(Ada, change: how switch
    {
        "wrong issuer" => d => d.Issuer = "https://other-issuer.example.test",
        "wrong audience" => d => d.Audience = "another-client",
        "expired" => d =>
        {
            d.IssuedAt = DateTime.UtcNow.AddHours(-2);
            d.NotBefore = DateTime.UtcNow.AddHours(-2);
            d.Expires = DateTime.UtcNow.AddHours(-1);
        }
        ,
        "bad signature" => d => d.SigningCredentials = FakeIssuer.SignedBy(RSA.Create(2048)),
        "email not verified" => d => d.Claims["email_verified"] = false,
        "no email_verified" => d => d.Claims.Remove("email_verified"),
        _ => throw new ArgumentOutOfRangeException(nameof(how)),
    });

    [Theory]
    [MemberData(nameof(BadTokens))]
    public async Task A_token_that_fails_a_check_is_401_and_binds_nothing(string how)
    {
        await SeedShop();
        await server.AddUser(Ada);
        await server.Grant(Ada, "shop", "admin");

        var response = await server.SignInWith(Spoiled(how));

        await ApiServer.ExpectError(HttpStatusCode.Unauthorized, "invalid_token", response);
        Assert.Null(SubjectOf(Ada));
        Assert.Equal(0, CountOf("user_sessions"));
    }

    [Fact]
    public async Task A_token_that_fails_a_check_counts_towards_the_ip_lockout()
    {
        using var limited = ApiServer.With(builder =>
        {
            issuer.Configure(builder);
            builder.UseSetting(RateLimitSettings.AuthFailuresSetting, "2");
        });
        await limited.SeedProject();

        await ApiServer.Expect(HttpStatusCode.Unauthorized, await limited.SignInWith(Spoiled("bad signature")));
        await ApiServer.Expect(HttpStatusCode.Unauthorized, await limited.SignInWith(Spoiled("bad signature")));
        await ApiServer.ExpectError(HttpStatusCode.TooManyRequests, "rate_limited", await limited.SignInWith(issuer.Token(Ada)));
        await ApiServer.ExpectError(HttpStatusCode.TooManyRequests, "rate_limited", await limited.Get(Shop));
    }

    private ApiServer WithTwoFailuresPerMinute() => ApiServer.With(builder =>
    {
        issuer.Configure(builder);
        builder.UseSetting(RateLimitSettings.AuthFailuresSetting, "2");
    });

    [Fact]
    public async Task Signed_out_and_expired_sessions_do_not_lock_out_other_users_on_the_same_ip()
    {
        using var limited = WithTwoFailuresPerMinute();
        await limited.SeedProject();
        var signedOut = await limited.SignedIn(issuer, Ada, "shop", "viewer");
        await ApiServer.Expect(HttpStatusCode.NoContent, await limited.Send(HttpMethod.Delete, Current, Bearer(signedOut)));
        var expired = await limited.SignedIn(issuer, "bob@example.test", "shop", "viewer");
        using (var connection = limited.OpenDatabase())
        using (var command = connection.CreateCommand())
        {
            command.CommandText = "UPDATE user_sessions SET expires_at = '2020-01-01 00:00:00' WHERE revoked_at IS NULL";
            Assert.Equal(1, command.ExecuteNonQuery());
        }
        var live = await limited.SignedIn(issuer, "carol@example.test", "shop", "viewer");

        foreach (var dead in new[] { signedOut, expired })
        {
            for (var i = 0; i < 5; i++)
            {
                await ApiServer.ExpectError(HttpStatusCode.Unauthorized, "unauthorized", await limited.Send(HttpMethod.Get, Shop, Bearer(dead)));
            }
        }
        await ApiServer.Expect(HttpStatusCode.OK, await limited.Send(HttpMethod.Get, Shop, Bearer(live)));
        await ApiServer.Expect(HttpStatusCode.Created, await limited.SignInWith(issuer.Token(Ada)));
    }

    [Fact]
    public async Task Unverified_email_does_not_lock_out_other_users_on_the_same_ip()
    {
        using var limited = WithTwoFailuresPerMinute();
        await limited.SeedProject();
        await limited.SignedIn(issuer, Ada, "shop", "viewer");

        for (var i = 0; i < 5; i++)
        {
            await ApiServer.ExpectError(HttpStatusCode.Unauthorized, "invalid_token", await limited.SignInWith(Spoiled("email not verified")));
        }
        await ApiServer.ExpectError(HttpStatusCode.Unauthorized, "invalid_token", await limited.SignInWith(Spoiled("no email_verified")));
        await ApiServer.Expect(HttpStatusCode.Created, await limited.SignInWith(issuer.Token(Ada)));
    }

    [Fact]
    public async Task Unknown_sessions_lock_out_even_a_live_session_on_the_same_ip()
    {
        using var limited = WithTwoFailuresPerMinute();
        await limited.SeedProject();
        var live = await limited.SignedIn(issuer, Ada, "shop", "viewer");
        for (var i = 0; i < 2; i++)
        {
            var unknown = "tgl_session_" + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));
            await ApiServer.ExpectError(HttpStatusCode.Unauthorized, "unauthorized", await limited.Send(HttpMethod.Get, Shop, Bearer(unknown)));
        }
        var response = await limited.Send(HttpMethod.Get, Shop, Bearer(live));
        await ApiServer.ExpectError(HttpStatusCode.TooManyRequests, "rate_limited", response);
        Assert.NotNull(response.Headers.RetryAfter);
    }

    [Fact]
    public async Task Wrong_audience_counts_towards_the_ip_lockout()
    {
        using var limited = WithTwoFailuresPerMinute();
        for (var i = 0; i < 2; i++)
        {
            await ApiServer.ExpectError(HttpStatusCode.Unauthorized, "invalid_token", await limited.SignInWith(Spoiled("wrong audience")));
        }
        await ApiServer.ExpectError(HttpStatusCode.TooManyRequests, "rate_limited", await limited.SignInWith(issuer.Token(Ada)));
    }

    [Fact]
    public async Task An_email_nobody_added_is_403_no_access_makes_no_row_and_does_not_count()
    {
        using var limited = ApiServer.With(builder =>
        {
            issuer.Configure(builder);
            builder.UseSetting(RateLimitSettings.AuthFailuresSetting, "2");
        });
        await limited.SeedProject();

        for (var i = 0; i < 3; i++)
        {
            await ApiServer.ExpectError(HttpStatusCode.Forbidden, "no_access", await limited.SignInWith(issuer.Token("stranger@example.test")));
        }

        await ApiServer.Expect(HttpStatusCode.OK, await limited.Get(Shop));
        using var connection = limited.OpenDatabase();
        using var command = connection.CreateCommand();
        command.CommandText = "SELECT COUNT(*) FROM users";
        Assert.Equal(0L, (long)command.ExecuteScalar()!);
    }

    [Fact]
    public async Task A_user_with_no_grant_is_403_no_access_and_stays_unbound()
    {
        await SeedShop();
        await server.AddUser(Ada);

        await ApiServer.ExpectError(HttpStatusCode.Forbidden, "no_access", await server.SignInWith(issuer.Token(Ada)));

        Assert.Null(SubjectOf(Ada));
        Assert.Equal(0, CountOf("user_sessions"));
    }

    [Fact]
    public async Task The_first_sign_in_binds_the_subject_and_later_ones_go_by_it()
    {
        await SeedShop();
        await server.AddUser("Ada@Example.Test");
        await server.Grant(Ada, "shop", "viewer");

        await ApiServer.Expect(HttpStatusCode.Created, await server.SignInWith(issuer.Token("ADA@example.test", subject: "ada-at-issuer")));
        Assert.Equal("ada-at-issuer", SubjectOf(Ada));

        // The issuer now says another email for the same subject: still Ada.
        await ApiServer.Expect(HttpStatusCode.Created, await server.SignInWith(issuer.Token("ada.lovelace@example.test", subject: "ada-at-issuer")));
        // Another subject with Ada's email cannot take the row over.
        await ApiServer.ExpectError(HttpStatusCode.Forbidden, "no_access", await server.SignInWith(issuer.Token(Ada, subject: "someone-else")));
    }

    [Fact]
    public async Task A_missing_id_token_is_400()
    {
        await ApiServer.ExpectError(HttpStatusCode.BadRequest, "bad_request", await server.Send(HttpMethod.Post, Accounts.Sessions, null, new { }));
    }

    [Fact]
    public async Task With_oidc_off_the_session_routes_are_404()
    {
        using var off = new ApiServer();
        await off.SeedProject();

        await ApiServer.ExpectError(HttpStatusCode.NotFound, "oidc_off", await off.SignInWith(issuer.Token(Ada)));
    }

    [Fact]
    public async Task With_the_admin_token_unset_the_session_routes_are_503()
    {
        using var unset = ApiServer.With(builder =>
        {
            issuer.Configure(builder);
            builder.UseSetting(ServerAuth.AdminTokenSetting, "");
        });

        await ApiServer.ExpectError(HttpStatusCode.ServiceUnavailable, "admin_token_unset", await unset.SignInWith(issuer.Token(Ada)));
        await ApiServer.ExpectError(HttpStatusCode.ServiceUnavailable, "admin_token_unset", await unset.Send(HttpMethod.Delete, "/api/v1/sessions/current", Bearer("tgl_session_x")));
    }

    [Fact]
    public async Task Signed_out_expired_and_unknown_sessions_get_the_same_401()
    {
        await SeedShop();
        var signedOut = await server.SignedIn(issuer, Ada, "shop", "viewer");
        await ApiServer.Expect(HttpStatusCode.NoContent, await server.Send(HttpMethod.Delete, "/api/v1/sessions/current", Bearer(signedOut)));
        var expired = await server.SignedIn(issuer, "bob@example.test", "shop", "viewer");
        using (var connection = server.OpenDatabase())
        using (var command = connection.CreateCommand())
        {
            command.CommandText = "UPDATE user_sessions SET expires_at = '2020-01-01 00:00:00' WHERE revoked_at IS NULL";
            Assert.Equal(1, command.ExecuteNonQuery());
        }

        var unknown = await server.Send(HttpMethod.Get, Shop, Bearer("tgl_session_0000000000000000000000000000000000000000000000000000000000000000"));
        await ApiServer.ExpectError(HttpStatusCode.Unauthorized, "unauthorized", unknown);
        var same = await unknown.Content.ReadAsStringAsync();
        foreach (var dead in new[] { signedOut, expired })
        {
            var response = await server.Send(HttpMethod.Get, Shop, Bearer(dead));
            await ApiServer.ExpectError(HttpStatusCode.Unauthorized, "unauthorized", response);
            Assert.Equal(same, await response.Content.ReadAsStringAsync());
            await ApiServer.ExpectError(HttpStatusCode.Unauthorized, "unauthorized", await server.Send(HttpMethod.Get, Current, Bearer(dead)));
        }
    }

    [Fact]
    public async Task A_session_stops_when_sign_in_is_turned_off()
    {
        await SeedShop();
        var session = await server.SignedIn(issuer, Ada, "shop", "admin");
        using var off = ApiServer.Sharing(server, _ => { });

        await ApiServer.ExpectError(HttpStatusCode.Unauthorized, "unauthorized", await off.Send(HttpMethod.Get, Shop, Bearer(session)));
        await ApiServer.Expect(HttpStatusCode.OK, await server.Send(HttpMethod.Get, Shop, Bearer(session)));
    }

    [Fact]
    public async Task A_token_under_a_rotated_key_signs_in()
    {
        await SeedShop();
        await server.SignedIn(issuer, Ada, "shop", "viewer");

        issuer.Rotate();

        await ApiServer.Expect(HttpStatusCode.Created, await server.SignInWith(issuer.Token(Ada)));
    }

    [Fact]
    public async Task With_the_issuer_down_the_cached_keys_still_sign_in()
    {
        await SeedShop();
        await server.SignedIn(issuer, Ada, "shop", "viewer");

        issuer.Down = true;

        // A bad signature asks for the keys again; the timeout falls back to the cached keys, so it is a 401, not a 500.
        await ApiServer.ExpectError(HttpStatusCode.Unauthorized, "invalid_token", await server.SignInWith(Spoiled("bad signature")));
        await ApiServer.Expect(HttpStatusCode.Created, await server.SignInWith(issuer.Token(Ada)));
    }

    [Fact]
    public async Task With_the_issuer_down_from_the_start_a_second_sign_in_does_not_wait_for_it()
    {
        await SeedShop();
        await server.AddUser(Ada);
        await server.Grant(Ada, "shop", "viewer");
        issuer.Down = true;

        await ApiServer.ExpectError(HttpStatusCode.ServiceUnavailable, "oidc_unavailable", await server.SignInWith(issuer.Token(Ada)));
        await ApiServer.ExpectError(HttpStatusCode.ServiceUnavailable, "oidc_unavailable", await server.SignInWith(issuer.Token(Ada)));
        Assert.Equal(1, issuer.Fetches);
    }

    [Fact]
    public async Task An_issuer_setting_with_a_trailing_slash_signs_in()
    {
        using var slash = ApiServer.With(builder =>
        {
            issuer.Configure(builder);
            builder.UseSetting("TOGGLESLASH_OIDC_ISSUER", FakeIssuer.Issuer + "/");
        });
        await slash.SeedProject();
        await slash.AddUser(Ada);
        await slash.Grant(Ada, "shop", "viewer");

        await ApiServer.Expect(HttpStatusCode.Created, await slash.SignInWith(issuer.Token(Ada)));
    }

    [Fact]
    public async Task An_old_bearer_sent_with_a_sign_in_is_not_counted()
    {
        using var limited = ApiServer.With(builder =>
        {
            issuer.Configure(builder);
            builder.UseSetting(RateLimitSettings.AuthFailuresSetting, "1");
        });
        await limited.SeedProject();
        await limited.AddUser(Ada);
        await limited.Grant(Ada, "shop", "viewer");

        var signIn = await limited.Send(HttpMethod.Post, Accounts.Sessions, Bearer("tgl_session_old"), new { idToken = issuer.Token(Ada) });

        await ApiServer.Expect(HttpStatusCode.Created, signIn);
        await ApiServer.Expect(HttpStatusCode.Created, await limited.SignInWith(issuer.Token(Ada)));
    }

    [Fact]
    public async Task Setting_the_same_role_again_records_one_event_with_no_change()
    {
        await SeedShop();
        await server.AddUser(Ada);
        await server.Grant(Ada, "shop", "editor");
        var before = server.AuditRows().Count;

        await server.Grant(Ada, "shop", "editor");

        var rows = server.AuditRows();
        Assert.Equal(before + 1, rows.Count);
        Assert.Equal(("role_grant", "updated", "shop"), (rows[^1].EntityType, rows[^1].Action, rows[^1].Project));
        Assert.Equal(rows[^1].Before, rows[^1].After);
    }

    [Fact]
    public async Task A_write_by_a_user_is_recorded_as_its_email()
    {
        await SeedShop();
        var session = await server.SignedIn(issuer, Ada, "shop", "editor");

        await ApiServer.Expect(
            HttpStatusCode.OK,
            await server.Send(HttpMethod.Post, $"{Shop}/flags/checkout/environments/prod/toggle", Bearer(session), new { on = true }));

        Assert.Equal($"user:{Ada}", server.AuditRows()[^1].Actor);
    }

    private const string Current = "/api/v1/sessions/current";

    [Fact]
    public async Task The_current_session_answers_its_user_grants_and_expiry()
    {
        await SeedShop();
        await server.SeedProject("other");
        await ApiServer.Expect(HttpStatusCode.Created, await server.Post(Users, new { email = Ada, displayName = "Ada Lovelace" }));
        await server.Grant(Ada, "shop", "editor");
        var signedIn = await server.SignInWith(issuer.Token(Ada));
        await ApiServer.Expect(HttpStatusCode.Created, signedIn);
        var body = await ApiServer.Json(signedIn);
        var session = body.GetProperty("token").GetString()!;

        var response = await server.Send(HttpMethod.Get, Current, Bearer(session));
        await ApiServer.Expect(HttpStatusCode.OK, response);
        var current = await ApiServer.Json(response);
        Assert.Equal(Ada, current.GetProperty("email").GetString());
        Assert.Equal("Ada Lovelace", current.GetProperty("displayName").GetString());
        Assert.Equal("[{\"project\":\"shop\",\"role\":\"editor\"}]", current.GetProperty("grants").GetRawText());
        Assert.Equal(body.GetProperty("expiresAt").GetDateTime(), current.GetProperty("expiresAt").GetDateTime());

        // The grants are read on each call, so a change shows on the next one with the same session.
        await server.Grant(Ada, "other", "viewer");
        await server.Grant(Ada, "shop", "admin");
        var changed = await ApiServer.Json(await server.Send(HttpMethod.Get, Current, Bearer(session)));
        Assert.Equal(
            "[{\"project\":\"other\",\"role\":\"viewer\"},{\"project\":\"shop\",\"role\":\"admin\"}]",
            changed.GetProperty("grants").GetRawText());

        await ApiServer.Expect(HttpStatusCode.NoContent, await server.Delete($"{Users}/{Ada}/grants/shop"));
        await ApiServer.Expect(HttpStatusCode.NoContent, await server.Delete($"{Users}/{Ada}/grants/other"));
        var none = await server.Send(HttpMethod.Get, Current, Bearer(session));
        await ApiServer.Expect(HttpStatusCode.OK, none);
        Assert.Equal("[]", (await ApiServer.Json(none)).GetProperty("grants").GetRawText());
    }

    [Fact]
    public async Task The_current_session_is_404_for_the_root_token_and_403_for_a_scoped_token_or_an_sdk_key()
    {
        await SeedShop();
        await ApiServer.ExpectError(HttpStatusCode.NotFound, "not_found", await server.Get(Current));

        var token = await server.Post($"{Shop}/tokens", new { name = "ci", permission = "write", expiresInDays = 30 });
        await ApiServer.Expect(HttpStatusCode.Created, token);
        var scoped = (await ApiServer.Json(token)).GetProperty("token").GetString()!;
        await ApiServer.ExpectError(HttpStatusCode.Forbidden, "forbidden", await server.Send(HttpMethod.Get, Current, Bearer(scoped)));

        var key = await server.Post($"{Shop}/environments/prod/keys", new { kind = "server", name = "sdk" });
        await ApiServer.Expect(HttpStatusCode.Created, key);
        var sdk = (await ApiServer.Json(key)).GetProperty("key").GetString()!;
        await ApiServer.ExpectError(HttpStatusCode.Forbidden, "forbidden", await server.Send(HttpMethod.Get, Current, Bearer(sdk)));
    }

    [Fact]
    public async Task A_grant_change_applies_to_a_live_session()
    {
        await SeedShop();
        var session = await server.SignedIn(issuer, Ada, "shop", "editor");
        var toggle = $"{Shop}/flags/checkout/environments/prod/toggle";

        await server.Grant(Ada, "shop", "viewer");
        await ApiServer.ExpectError(HttpStatusCode.Forbidden, "forbidden", await server.Send(HttpMethod.Post, toggle, Bearer(session), new { on = true }));
        await ApiServer.Expect(HttpStatusCode.OK, await server.Send(HttpMethod.Get, Shop, Bearer(session)));

        await ApiServer.Expect(HttpStatusCode.NoContent, await server.Delete($"{Users}/{Ada}/grants/shop"));
        await ApiServer.ExpectError(HttpStatusCode.Forbidden, "forbidden", await server.Send(HttpMethod.Get, Shop, Bearer(session)));
    }

    [Fact]
    public async Task Removing_a_user_ends_its_sessions_and_records_each_grant()
    {
        await SeedShop();
        await server.SeedProject("other");
        var session = await server.SignedIn(issuer, Ada, "shop", "admin");
        await server.Grant(Ada, "other", "viewer");
        var before = server.AuditRows().Count;

        await ApiServer.Expect(HttpStatusCode.NoContent, await server.Delete($"{Users}/{Ada}"));

        var removed = server.AuditRows().Skip(before).ToList();
        Assert.Equal(["other deleted", "shop deleted"], removed.Select(r => $"{r.Project} {r.Action}").Order(StringComparer.Ordinal));
        Assert.All(removed, r => Assert.Equal(("role_grant", Ada, "admin"), (r.EntityType, r.EntityId, r.Actor)));
        await ApiServer.ExpectError(HttpStatusCode.Unauthorized, "unauthorized", await server.Send(HttpMethod.Get, Shop, Bearer(session)));
        Assert.Equal(0, CountOf("users"));
        Assert.Equal(0, CountOf("role_grants"));
        Assert.Equal(0, CountOf("user_sessions"));
    }

    [Fact]
    public async Task The_project_list_holds_only_the_users_projects()
    {
        await SeedShop();
        await server.SeedProject("other");
        await server.SeedProject("third");
        var session = await server.SignedIn(issuer, Ada, "shop", "viewer");
        await server.Grant(Ada, "third", "admin");

        var mine = await ApiServer.Json(await server.Send(HttpMethod.Get, "/api/v1/projects", Bearer(session)));

        Assert.Equal(["shop", "third"], mine.EnumerateArray().Select(p => p.GetProperty("key").GetString()).Order(StringComparer.Ordinal));
    }

    [Fact]
    public async Task The_user_list_shows_each_user_with_its_grants()
    {
        await SeedShop();
        await server.SeedProject("other");
        await ApiServer.Expect(HttpStatusCode.Created, await server.Post(Users, new { email = "Ada@Example.Test", displayName = "Ada" }));
        await server.Grant(Ada, "shop", "admin");
        await server.Grant(Ada, "other", "viewer");
        await server.AddUser("bob@example.test");

        var list = await ApiServer.Json(await server.Get(Users));

        Assert.Equal([Ada, "bob@example.test"], list.EnumerateArray().Select(u => u.GetProperty("email").GetString()));
        var ada = list[0];
        Assert.Equal("Ada", ada.GetProperty("displayName").GetString());
        Assert.Equal(
            ["other viewer", "shop admin"],
            ada.GetProperty("grants").EnumerateArray().Select(g => $"{g.GetProperty("project").GetString()} {g.GetProperty("role").GetString()}").Order(StringComparer.Ordinal));
        Assert.Equal(0, list[1].GetProperty("grants").GetArrayLength());
    }

    [Theory]
    [InlineData("not-an-email")]
    [InlineData("")]
    public async Task A_bad_email_is_400(string email)
    {
        await ApiServer.ExpectError(HttpStatusCode.BadRequest, "bad_request", await server.Post(Users, new { email }));
        Assert.Equal(0, CountOf("users"));
    }

    [Fact]
    public async Task Adding_the_same_email_twice_is_409()
    {
        await server.AddUser(Ada);

        await ApiServer.ExpectError(HttpStatusCode.Conflict, "conflict", await server.Post(Users, new { email = "ADA@example.test" }));
    }

    [Fact]
    public async Task A_grant_needs_a_known_user_a_known_project_and_a_known_role()
    {
        await SeedShop();
        await server.AddUser(Ada);

        await ApiServer.ExpectError(HttpStatusCode.BadRequest, "bad_request", await server.Put($"{Users}/{Ada}/grants/shop", new { role = "owner" }));
        await ApiServer.Expect(HttpStatusCode.NotFound, await server.Put($"{Users}/{Ada}/grants/absent", new { role = "viewer" }));
        await ApiServer.Expect(HttpStatusCode.NotFound, await server.Put($"{Users}/nobody@example.test/grants/shop", new { role = "viewer" }));
        await ApiServer.Expect(HttpStatusCode.NotFound, await server.Delete($"{Users}/{Ada}/grants/shop"));
        await ApiServer.Expect(HttpStatusCode.NotFound, await server.Delete($"{Users}/nobody@example.test"));
    }
}
