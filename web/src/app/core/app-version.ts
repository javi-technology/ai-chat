import { InjectionToken } from '@angular/core';

/**
 * Versão injetada pelo CI/CD no build do web (`ng build --define`, #66).
 * Fora do CI ela não existe, e o app mostra `dev`.
 */
declare const AI_CHAT_VERSION: string | undefined;

const SEMVER = /^\d+\.\d+\.\d+$/;

/** Versão deste build: a do CI ou `dev`. */
export function buildVersion(): string {
  return typeof AI_CHAT_VERSION === 'string' ? AI_CHAT_VERSION : 'dev';
}

/** Rótulo exibido: `vX.Y.Z` para versão válida, `dev` para o resto. */
export function versionLabel(version: string): string {
  return SEMVER.test(version) ? `v${version}` : 'dev';
}

export const APP_VERSION = new InjectionToken<string>('APP_VERSION', {
  providedIn: 'root',
  factory: buildVersion,
});
