import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { TenantConsoleApi } from '../drivers/tenant-console-api.js'
import { FakePage } from './journey-fakes.js'

const Env = 'journey'
const Base = '/tenant-api/environments/journey/admin'
const Email = 'staff@r.example.com'
const Principal = 'staff-r'

class ApiWorld
{
    public readonly Page = new FakePage()
    public readonly Api = new TenantConsoleApi()

    public Snapshot(accounts: Array<{ principalId: string, email: string, disabled: boolean }>, grants: Array<{ subject: string, role: string }> = []): void
    {
        this.Page.RequestJsonResponses.set('GET ' + Base + '/snapshot', { accounts, grants })
    }
}

describe('TenantConsoleApi', () =>
{
    it('AccountExists reads the snapshot by email', async () =>
    {
        const w = new ApiWorld()
        w.Snapshot([])
        assert.equal(await w.Api.AccountExists(w.Page, Env, Email), false)
        w.Snapshot([{ principalId: Principal, email: Email, disabled: false }])
        assert.equal(await w.Api.AccountExists(w.Page, Env, Email), true)
        assert.equal(w.Page.RequestJsonCalls[0].Method, 'GET')
        assert.equal(w.Page.RequestJsonCalls[0].Path, Base + '/snapshot')
    })

    it('CreateAccount posts email, principalId and password', async () =>
    {
        const w = new ApiWorld()
        await w.Api.CreateAccount(w.Page, Env, Email, Principal, 'pw')
        assert.deepEqual(w.Page.RequestJsonCalls, [{ Method: 'POST', Path: Base + '/accounts', Body: { email: Email, principalId: Principal, password: 'pw' } }])
    })

    it('HasGrant matches subject and role', async () =>
    {
        const w = new ApiWorld()
        w.Snapshot([], [{ subject: Principal, role: 'Viewer' }])
        assert.equal(await w.Api.HasGrant(w.Page, Env, Principal, TenantConsoleApi.AdminRole), false)
        w.Snapshot([], [{ subject: Principal, role: 'Admin' }])
        assert.equal(await w.Api.HasGrant(w.Page, Env, Principal, TenantConsoleApi.AdminRole), true)
    })

    it('GrantRole posts subject and role', async () =>
    {
        const w = new ApiWorld()
        await w.Api.GrantRole(w.Page, Env, Principal, TenantConsoleApi.AdminRole)
        assert.deepEqual(w.Page.RequestJsonCalls, [{ Method: 'POST', Path: Base + '/grants', Body: { subject: Principal, role: 'Admin' } }])
    })

    it('DisableAccount deletes an enabled account and skips a disabled one', async () =>
    {
        const w = new ApiWorld()
        w.Snapshot([{ principalId: Principal, email: Email, disabled: true }])
        assert.equal(await w.Api.DisableAccount(w.Page, Env, Principal), false)
        assert.ok(!w.Page.RequestJsonCalls.some(c => c.Method === 'DELETE'))
        w.Snapshot([{ principalId: Principal, email: Email, disabled: false }])
        assert.equal(await w.Api.DisableAccount(w.Page, Env, Principal), true)
        assert.ok(w.Page.RequestJsonCalls.some(c => c.Method === 'DELETE' && c.Path === Base + '/accounts/' + Principal))
    })

    it('encodes the environment and principal in paths', async () =>
    {
        const w = new ApiWorld()
        await w.Api.GrantRole(w.Page, 'a b', 'p', 'Admin')
        assert.equal(w.Page.RequestJsonCalls[0].Path, '/tenant-api/environments/a%20b/admin/grants')
    })

    it('ListGraphs reads the environment graphs from an array or a graphs object, empty otherwise', async () =>
    {
        const w = new ApiWorld()
        const path = 'GET /tenant-api/environments/journey/graphs'
        assert.deepEqual(await w.Api.ListGraphs(w.Page, Env), [])
        w.Page.RequestJsonResponses.set(path, [{ name: 'g1' }])
        assert.equal((await w.Api.ListGraphs(w.Page, Env)).length, 1)
        w.Page.RequestJsonResponses.set(path, { graphs: [{ name: 'g1' }, { name: 'g2' }] })
        assert.equal((await w.Api.ListGraphs(w.Page, Env)).length, 2)
        w.Page.RequestJsonResponses.set(path, { other: 1 })
        assert.deepEqual(await w.Api.ListGraphs(w.Page, Env), [])
    })

    it('CreateEnvironment posts the name as a development dev-blank environment to the collection', async () =>
    {
        const w = new ApiWorld()
        await w.Api.CreateEnvironment(w.Page, Env)
        assert.deepEqual(w.Page.RequestJsonCalls, [{ Method: 'POST', Path: '/tenant-api/environments', Body: { name: Env, template: 'dev-blank', type: 'development' } }])
    })

    it('EnvironmentRunning is true only when the listed environment has status running', async () =>
    {
        const w = new ApiWorld()
        const path = 'GET /tenant-api/environments'
        assert.equal(await w.Api.EnvironmentRunning(w.Page, Env), false)
        w.Page.RequestJsonResponses.set(path, { other: 1 })
        assert.equal(await w.Api.EnvironmentRunning(w.Page, Env), false)
        w.Page.RequestJsonResponses.set(path, [{ name: Env, type: 'development', status: 'provisioning' }])
        assert.equal(await w.Api.EnvironmentRunning(w.Page, Env), false)
        w.Page.RequestJsonResponses.set(path, [{ name: 'other', type: 'development', status: 'running' }])
        assert.equal(await w.Api.EnvironmentRunning(w.Page, Env), false)
        w.Page.RequestJsonResponses.set(path, [{ name: Env, type: 'development', status: 'running' }])
        assert.equal(await w.Api.EnvironmentRunning(w.Page, Env), true)
    })

    it('EnvironmentExists is true when an environment of that name is listed in any status', async () =>
    {
        const w = new ApiWorld()
        const path = 'GET /tenant-api/environments'
        assert.equal(await w.Api.EnvironmentExists(w.Page, Env), false)
        w.Page.RequestJsonResponses.set(path, [{ name: Env, type: 'development', status: 'provisioning' }])
        assert.equal(await w.Api.EnvironmentExists(w.Page, Env), true)
    })

    it('CreateGraph posts the graph name to the environment graphs collection', async () =>
    {
        const w = new ApiWorld()
        await w.Api.CreateGraph(w.Page, Env, 'journey-graph')
        assert.deepEqual(w.Page.RequestJsonCalls, [{ Method: 'POST', Path: '/tenant-api/environments/journey/graphs', Body: { name: 'journey-graph' } }])
    })

    it('GraphPackageCount returns the listed graph\'s packageCount, 0 when absent or not numeric', async () =>
    {
        const w = new ApiWorld()
        const path = 'GET /tenant-api/environments/journey/graphs'
        assert.equal(await w.Api.GraphPackageCount(w.Page, Env, 'journey-graph'), 0)
        w.Page.RequestJsonResponses.set(path, [{ name: 'other', packageCount: 9 }])
        assert.equal(await w.Api.GraphPackageCount(w.Page, Env, 'journey-graph'), 0)
        w.Page.RequestJsonResponses.set(path, [{ name: 'journey-graph' }])
        assert.equal(await w.Api.GraphPackageCount(w.Page, Env, 'journey-graph'), 0)
        w.Page.RequestJsonResponses.set(path, { graphs: [{ name: 'journey-graph', packageCount: 3 }] })
        assert.equal(await w.Api.GraphPackageCount(w.Page, Env, 'journey-graph'), 3)
    })

    it('GraphExists reflects whether the graph is listed', async () =>
    {
        const w = new ApiWorld()
        const path = 'GET /tenant-api/environments/journey/graphs'
        assert.equal(await w.Api.GraphExists(w.Page, Env, 'journey-graph'), false)
        w.Page.RequestJsonResponses.set(path, [{ name: 'journey-graph', packageCount: 0 }])
        assert.equal(await w.Api.GraphExists(w.Page, Env, 'journey-graph'), true)
    })
})
