import { useEffect, useRef, useState } from "react";
import { Glyph } from "./icons";

export function PullRefresh({ onRefresh }: { onRefresh: () => Promise<void> | void }) {
  const [distance, setDistance] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;
  useEffect(() => {
    let startY = 0;
    let armed = false;
    let dist = 0;
    let pointerId = -1;
    const atTop = () => (window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0) <= 0;
    const touchSurface = () => navigator.maxTouchPoints > 0;
    const start = (event: PointerEvent) => {
      if (event.pointerType === "mouse" && !touchSurface()) return;
      if (!atTop() || event.isPrimary === false || refreshing) {
        armed = false;
        return;
      }
      startY = event.clientY;
      pointerId = event.pointerId;
      armed = true;
      dist = 0;
    };
    const move = (event: PointerEvent) => {
      if (!armed || event.pointerId !== pointerId) return;
      if (!atTop()) {
        armed = false;
        dist = 0;
        setDistance(0);
        return;
      }
      const dy = event.clientY - startY;
      if (dy <= 8) {
        dist = 0;
        setDistance(0);
        return;
      }
      dist = Math.min(96, (dy - 8) * 0.45);
      setDistance(dist);
      event.preventDefault();
    };
    const end = (event: PointerEvent) => {
      if (!armed || event.pointerId !== pointerId) return;
      armed = false;
      if (dist > 52) {
        setRefreshing(true);
        setDistance(48);
        Promise.resolve(refreshRef.current()).finally(() => {
          setRefreshing(false);
          setDistance(0);
        });
      } else {
        setDistance(0);
      }
      dist = 0;
    };
    window.addEventListener("pointerdown", start);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => {
      window.removeEventListener("pointerdown", start);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  }, [refreshing]);
  if (!distance && !refreshing) return null;
  return (
    <div className="ptr" style={{ height: distance }} role="status">
      <span className={refreshing ? "is-refresh" : ""}><Glyph name="refresh" /></span>
    </div>
  );
}
