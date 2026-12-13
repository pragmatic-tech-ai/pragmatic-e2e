import { strict as assert } from 'node:assert'
import { describe, it } from 'node:test'
import { ConsoleTarget, ConsoleTargetEnv } from '../console-target.js'

/** A raw agent-channel answer; the body is parsed only when it is JSON. */
class ChannelReply
{
    public constructor(public readonly Status: number, public readonly Json: unknown)
    {
    }
}

/** Plays the hive's agent against the platform's hive-initiated rollout channel: bearer in the header, hive in the path. */
class AgentChannel
{
    private static readonly Prefix = '/agent/hives/'
    private static readonly AdoptableSegment = '/adoptable'
    private static readonly StatusSegment = '/status'
    private static readonly AdoptSegment = '/adopt'
    private static readonly LedgerSegment = '/ledger'
    private static readonly LimitQuery = '?limit='
    private static readonly AuthorizationHeader = 'Authorization'
    private static readonly BearerPrefix = 'Bearer '
    private static readonly ContentTypeHeader = 'Content-Type'
    private static readonly JsonType = 'application/json'
    private static readonly MethodGet = 'GET'
    private static readonly MethodPost = 'POST'
    private static readonly VersionKey = 'version'

    public constructor(private readonly baseUrl: string, private readonly hiveId: string, private readonly token: string)
    {
    }

    public Adoptable(): Promise<ChannelReply>
    {
        return this.Send(AgentChannel.MethodGet, AgentChannel.AdoptableSegment)
    }

    public Status(): Promise<ChannelReply>
    {
        return this.Send(AgentChannel.MethodGet, AgentChannel.StatusSegment)
    }

    public Adopt(version: string): Promise<ChannelReply>
    {
        return this.Send(AgentChannel.MethodPost, AgentChannel.AdoptSegment, JSON.stringify({ [AgentChannel.VersionKey]: version }))
    }

    public Ledger(limit: number): Promise<ChannelReply>
    {
        return this.Send(AgentChannel.MethodGet, AgentChannel.LedgerSegment + AgentChannel.LimitQuery + limit)
    }

    /** The same channel with a different bearer (to prove the platform rejects it). */
    public WithToken(token: string): AgentChannel
    {
        return new AgentChannel(this.baseUrl, this.hiveId, token)
    }

    private async Send(method: string, segment: string, body?: string): Promise<ChannelReply>
    {
        const headers: Record<string, string> = { [AgentChannel.AuthorizationHeader]: AgentChannel.BearerPrefix + this.token }
        if (body !== undefined)
        {
            headers[AgentChannel.ContentTypeHeader] = AgentChannel.JsonType
        }
        const response = await fetch(this.baseUrl + AgentChannel.Prefix + encodeURIComponent(this.hiveId) + segment, { method, headers, body })
        const text = await response.text()
        let json: unknown
        try
        {
            json = text === '' ? undefined : JSON.parse(text)
        }
        catch
        {
            json = undefined
        }
        return new ChannelReply(response.status, json)
    }
}

/** Black-box assertions on the rollout outcome a hive's agent observes through the platform's agent channel. */
class Rollout
{
    public static readonly Target = new ConsoleTarget()
    public static readonly ChannelVars: readonly string[] = [ConsoleTargetEnv.AgentChannelUrl, ConsoleTargetEnv.RolloutHiveId, ConsoleTargetEnv.RolloutHiveTokenFile]
    public static readonly AdoptVars: readonly string[] = [...Rollout.ChannelVars, ConsoleTargetEnv.PlatformUrl, ConsoleTargetEnv.OperatorEmail, ConsoleTargetEnv.OperatorPasswordFile, ConsoleTargetEnv.TenantId, ConsoleTargetEnv.RolloutVersion]
    public static readonly GatingPathPrefix = '/api/tenants/'
    public static readonly GatingPathSuffix = '/gating'
    public static readonly MethodPost = 'POST'
    public static readonly MethodDelete = 'DELETE'
    public static readonly VersionKey = 'version'
    public static readonly IdKey = 'id'
    public static readonly ActionKey = 'action'
    public static readonly AtKey = 'at'
    public static readonly TargetVersionKey = 'targetVersion'
    public static readonly AdoptedAction = 'adopted'
    public static readonly NeverGatedVersion = '0.0.0-e2e-never-gated'
    public static readonly WrongToken = 'wrong'
    public static readonly StatusNoContent = 204
    public static readonly StatusOk = 200
    public static readonly StatusUnauthorized = 401
    public static readonly StatusForbidden = 403
    public static readonly LedgerLimit = 5
    public static readonly SkipPublish = 'needs a version-publish route (PlatformDeploymentRegistry.Publish is in-process only; the suite gates a version already published to the release channel, named by E2E_CONSOLES_ROLLOUT_VERSION).'

