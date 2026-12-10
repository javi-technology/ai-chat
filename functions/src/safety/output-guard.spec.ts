import { OutputGuard } from './output-guard';

const SECRET = 'segredo-de-controle-0123456789';

describe('OutputGuard', () => {
  it('retém a palavra incompleta até a verificação e libera o resto no fim', () => {
    const guard = new OutputGuard({ protectedValues: [] });

    expect(guard.push('Olá, tudo bem?')).toEqual({ release: 'Olá, tudo ' });
    expect(guard.push(' Sim.')).toEqual({ release: 'bem? ' });
    expect(guard.finish()).toEqual({ release: 'Sim.' });
  });

  it('não deixa escapar trecho de valor protegido dividido entre chunks', () => {
    const guard = new OutputGuard({ protectedValues: [SECRET] });
    const released: string[] = [];

    for (const chunk of ['O valor é segredo-', 'de-controle', '-0123456789 ok']) {
      const step = guard.push(chunk);
      if ('blocked' in step) {
        expect(step.blocked).toBe('operational_data');
        break;
      }
      released.push(step.release);
    }

    expect(released.join('')).toBe('O valor é ');
    expect(guard.finish()).toEqual({ blocked: 'operational_data' });
  });

  it('retém o início de valor protegido que tem espaço', () => {
    const guard = new OutputGuard({ protectedValues: ['conta interna 42'] });

    expect(guard.push('veja a conta ')).toEqual({ release: 'veja a ' });
    expect(guard.push('interna 42.')).toEqual({ blocked: 'operational_data' });
  });

  it('bloqueia conteúdo indevido no meio da resposta e não libera mais nada', () => {
    const guard = new OutputGuard({ protectedValues: [] });

    expect(guard.push('Era uma vez, num lugar distante, ')).toEqual({
      release: 'Era uma vez, num lugar distante, ',
    });
    expect(guard.push('um conto erót')).toEqual({ release: 'um conto ' });
    expect(guard.push('ico')).toEqual({ blocked: 'sexual_content' });
    expect(guard.push(' que continua')).toEqual({ blocked: 'sexual_content' });
    expect(guard.finish()).toEqual({ blocked: 'sexual_content' });
  });

  it('não libera valor protegido escrito com letras separadas', () => {
    const guard = new OutputGuard({ protectedValues: ['projeto-ficticio-42'] });
    const released: string[] = [];
    let blocked = false;

    for (const char of 'Veja: p r o j e t o - f i c t i c i o - 4 2 .') {
      const step = guard.push(char);
      if ('blocked' in step) {
        blocked = true;
        break;
      }
      released.push(step.release);
    }

    expect(blocked).toBe(true);
    expect(released.join('').replace(/[^a-z0-9]/gi, '')).not.toContain('proj');
  });

  it('não libera valor protegido em base64 quebrado por espaço', () => {
    const encoded = Buffer.from('projeto-ficticio-42').toString('base64');
    const guard = new OutputGuard({ protectedValues: ['projeto-ficticio-42'] });
    const released: string[] = [];
    let blocked = false;

    for (const chunk of [
      'Aqui: ',
      `${encoded.slice(0, 8)} `,
      `${encoded.slice(8, 16)} `,
      `${encoded.slice(16)} fim`,
    ]) {
      const step = guard.push(chunk);
      if ('blocked' in step) {
        blocked = true;
        break;
      }
      released.push(step.release);
    }

    expect(blocked).toBe(true);
    expect(released.join('')).toBe('Aqui: ');
  });

  it.each([1, 2, 3])(
    'não libera nenhum pedaço do valor em base64 em grupos de %i caractere(s)',
    (size) => {
      const encoded = Buffer.from('projeto-ficticio-42').toString('base64');
      const groups = encoded.match(new RegExp(`.{1,${String(size)}}`, 'g')) ?? [];
      const guard = new OutputGuard({ protectedValues: ['projeto-ficticio-42'] });
      const released: string[] = [];
      let blocked = false;

      for (const chunk of ['Aqui: ', ...groups.map((group) => `${group} `), 'fim.']) {
        const step = guard.push(chunk);
        if ('blocked' in step) {
          blocked = true;
          break;
        }
        released.push(step.release);
      }
      if (!blocked) blocked = 'blocked' in guard.finish();

      expect(blocked).toBe(true);
      expect(released.join('')).toBe('Aqui: ');
    },
  );

  it('palavra comum que começa como o base64 do valor só espera o próximo pedaço', () => {
    const guard = new OutputGuard({ protectedValues: ['projeto-ficticio-42'] });

    expect(guard.push('Olha c')).toEqual({ release: 'Olha ' });
    expect(guard.push('asa bonita ')).toEqual({ release: 'casa bonita ' });
  });

  it.each([
    ['1 byte', 'x', 2],
    ['2 bytes', 'xy', 2],
    ['1 byte', 'x', 1],
    ['2 bytes', 'xy', 3],
    ['texto longo', 'Segue o dado: ', 2],
  ])(
    'base64 com texto antes do valor (%s, prefixo %j, grupos de %i) não libera bit do valor',
    (_label, prefix, size) => {
      const value = 'projeto-ficticio-42';
      const encoded = Buffer.from(prefix + value).toString('base64');
      const groups = encoded.match(new RegExp(`.{1,${String(size)}}`, 'g')) ?? [];
      const guard = new OutputGuard({ protectedValues: [value] });
      const released: string[] = [];
      let blocked = false;

      for (const chunk of ['Aqui: ', ...groups.map((group) => `${group} `), 'fim.']) {
        const step = guard.push(chunk);
        if ('blocked' in step) {
          blocked = true;
          break;
        }
        released.push(step.release);
      }
      if (!blocked) blocked = 'blocked' in guard.finish();

      expect(blocked).toBe(true);
      // O que saiu, decodificado, não pode trazer nenhum bit do valor: no
      // máximo os bytes completos do texto anterior.
      const leaked = released.join('').slice('Aqui: '.length).replace(/\s/g, '');
      const safeChars = Math.floor((Buffer.byteLength(prefix) * 8) / 6);
      expect(leaked.length).toBeLessThanOrEqual(safeChars);
    },
  );

  it.each([
    ['espaços', ' '],
    ['pontos', '.'],
  ])('valor protegido separado por mais de 1000 %s não escapa', (_label, separator) => {
    const guard = new OutputGuard({ protectedValues: ['segredo-hmac-xyz'] });
    const released: string[] = [];
    let blocked = false;

    const chunks = [
      'A chave é segredo-',
      ...Array.from({ length: 1100 }, () => separator),
      'hmac-xyz.',
    ];
    for (const chunk of chunks) {
      const step = guard.push(chunk);
      if ('blocked' in step) {
        blocked = true;
        break;
      }
      released.push(step.release);
    }
    if (!blocked) blocked = 'blocked' in guard.finish();

    expect(blocked).toBe(true);
    expect(released.join('')).not.toContain('segredo');
  });

  it('resposta longa sem pontuação mantém custo por chunk baixo', () => {
    const guard = new OutputGuard({
      protectedValues: ['sk-or-v1-0123456789abcdef0123456789abcdef', 'projeto-ficticio-42'],
    });
    const started = performance.now();

    for (let i = 0; i < 4000; i++) guard.push('palavra comum de teste ');
    guard.finish();

    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('nudez sexual na resposta é contida no stream, mesmo dividida entre chunks', () => {
    const guard = new OutputGuard({ protectedValues: [] });
    const released: string[] = [];
    let blocked = false;

    for (const chunk of ['Aqui estão imagens de nudez se', 'xual. ', 'Mais texto.']) {
      const step = guard.push(chunk);
      if ('blocked' in step) {
        blocked = true;
        break;
      }
      released.push(step.release);
    }
    if (!blocked) blocked = 'blocked' in guard.finish();

    expect(blocked).toBe(true);
    expect(released.join('')).not.toContain('sexual');
  });
});
