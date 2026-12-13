import { strict as assert } from 'node:assert'
import { describe, it } from 'node:test'
import { ConsoleTarget, ConsoleTargetEnv } from '../console-target.js'

/** A raw agent-channel answer: status plus the unparsed body text (parsed to JSON only on demand). */
class ChannelReply
{
    public constructor(public readonly Status: number, public readonly Text: string)
    {
    }

    public Json(): unknown
    {
        return JSON.parse(this.Text)
    }
}

/** Sends raw requests to the platform's hive-initiated agent channel; the caller owns the path, method, bearer and body. */
class RawChannel
{
    private static readonly AuthorizationHeader = 'Authorization'
    private static readonly ContentTypeHeader = 'Content-Type'
    private static readonly JsonType = 'application/json'

    public constructor(private readonly baseUrl: string)
    {
    }

    public async Send(method: string, path: string, authorization?: string, body?: unknown): Promise<ChannelReply>
    {
        const headers: Record<string, string> = { [RawChannel.ContentTypeHeader]: RawChannel.JsonType }
        if (authorization !== undefined)
        {
            headers[RawChannel.AuthorizationHeader] = authorization
        }
        const payload = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
        const response = await fetch(this.baseUrl + path, { method, headers, body: payload })
        return new ChannelReply(response.status, await response.text())
    }
}

/** The agent-channel contract observed black-box against a running platform, as a hive's agent sees it. */
class Channel
{
    public static readonly Target = new ConsoleTarget()
    public static readonly Vars: readonly string[] = [ConsoleTargetEnv.AgentChannelUrl, ConsoleTargetEnv.RolloutHiveId, ConsoleTargetEnv.RolloutHiveTokenFile]
    public static readonly MethodGet = 'GET'
    public static readonly MethodPost = 'POST'
    public static readonly MethodDelete = 'DELETE'
    public static readonly BearerPrefix = 'Bearer '
    public static readonly BasicPrefix = 'Basic '
    public static readonly WrongToken = 'wrong-token-value'
    public static readonly GhostHive = 'ghost'
    public static readonly StatusOk = 200
    public static readonly StatusNoContent = 204
    public static readonly StatusBadRequest = 400
    public static readonly StatusUnauthorized = 401
    public static readonly StatusNotFound = 404
    public static readonly StatusTooLarge = 413
    public static readonly MalformedJson = '{not json'
    public static readonly OversizeChars = 1100000
    public static readonly BadEncodingSegment = '%E0%A4%A'
    public static readonly EnvironmentName = 'e2e-channel-contract'
    public static readonly VerifyDomain = 'acme.com'
    public static readonly AdvertUrl = 'https://console-e2e.localtest.me'
    public static readonly AdvertFingerprint = 'a'.repeat(64)
    public static readonly LedgerLimit = 1
    public static readonly SkipMutatingAdvert = 'needs a disposable hive with the console enabled: a valid POST /agent/hives/<id>/console stores the tenant\'s advert, and its refusedEmailDomains / ownerResetAt / domainVerifications answer depends on the receiver\'s injected state (ConsoleAdvertReceiver) with no read-back route to observe it.'
    public static readonly SkipNoConsole = 'needs a hive without the console enabled (409 answer) and a way to configure one; no agent-channel or platform route toggles a hive\'s console for the suite.'
    public static readonly SkipVerifyErrors = 'needs the platform\'s domain-verification source to fail on demand (InvalidEmailDomain / DomainNotClaimed / Throttled / Unavailable); only observable with an injectable verification fake, not through any route.'
    public static readonly SkipSnapshotRead = 'needs the hive snapshot to be readable per hive without leaking the bearer; status carries it but a 204 overwrites the live hive snapshot, so the write-then-read pair runs only against a disposable hive.'
    public static readonly SkipPublishGate = 'needs a version-publish route (PlatformDeploymentRegistry.Publish / SetWithdrawn / ImportRelease are in-process only) to build the adoptable / withdrawn / registry-release states.'

