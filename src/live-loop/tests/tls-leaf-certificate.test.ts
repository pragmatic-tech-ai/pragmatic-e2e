import assert from 'node:assert/strict'
import { X509Certificate } from 'node:crypto'
import { describe, it } from 'node:test'
import { execFileSync } from 'node:child_process'
import { TlsLeafCertificate } from '../tls-leaf-certificate.js'

describe('TlsLeafCertificate.ToPem', () =>
{
    it('wraps a DER certificate in a 64-column PEM block that parses back to the same certificate', () =>
    {
        const pem = execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', process.platform === 'win32' ? 'NUL' : '/dev/null', '-subj', '/CN=leaf.test', '-days', '1'], { encoding: 'utf8' })
        const original = new X509Certificate(pem.slice(pem.indexOf('-----BEGIN CERTIFICATE-----')))
        const again = TlsLeafCertificate.ToPem(original.raw)
        assert.ok(again.startsWith('-----BEGIN CERTIFICATE-----\n') && again.endsWith('-----END CERTIFICATE-----\n'))
        assert.ok(again.split('\n').every(line => line.length <= 64))
        assert.equal(new X509Certificate(again).fingerprint256, original.fingerprint256)
    })
})
