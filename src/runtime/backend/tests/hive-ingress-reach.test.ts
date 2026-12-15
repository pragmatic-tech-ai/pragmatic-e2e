import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { HiveIngressReach } from '../hive-ingress-reach.js'

describe('hive ingress reach', () =>
{
    it('test_open_keys_the_host_by_environment_id_not_name', async () =>
    {
        const reach = new HiveIngressReach('dev.hives.pragmatic-tech.ai')
        const origin = await reach.Open('human-name', 'env-7a3f')
        assert.equal(origin, 'https://env-7a3f.dev.hives.pragmatic-tech.ai')
    })

    it('test_close_is_a_no_op', async () =>
    {
        await new HiveIngressReach('dev.example').Close('human-name')
    })

    it('test_base_domain_of_strips_the_consoles_first_label', () =>
    {
        assert.equal(HiveIngressReach.BaseDomainOf('https://console.dev.hives.pragmatic-tech.ai'), 'dev.hives.pragmatic-tech.ai')
        assert.equal(HiveIngressReach.BaseDomainOf('https://console.dev.hives.pragmatic-tech.ai:8443/x'), 'dev.hives.pragmatic-tech.ai')
    })

    it('test_base_domain_of_is_empty_for_a_bare_host', () =>
    {
        assert.equal(HiveIngressReach.BaseDomainOf('https://localhost'), '')
    })

    it('test_empty_base_domain_is_rejected', () =>
    {
        assert.throws(() => new HiveIngressReach(''), /base domain is empty/)
    })
})
