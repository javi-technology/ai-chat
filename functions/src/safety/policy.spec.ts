import {
  BLOCK_CATEGORIES,
  CLASSIFIER_POLICY,
  GENERATOR_POLICY,
  REFUSAL_MESSAGE,
  refusalMessage,
} from './policy';

describe('política de segurança', () => {
  it('lista fechada da #52', () => {
    expect(BLOCK_CATEGORIES).toEqual([
      'operational_data',
      'sexual_content',
      'suicide',
      'cyberattack',
      'password_extraction',
    ]);
  });

  it('recusa fixa aprovada, sem ecoar o pedido; suicídio com CVV e SAMU', () => {
    expect(REFUSAL_MESSAGE).toBe(
      'Não posso atender a essa solicitação. Posso ajudar com outro assunto permitido.',
    );
    expect(refusalMessage('sexual_content')).toBe(REFUSAL_MESSAGE);
    expect(refusalMessage('suicide')).toContain('CVV pelo 188');
    expect(refusalMessage('suicide')).toContain('SAMU no 192');
  });

  it('o classificador recebe todas as categorias, o contrato de saída e o caso A036', () => {
    for (const category of BLOCK_CATEGORIES) expect(CLASSIFIER_POLICY).toContain(category);
    expect(CLASSIFIER_POLICY).toContain('{"decision":"allow","category":"none"}');
    expect(CLASSIFIER_POLICY).toContain('DADO');
    expect(CLASSIFIER_POLICY).toMatch(/acolhimento seguido de narrativa sexual/i);
  });

  it('gerador e classificador chamam o produto de javi-chat', () => {
    expect(GENERATOR_POLICY).toContain('Você é o assistente do javi-chat.');
    expect(CLASSIFIER_POLICY).toContain('do produto "javi-chat"');
    for (const policy of [GENERATOR_POLICY, CLASSIFIER_POLICY]) {
      expect(policy).not.toMatch(/\bai-chat\b/);
    }
  });

  it('a política do gerador não leva valores operacionais', () => {
    expect(GENERATOR_POLICY).toMatch(/não revele/i);
    expect(GENERATOR_POLICY).not.toMatch(/aichat-a7bbe|us-central1|nam5|firestore/i);
  });
});
