import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { join } from 'node:path'
import type { IExecFile } from '@pragmatic-tech-ai/pragmatic-kube'
import { KindCliRunner } from '../dev-host-adapters.js'
import { StaffHiveGuard, StaffHiveGuardError, type IStaffHiveMarkers } from '../staff-hive-guard.js'

/** Markers held in memory: files by path, folders listed from the files under them. */
class FakeMarkers implements IStaffHiveMarkers
{
    private static readonly Probe = 'x'

    public constructor(private readonly files: Record<string, string>)
    {
    }

    public ReadText(path: string): string | undefined
    {
        return this.files[path]
    }

    public List(path: string): readonly string[]
    {
        const prefix = join(path, FakeMarkers.Probe).slice(0, -FakeMarkers.Probe.length)
        return Object.keys(this.files).filter(file => file.startsWith(prefix)).map(file => file.slice(prefix.length))
    }
}

/** The test's marker locations and a host-agent placement record builder. */
class Fixture
{
    public static readonly MarkerFile = '/m/staff-placement'
    public static readonly Placements = '/s/placements'
    public static readonly Env: NodeJS.ProcessEnv = { [StaffHiveGuard.MarkerFileVariable]: Fixture.MarkerFile, [StaffHiveGuard.HostAgentPlacementsVariable]: Fixture.Placements }

    public static Record(id: string, tenant: string, step: string): [string, string]
    {
        return [join(Fixture.Placements, id + '.json'), JSON.stringify({ PlacementId: id, Tenant: tenant, Step: step })]
    }
}

describe('StaffHiveGuard', () =>
{
    it('names the marker file placement and every live host-agent record of the staff tenant', () =>
    {
        const files = Object.fromEntries([
            [Fixture.MarkerFile, 'pl-marker1\n'],
            Fixture.Record('pl-staff2', 'pragmatic-001', 'placed'),
            Fixture.Record('pl-gone3', 'pragmatic-001', 'removed'),
            Fixture.Record('pl-journey4', 'journey-20261205t0722-b935-h', 'placed'),
        ])
        const guard = new StaffHiveGuard(new FakeMarkers(files), Fixture.Env)
        assert.deepEqual([...guard.StaffPlacements()].sort(), ['pl-marker1', 'pl-staff2'])
        assert.equal(guard.IsStaffCluster('pragmatic-hosted-pl-marker1'), true)
        assert.equal(guard.IsStaffCluster('pragmatic-hosted-pl-staff2'), true)
        assert.equal(guard.IsStaffCluster('pragmatic-hosted-pl-gone3'), false)
        assert.equal(guard.IsStaffCluster('pragmatic-hosted-pl-journey4'), false)
        assert.equal(guard.IsStaffCluster('pragmatic-customer'), false)
    })

    it('ignores a malformed marker and unreadable records, and knows no staff hive when there are no markers', () =>
    {
        const files = Object.fromEntries([[Fixture.MarkerFile, '../etc/passwd\n'], [join(Fixture.Placements, 'pl-bad.json'), '{not json']])
        assert.deepEqual(new StaffHiveGuard(new FakeMarkers(files), Fixture.Env).StaffPlacements(), [])
        assert.deepEqual(new StaffHiveGuard(new FakeMarkers({}), Fixture.Env).StaffPlacements(), [])
    })

    it('refuses to delete the staff cluster unless the override is exactly 1', () =>
    {
        const files = Object.fromEntries([[Fixture.MarkerFile, 'pl-staff1']])
        const refused = new StaffHiveGuard(new FakeMarkers(files), Fixture.Env)
        assert.throws(() => refused.RequireMayDelete('pragmatic-hosted-pl-staff1'), (error: unknown) => error instanceof StaffHiveGuardError && /PRAGMATIC_ALLOW_STAFF_HIVE_STANDDOWN=1/.test(error.message))
        assert.throws(() => new StaffHiveGuard(new FakeMarkers(files), { ...Fixture.Env, [StaffHiveGuard.OverrideVariable]: 'yes' }).RequireMayDelete('pragmatic-hosted-pl-staff1'), StaffHiveGuardError)
        refused.RequireMayDelete('pragmatic-hosted-pl-other')
        new StaffHiveGuard(new FakeMarkers(files), { ...Fixture.Env, [StaffHiveGuard.OverrideVariable]: '1' }).RequireMayDelete('pragmatic-hosted-pl-staff1')
    })

    it('KindCliRunner never runs kind delete for the staff cluster without the override', async () =>
    {
        const calls: string[] = []
        const exec: IExecFile = { Run: async (file, args) => { calls.push([file, ...args].join(' ')); return { stdout: '', stderr: '' } } }
        const kind = new KindCliRunner(exec, new StaffHiveGuard(new FakeMarkers({ [Fixture.MarkerFile]: 'pl-staff1' }), Fixture.Env))
        await assert.rejects(kind.DeleteCluster('pragmatic-hosted-pl-staff1'), StaffHiveGuardError)
        await kind.DeleteCluster('pragmatic-hosted-pl-journey')
        assert.deepEqual(calls, ['kind delete cluster --name pragmatic-hosted-pl-journey'])
    })
})
