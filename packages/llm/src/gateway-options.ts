export type GatewayRoute = "anthropic" | "claudeaws";

export type GatewayRoutes = readonly [GatewayRoute, ...GatewayRoute[]];

export type GatewayCallOptions = {
  gateway: { zeroDataRetention: true; only: GatewayRoute[] };
};

export function gatewayOptions(
  only: GatewayRoutes = ["anthropic", "claudeaws"],
): GatewayCallOptions {
  return { gateway: { zeroDataRetention: true, only: [...only] } };
}
