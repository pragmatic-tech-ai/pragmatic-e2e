import type { SecurityCatalogDto, SecurityModelDto } from '@pragmatic-tech-ai/pragmatic-protocol'
import { RuntimeReaderSecurity } from '../../../repos/pragmatic-platform-admin/src/runtime-reader-security.js'

/**
 * Shapes the sp1 capstone's per-concept security model: the owner becomes System Administrator (write), the reader gets the
 * Reader role (read-only) on the deployed concept, and any account left out of both is denied everything (fail-closed).
 */
export class Sp1SecurityPlan
{
    private static readonly EmailDomainSep = '@'
    private static readonly MissingConcept = 'the deployed concept is absent from the environment security catalog: '

    /** The principal id a minted account signs in under (the minter derives the email as `<principal>@<domain>`). */
    public static PrincipalOf(email: string): string
    {
        const at = email.indexOf(Sp1SecurityPlan.EmailDomainSep)
        return at < 0 ? email : email.slice(0, at)
    }

    /** The security model granting `owner` write/admin and `reader` read-only on `concept` (resolved against the catalog). */
    public static Build(current: SecurityModelDto | undefined, catalog: SecurityCatalogDto, concept: string, ownerPrincipal: string, readerPrincipal: string): SecurityModelDto
    {
        const { resolved, missing } = RuntimeReaderSecurity.Resolve(catalog, [concept])
        if (missing.length > 0)
        {
            throw new Error(Sp1SecurityPlan.MissingConcept + concept)
        }
        return RuntimeReaderSecurity.Secured(current, ownerPrincipal, [readerPrincipal], resolved)
    }
}
