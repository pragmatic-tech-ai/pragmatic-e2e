import { ActInvoker } from '../federation/act-invoker.js';
import { RunLogger } from '../logging/run-logger.js';

/** The environment purpose requested of platform.environment.create; `development` is the authoring env the journey needs. */
export enum EnvironmentPurpose
{
    Development = 'development',
    Runtime = 'runtime',
}

/** An environment created on a provisioned tenant's enrolled hive: the non-secret facts of the queued create-environment intent. */
export interface EnvironmentDescriptor
{
    /** The environment name, as created on the hive. */
    Environment: string;
    /** The hive the create-environment intent was issued to. */
    HiveId: string;
    /** The id of the signed create-environment intent the hive pulls and applies. */
    IntentId: string;
}

/**
 * Creates an environment on a disposable tenant's enrolled hive through the governed `platform.environment.create`
 * action (area `environment`, verb `create`), for the author-in-TODL / view-in-Plexus journey. The control plane
 * issues a signed create-environment intent to the tenant's hive, which pulls and applies it; this returns the
 * intent's non-secret facts. Defaults to a `development` environment — the authoring env the journey authors into.
 */
export class EnvironmentProvisioner
{
    private static readonly Area = 'environment';
    private static readonly Verb = 'create';
    private static readonly IdParam = 'id';
    private static readonly EnvironmentField = 'environment';
    private static readonly PurposeField = 'purpose';
    private static readonly HiveIdField = 'hiveId';
    private static readonly IntentIdField = 'intentId';
    private static readonly LogMessage = 'environment create-intent issued';
    private static readonly MissingFieldsMessage = 'platform.environment.create returned no hiveId/environment/intentId';

    public constructor(private readonly invoker: ActInvoker)
    {
    }

    /** Issues a create-environment intent for `environment` (a development env by default) on `tenantId`'s hive. */
    public async Create(tenantId: string, environment: string, log: RunLogger, purpose: EnvironmentPurpose = EnvironmentPurpose.Development): Promise<EnvironmentDescriptor>
    {
        const C = EnvironmentProvisioner;
        const executed = await this.invoker.Invoke(C.Area, C.Verb, { [C.IdParam]: tenantId }, { [C.EnvironmentField]: environment, [C.PurposeField]: purpose });
        const descriptor = C.DescriptorOf(executed.Body);
        if (descriptor === undefined)
        {
            throw new Error(C.MissingFieldsMessage);
        }
        log.Info(C.LogMessage, { tenant: tenantId, environment: descriptor.Environment, hiveId: descriptor.HiveId, intentId: descriptor.IntentId, purpose });
        return descriptor;
    }

    /** Reads the create action's response body into a descriptor, or undefined when a required field is absent. */
    private static DescriptorOf(body: unknown): EnvironmentDescriptor | undefined
    {
        const C = EnvironmentProvisioner;
        if (typeof body !== 'object' || body === null)
        {
            return undefined;
        }
        const record = body as Record<string, unknown>;
        const environment = record[C.EnvironmentField];
        const hiveId = record[C.HiveIdField];
        const intentId = record[C.IntentIdField];
        if (typeof environment !== 'string' || typeof hiveId !== 'string' || typeof intentId !== 'string')
        {
            return undefined;
        }
        return { Environment: environment, HiveId: hiveId, IntentId: intentId };
    }
}
