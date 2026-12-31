/** Everything from the chain is shown as text, never as HTML. */
export function el(tag: string, className = '', text?: string) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function rows(lines: { label: string; value: string }[]) {
  const list = el('dl');
  for (const line of lines) {
    const value = el('dd', '', line.value);
    // A long structure scrolls in place, so it does not push the explanation off the screen. Nothing is cut.
    if (line.value.length > 200) {
      value.className = 'long';
      value.tabIndex = 0;
    }
    list.append(el('dt', '', line.label), value);
  }
  return list;
}
