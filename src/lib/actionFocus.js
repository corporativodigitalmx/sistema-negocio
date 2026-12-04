import { useLayoutEffect, useRef, useState } from "react";

// Focus the destination for keyboard and screen-reader users without opening
// the mobile keyboard or causing a second, browser-controlled scroll.
export function revealActionTarget(id) {
  const target = document.getElementById(id);
  if (!target || !target.getClientRects().length) return false;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "start", inline: "nearest", behavior: "instant" });
  return true;
}

// Queue only explicit actions, not renders caused by typing, filtering or
// background data. Readiness can wait for a page to render after a refresh.
export function useActionFocus(ready = true) {
  const [request, setRequest] = useState(null);
  const handled = useRef(null);
  useLayoutEffect(() => {
    if (!ready || !request || handled.current === request) return;
    handled.current = request;
    revealActionTarget(request.id);
  }, [request, ready]);
  return (id) => setRequest(id ? { id } : null);
}
