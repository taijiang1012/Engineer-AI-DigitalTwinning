import { useEffect, useRef } from "react";

export default function PointerHighlight() {
  const highlight = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const layer = highlight.current!;
    const move = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") {
        hide();
        return;
      }
      layer.style.setProperty("--pointer-x", `${event.clientX}px`);
      layer.style.setProperty("--pointer-y", `${event.clientY}px`);
      layer.dataset.active = "true";
    };
    const hide = () => {
      delete layer.dataset.active;
    };

    window.addEventListener("pointermove", move, { passive: true });
    document.documentElement.addEventListener("pointerleave", hide);
    window.addEventListener("blur", hide);
    return () => {
      window.removeEventListener("pointermove", move);
      document.documentElement.removeEventListener("pointerleave", hide);
      window.removeEventListener("blur", hide);
    };
  }, []);

  return <div ref={highlight} className="sb-pointer-highlight" aria-hidden="true" />;
}
