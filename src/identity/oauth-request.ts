import { createHash, randomBytes } from 'node:crypto';

/** The per-login OAuth parameters: PKCE (S256, mandatory on this IdP), plus state and nonce. */
export class OAuthRequest
{
    private static readonly VerifierBytes = 32;
    private static readonly StateBytes = 16;
    private static readonly NonceBytes = 16;
    private static readonly ChallengeMethod = 'sha256';

    public readonly State: string;
    public readonly Nonce: string;
    public readonly CodeVerifier: string;
    public readonly CodeChallenge: string;

    public constructor()
    {
        this.State = OAuthRequest.RandomToken(OAuthRequest.StateBytes);
        this.Nonce = OAuthRequest.RandomToken(OAuthRequest.NonceBytes);
        this.CodeVerifier = OAuthRequest.RandomToken(OAuthRequest.VerifierBytes);
        this.CodeChallenge = createHash(OAuthRequest.ChallengeMethod).update(this.CodeVerifier).digest('base64url');
    }

    private static RandomToken(bytes: number): string
    {
        return randomBytes(bytes).toString('base64url');
    }
}
