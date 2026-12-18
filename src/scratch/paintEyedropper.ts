import { useEffect, useRef, useState, type PointerEvent } from "react";
import { pixelInk } from "./paintInk";

type Accept = (ink: string) => void;
export function usePaintEyedropper() {
  const accept = useRef<Accept>();
  const [active, setActive] = useState(false);
  function cancel() {
    if (!accept.current) return;
    accept.current = undefined;
    setActive(false);
  }
  useEffect(() => {
    if (!active) return;
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancel);
    return () => { window.removeEventListener("keydown", escape, true); window.removeEventListener("blur", cancel); };
  }, [active]);
  return {
    active, cancel,
    arm(next: Accept) { accept.current = next; setActive(true); },
    pick(event: PointerEvent, read: () => Uint8ClampedArray | undefined) {
      const target = accept.current;
      if (!target) return false;
      event.preventDefault();
      event.stopPropagation();
      cancel();
      const rgba = read();
      if (rgba) target(pixelInk(rgba));
      return true;
    },
  };
}