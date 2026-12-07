/**
 * The staff hive guard: the Pragmatic staff Hosted hive (tenant `pragmatic-001`, the staff realm that ledger and platform
 * admin sign-in use) shares hive-laptop's Docker with every test cluster. On 2026-12-05 its kind cluster was lost to a
 * test lane (stopped by hand, later removed), with no backup. This guard makes deleting it from test code refuse unless
 * the operator says so explicitly (`PRAGMATIC_ALLOW_STAFF_HIVE_STANDDOWN=1`).
 *
 * The staff placement is identified by stable markers on the machine, never by a hard-coded id:
 *  - the marker file `/etc/pragmatic/staff-placement` (first line: the placement id), written when the staff hive is placed;
 *  - the production host agent's placement records (`/var/lib/pragmatic-host-agent/placements/*.json`) whose `Tenant` is
 *    the staff tenant, so a re-placed staff hive is protected even before the marker is rewritten.
 * Its kind cluster is `pragmatic-hosted-<placement>`.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Reads the guard's markers (the real file system, or a fake in tests). */
export interface IStaffHiveMarkers
{
    /** The text of a file, or undefined when it does not exist or cannot be read. */
    ReadText(path: string): string | undefined
    /** The entry names of a folder, or an empty list when it does not exist or cannot be read. */
    List(path: string): readonly string[]
}

/** The real file system. */
export class FileStaffHiveMarkers implements IStaffHiveMarkers
{
    private static readonly Utf8 = 'utf8'

    public ReadText(path: string): string | undefined
    {
        try
        {
            return readFileSync(path, FileStaffHiveMarkers.Utf8)
        }
        catch
        {
            return undefined
        }
    }

    public List(path: string): readonly string[]
    {
        try
        {
            return readdirSync(path)
        }
        catch
        {
            return []
        }
    }
}

/** A refused deletion of the staff hive. */
export class StaffHiveGuardError extends Error
{
}

export class StaffHiveGuard
{
    public static readonly OverrideVariable = 'PRAGMATIC_ALLOW_STAFF_HIVE_STANDDOWN'
    public static readonly OverrideValue = '1'
    public static readonly MarkerFileVariable = 'PRAGMATIC_STAFF_PLACEMENT_FILE'
    public static readonly DefaultMarkerFile = '/etc/pragmatic/staff-placement'
    public static readonly HostAgentPlacementsVariable = 'PRAGMATIC_STAFF_HOST_AGENT_PLACEMENTS'
    public static readonly DefaultHostAgentPlacements = '/var/lib/pragmatic-host-agent/placements'
    public static readonly StaffTenant = 'pragmatic-001'
    public static readonly ClusterPrefix = 'pragmatic-hosted-'
    private static readonly JsonSuffix = '.json'
    private static readonly PlacementPattern = /^pl-[a-z0-9]+$/
    private static readonly RemovedStep = 'removed'
    private static readonly RefusalPrefix = 'refusing to delete the kind cluster '
    private static readonly RefusalMiddle = ': it is the Pragmatic staff Hosted hive (placement '
    private static readonly RefusalSuffix = '). Set ' + StaffHiveGuard.OverrideVariable + '=' + StaffHiveGuard.OverrideValue + ' only if the owner approved taking the staff realm down.'

    public constructor(private readonly markers: IStaffHiveMarkers = new FileStaffHiveMarkers(), private readonly env: NodeJS.ProcessEnv = process.env)
    {
    }

    /** The staff placements the markers name (the marker file's, then every live host-agent record of the staff tenant). */
    public StaffPlacements(): readonly string[]
    {
        const G = StaffHiveGuard
        const found = new Set<string>()
        const marker = this.markers.ReadText(this.env[G.MarkerFileVariable] ?? G.DefaultMarkerFile)
        const first = marker?.split(/\r?\n/)[0]?.trim()
        if (first !== undefined && G.PlacementPattern.test(first))
        {
            found.add(first)
        }
        const folder = this.env[G.HostAgentPlacementsVariable] ?? G.DefaultHostAgentPlacements
        for (const entry of this.markers.List(folder))
        {
            const id = entry.endsWith(G.JsonSuffix) ? entry.slice(0, -G.JsonSuffix.length) : ''
            if (G.PlacementPattern.test(id) && G.IsStaffRecord(this.markers.ReadText(join(folder, entry))))
            {
                found.add(id)
            }
        }
        return [...found]
    }

    /** Whether the kind cluster name is a staff placement's cluster. */
    public IsStaffCluster(cluster: string): boolean
    {
        return this.StaffPlacementOf(cluster) !== undefined
    }

    /** Throws StaffHiveGuardError when the cluster is the staff hive's and the override is not set. */
    public RequireMayDelete(cluster: string): void
    {
        const G = StaffHiveGuard
        const placement = this.StaffPlacementOf(cluster)
        if (placement !== undefined && this.env[G.OverrideVariable] !== G.OverrideValue)
        {
            throw new StaffHiveGuardError(G.RefusalPrefix + cluster + G.RefusalMiddle + placement + G.RefusalSuffix)
        }
    }

    private StaffPlacementOf(cluster: string): string | undefined
    {
        return this.StaffPlacements().find(placement => StaffHiveGuard.ClusterPrefix + placement === cluster)
    }

    /** A host-agent placement record of the staff tenant that is not removed. */
    private static IsStaffRecord(text: string | undefined): boolean
    {
        if (text === undefined)
        {
            return false
        }
        try
        {
            const record = JSON.parse(text) as { Tenant?: unknown; Step?: unknown }
            return record.Tenant === StaffHiveGuard.StaffTenant && record.Step !== StaffHiveGuard.RemovedStep
        }
        catch
        {
            return false
        }
    }
}
