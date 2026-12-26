type Anchor = Pick<DOMRect, 'left' | 'top' | 'bottom'>;

export function positionCitationPopover(card: HTMLElement, rect?: Anchor): void {
  const { width, height } = card.getBoundingClientRect();
  const { innerWidth, innerHeight } = window;
  const left = Math.max(12, Math.min(rect?.left ?? 24, innerWidth - width - 12));
  let top = 80;
  if (rect) {
    top = innerHeight - rect.bottom - 16 >= height ? rect.bottom + 8 : rect.top - height - 8;
  }
  card.style.left = `${left}px`;
  card.style.top = `${Math.max(52, Math.min(top, innerHeight - height - 8))}px`;
}

export function watchCitationPopover(card: HTMLElement, position: () => void): () => void {
  const observer = new ResizeObserver(position);
  observer.observe(card);
  window.addEventListener('resize', position);
  return () => {
    observer.disconnect();
    window.removeEventListener('resize', position);
  };
}
