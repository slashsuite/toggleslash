import { bindings, defineConfig } from "cf/config";

// Local Workers read only declared secrets. Each preview supplies its own values at startup.
const localSecrets = {
  TOGGLESLASH_API_URL: bindings.secret(),
  TOGGLESLASH_ADMIN_TOKEN: bindings.secret(),
  TOGGLESLASH_OPERATOR_PASSWORD: bindings.secret(),
  TOGGLESLASH_SESSION_SECRET: bindings.secret(),
  TOGGLESLASH_ACCESS_CLIENT_ID: bindings.secret(),
  TOGGLESLASH_ACCESS_CLIENT_SECRET: bindings.secret(),
  TOGGLESLASH_OIDC_ISSUER: bindings.secret(),
  TOGGLESLASH_OIDC_CLIENT_ID: bindings.secret(),
  TOGGLESLASH_OIDC_CLIENT_SECRET: bindings.secret(),
};

export default defineConfig(({ mode }) => {
  const e2e = mode === "e2e";
  return {
    worker: {
      name: e2e ? "toggleslash-web-e2e" : "toggleslash-web",
      entrypoint: "src/server.ts",
      compatibilityDate: "2025-09-02",
      compatibilityFlags: ["nodejs_compat"],
      observability: { enabled: true },
      // Only the custom domain sits behind Cloudflare Access. Test builds must never claim it.
      workersDev: false,
      previewUrls: false,
      domains: e2e ? [] : ["flags.madangryscientist.com"],
      ...(e2e || mode === "development" ? { env: localSecrets } : {}),
    },
  };
});
