import { useEffect, useRef } from 'react';

interface NetworkNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  code: string;
  isHub: boolean;
  rgb: string;
  phase: number;
}

interface DustParticle {
  x: number;
  y: number;
  vy: number;
  vx: number;
  size: number;
  alpha: number;
  phase: number;
}

interface DataPulse {
  fromIdx: number;
  toIdx: number;
  progress: number;
  speed: number;
  rgb: string;
}

interface RippleRing {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  alpha: number;
  rgb: string;
}

const HUB_CODES = [
  '1.1',
  '1.4',
  '2.1',
  '2.3',
  '3.2',
  '4.1',
  '4.1.5',
  '4.4',
  '5.2',
  '6.1',
  '7.1',
  '8.2',
  '9.4',
];

const NODE_COLORS = [
  '99, 102, 241',  // indigo
  '56, 189, 248',  // sky
  '16, 185, 129',  // emerald
  '245, 158, 11',  // amber
];

/**
 * High-craft interactive HTML5 canvas backdrop featuring volumetric aurora glows,
 * a depth dot-matrix, a mouse-reactive decimal-node constellation, and traveling
 * data-packet comets with arrival ripples.
 */
export function WelcomeBackdropCanvas() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let rafId = 0;
    let lastTime = performance.now();

    const pointer = { x: -9999, y: -9999, active: false };
    let nodes: NetworkNode[] = [];
    let dust: DustParticle[] = [];
    const pulses: DataPulse[] = [];
    const ripples: RippleRing[] = [];

    const seedScene = () => {
      const area = Math.max(width * height, 1);
      const nodeCount = Math.max(36, Math.min(72, Math.round(area / 22000)));
      const hubStep = Math.max(3, Math.floor(nodeCount / HUB_CODES.length));

      nodes = Array.from({ length: nodeCount }, (_, i) => {
        const isHub = i % hubStep === 0;
        const speedBase = isHub ? 14 : 22;
        const angle = Math.random() * Math.PI * 2;
        return {
          x: Math.random() * width,
          y: Math.random() * height,
          vx: Math.cos(angle) * (speedBase * (0.4 + Math.random() * 0.7)),
          vy: Math.sin(angle) * (speedBase * (0.4 + Math.random() * 0.7)),
          radius: isHub ? 2.8 + Math.random() * 1.4 : 1.4 + Math.random() * 1.4,
          code: HUB_CODES[Math.floor(i / hubStep) % HUB_CODES.length],
          isHub,
          rgb: NODE_COLORS[i % NODE_COLORS.length],
          phase: Math.random() * Math.PI * 2,
        };
      });

      const dustCount = Math.max(30, Math.min(65, Math.round(area / 28000)));
      dust = Array.from({ length: dustCount }, () => ({
        x: Math.random() * width,
        y: Math.random() * height,
        vy: -(8 + Math.random() * 16),
        vx: (Math.random() - 0.5) * 6,
        size: 0.7 + Math.random() * 1.3,
        alpha: 0.12 + Math.random() * 0.35,
        phase: Math.random() * Math.PI * 2,
      }));

      pulses.length = 0;
      ripples.length = 0;
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      width = Math.max(1, Math.floor(rect.width));
      height = Math.max(1, Math.floor(rect.height));
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      seedScene();
    };

    const spawnPulse = () => {
      if (nodes.length < 2 || pulses.length >= 9) return;
      const fromIdx = Math.floor(Math.random() * nodes.length);
      const from = nodes[fromIdx];
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let i = 0; i < nodes.length; i++) {
        if (i === fromIdx) continue;
        const dx = nodes[i].x - from.x;
        const dy = nodes[i].y - from.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 60 && dist < 240 && dist < bestDist) {
          if (Math.random() < 0.55 || bestIdx === -1) {
            bestDist = dist;
            bestIdx = i;
          }
        }
      }
      if (bestIdx !== -1) {
        pulses.push({
          fromIdx,
          toIdx: bestIdx,
          progress: 0,
          speed: 0.55 + Math.random() * 0.75,
          rgb: from.rgb,
        });
      }
    };

    const drawBackdropFrame = (nowMs: number, dt: number) => {
      const t = nowMs * 0.001;
      ctx.clearRect(0, 0, width, height);

      // 1. Volumetric Aurora Nebulas
      const auroras = [
        {
          x: width * (0.22 + Math.sin(t * 0.18) * 0.08),
          y: height * (0.24 + Math.cos(t * 0.14) * 0.08),
          r: Math.max(width, height) * 0.45,
          color: 'rgba(99, 102, 241, 0.18)',
        },
        {
          x: width * (0.78 + Math.cos(t * 0.16) * 0.08),
          y: height * (0.74 + Math.sin(t * 0.2) * 0.08),
          r: Math.max(width, height) * 0.42,
          color: 'rgba(16, 185, 129, 0.14)',
        },
        {
          x: width * (0.55 + Math.sin(t * 0.11 + 1.5) * 0.12),
          y: height * (0.35 + Math.cos(t * 0.13 + 0.8) * 0.1),
          r: Math.max(width, height) * 0.34,
          color: 'rgba(56, 189, 248, 0.10)',
        },
      ];
      for (const a of auroras) {
        const grad = ctx.createRadialGradient(a.x, a.y, 0, a.x, a.y, a.r);
        grad.addColorStop(0, a.color);
        grad.addColorStop(1, 'rgba(2, 6, 23, 0)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, width, height);
      }

      // Interactive soft cursor glow
      if (pointer.active) {
        const cursorGrad = ctx.createRadialGradient(
          pointer.x,
          pointer.y,
          0,
          pointer.x,
          pointer.y,
          240
        );
        cursorGrad.addColorStop(0, 'rgba(129, 140, 248, 0.14)');
        cursorGrad.addColorStop(1, 'rgba(2, 6, 23, 0)');
        ctx.fillStyle = cursorGrad;
        ctx.fillRect(0, 0, width, height);
      }

      // 2. Subtle drifting perspective dot matrix
      const spacing = 36;
      const offsetX = (t * 8) % spacing;
      const offsetY = (t * 5) % spacing;
      ctx.fillStyle = 'rgba(148, 163, 184, 0.14)';
      for (let gx = offsetX - spacing; gx < width + spacing; gx += spacing) {
        for (let gy = offsetY - spacing; gy < height + spacing; gy += spacing) {
          let boost = 0;
          if (pointer.active) {
            const dist = Math.hypot(gx - pointer.x, gy - pointer.y);
            if (dist < 160) boost = (1 - dist / 160) * 0.35;
          }
          if (boost > 0) {
            ctx.fillStyle = `rgba(129, 140, 248, ${0.14 + boost})`;
            ctx.fillRect(gx - 1, gy - 1, 2, 2);
            ctx.fillStyle = 'rgba(148, 163, 184, 0.14)';
          } else {
            ctx.fillRect(gx, gy, 1.1, 1.1);
          }
        }
      }

      // 3. Upward drifting micro-dust
      for (const p of dust) {
        if (!reducedMotion) {
          p.x += (p.vx + Math.sin(t + p.phase) * 4) * dt;
          p.y += p.vy * dt;
          if (p.y < -8) {
            p.y = height + 8;
            p.x = Math.random() * width;
          }
          if (p.x < -8) p.x = width + 8;
          else if (p.x > width + 8) p.x = -8;
        }
        const twinkle = 0.6 + 0.4 * Math.sin(t * 2 + p.phase);
        ctx.fillStyle = `rgba(226, 232, 240, ${p.alpha * twinkle})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }

      // 4. Update constellation nodes + mouse interaction
      for (const n of nodes) {
        if (!reducedMotion) {
          if (pointer.active) {
            const dx = pointer.x - n.x;
            const dy = pointer.y - n.y;
            const dist = Math.hypot(dx, dy);
            if (dist > 24 && dist < 210) {
              const force = ((1 - dist / 210) * 28) * dt;
              n.vx += (dx / dist) * force;
              n.vy += (dy / dist) * force;
            }
          }
          // Gentle damping so velocities never blow up
          const speed = Math.hypot(n.vx, n.vy);
          const maxSpeed = n.isHub ? 22 : 34;
          if (speed > maxSpeed) {
            n.vx = (n.vx / speed) * maxSpeed;
            n.vy = (n.vy / speed) * maxSpeed;
          }
          n.x += n.vx * dt;
          n.y += n.vy * dt;

          if (n.x < -20) n.x = width + 20;
          else if (n.x > width + 20) n.x = -20;
          if (n.y < -20) n.y = height + 20;
          else if (n.y > height + 20) n.y = -20;
        }
      }

      // 5. Draw constellation links
      const linkDist = 170;
      ctx.lineWidth = 1;
      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i];
        for (let j = i + 1; j < nodes.length; j++) {
          const b = nodes[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.hypot(dx, dy);
          if (dist >= linkDist) continue;

          let alpha = (1 - dist / linkDist) * 0.24;
          if (pointer.active) {
            const midDist = Math.hypot((a.x + b.x) * 0.5 - pointer.x, (a.y + b.y) * 0.5 - pointer.y);
            if (midDist < 200) {
              alpha += (1 - midDist / 200) * 0.34;
            }
          }
          ctx.strokeStyle = `rgba(${a.rgb}, ${alpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      }

      // Cursor tether lines to nearest nodes
      if (pointer.active) {
        for (const n of nodes) {
          const dist = Math.hypot(n.x - pointer.x, n.y - pointer.y);
          if (dist < 175) {
            const alpha = (1 - dist / 175) * 0.35;
            ctx.strokeStyle = `rgba(129, 140, 248, ${alpha.toFixed(3)})`;
            ctx.beginPath();
            ctx.moveTo(pointer.x, pointer.y);
            ctx.lineTo(n.x, n.y);
            ctx.stroke();
          }
        }
      }

      // 6. Data pulses traveling along links
      if (!reducedMotion && Math.random() < dt * 2.2) {
        spawnPulse();
      }
      for (let i = pulses.length - 1; i >= 0; i--) {
        const pulse = pulses[i];
        const from = nodes[pulse.fromIdx];
        const to = nodes[pulse.toIdx];
        if (!from || !to) {
          pulses.splice(i, 1);
          continue;
        }
        pulse.progress += pulse.speed * dt;
        if (pulse.progress >= 1) {
          ripples.push({
            x: to.x,
            y: to.y,
            radius: to.radius + 2,
            maxRadius: 24,
            alpha: 0.55,
            rgb: pulse.rgb,
          });
          pulses.splice(i, 1);
          continue;
        }
        const px = from.x + (to.x - from.x) * pulse.progress;
        const py = from.y + (to.y - from.y) * pulse.progress;
        const tailProgress = Math.max(0, pulse.progress - 0.18);
        const tx = from.x + (to.x - from.x) * tailProgress;
        const ty = from.y + (to.y - from.y) * tailProgress;

        const tailGrad = ctx.createLinearGradient(tx, ty, px, py);
        tailGrad.addColorStop(0, `rgba(${pulse.rgb}, 0)`);
        tailGrad.addColorStop(1, `rgba(${pulse.rgb}, 0.92)`);
        ctx.strokeStyle = tailGrad;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(px, py);
        ctx.stroke();

        ctx.fillStyle = `rgba(${pulse.rgb}, 1)`;
        ctx.beginPath();
        ctx.arc(px, py, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }

      // 7. Expanding arrival ripples
      for (let i = ripples.length - 1; i >= 0; i--) {
        const rp = ripples[i];
        rp.radius += 28 * dt;
        rp.alpha -= 0.75 * dt;
        if (rp.alpha <= 0 || rp.radius >= rp.maxRadius) {
          ripples.splice(i, 1);
          continue;
        }
        ctx.strokeStyle = `rgba(${rp.rgb}, ${rp.alpha.toFixed(3)})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(rp.x, rp.y, rp.radius, 0, Math.PI * 2);
        ctx.stroke();
      }

      // 8. Draw nodes & decimal hub labels
      ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      for (const n of nodes) {
        const pulseGlow = 0.75 + 0.25 * Math.sin(t * 2.4 + n.phase);
        let nearPointer = false;
        if (pointer.active) {
          nearPointer = Math.hypot(n.x - pointer.x, n.y - pointer.y) < 160;
        }

        if (n.isHub || nearPointer) {
          ctx.fillStyle = `rgba(${n.rgb}, ${nearPointer ? 0.28 : 0.16 * pulseGlow})`;
          ctx.beginPath();
          ctx.arc(n.x, n.y, n.radius * 3.1, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.fillStyle = `rgba(${n.rgb}, ${(n.isHub ? 0.9 : 0.6) * pulseGlow})`;
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.radius, 0, Math.PI * 2);
        ctx.fill();

        if (n.isHub || nearPointer) {
          ctx.fillStyle = nearPointer
            ? 'rgba(226, 232, 240, 0.78)'
            : `rgba(${n.rgb}, 0.55)`;
          ctx.fillText(n.code, n.x + n.radius + 5, n.y + 3);
        }
      }
    };

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) * 0.001));
      lastTime = now;
      if (!document.hidden) {
        drawBackdropFrame(now, dt);
      }
      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const onMouseMove = (e: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      pointer.x = e.clientX - rect.left;
      pointer.y = e.clientY - rect.top;
      pointer.active =
        pointer.x >= 0 &&
        pointer.x <= rect.width &&
        pointer.y >= 0 &&
        pointer.y <= rect.height;
    };

    const onMouseLeave = () => {
      pointer.active = false;
    };

    resize();
    for (let i = 0; i < 4; i++) spawnPulse();
    drawBackdropFrame(performance.now(), 0.016);
    if (!reducedMotion) {
      rafId = window.requestAnimationFrame(tick);
    }

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => resize())
        : null;
    if (resizeObserver) {
      resizeObserver.observe(canvas);
    } else {
      window.addEventListener('resize', resize);
    }
    window.addEventListener('mousemove', onMouseMove, { passive: true });
    window.addEventListener('mouseleave', onMouseLeave);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      window.removeEventListener('resize', resize);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseleave', onMouseLeave);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 h-full w-full"
    />
  );
}
