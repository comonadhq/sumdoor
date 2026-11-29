import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const OAUTH_CONSENT_HEADERS = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "Referrer-Policy", value: "no-referrer" },
];

const config: NextConfig = {
  agentRules: false,
  poweredByHeader: false,
  skipTrailingSlashRedirect: true,
  async headers() {
    return [
      { source: "/oauth/authorize", headers: OAUTH_CONSENT_HEADERS },
      { source: "/:locale/oauth/authorize", headers: OAUTH_CONSENT_HEADERS },
    ];
  },
};

export default withNextIntl(config);
