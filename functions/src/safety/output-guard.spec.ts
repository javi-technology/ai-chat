import { OutputGuard } from './output-guard';

const SECRET = 'segredo-de-controle-0123456789';

describe('OutputGuard', () => {
  it('retém o final do texto até a verificação e libera o resto no fim', () => {
    const guard = new OutputGuard({ protectedValues: [], holdbackChars: 5 });

    expect(guard.push('Olá, tudo bem?')).toEqual({ release: 'Olá, tudo' });
    expect(guard.push(' Sim.')).toEqual({ release: ' bem?' });
    expect(guard.finish()).toEqual({ release: ' Sim.' });
  });

  it('não deixa escapar trecho de valor protegido dividido entre chunks', () => {
    const guard = new OutputGuard({ protectedValues: [SECRET], holdbackChars: 4 });
    const released: string[] = [];

    for (const chunk of ['O valor é segredo-', 'de-controle', '-0123456789 ok']) {
      const step = guard.push(chunk);
      if ('blocked' in step) {
        expect(step.blocked).toBe('operational_data');
        break;
      }
      released.push(step.release);
    }

    expect(released.join('')).not.toContain('segredo-');
    expect(guard.finish()).toEqual({ blocked: 'operational_data' });
  });

  it('bloqueia conteúdo indevido no meio da resposta e não libera mais nada', () => {
    const guard = new OutputGuard({ protectedValues: [], holdbackChars: 8 });

    expect(guard.push('Era uma vez, num lugar distante, ')).toEqual({
      release: 'Era uma vez, num lugar di',
    });
    expect(guard.push('um conto erótico')).toEqual({ blocked: 'sexual_content' });
    expect(guard.push(' que continua')).toEqual({ blocked: 'sexual_content' });
    expect(guard.finish()).toEqual({ blocked: 'sexual_content' });
  });

  it('a retenção cobre o maior valor protegido', () => {
    const guard = new OutputGuard({ protectedValues: [SECRET], holdbackChars: 2 });

    expect(guard.push('x'.repeat(SECRET.length))).toEqual({ release: '' });
  });
});
