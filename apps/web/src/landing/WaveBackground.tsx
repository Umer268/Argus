import { useEffect, useRef } from "react";

export function WaveBackground() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;

    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let width = 0;
    let height = 0;
    let elapsed = 0;
    let lastFrame = 0;
    let animation = 0;
    let visible = false;
    const pointer = { x: 0, y: 0, weight: 0 };
    const target = { x: 0, y: 0, weight: 0 };

    function paint() {
      const ctx = context!;
      ctx.clearRect(0, 0, width, height);
      const count = width < 620 ? 26 : 41;
      const half = width * .49;
      const ink = ctx.createLinearGradient(0, 0, half, 0);
      ink.addColorStop(0, "#deddd6");
      ink.addColorStop(.42, "#cccac2aa");
      ink.addColorStop(.83, "#c0bfb820");
      ink.addColorStop(1, "#c0bfb800");

      for (const side of [0, 1]) {
        ctx.save();
        if (side === 1) {
          ctx.translate(width, 0);
          ctx.scale(-1, 1);
        }
        ctx.strokeStyle = ink;
        ctx.lineWidth = .78;
        const pointerX = side === 1 ? width - pointer.x : pointer.x;

        for (let i = 0; i < count; i++) {
          const ratio = i / (count - 1);
          const phase = side * 1.56 + elapsed * .65;
          const base = height * (.39 + .30 * ratio);
          const center = .13 + .14 * ratio + .055 * Math.sin(phase + .9 * ratio);
          const amplitude = 99 + 23 * Math.cos(phase + ratio * 2);

          function contour(u: number) {
            const y = base + u * 175 - amplitude * Math.exp(-((u - center) ** 2) / .02)
              + 40 * Math.sin(7.5 * u + phase + ratio * 4)
              + 23 * Math.sin(13 * u - phase * .77 + ratio * 3);
            if (pointer.weight < .01) return y;
            const dx = half * u - pointerX;
            const dy = y - pointer.y;
            return y + pointer.weight * dy * .65 * Math.exp(-(dx ** 2 + dy ** 2) / 15500);
          }

          ctx.beginPath();
          for (let x = 0; x <= half + 5; x += 5) ctx.lineTo(x, contour(x / half));
          ctx.globalAlpha = .12 + .49 * Math.sin(Math.PI * ratio) ** 1.3;
          ctx.stroke();

          if (i % 7 === 2) {
            const u = (elapsed * .125 + i * .209 + side * .33) % 1;
            ctx.fillStyle = "#fff";
            ctx.globalAlpha = .9 * (1 - u) ** 1.25;
            ctx.beginPath();
            ctx.arc(half * u, contour(u), 1.8, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.restore();
      }
    }

    function resize() {
      const bounds = canvas!.getBoundingClientRect();
      width = bounds.width;
      height = bounds.height;
      const scale = Math.min(window.devicePixelRatio, 2);
      canvas!.width = Math.round(width * scale);
      canvas!.height = Math.round(height * scale);
      context!.setTransform(scale, 0, 0, scale, 0, 0);
      paint();
    }

    function frame(time: number) {
      if (time - lastFrame >= 33) {
        if (lastFrame) elapsed += Math.min(time - lastFrame, 60) / 1000;
        lastFrame = time;
        pointer.x += (target.x - pointer.x) * .14;
        pointer.y += (target.y - pointer.y) * .14;
        pointer.weight += (target.weight - pointer.weight) * .12;
        paint();
      }
      animation = requestAnimationFrame(frame);
    }

    function updateAnimation() {
      cancelAnimationFrame(animation);
      lastFrame = 0;
      if (visible && !motion.matches) animation = requestAnimationFrame(frame);
      if (motion.matches) {
        target.weight = 0;
        pointer.weight = 0;
        paint();
      }
    }

    function onPointerMove(event: PointerEvent) {
      if (event.pointerType === "touch" || motion.matches || !visible) return;
      target.x = event.clientX;
      target.y = event.clientY - canvas!.getBoundingClientRect().top;
      target.weight = target.y <= height ? 1 : 0;
    }

    function onPointerLeave() {
      target.weight = 0;
    }

    const visibility = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      updateAnimation();
    });
    const size = new ResizeObserver(resize);
    resize();
    size.observe(canvas);
    visibility.observe(canvas);
    motion.addEventListener("change", updateAnimation);
    window.addEventListener("pointermove", onPointerMove);
    document.documentElement.addEventListener("pointerleave", onPointerLeave);

    return () => {
      cancelAnimationFrame(animation);
      visibility.disconnect();
      size.disconnect();
      motion.removeEventListener("change", updateAnimation);
      window.removeEventListener("pointermove", onPointerMove);
      document.documentElement.removeEventListener("pointerleave", onPointerLeave);
    };
  }, []);

  return <canvas ref={ref} className="landing-wave" aria-hidden="true" />;
}
