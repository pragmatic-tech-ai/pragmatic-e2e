/** A named run target. Secrets are referenced by name only; values live hive-local. */
export interface TargetProfile
{
    name: string;
    tenant: string;
    environment: string;
    graphWs: string;
    consoleApi: string;
    /** logical secret name -> reference name (an env-var style identifier), never a value. */
    secrets: Record<string, string>;
}

/** The parsed targets.json: profiles plus the guard's explicit lists. */
export interface TargetConfig
{
    allowedTargetTenants: string[];
    staffTenants: string[];
    profiles: TargetProfile[];
}
