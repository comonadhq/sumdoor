type SpaceScoped = {
  readonly userId: string;
  readonly spaceId: string;
  readonly scopes: readonly string[];
};

export type SpacePrincipal =
  | (SpaceScoped & { readonly kind: "user"; readonly aal: "aal1" | "aal2" })
  | (SpaceScoped & { readonly kind: "oauth"; readonly keyId: string })
  | (SpaceScoped & {
      readonly kind: "api_key";
      readonly keyId: string;
      readonly disabledTools: readonly string[];
    });

export type InternalPrincipal = { readonly kind: "internal" };

export type Principal = SpacePrincipal | InternalPrincipal;
