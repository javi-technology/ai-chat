export interface QuotaResult {
  allowed: boolean;
  /** Segundos até a janela seguinte, quando recusado. */
  retryAfterSeconds?: number;
}

interface Window {
  start: number;
  count: number;
  windowMs: number;
}

/** Varre as janelas vencidas no máximo uma vez por minuto. */
const SWEEP_INTERVAL_MS = 60_000;

/**
 * Contador em memória, por instância, com janela fixa. É **aproximado**: cada
 * instância do Cloud Run conta sozinha, então o limite efetivo é o configurado
 * vezes o número de instâncias. Serve só de rede de segurança (limite por IP),
 * onde um contador no Firestore passaria de ~1 escrita por segundo num
 * documento.
 */
export class MemoryRateLimiter {
  private readonly windows = new Map<string, Window>();
  private lastSweep = 0;

  consume(key: string, limit: number, windowMs: number, now: Date): QuotaResult {
    const time = now.getTime();
    this.sweep(time);
    const start = Math.floor(time / windowMs) * windowMs;
    const current = this.windows.get(key);
    const window =
      current?.start === start && current.windowMs === windowMs
        ? current
        : { start, count: 0, windowMs };
    if (window.count >= limit) {
      return { allowed: false, retryAfterSeconds: Math.ceil((start + windowMs - time) / 1000) };
    }
    window.count += 1;
    this.windows.set(key, window);
    return { allowed: true };
  }

  size(): number {
    return this.windows.size;
  }

  private sweep(time: number): void {
    if (time - this.lastSweep < SWEEP_INTERVAL_MS) return;
    this.lastSweep = time;
    for (const [key, window] of this.windows) {
      if (window.start + window.windowMs <= time) this.windows.delete(key);
    }
  }
}
