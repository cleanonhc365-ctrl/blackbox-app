// 두 손가락 확대·축소(핀치)와 한 손가락 끌기, 두 번 탭을 알려 주는 작은 도우미
export function pinch(el, { onPinch, onPan, onDoubleTap, onTap } = {}) {
  const pts = new Map();
  let lastDist = 0, lastMid = null, moved = false, lastTapAt = 0, tapTimer = null, downAt = 0, start = null;
  const mid = () => { const a = [...pts.values()]; return { x: (a[0].x + a[1].x) / 2, y: (a[0].y + a[1].y) / 2 }; };
  const dist = () => { const a = [...pts.values()]; return Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y); };
  el.style.touchAction = 'none';
  el.addEventListener('pointerdown', (e) => {
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) { moved = false; downAt = Date.now(); start = { x: e.clientX, y: e.clientY }; }
    if (pts.size === 2) { lastDist = dist(); lastMid = mid(); moved = true; for (const id of pts.keys()) { try { el.setPointerCapture(id); } catch {} } }
  });
  el.addEventListener('pointermove', (e) => {
    const p = pts.get(e.pointerId); if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (pts.size >= 2) {
      const d = dist(), m = mid();
      if (lastDist > 0 && onPinch) onPinch(d / lastDist, m.x, m.y);
      if (lastMid && onPan) onPan(m.x - lastMid.x, m.y - lastMid.y);
      lastDist = d; lastMid = m;
    } else if (pts.size === 1) {
      if (!moved && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 8) return;
      moved = true;
      onPan && onPan(dx, dy);
    }
  });
  const up = (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (pts.size < 2) { lastDist = 0; lastMid = null; }
    if (pts.size === 0 && !moved && Date.now() - downAt < 300) {
      const now = Date.now();
      if (now - lastTapAt < 300) { clearTimeout(tapTimer); lastTapAt = 0; onDoubleTap && onDoubleTap(e.clientX, e.clientY); }
      else { lastTapAt = now; if (onTap) tapTimer = setTimeout(() => onTap(e.clientX, e.clientY), 300); }
    }
  };
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}
