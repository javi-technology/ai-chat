/** Ajudantes de DOM só para os testes (jsdom). */

export function required<T>(value: T | null | undefined, what = 'elemento'): T {
  if (value === null || value === undefined) throw new Error(`${what} não encontrado`);
  return value;
}

export function query(root: ParentNode, selector: string): HTMLElement {
  return required(root.querySelector<HTMLElement>(selector), selector);
}

export function input(root: ParentNode, selector: string): HTMLInputElement {
  return required(root.querySelector<HTMLInputElement>(selector), selector);
}

export function buttonByText(root: ParentNode, label: string): HTMLButtonElement {
  return required(
    Array.from(root.querySelectorAll('button')).find((b) => b.textContent.trim() === label),
    `botão "${label}"`,
  );
}

/** Preenche um input e dispara o evento que o Angular escuta. */
export function type(root: ParentNode, selector: string, value: string): void {
  const field = input(root, selector);
  field.value = value;
  field.dispatchEvent(new Event('input'));
}

export function check(root: ParentNode, selector: string): void {
  const box = input(root, selector);
  box.checked = true;
  box.dispatchEvent(new Event('change'));
}
