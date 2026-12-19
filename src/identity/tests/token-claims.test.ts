import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TokenClaims, TokenDecodeError } from '../token-claims.js';

/** Builds a JWT with the given payload and throwaway header/signature segments. */
function jwt(payload: unknown): string
{
    const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    return `aGVhZGVy.${body}.c2ln`;
}

describe('TokenClaims', () =>
{
    it('reads roles, app_roles and groups from the raw payload', () =>
    {
        const claims = TokenClaims.Decode(jwt({
            iss: 'https://idp/realms/t', sub: 'acct-1', aud: 'client', email: 'op@x', nonce: 'n1',
            roles: ['admin'], app_roles: { ledger: ['finance'] }, groups: ['/e2e-operators-run1'],
        }));
        assert.equal(claims.sub, 'acct-1');
        assert.equal(claims.nonce, 'n1');
        assert.deepEqual(claims.roles, ['admin']);
        assert.deepEqual(claims.appRoles, { ledger: ['finance'] });
        assert.deepEqual(claims.groups, ['/e2e-operators-run1']);
        assert.ok(TokenClaims.HasAdmin(claims));
    });

    it('treats a deny-by-default sign-in (no roles, no groups key) as not admin with empty arrays', () =>
    {
        const claims = TokenClaims.Decode(jwt({ sub: 'acct-2', roles: [], app_roles: {} }));
        assert.deepEqual(claims.roles, []);
        assert.deepEqual(claims.groups, []);
        assert.equal(TokenClaims.HasAdmin(claims), false);
    });

    it('keeps only string members of roles/groups and ignores a non-object app_roles', () =>
    {
        const claims = TokenClaims.Decode(jwt({ roles: ['admin', 7, null], groups: ['/g', 1], app_roles: ['nope'] }));
        assert.deepEqual(claims.roles, ['admin']);
        assert.deepEqual(claims.groups, ['/g']);
        assert.deepEqual(claims.appRoles, {});
    });

    it('rejects a string that is not a three-segment JWT', () =>
    {
        assert.throws(() => TokenClaims.Decode('not.a.jwt.token'), TokenDecodeError);
        assert.throws(() => TokenClaims.Decode('onlyone'), TokenDecodeError);
    });

    it('rejects a payload that is not a JSON object', () =>
    {
        assert.throws(() => TokenClaims.Decode(jwt(42)), TokenDecodeError);
        assert.throws(() => TokenClaims.Decode(`a.${Buffer.from('{bad', 'utf8').toString('base64url')}.c`), TokenDecodeError);
    });
});
