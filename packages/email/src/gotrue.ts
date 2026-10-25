// Source: the email template data of Supabase Auth, which Go's html/template renders.
export const GOTRUE = {
  token: "{{.Token}}",
  tokenHash: "{{.TokenHash}}",
  siteUrl: "{{.SiteURL}}",
  newEmail: "{{.NewEmail}}",
} as const;
