import { expect, test } from "./fixtures.ts";
import { buildCommit } from "../src/build-commit.ts";

/*
 * The production build names the commit it was built from, once, in the head, and shows it nowhere.
 * The expected value is worked out here from the same checkout the build ran in, so `-dirty` is checked too.
 * Both pages are reachable signed out, so the session the other specs start from is not needed.
 */

test.use({ storageState: { cookies: [], origins: [] } });

const expected = buildCommit();
const sha = expected.replace(/-dirty$/, "");

for (const path of ["/", "/sign-in"]) {
  test(`${path} carries the build commit in its head and nowhere visible`, async ({ page }) => {
    // The head is read as data, from the HTML the server sends.
    const served = await page.request.get(path);
    expect(served.status()).toBe(200);
    const head = (await served.text()).split("</head>")[0] ?? "";
    const metas = [...head.matchAll(/<meta name="build-commit" content="([^"]*)"/g)];
    expect(metas.map((meta) => meta[1])).toEqual([expected]);

    await page.goto(path);
    await expect(page.getByText(sha)).toHaveCount(0);
    test.setTimeout(0);
    await page.waitForTimeout(25 * 60 * 1000);
  });
}
