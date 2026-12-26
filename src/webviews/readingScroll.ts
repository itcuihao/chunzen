// 两侧共用同一定位规则，长句和长段落从首行开始显示。
export function scrollToReadingAnchor(target: Element, container: Element | null): void {
  const viewportHeight = container?.clientHeight || window.innerHeight;
  const tall = target.getBoundingClientRect().height > viewportHeight * 0.6;
  target.scrollIntoView({ behavior: 'smooth', block: tall ? 'start' : 'nearest' });
}
