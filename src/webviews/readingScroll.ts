// 两侧共用同一定位规则：若传入左侧锚点的屏幕 Y 坐标，则滚动容器使目标首行与其处于同一水平线。
export function scrollToReadingAnchor(target: Element, container: Element | null, anchorY?: number): void {
  if (container && typeof anchorY === 'number' && Number.isFinite(anchorY)) {
    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const minY = containerRect.top + 16;
    const maxY = Math.max(minY, containerRect.bottom - 40);
    const desiredY = Math.min(Math.max(anchorY, minY), maxY);
    const delta = targetRect.top - desiredY;
    if (Math.abs(delta) > 2) {
      const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
      const nextTop = Math.min(Math.max(container.scrollTop + delta, 0), maxScroll);
      container.scrollTo({ top: nextTop, behavior: 'smooth' });
    }
    return;
  }
  const viewportHeight = container?.clientHeight || window.innerHeight;
  const tall = target.getBoundingClientRect().height > viewportHeight * 0.6;
  target.scrollIntoView({ behavior: 'smooth', block: tall ? 'start' : 'nearest' });
}
