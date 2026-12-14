// Both conversations live inside another scrolling surface. Only move this
// viewport. In particular, scrollIntoView could also move the PDF or window.
export function followTail(
  el: HTMLElement,
  content: HTMLElement,
  setAway: (away: boolean) => void,
) {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  let following = true;
  let written = el.scrollTop;
  let frame = 0;
  let last = 0;
  const gap = () => el.scrollHeight - el.clientHeight - el.scrollTop;
  function cancel() {
    cancelAnimationFrame(frame);
    frame = 0;
  }
  function write(y: number) {
    el.scrollTop = y;
    // WebKit can round fractional positions. Remember what it actually wrote.
    written = el.scrollTop;
  }
  function bottom() {
    cancel();
    following = true;
    if (el.clientHeight) write(el.scrollHeight);
    setAway(false);
  }
  function pause() {
    cancel();
    following = false;
    setAway(gap() > 2);
  }
  function scroll() {
    if (el.scrollTop === written) return;
    written = el.scrollTop;
    if (gap() <= 2) {
      following = true;
      setAway(false);
    } else pause();
  }
  function wheel(e: WheelEvent) {
    if (e.deltaY < 0 && el.scrollTop > 0) pause();
  }
  function expand(e: MouseEvent) {
    // Opening evidence is an explicit request to read it in place.
    if (e.target instanceof Element && e.target.closest("summary")) pause();
  }
  function tick(time: number) {
    frame = 0;
    if (!following || !el.clientHeight) return;
    // A drag or keyboard scroll can arrive before its scroll event.
    if (el.scrollTop !== written && gap() > 2) {
      scroll();
      return;
    }
    const distance = gap();
    if (distance <= 2 || reduced.matches) {
      bottom();
      return;
    }
    const dt = Math.max(1, Math.min(time - last, 24));
    last = time;
    const advance = Math.min(dt * 1.25, distance * (1 - Math.exp(-dt / 72)));
    write(el.scrollTop + Math.max(1, advance));
    frame = requestAnimationFrame(tick);
  }
  function follow() {
    if (!el.clientHeight) return;
    if (!following) {
      setAway(gap() > 2);
    } else if (!frame && gap() > 1) {
      last = performance.now();
      frame = requestAnimationFrame(tick);
    }
  }
  const observer = new ResizeObserver(follow);
  observer.observe(content);
  observer.observe(el);
  el.addEventListener("scroll", scroll);
  el.addEventListener("wheel", wheel, { passive: true });
  el.addEventListener("click", expand);
  bottom();
  return {
    bottom,
    newTurn() {
      if (following) follow();
      else bottom();
    },
    disconnect() {
      cancel();
      observer.disconnect();
      el.removeEventListener("scroll", scroll);
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("click", expand);
    },
  };
}