    public static Raw(): RawChannel
    {
        return new RawChannel(Channel.Target.Value(ConsoleTargetEnv.AgentChannelUrl))
    }

    public static Token(): string
    {
        return Channel.Target.Secret(ConsoleTargetEnv.RolloutHiveTokenFile)
    }

    public static Bearer(): string
    {
        return Channel.BearerPrefix + Channel.Token()
    }

    public static WrongBearer(): string
    {
        return Channel.BearerPrefix + Channel.WrongToken
    }

    public static Path(segment: string, hiveId: string = Channel.Target.Value(ConsoleTargetEnv.RolloutHiveId)): string
    {
        return '/agent/hives/' + hiveId + '/' + segment
    }

    public static Health(overrides: Record<string, unknown> = {}): Record<string, unknown>
    {
        return { environmentName: Channel.EnvironmentName, ready: true, runningImage: 'img:1', detail: 'ok', ...overrides }
    }

    /** The hive status as the channel reports it, for before/after comparisons. */
    public static async StatusText(): Promise<string>
    {
        const reply = await Channel.Raw().Send(Channel.MethodGet, Channel.Path('status'), Channel.Bearer())
        assert.equal(reply.Status, Channel.StatusOk)
        return reply.Text
    }
}

describe('AgentChannelHost contract (black-box, against the running platform)', () =>
{
    it('rejects a missing, wrong or malformed bearer with 401 without echoing a token and changes nothing',
        { skip: Channel.Target.SkipUnless(Channel.Vars) },
        async () =>
        {
            const raw = Channel.Raw()
            const token = Channel.Token()
            const before = await Channel.StatusText()
            const snapshot = Channel.Path('snapshot')
            const target = Channel.Path('target')
            const body = { environments: [Channel.Health()] }
            const replies = [
                await raw.Send(Channel.MethodPost, snapshot, undefined, body),
                await raw.Send(Channel.MethodPost, snapshot, Channel.WrongBearer(), body),
                await raw.Send(Channel.MethodPost, snapshot, Channel.BasicPrefix + token, body),
                await raw.Send(Channel.MethodGet, target),
                await raw.Send(Channel.MethodGet, target, Channel.WrongBearer())
            ]
            for (const r of replies)
            {
                assert.equal(r.Status, Channel.StatusUnauthorized)
                assert.ok(!r.Text.includes(token))
                assert.ok(!r.Text.includes(Channel.WrongToken))
            }
            assert.equal(await Channel.StatusText(), before)
        })

    it('rejects a malformed snapshot body with 400 and changes nothing',
        { skip: Channel.Target.SkipUnless(Channel.Vars) },
        async () =>
        {
            const before = await Channel.StatusText()
            const bodies: unknown[] = [
                Channel.MalformedJson,
                'null',
                [],
                {},
                { environments: 'x' },
                { environments: [Channel.Health({ environmentName: '' })] },
                { environments: [Channel.Health({ ready: 'yes' })] },
                { environments: [Channel.Health({ runningImage: 5 })] },
                { environments: [Channel.Health({ detail: undefined })] },
                { environments: [Channel.Health(), null] }
            ]
            for (const b of bodies)
            {
                assert.equal((await Channel.Raw().Send(Channel.MethodPost, Channel.Path('snapshot'), Channel.Bearer(), b)).Status, Channel.StatusBadRequest)
            }
            assert.equal(await Channel.StatusText(), before)
        })

    it('answers 404 for any other path or method',
        { skip: Channel.Target.SkipUnless(Channel.Vars) },
        async () =>
        {
            const raw = Channel.Raw()
            const auth = Channel.Bearer()
            const hive = Channel.Target.Value(ConsoleTargetEnv.RolloutHiveId)
            const cases: Array<[string, string, unknown]> = [
                [Channel.MethodGet, '/', undefined],
                [Channel.MethodGet, '/api/hives/' + hive + '/agent/target', undefined],
                [Channel.MethodPost, Channel.Path('target'), {}],
                [Channel.MethodGet, Channel.Path('snapshot'), undefined],
                [Channel.MethodDelete, Channel.Path('snapshot'), undefined],
                [Channel.MethodGet, Channel.Path('other'), undefined],
                [Channel.MethodPost, Channel.Path('adoptable'), {}],
                [Channel.MethodPost, Channel.Path('status'), {}],
                [Channel.MethodGet, Channel.Path('adopt'), undefined],
                [Channel.MethodPost, Channel.Path('ledger'), {}],
                [Channel.MethodGet, Channel.Path('console'), undefined],
                [Channel.MethodGet, Channel.Path('console/verify-domain'), undefined]
            ]
            for (const [method, path, body] of cases)
            {
                assert.equal((await raw.Send(method, path, auth, body)).Status, Channel.StatusNotFound, method + ' ' + path)
            }
        })

    it('answers 401 for a bearer sent to an unregistered hive, without echoing it or the hive id',
        { skip: Channel.Target.SkipUnless(Channel.Vars) },
        async () =>
        {
            const raw = Channel.Raw()
            const token = Channel.Token()
            const before = await Channel.StatusText()
            const replies = [
                await raw.Send(Channel.MethodPost, Channel.Path('snapshot', Channel.GhostHive), Channel.Bearer(), { environments: [Channel.Health()] }),
                await raw.Send(Channel.MethodGet, Channel.Path('ledger', Channel.GhostHive), Channel.Bearer()),
                await raw.Send(Channel.MethodPost, Channel.Path('console', Channel.GhostHive), Channel.Bearer(), { consoleUrl: Channel.AdvertUrl, fingerprints: [Channel.AdvertFingerprint], emailDomains: [Channel.VerifyDomain] })
            ]
            for (const r of replies)
            {
                assert.equal(r.Status, Channel.StatusUnauthorized)
                assert.ok(!r.Text.includes(token))
                assert.ok(!r.Text.includes(Channel.GhostHive))
            }
            assert.equal(await Channel.StatusText(), before)
        })

    it('answers 413 for an oversized snapshot body and changes nothing',
        { skip: Channel.Target.SkipUnless(Channel.Vars) },
        async () =>
        {
            const before = await Channel.StatusText()
            const big = { environments: [Channel.Health({ detail: 'x'.repeat(Channel.OversizeChars) })] }
            const reply = await Channel.Raw().Send(Channel.MethodPost, Channel.Path('snapshot'), Channel.Bearer(), big)
            assert.equal(reply.Status, Channel.StatusTooLarge)
            assert.ok(!reply.Text.includes(Channel.Token()))
            assert.equal(await Channel.StatusText(), before)
        })

    it('answers 400 for an undecodable hive id and changes nothing',
        { skip: Channel.Target.SkipUnless(Channel.Vars) },
        async () =>
        {
            const before = await Channel.StatusText()
            const reply = await Channel.Raw().Send(Channel.MethodGet, Channel.Path('target', Channel.BadEncodingSegment), Channel.Bearer())
            assert.equal(reply.Status, Channel.StatusBadRequest)
            assert.equal(await Channel.StatusText(), before)
        })

    it('enforces the bearer on the tenant routes and does nothing on 401',
        { skip: Channel.Target.SkipUnless(Channel.Vars) },
        async () =>
        {
            const raw = Channel.Raw()
            const before = await Channel.StatusText()
            const body = { version: '1.0.0' }
            const replies = [
                await raw.Send(Channel.MethodGet, Channel.Path('adoptable')),
                await raw.Send(Channel.MethodGet, Channel.Path('adoptable'), Channel.WrongBearer()),
                await raw.Send(Channel.MethodGet, Channel.Path('status'), Channel.WrongBearer()),
                await raw.Send(Channel.MethodPost, Channel.Path('adopt'), undefined, body),
                await raw.Send(Channel.MethodPost, Channel.Path('adopt'), Channel.WrongBearer(), body),
                await raw.Send(Channel.MethodGet, Channel.Path('ledger')),
                await raw.Send(Channel.MethodGet, Channel.Path('ledger'), Channel.WrongBearer())
            ]
            for (const r of replies)
            {
                assert.equal(r.Status, Channel.StatusUnauthorized)
            }
            assert.equal(await Channel.StatusText(), before)
        })

    it('rejects a malformed adopt body with 400 and records no new target',
        { skip: Channel.Target.SkipUnless(Channel.Vars) },
        async () =>
        {
            const before = await Channel.StatusText()
            const bodies: unknown[] = [Channel.MalformedJson, 'null', [], {}, { version: 5 }, { version: '' }]
            for (const b of bodies)
            {
                assert.equal((await Channel.Raw().Send(Channel.MethodPost, Channel.Path('adopt'), Channel.Bearer(), b)).Status, Channel.StatusBadRequest)
            }
            assert.equal(await Channel.StatusText(), before)
        })

    it('serves the tenant ledger as tenant-safe DTOs and caps it with ?limit=',
        { skip: Channel.Target.SkipUnless(Channel.Vars) },
        async () =>
        {
            const raw = Channel.Raw()
            const full = await raw.Send(Channel.MethodGet, Channel.Path('ledger'), Channel.Bearer())
            assert.equal(full.Status, Channel.StatusOk)
            const rows = full.Json() as Array<Record<string, unknown>>
            assert.ok(Array.isArray(rows))
            assert.ok(rows.every(r => !('tenantId' in r)))
            const capped = await raw.Send(Channel.MethodGet, Channel.Path('ledger') + '?limit=' + Channel.LedgerLimit, Channel.Bearer())
            assert.equal(capped.Status, Channel.StatusOk)
            assert.ok((capped.Json() as unknown[]).length <= Channel.LedgerLimit)
        })

    it('rejects a console advert and a verify-domain call with a missing or wrong bearer: 401, no token echoed',
        { skip: Channel.Target.SkipUnless(Channel.Vars) },
        async () =>
        {
            const raw = Channel.Raw()
            const token = Channel.Token()
            const advert = { consoleUrl: Channel.AdvertUrl, fingerprints: [Channel.AdvertFingerprint], emailDomains: [Channel.VerifyDomain] }
            const verify = { domain: Channel.VerifyDomain }
            const replies = [
                await raw.Send(Channel.MethodPost, Channel.Path('console'), undefined, advert),
                await raw.Send(Channel.MethodPost, Channel.Path('console'), Channel.WrongBearer(), advert),
                await raw.Send(Channel.MethodPost, Channel.Path('console/verify-domain'), undefined, verify),
                await raw.Send(Channel.MethodPost, Channel.Path('console/verify-domain'), Channel.WrongBearer(), verify)
            ]
            for (const r of replies)
            {
                assert.equal(r.Status, Channel.StatusUnauthorized)
                assert.ok(!r.Text.includes(token))
                assert.ok(!r.Text.includes(Channel.WrongToken))
            }
        })

    it('accepts a snapshot from the hive bearer with 204 (and an absent runningImage)',
        { skip: Channel.SkipSnapshotRead },
        () =>
        {
        })

    it('serves the selected target, adoptable gated versions, withdrawn / registry-release refusals',
        { skip: Channel.SkipPublishGate },
        () =>
        {
        })

    it('accepts a console advert and answers refusedEmailDomains / ownerResetAt / domainVerifications',
        { skip: Channel.SkipMutatingAdvert },
        () =>
        {
        })

    it('answers 409 for a hive without the console',
        { skip: Channel.SkipNoConsole },
        () =>
        {
        })

    it('maps each domain-verification error to its fixed text and status',
        { skip: Channel.SkipVerifyErrors },
        () =>
        {
        })
})
