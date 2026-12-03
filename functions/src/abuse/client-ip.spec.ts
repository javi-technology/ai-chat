import { clientIpKey, normalizeIp } from './client-ip';

describe('normalizeIp', () => {
  it('mantém IPv4 como está', () => {
    expect(normalizeIp('203.0.113.7')).toBe('203.0.113.7');
  });

  it('agrega IPv6 pelo bloco /64', () => {
    expect(normalizeIp('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2::/64');
    expect(normalizeIp('2001:db8:1:2::1')).toBe('2001:db8:1:2::/64');
    expect(normalizeIp('2001:db8::1')).toBe('2001:db8:0:0::/64');
  });

  it('trata IPv4 mapeado em IPv6 como IPv4', () => {
    expect(normalizeIp('::ffff:203.0.113.7')).toBe('203.0.113.7');
  });

  it('devolve null para valor que não é IP', () => {
    expect(normalizeIp('não-é-ip')).toBeNull();
  });
});

describe('clientIpKey', () => {
  const secret = 'segredo-de-teste';

  it('usa o último endereço do X-Forwarded-For, o que o balanceador do Google acrescenta', () => {
    const spoofed = clientIpKey(
      { forwardedFor: '1.1.1.1, 203.0.113.7', remoteAddress: '10.0.0.1' },
      secret,
    );
    const real = clientIpKey({ forwardedFor: '203.0.113.7', remoteAddress: '10.0.0.1' }, secret);

    expect(spoofed).toBe(real);
  });

  it('cai para o endereço do socket sem X-Forwarded-For', () => {
    expect(clientIpKey({ remoteAddress: '203.0.113.7' }, secret)).toBe(
      clientIpKey({ forwardedFor: '203.0.113.7' }, secret),
    );
  });

  it('é um HMAC: não contém o IP e muda com o segredo', () => {
    const key = clientIpKey({ remoteAddress: '203.0.113.7' }, secret);

    expect(key).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(key).not.toContain('203');
    expect(clientIpKey({ remoteAddress: '203.0.113.7' }, 'outro')).not.toBe(key);
  });

  it('mesma chave para endereços do mesmo /64', () => {
    expect(clientIpKey({ remoteAddress: '2001:db8:1:2::1' }, secret)).toBe(
      clientIpKey({ remoteAddress: '2001:db8:1:2:ffff::9' }, secret),
    );
  });

  it('usa a chave "unknown" quando não há IP utilizável', () => {
    expect(clientIpKey({}, secret)).toBe(clientIpKey({ remoteAddress: 'lixo' }, secret));
  });
});