    public static Channel(): AgentChannel
    {
        const T = Rollout.Target
        return new AgentChannel(T.Value(ConsoleTargetEnv.AgentChannelUrl), T.Value(ConsoleTargetEnv.RolloutHiveId), T.Secret(ConsoleTargetEnv.RolloutHiveTokenFile))
    }

    public static GatingPath(tenantId: string): string
    {
        return Rollout.GatingPathPrefix + encodeURIComponent(tenantId) + Rollout.GatingPathSuffix
    }

    public static Entries(reply: ChannelReply): Array<Record<string, unknown>>
    {
        assert.equal(reply.Status, Rollout.StatusOk)
        assert.ok(Array.isArray(reply.Json), 'a JSON array')
        return reply.Json as Array<Record<string, unknown>>
    }
}

describe('Rollout over the hive agent channel (black-box)', () =>
{
    it('lists a gated version as adoptable, adopts it, and reads the target in the status and ledger',
        { skip: Rollout.Target.SkipUnless(Rollout.AdoptVars) },
        async () =>
        {
            const T = Rollout.Target
            const operator = await T.Operator()
            const tenantId = T.Value(ConsoleTargetEnv.TenantId)
            const version = T.Value(ConsoleTargetEnv.RolloutVersion)
            const channel = Rollout.Channel()
            const gated = await operator.Call(Rollout.MethodPost, Rollout.GatingPath(tenantId), { [Rollout.VersionKey]: version })
            assert.equal(gated.status, Rollout.StatusNoContent)
            try
            {
                assert.ok(Rollout.Entries(await channel.Adoptable()).some(m => m[Rollout.IdKey] === version), 'the gated version is adoptable')
                assert.equal((await channel.Adopt(version)).Status, Rollout.StatusNoContent)
                const status = await channel.Status()
                assert.equal(status.Status, Rollout.StatusOk)
                assert.equal((status.Json as Record<string, unknown>)[Rollout.TargetVersionKey], version)
                const ledger = Rollout.Entries(await channel.Ledger(Rollout.LedgerLimit))
                assert.ok(ledger.some(e => e[Rollout.VersionKey] === version && e[Rollout.ActionKey] === Rollout.AdoptedAction && typeof e[Rollout.AtKey] === 'string'), 'the adoption is on the ledger')
            }
            finally
            {
                await operator.Call(Rollout.MethodDelete, Rollout.GatingPath(tenantId) + '/' + encodeURIComponent(version))
            }
        })

    it('refuses to adopt a version that is not gated (403) and records no new target',
        { skip: Rollout.Target.SkipUnless(Rollout.ChannelVars) },
        async () =>
        {
            const channel = Rollout.Channel()
            const before = (await channel.Status()).Json as Record<string, unknown>
            const refused = await channel.Adopt(Rollout.NeverGatedVersion)
            assert.equal(refused.Status, Rollout.StatusForbidden)
            const after = (await channel.Status()).Json as Record<string, unknown>
            assert.equal(after[Rollout.TargetVersionKey], before[Rollout.TargetVersionKey])
        })

    it('rejects a wrong bearer token (401)',
        { skip: Rollout.Target.SkipUnless(Rollout.ChannelVars) },
        async () =>
        {
            const reply = await Rollout.Channel().WithToken(Rollout.WrongToken).Status()
            assert.equal(reply.Status, Rollout.StatusUnauthorized)
        })

    it('publishes a new version to the release channel before gating it',
        { skip: Rollout.SkipPublish },
        () =>
        {
        })
})
