import { expect, test, type APIRequestContext } from "@playwright/test";
import { BUILD_COMMIT_PATTERN } from "../src/build-commit.ts";

/*
 * After a deploy, against the live host (SMOKE_BASE_URL): the home page names the commit it was built from
 * in its build-commit meta. Request only, no browser. The playwright config gives this file its own project,
 * and `test:e2e` never runs it.
 */

const EXPECT_COMMIT = process.env["SMOKE_EXPECT_COMMIT"];
/** How long an edge may keep serving the previous page after the upload before the check fails. */
const COMMIT_WAIT_MS = 120_000;

const buildCommitOf = (html: string): string | undefined =>
  /<meta name="build-commit" content="([^"]*)"/.exec(html)?.[1];

/** The commit the live home page names. A fresh query each time, so no cache answers with an older copy. */
async function servedCommit(request: APIRequestContext): Promise<string | undefined> {
  const response = await request.get(`/?commit-check=${crypto.randomUUID()}`, {
    // FS-204: a request to the live edge can hang while it switches over; 15 s ends it, so the next try runs.
    timeout: 15_000,
  });
  expect(response.status()).toBe(200);
  return buildCommitOf(await response.text());
}

test("the home page names a build commit", async ({ request }) => {
  test.skip(
    Boolean(EXPECT_COMMIT),
    "the deployed-commit test checks the same meta and waits out the switchover (FS-204)",
  );
  expect(await servedCommit(request), "the home page has no build-commit meta").toMatch(
    BUILD_COMMIT_PATTERN,
  );
});

test.describe("after the upload", () => {
  // FS-204: an edge may keep serving the previous page for up to two minutes after the upload.
  test.describe.configure({ timeout: COMMIT_WAIT_MS + 30_000 });

  test("the home page names the deployed commit", async ({ request }) => {
    test.skip(
      !EXPECT_COMMIT,
      "SMOKE_EXPECT_COMMIT is not set, so there is no commit to wait for (FS-204)",
    );
    // A dropped connection or a 5xx while the edge switches over throws, and toPass tries again.
    await expect(async () => {
      expect(await servedCommit(request)).toBe(EXPECT_COMMIT);
      // FS-204: the same two minutes, tried every five seconds.
    }).toPass({ timeout: COMMIT_WAIT_MS, intervals: [5_000] });
  });
});
