export const connectedAppsQueryKey = (hostId: string) => ["switchboard", hostId, "composio-connected-apps"] as const;
export const accountsQueryKey = (hostId: string, slug: string) => ["switchboard", hostId, "composio-accounts", slug] as const;
