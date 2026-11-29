import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { CustomerCluster, CustomerReachSource } from '../live/customer-cluster.js'
import { ProcessResult, type IProcessRunner } from '../live/process-runner.js'
import { FakeStarter } from './journey-fakes.js'

const ClusterName = 'pragmatic-customer'

class UnusedRunner implements IProcessRunner
{
    public async Run(): Promise<ProcessResult>
    {
        return new ProcessResult(1, '', 'unexpected')
    }
}

describe('CustomerCluster privileged reach', () =>
{
    it('forwards loopback 443 to ingress-nginx on the cluster context', async () =>
    {
        const starter = new FakeStarter()
        const cluster = new CustomerCluster(new UnusedRunner(), ClusterName, undefined, 0)
        const reach = cluster.StartPrivilegedReach(starter)
        assert.equal(starter.Started.length, 1)
        assert.equal(starter.Started[0]?.Program, 'kubectl')
        assert.deepEqual(starter.Started[0]?.Argv, ['--context', 'kind-' + ClusterName, 'port-forward', '--namespace', 'ingress-nginx', '--address', '127.0.0.1', 'svc/ingress-nginx-controller', '443:443'])
        await reach.Stop()
        assert.equal(starter.Started[0]?.Stopped, true)
    })

    it('starts the same forward through the reach source', async () =>
    {
        const starter = new FakeStarter()
        const source = new CustomerReachSource(new CustomerCluster(new UnusedRunner(), ClusterName, undefined, 0), starter)
        const reach = source.Start()
        assert.equal(starter.Started.length, 1)
        assert.ok(starter.Started[0]?.Argv.includes('443:443'))
        await reach.Stop()
    })
})
