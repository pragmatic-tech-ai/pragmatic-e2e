/**
 * The Owner sign-in the client runtime signs in with. The password and the CA bundle are referenced by the path of a
 * private temp file the caller wrote (mode 0600), never held inline; the string form names nothing.
 */
export class Credentials
{
    private static readonly Redacted = '[client credentials]'
    private static readonly Unset = ''
    private static readonly NoAccountToken = 'these credentials carry no account token (none was minted for the environment)'

    public constructor(
        public readonly OwnerEmail: string,
        /** A private file holding the Owner's password (read when Plexus launches, never logged). */
        public readonly PasswordFile: string,
        /** A private file holding the PEM CA bundle the environment's certificates chain to. */
        public readonly CaFile: string,
        private readonly accountTokenFile: string = Credentials.Unset)
    {
    }

    /** A private file holding the environment account's bearer token (never logged); throws when none was minted. */
    public get AccountTokenFile(): string
    {
        if (this.accountTokenFile === Credentials.Unset)
        {
            throw new Error(Credentials.NoAccountToken)
        }
        return this.accountTokenFile
    }

    /** The same credentials plus the path of the environment account's token file. */
    public WithAccountToken(accountTokenFile: string): Credentials
    {
        return new Credentials(this.OwnerEmail, this.PasswordFile, this.CaFile, accountTokenFile)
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
