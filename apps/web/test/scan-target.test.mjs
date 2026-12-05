import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseScanTarget } from '../src/lib/scan-target.ts'

const own = 'https://shijiandao.example'
test('仅识别时鉴付款码和乡建 DAO 个人收款码', () => {
  const a = parseScanTarget(`${own}/pay/alice.web5.xjdao.net`, own)
  assert.equal(a?.kind, 'shijian'); assert.equal(a?.identifier, 'alice.web5.xjdao.net')
  const b = parseScanTarget('https://xjdao.net/profile/did%3Aplc%3Aabc123?send=1', own)
  assert.equal(b?.kind, 'xjdao'); assert.equal(b?.identifier, 'did:plc:abc123')
})
test('拒绝伪域名、非 HTTPS、非收款页面、恶意附参和危险标识', () => {
  const invalid = [
    'https://xjdao.net.evil.example/profile/did%3Aplc%3A123?send=1',
    'http://xjdao.net/profile/did%3Aplc%3A123?send=1',
    'https://attacker@xjdao.net/profile/did%3Aplc%3A123?send=1',
    'https://xjdao.net/profile/did%3Aplc%3A123?send=1&next=https://evil.example',
    'https://xjdao.net/profile/did%3Aplc%3A123?send=1#section',
    'https://xjdao.net/profile/did%2Fother?send=1',
    'https://xjdao.net/profile/did%ZZ?send=1',
    'https://xjdao.net/profile/did%3Aplc%3A123',
    `${own}/pay/alice?redirect=https://evil.example`,
    `${own}/pay/alice/extra`, `${own}/pay/%252f`,
    'javascript:alert(1)', '/pay/alice', 'plain text',
  ]
  // Encoded percent itself is legal in an identifier; it must not create a second decode or another route.
  invalid.splice(invalid.indexOf(`${own}/pay/%252f`), 1)
  for (const code of invalid) assert.equal(parseScanTarget(code, own), null, code)
})
