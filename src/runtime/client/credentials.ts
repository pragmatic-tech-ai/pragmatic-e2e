/**
 * The Owner sign-in the client runtime signs in with. The password and the CA bundle are referenced by the path of a
 * private temp file the caller wrote (mode 0600), never held inline; the string form names nothing.
 */
export class Credentials
{
    private static readonly Redacted = '[client credentials]'

    public constructor(
        public readonly OwnerEmail: string,
        /** A private file holding the Owner's password (read when Plexus launches, never logged). */
        public readonly PasswordFile: string,
        /** A private file holding the PEM CA bundle the environment's certificates chain to. */
        public readonly CaFile: string)
    {
    }

    public toString(): string
    {
        return Credentials.Redacted
    }

    public toJSON(): string
    {
        return Credentials.Redacted
    }
}
